"""Who may open one execution and its record.

Per roles.md, a User reads their own executions and an Auditor or higher
reads every execution. These routes used to require auditor+, so the user
who started a run could list it but not open it.
"""

from datetime import UTC, datetime

import pytest

from app.config import settings
from app.db.models import ExecutionRecord
from app.domain.workflows.store import WorkflowFileStore
from tests import db_helpers
from tests.conftest import TestSessionLocal, new_client

DETAIL_ROUTES = ["record", "code", "plans", "connections", "logs"]


@pytest.fixture
async def owned_execution(setup_database, temp_storage, user_headers):
    """A finished execution triggered by ``testuser``, with a full record."""
    store = WorkflowFileStore(settings.workflow_storage_path)
    workflow = await db_helpers.make_workflow(store, uploaded_by="testuser")
    server = await db_helpers.make_server()
    execution = await db_helpers.make_execution(
        workflow.id, server.id, status="completed", triggered_by="testuser"
    )
    async with TestSessionLocal() as db:
        db.add(
            ExecutionRecord(
                execution_id=execution.id,
                status="completed",
                success=True,
                started_at=datetime.now(UTC),
                connection_ids=[],
                details={
                    "generated_code": "df = pl.DataFrame()",
                    "plans": {"tool-1": "SELECT"},
                    "connections": [{"op": "read"}],
                    "logs": ["started", "finished"],
                },
            )
        )
        await db.commit()
    return execution


class TestExecutionOwnerAccess:
    @pytest.mark.asyncio
    async def test_owner_can_get_execution(self, owned_execution, user_headers):
        async with new_client() as client:
            response = await client.get(
                f"/api/v1/executions/{owned_execution.id}", headers=user_headers
            )

        assert response.status_code == 200
        assert response.json()["id"] == str(owned_execution.id)
        assert response.json()["status"] == "completed"

    @pytest.mark.asyncio
    @pytest.mark.parametrize("route", DETAIL_ROUTES)
    async def test_owner_can_read_record_routes(
        self, owned_execution, user_headers, route
    ):
        async with new_client() as client:
            response = await client.get(
                f"/api/v1/executions/{owned_execution.id}/{route}",
                headers=user_headers,
            )

        assert response.status_code == 200
        body = response.json()
        expected = {
            "record": ("status", "completed"),
            "code": ("generated_code", "df = pl.DataFrame()"),
            "plans": ("plans", {"tool-1": "SELECT"}),
            "connections": ("connections", [{"op": "read"}]),
            "logs": ("source", "record"),
        }[route]
        assert body[expected[0]] == expected[1]
        if route == "logs":
            # An older record's log lines come back in the step-log shape.
            assert [e["message"] for e in body["logs"]] == ["started", "finished"]

    @pytest.mark.asyncio
    @pytest.mark.parametrize("route", ["", *[f"/{r}" for r in DETAIL_ROUTES]])
    async def test_other_user_is_forbidden(
        self, owned_execution, second_user_headers, route
    ):
        async with new_client() as client:
            response = await client.get(
                f"/api/v1/executions/{owned_execution.id}{route}",
                headers=second_user_headers,
            )

        assert response.status_code == 403
        # Nothing from the record leaks into the refusal
        assert "pl.DataFrame" not in response.text
        assert "finished" not in response.text

    @pytest.mark.asyncio
    @pytest.mark.parametrize("route", ["", *[f"/{r}" for r in DETAIL_ROUTES]])
    async def test_auditor_can_read_any_execution(
        self, owned_execution, auditor_headers, route
    ):
        async with new_client() as client:
            response = await client.get(
                f"/api/v1/executions/{owned_execution.id}{route}",
                headers=auditor_headers,
            )

        assert response.status_code == 200

    @pytest.mark.asyncio
    @pytest.mark.parametrize("route", ["", *[f"/{r}" for r in DETAIL_ROUTES]])
    async def test_missing_execution_returns_404(self, setup_database, user_headers, route):
        async with new_client() as client:
            response = await client.get(
                f"/api/v1/executions/00000000-0000-0000-0000-000000000000{route}",
                headers=user_headers,
            )

        assert response.status_code == 404

    @pytest.mark.asyncio
    async def test_owner_without_record_gets_404(
        self, setup_database, temp_storage, user_headers
    ):
        """A run with no step log and no record is 404 for its owner, not 403."""
        store = WorkflowFileStore(settings.workflow_storage_path)
        workflow = await db_helpers.make_workflow(store, uploaded_by="testuser")
        server = await db_helpers.make_server()
        execution = await db_helpers.make_execution(
            workflow.id, server.id, triggered_by="testuser"
        )
        async with new_client() as client:
            response = await client.get(
                f"/api/v1/executions/{execution.id}/logs", headers=user_headers
            )

        assert response.status_code == 404
        assert response.json()["detail"] == "No log was recorded for this execution"

    @pytest.mark.asyncio
    async def test_unauthenticated_is_rejected(self, owned_execution):
        async with new_client() as client:
            response = await client.get(f"/api/v1/executions/{owned_execution.id}")

        assert response.status_code == 401
