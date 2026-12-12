"""Comparing two executions side by side."""

import pytest

from app.config import settings
from app.domain.executions.models import TriggerExecutionInput
from app.domain.executions.service import ExecutionService
from app.domain.servers.client import ServerError
from app.domain.workflows.store import WorkflowFileStore
from tests import db_helpers
from tests.conftest import TestSessionLocal, create_user_direct, new_client
from tests.dispatch_helpers import fake_server, make_dispatcher, real_issuer, run_all

_TOKENS: dict[str, str] = {}


@pytest.fixture
async def env(setup_database, temp_storage, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "artifact_storage_path", str(tmp_path / "artifacts"))
    _TOKENS.clear()
    for name, role in (("runner", "user"), ("other", "user"), ("watcher", "auditor")):
        _, _TOKENS[name] = await create_user_direct(name, role)
    store = WorkflowFileStore(settings.workflow_storage_path)
    workflow = await db_helpers.make_workflow(store, uploaded_by="runner")
    await db_helpers.make_server()
    with real_issuer(), fake_server() as server:
        yield server, workflow


def _headers(name: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {_TOKENS[name]}"}


def _result(rows: int, warnings: list[str] | None = None) -> dict:
    return {
        "tool_id": "out",
        "outputs": {
            "result": {
                "data": [{"a": i} for i in range(rows)],
                "data_schema": {"columns": [{"name": "a"}]},
                "row_count": rows,
            }
        },
        "config_warnings": warnings or [],
        "duration": 1.0,
    }


async def _run(server, workflow, result, user: str = "runner"):
    server.result = result
    async with TestSessionLocal() as db:
        info = await ExecutionService(db).trigger_execution(
            TriggerExecutionInput(workflow_id=workflow.id),
            triggered_by=user,
            triggered_by_id=await db_helpers.user_id_for(user),
        )
    await run_all(make_dispatcher())
    return info.id


async def _compare(a, b, user: str = "runner"):
    async with new_client() as client:
        return await client.get(
            "/api/v1/executions/compare", params={"a": str(a), "b": str(b)}, headers=_headers(user)
        )


class TestCompare:
    async def test_two_successful_runs(self, env):
        server, workflow = env
        first = await _run(server, workflow, _result(3))
        second = await _run(server, workflow, _result(5, ["Filter: unknown key"]))

        response = await _compare(first, second)
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["a"]["id"] == str(first)
        assert body["b"]["id"] == str(second)
        comparison = body["comparison"]
        assert comparison["same_workflow"] is True
        assert comparison["status_changed"] is False
        assert comparison["rows"] == [{"output": "result", "a": 3, "b": 5, "delta": 2}]
        assert comparison["a_warnings"] == 0
        assert comparison["b_warnings"] == 1
        statuses = {row["step"]: row["status"] for row in comparison["steps"]}
        assert statuses["config_warning"] == "only_b"
        assert statuses["completed"] == "different"
        assert comparison["errors"]["same"] is True

    async def test_failed_run_against_successful_run(self, env):
        server, workflow = env
        good = await _run(server, workflow, _result(2))
        bad = await _run(
            server,
            workflow,
            ServerError(message="Execution failed (400): Tool error", status_code=400, tool_id="f"),
        )
        body = (await _compare(good, bad)).json()
        comparison = body["comparison"]
        assert comparison["status_changed"] is True
        assert comparison["errors"]["b_failed_tool_id"] == "f"
        assert comparison["errors"]["a"] is None
        assert comparison["errors"]["same"] is False
        assert comparison["rows"] == [{"output": "result", "a": 2, "b": None, "delta": None}]
        steps = {row["step"]: row["status"] for row in comparison["steps"]}
        assert steps["completed"] == "only_a"
        assert steps["failed"] == "only_b"

    async def test_comparing_a_run_with_itself_is_rejected(self, env):
        server, workflow = env
        run = await _run(server, workflow, _result(1))
        response = await _compare(run, run)
        assert response.status_code == 400

    async def test_needs_access_to_both_runs(self, env):
        server, workflow = env
        mine = await _run(server, workflow, _result(1))
        theirs = await _run(server, workflow, _result(1), user="other")
        response = await _compare(mine, theirs)
        assert response.status_code == 403
        # An auditor may compare any two runs.
        assert (await _compare(mine, theirs, user="watcher")).status_code == 200

    async def test_unknown_run_is_404(self, env):
        server, workflow = env
        mine = await _run(server, workflow, _result(1))
        response = await _compare(mine, "00000000-0000-0000-0000-000000000000")
        assert response.status_code == 404


class TestOutputRows:
    def test_artifacts_are_the_fallback_for_older_runs(self):
        from datetime import UTC, datetime
        from uuid import uuid4

        from app.domain.executions.compare import RunFacts, output_rows
        from app.domain.executions.models import ExecutionInfo

        info = ExecutionInfo(
            id=uuid4(),
            workflow_id=uuid4(),
            workflow_name="wf",
            server_id=uuid4(),
            server_name="srv",
            trigger_type="manual",
            triggered_by="runner",
            schedule_id=None,
            status="completed",
            queued_at=datetime.now(UTC),
            started_at=None,
            completed_at=None,
            success=True,
            error_message=None,
            duration_seconds=None,
        )
        facts = RunFacts(info=info, steps=[], artifacts=[("output-a.csv", 4), ("x.csv", None)])
        assert output_rows(facts) == {"output-a.csv": 4}
