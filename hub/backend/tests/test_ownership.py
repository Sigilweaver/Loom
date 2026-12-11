"""Workflows, schedules and executions belong to a user by id, not by name.

Before migration 012 ownership was a username string: renaming a user cut
them off from their own work, and a new account that reused a deleted user's
name inherited it, including the identity scheduled runs execute as.
"""

from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from uuid import UUID

from sqlalchemy import select

import tests.db_helpers as db_helpers
from app.config import settings
from app.db.models import Execution, Schedule, Workflow
from app.domain.executions.service import ExecutionService
from app.domain.schedules.scheduler import Scheduler
from app.domain.workflows.store import WorkflowFileStore
from tests.conftest import (
    TestSessionLocal,
    create_user_direct,
    ensure_owner_exists,
    make_workflow_content,
    new_client,
)


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _upload(headers: dict[str, str]) -> str:
    async with new_client() as client:
        response = await client.post(
            "/api/v1/workflows",
            headers=headers,
            files={"file": ("wf.swwf", make_workflow_content(), "application/octet-stream")},
            data={"folder_path": "/", "tags": ""},
        )
    assert response.status_code == 201, response.text
    return response.json()["id"]


class TestRename:
    async def test_renamed_user_keeps_their_workflows(self, setup_database):
        _, owner_token = await ensure_owner_exists()
        alice, alice_token = await create_user_direct("alice", "user")
        workflow_id = await _upload(_headers(alice_token))

        async with new_client() as client:
            renamed = await client.patch(
                f"/api/v1/users/{alice.id}",
                headers=_headers(owner_token),
                json={"username": "alice-renamed"},
            )
            assert renamed.status_code == 200, renamed.text
            got = await client.get(
                f"/api/v1/workflows/{workflow_id}", headers=_headers(alice_token)
            )
            listed = await client.get("/api/v1/workflows", headers=_headers(alice_token))

        assert got.status_code == 200
        assert got.json()["uploaded_by"] == "alice-renamed"
        assert [w["id"] for w in listed.json()["workflows"]] == [workflow_id]


class TestReusedUsername:
    async def test_new_account_with_a_deleted_users_name_inherits_nothing(self, setup_database):
        _, owner_token = await ensure_owner_exists()
        alice, alice_token = await create_user_direct("alice", "user")
        workflow_id = await _upload(_headers(alice_token))
        schedule = await db_helpers.make_schedule(
            (await _workflow(workflow_id)).id, created_by="alice"
        )
        assert schedule.created_by_id == alice.id

        async with new_client() as client:
            deleted = await client.delete(
                f"/api/v1/users/{alice.id}", headers=_headers(owner_token)
            )
            assert deleted.status_code == 204

        _, impostor_token = await create_user_direct("alice", "user")
        async with new_client() as client:
            got = await client.get(
                f"/api/v1/workflows/{workflow_id}", headers=_headers(impostor_token)
            )
            listed = await client.get("/api/v1/workflows", headers=_headers(impostor_token))
            schedules = await client.get("/api/v1/schedules", headers=_headers(impostor_token))

        assert got.status_code == 403
        assert listed.json()["workflows"] == []
        assert schedules.json()["schedules"] == []

        async with TestSessionLocal() as db:
            row = await db.get(Schedule, schedule.id)
        assert row is not None
        assert row.created_by_id is None
        assert row.enabled is False

    async def test_scheduled_run_of_a_deleted_owner_does_not_run_as_a_namesake(
        self, setup_database, temp_storage
    ):
        alice, _ = await create_user_direct("alice", "user")
        workflow = await db_helpers.make_workflow(
            WorkflowFileStore(settings.workflow_storage_path), uploaded_by="alice"
        )
        server = await db_helpers.make_server()
        schedule = await db_helpers.make_schedule(workflow.id, created_by="alice")
        execution = await db_helpers.make_execution(
            workflow.id,
            server.id,
            trigger_type="scheduled",
            triggered_by="scheduler",
            schedule_id=schedule.id,
        )
        async with TestSessionLocal() as db:
            assert await ExecutionService(db).resolve_run_as_user_id(execution.id) == alice.id
            await db.delete(await db.get(type(alice), alice.id))
            await db.commit()

        await create_user_direct("alice", "user")
        async with TestSessionLocal() as db:
            assert await ExecutionService(db).resolve_run_as_user_id(execution.id) is None


class TestScheduledRuns:
    async def test_owner_sees_runs_of_their_schedules(self, setup_database):
        owner, token = await create_user_direct("planner", "user")
        await ensure_owner_exists()
        workflow = await db_helpers.make_workflow(
            WorkflowFileStore(settings.workflow_storage_path), uploaded_by="planner"
        )
        server = await db_helpers.make_server()
        schedule = await db_helpers.make_schedule(workflow.id, created_by="planner")
        execution = await db_helpers.make_execution(
            workflow.id,
            server.id,
            trigger_type="scheduled",
            triggered_by="scheduler",
            schedule_id=schedule.id,
        )
        assert execution.triggered_by_id == owner.id

        async with new_client() as client:
            listed = await client.get("/api/v1/executions", headers=_headers(token))
        assert [e["id"] for e in listed.json()["executions"]] == [str(execution.id)]
        assert listed.json()["executions"][0]["triggered_by"] == "scheduler"

    async def test_scheduler_disables_a_schedule_without_an_owner(self, setup_database):
        workflow = await db_helpers.make_workflow(WorkflowFileStore(settings.workflow_storage_path))
        schedule = await db_helpers.make_schedule(workflow.id, created_by="nobody")
        assert schedule.created_by_id is None
        async with TestSessionLocal() as db:
            row = await db.get(Schedule, schedule.id)
            assert row is not None
            row.next_trigger_at = datetime.now(UTC) - timedelta(minutes=1)
            await db.commit()

        with patch("app.domain.schedules.scheduler.async_session_maker", TestSessionLocal):
            await Scheduler()._load_schedules()

        async with TestSessionLocal() as db:
            row = await db.get(Schedule, schedule.id)
            executions = (await db.execute(select(Execution))).scalars().all()
        assert row is not None and row.enabled is False
        assert executions == []


async def _workflow(workflow_id: str) -> Workflow:
    async with TestSessionLocal() as db:
        row = await db.get(Workflow, UUID(workflow_id))
        assert row is not None
        return row
