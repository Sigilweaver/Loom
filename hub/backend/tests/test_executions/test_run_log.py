"""The Hub's persisted step log for each execution, and the logs endpoint."""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest

from app.config import settings
from app.db.models import Execution
from app.domain.executions.dispatcher import INTERRUPTED_MESSAGE
from app.domain.executions.models import TriggerExecutionInput
from app.domain.executions.service import ExecutionService
from app.domain.servers.client import ServerError, _error_fields
from app.domain.workflows.store import WorkflowFileStore
from tests import db_helpers
from tests.conftest import TestSessionLocal, create_user_direct, new_client
from tests.dispatch_helpers import fake_server, make_dispatcher, real_issuer, run_all, wait_for


@pytest.fixture
async def env(setup_database, temp_storage, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "artifact_storage_path", str(tmp_path / "artifacts"))
    _TOKENS.clear()
    await _user("runner", "user")
    with real_issuer(), fake_server() as server:
        yield server


async def _trigger() -> Execution:
    store = WorkflowFileStore(settings.workflow_storage_path)
    workflow = await db_helpers.make_workflow(store, uploaded_by="runner")
    await db_helpers.make_server()
    async with TestSessionLocal() as db:
        info = await ExecutionService(db).trigger_execution(
            TriggerExecutionInput(workflow_id=workflow.id),
            triggered_by="runner",
            triggered_by_id=await db_helpers.user_id_for("runner"),
        )
    return await db_helpers.reload_execution(info.id)


async def _logs(execution_id, headers) -> dict:
    async with new_client() as client:
        response = await client.get(f"/api/v1/executions/{execution_id}/logs", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


_TOKENS: dict[str, str] = {}


async def _user(username: str, role: str) -> None:
    _, token = await create_user_direct(username, role)
    _TOKENS[username] = token


async def _headers(username: str = "runner") -> dict[str, str]:
    return {"Authorization": f"Bearer {_TOKENS[username]}"}


def _steps(body: dict) -> list[str]:
    return [entry["step"] for entry in body["logs"]]


class TestStepLog:
    async def test_queued_run_has_a_queued_entry(self, env):
        execution = await _trigger()
        body = await _logs(execution.id, await _headers())
        assert body["source"] == "hub"
        assert _steps(body) == ["queued"]
        entry = body["logs"][0]
        assert entry["level"] == "info"
        assert "runner" in entry["message"]
        assert entry["details"]["trigger_type"] == "manual"
        assert entry["details"]["server_name"] == "srv"

    async def test_successful_run_logs_each_step_with_row_counts(self, env):
        env.result = {
            "tool_id": "out-1",
            "outputs": {
                "out": {
                    "data": [{"a": 1}, {"a": 2}],
                    "data_schema": {"columns": [{"name": "a"}]},
                    "row_count": 2,
                }
            },
            "config_warnings": ["Filter: unknown key 'colour'"],
            "duration": 0.5,
        }
        execution = await _trigger()
        await run_all(make_dispatcher())

        body = await _logs(execution.id, await _headers())
        assert _steps(body) == [
            "queued",
            "claimed",
            "sent",
            "config_warning",
            "completed",
            "outputs_stored",
        ]
        by_step = {e["step"]: e for e in body["logs"]}
        assert by_step["config_warning"]["level"] == "warning"
        assert "colour" in by_step["config_warning"]["message"]
        assert by_step["completed"]["tool_id"] == "out-1"
        assert by_step["completed"]["details"]["outputs"] == {"out": 2}
        assert by_step["completed"]["details"]["row_count"] == 2
        assert by_step["sent"]["details"]["tool_count"] >= 0
        assert by_step["outputs_stored"]["details"]["artifacts"][0]["rows"] == 2
        assert body["failed_tool_id"] is None
        # Entries come back oldest first.
        ids = [e["id"] for e in body["logs"]]
        assert ids == sorted(ids)

    async def test_server_failure_names_the_tool(self, env):
        env.result = ServerError(
            message="Execution failed (400): Tool error: column 'x' not found",
            status_code=400,
            tool_id="filter-7",
        )
        execution = await _trigger()
        await run_all(make_dispatcher())

        body = await _logs(execution.id, await _headers())
        failed = body["logs"][-1]
        assert failed["step"] == "failed"
        assert failed["level"] == "error"
        assert failed["tool_id"] == "filter-7"
        assert failed["details"]["http_status"] == 400
        assert body["failed_tool_id"] == "filter-7"

    async def test_hub_side_failure_is_logged(self, env):
        execution = await _trigger()
        # Remove the workflow file so the Hub cannot load it.
        WorkflowFileStore(settings.workflow_storage_path).delete(execution.workflow_id)
        await run_all(make_dispatcher())

        body = await _logs(execution.id, await _headers())
        assert _steps(body) == ["queued", "claimed", "failed"]
        assert "Failed to load workflow" in body["logs"][-1]["message"]
        assert env.requests == 0

    async def test_cancel_is_logged(self, env):
        execution = await _trigger()
        async with TestSessionLocal() as db:
            await ExecutionService(db).cancel_execution(execution.id)
        body = await _logs(execution.id, await _headers())
        assert _steps(body) == ["queued", "cancelled"]
        assert body["logs"][-1]["message"] == "Cancelled while queued"

    async def test_sweep_logs_interrupted_runs(self, env):
        env.gate = asyncio.Event()
        execution = await _trigger()
        hub_a = make_dispatcher("hub-a")
        [claim] = await hub_a.claim(1)
        runner = asyncio.create_task(hub_a.run_claim(claim))

        async def running() -> bool:
            return (await db_helpers.reload_execution(execution.id)).status == "running"

        await wait_for(running)
        async with TestSessionLocal() as db:
            row = await db.get(Execution, execution.id)
            assert row is not None
            row.heartbeat_at = datetime.now(UTC) - timedelta(hours=1)
            await db.commit()
        assert await make_dispatcher("hub-b").sweep() == 1
        env.gate.set()
        await runner

        body = await _logs(execution.id, await _headers())
        assert body["logs"][-1]["step"] in ("interrupted", "abandoned")
        assert any(
            e["step"] == "interrupted" and e["message"] == INTERRUPTED_MESSAGE
            for e in body["logs"]
        )
        # The late answer from hub-a never logs a completion.
        assert "completed" not in _steps(body)

    async def test_other_users_cannot_read_the_log(self, env):
        await _user("someone", "user")
        execution = await _trigger()
        async with new_client() as client:
            response = await client.get(
                f"/api/v1/executions/{execution.id}/logs", headers=await _headers("someone")
            )
        assert response.status_code == 403
        assert "runner" not in response.text

    async def test_auditor_reads_any_log(self, env):
        await _user("watcher", "auditor")
        execution = await _trigger()
        body = await _logs(execution.id, await _headers("watcher"))
        assert _steps(body) == ["queued"]

    async def test_deleting_an_execution_deletes_its_log(self, env):
        from sqlalchemy import delete, func, select

        from app.db.models import ExecutionLogEntry

        execution = await _trigger()
        async with TestSessionLocal() as db:
            await db.execute(delete(Execution).where(Execution.id == execution.id))
            await db.commit()
            count = await db.scalar(
                select(func.count())
                .select_from(ExecutionLogEntry)
                .where(ExecutionLogEntry.execution_id == execution.id)
            )
        assert count == 0


class TestServerErrorFields:
    def test_tool_error_body(self):
        assert _error_fields({"detail": "Tool error: boom", "tool_id": "t1"}) == (
            "Tool error: boom",
            "t1",
            None,
            None,
        )

    def test_stopped_run_body(self):
        message, tool_id, error_type, error_id = _error_fields(
            {"detail": "Run stopped", "error_type": "run_stopped"}
        )
        assert (message, tool_id, error_type, error_id) == (
            "Run stopped",
            None,
            "run_stopped",
            None,
        )

    def test_execution_error_body(self):
        message, tool_id, error_type, error_id = _error_fields(
            {"detail": {"error": "Execution error", "error_id": "abc123", "message": "kaboom"}}
        )
        assert message == "kaboom"
        assert error_id == "abc123"
        assert tool_id is None

    def test_non_object_body(self):
        assert _error_fields(["x"])[0] == "['x']"
