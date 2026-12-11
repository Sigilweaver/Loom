"""Admins can disable an account, and sign a user out everywhere.

A disabled account keeps its workflows and schedules but cannot sign in, its
sessions are refused, its runs do not start, and Servers refuse its tokens.
"""

from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from sqlalchemy import select

from app.api.v1.routes import internal
from app.config import settings
from app.db.models import AuditEvent, Execution, Schedule, User
from app.domain.executions.service import ExecutionService
from app.domain.schedules.scheduler import Scheduler
from app.domain.workflows.store import WorkflowFileStore
from tests import db_helpers
from tests.conftest import (
    TestSessionLocal,
    create_user_direct,
    ensure_owner_exists,
    new_client,
)
from tests.test_capability_authorization import authorize, issue

PASSWORD = "password123"


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _set_disabled(admin_token: str, user_id, disabled: bool):
    async with new_client() as client:
        return await client.patch(
            f"/api/v1/users/{user_id}",
            headers=_headers(admin_token),
            json={"disabled": disabled},
        )


async def _login(username: str):
    async with new_client() as client:
        return await client.post(
            "/api/v1/auth/login", json={"username": username, "password": PASSWORD}
        )


async def _events(event_type: str) -> list[AuditEvent]:
    async with TestSessionLocal() as db:
        rows = await db.execute(select(AuditEvent).where(AuditEvent.event_type == event_type))
        return list(rows.scalars().all())


@pytest.fixture
async def accounts(setup_database):
    _, owner_token = await ensure_owner_exists()
    admin, admin_token = await create_user_direct("admin", "admin")
    alice, alice_token = await create_user_direct("alice", "user")
    return {
        "owner_token": owner_token,
        "admin": admin,
        "admin_token": admin_token,
        "alice": alice,
        "alice_token": alice_token,
    }


class TestDisable:
    async def test_disabling_signs_out_and_blocks_sign_in(self, accounts):
        alice = accounts["alice"]
        assert (await _login("alice")).status_code == 200

        response = await _set_disabled(accounts["admin_token"], alice.id, True)
        assert response.status_code == 200, response.text
        assert response.json()["disabled_at"] is not None

        async with new_client() as client:
            me = await client.get("/api/v1/auth/me", headers=_headers(accounts["alice_token"]))
        assert me.status_code == 401

        refused = await _login("alice")
        assert refused.status_code == 401
        assert refused.json()["detail"] == "Invalid username or password"

        [failed] = await _events("auth.login_failed")
        assert failed.details == {"reason": "account_disabled"}
        [disabled] = await _events("user.disabled")
        assert disabled.actor_id == accounts["admin"].id
        assert disabled.details["user_id"] == str(alice.id)

    async def test_enabling_lets_the_user_sign_in_again(self, accounts):
        alice = accounts["alice"]
        await _set_disabled(accounts["admin_token"], alice.id, True)
        response = await _set_disabled(accounts["admin_token"], alice.id, False)
        assert response.status_code == 200
        assert response.json()["disabled_at"] is None
        assert (await _login("alice")).status_code == 200
        assert len(await _events("user.enabled")) == 1

    async def test_disable_follows_role_rules(self, accounts):
        admin = accounts["admin"]
        # An admin cannot disable another admin, or themselves.
        other_admin, _ = await create_user_direct("admin2", "admin")
        response = await _set_disabled(accounts["admin_token"], other_admin.id, True)
        assert response.status_code == 403
        assert (await _set_disabled(accounts["admin_token"], admin.id, True)).status_code == 400
        # The owner can disable an admin.
        assert (await _set_disabled(accounts["owner_token"], admin.id, True)).status_code == 200

    async def test_disabling_twice_records_one_event(self, accounts):
        alice = accounts["alice"]
        await _set_disabled(accounts["admin_token"], alice.id, True)
        await _set_disabled(accounts["admin_token"], alice.id, True)
        assert len(await _events("user.disabled")) == 1

    async def test_disabled_users_runs_do_not_start(self, accounts, temp_storage):
        alice = accounts["alice"]
        workflow = await db_helpers.make_workflow(
            WorkflowFileStore(settings.workflow_storage_path), uploaded_by="alice"
        )
        server = await db_helpers.make_server()
        execution = await db_helpers.make_execution(workflow.id, server.id, triggered_by="alice")
        await _set_disabled(accounts["admin_token"], alice.id, True)
        async with TestSessionLocal() as db:
            assert await ExecutionService(db).resolve_run_as_user_id(execution.id) is None

    async def test_disabled_owners_schedule_skips_and_stays_enabled(
        self, accounts, temp_storage
    ):
        alice = accounts["alice"]
        workflow = await db_helpers.make_workflow(
            WorkflowFileStore(settings.workflow_storage_path), uploaded_by="alice"
        )
        await db_helpers.make_server()
        schedule = await db_helpers.make_schedule(workflow.id, created_by="alice")
        due = datetime.now(UTC) - timedelta(minutes=1)
        async with TestSessionLocal() as db:
            row = await db.get(Schedule, schedule.id)
            assert row is not None
            row.next_trigger_at = due
            await db.commit()
        await _set_disabled(accounts["admin_token"], alice.id, True)

        with patch("app.domain.schedules.scheduler.async_session_maker", TestSessionLocal):
            await Scheduler()._execute_schedule(schedule.id)

        async with TestSessionLocal() as db:
            row = await db.get(Schedule, schedule.id)
            executions = (await db.execute(select(Execution))).scalars().all()
        assert row is not None
        assert row.enabled is True
        assert row.next_trigger_at is not None and row.next_trigger_at > due
        assert executions == []


class TestServerTokens:
    async def test_server_refuses_a_token_of_a_user_disabled_after_issue(
        self, setup_database, token_issuer, monkeypatch
    ):
        _, owner_token = await ensure_owner_exists()
        user, session = await create_user_direct("capability-user", "user")
        server = await db_helpers.make_server(auth_token="registered-server-secret")
        monkeypatch.setattr(internal, "get_token_store", lambda: token_issuer.token_store)

        async with new_client() as client:
            token = await issue(client, _headers(session), server)
            await _set_disabled(owner_token, user.id, True)
            response = await authorize(client, token)
        assert response.status_code == 200
        assert response.json()["authorized"] is False
        assert "disabled" in response.json()["error"]


class TestSignOutEverywhere:
    async def test_admin_ends_all_of_a_users_sessions(self, accounts):
        alice = accounts["alice"]
        second = (await _login("alice")).json()["access_token"]

        async with new_client() as client:
            response = await client.delete(
                f"/api/v1/users/{alice.id}/sessions", headers=_headers(accounts["admin_token"])
            )
            assert response.status_code == 204
            for token in (accounts["alice_token"], second):
                me = await client.get("/api/v1/auth/me", headers=_headers(token))
                assert me.status_code == 401
        [event] = await _events("user.sessions_revoked")
        assert event.details["user_id"] == str(alice.id)
        # The account itself stays usable.
        async with TestSessionLocal() as db:
            row = await db.get(User, alice.id)
        assert row is not None and row.disabled_at is None
        assert (await _login("alice")).status_code == 200

    async def test_admin_cannot_sign_out_the_owner(self, accounts):
        async with TestSessionLocal() as db:
            owner = (await db.execute(select(User).where(User.role == "owner"))).scalar_one()
        async with new_client() as client:
            response = await client.delete(
                f"/api/v1/users/{owner.id}/sessions", headers=_headers(accounts["admin_token"])
            )
        assert response.status_code == 403
