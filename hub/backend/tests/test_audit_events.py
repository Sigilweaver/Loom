"""Audit events for sign-in, admin changes and permission denials."""

import json

import pytest
from sqlalchemy import select

from app.db.models import AuditEvent, User
from app.domain.audit import AuditService
from app.domain.auth.cookies import CSRF_COOKIE, CSRF_HEADER
from tests.conftest import SETUP_TOKEN, TestSessionLocal, create_user_direct, new_client
from tests.test_cookie_sessions import https_client, register_owner

pytestmark = pytest.mark.usefixtures("setup_database")

PASSWORD = "password123"  # every conftest user's password


async def _events(event_type: str | None = None) -> list[AuditEvent]:
    async with TestSessionLocal() as db:
        query = select(AuditEvent).order_by(AuditEvent.timestamp, AuditEvent.id)
        if event_type is not None:
            query = query.where(AuditEvent.event_type == event_type)
        return list((await db.execute(query)).scalars().all())


def _row_text(event: AuditEvent) -> str:
    """Every stored text column of an event, for searching for secrets."""
    return json.dumps(
        [
            event.event_type,
            event.actor_identity,
            event.auth_method,
            event.client_ip,
            event.user_agent,
            event.details,
        ]
    )


async def _assert_chain_valid() -> None:
    async with TestSessionLocal() as db:
        result = await AuditService(db).verify_chain()
    assert result["valid"], result
    assert result["events_checked"] > 0


async def _login(username: str, password: str):
    async with new_client() as client:
        return await client.post(
            "/api/v1/auth/login",
            json={"username": username, "password": password},
            headers={"User-Agent": "audit-test"},
        )


class TestAuthEvents:
    async def test_login_success_and_logout(self):
        user, _ = await create_user_direct("alice", "user")

        response = await _login("alice", PASSWORD)
        assert response.status_code == 200
        token = response.json()["access_token"]

        async with new_client() as client:
            response = await client.post(
                "/api/v1/auth/logout", headers={"Authorization": f"Bearer {token}"}
            )
        assert response.json()["message"] == "Logged out successfully"

        login, logout = await _events("auth.login_succeeded"), await _events("auth.logout")
        assert len(login) == 1 and len(logout) == 1
        assert login[0].actor_type == "user"
        assert login[0].actor_id == user.id
        assert login[0].actor_identity == "alice"
        assert login[0].auth_method == "password"
        assert login[0].user_agent == "audit-test"
        assert login[0].client_ip
        assert logout[0].actor_id == user.id
        assert logout[0].auth_method == "bearer"
        assert token not in _row_text(logout[0])
        await _assert_chain_valid()

    async def test_failed_logins_are_recorded_without_secrets(self):
        await create_user_direct("bob", "user")

        wrong_password = await _login("bob", "not-the-password")
        unknown_user = await _login("nobody", "also-not-a-password")

        # Same answer as before, and the same for both causes.
        for response in (wrong_password, unknown_user):
            assert response.status_code == 401
            assert response.json() == {"detail": "Invalid username or password"}

        failed = await _events("auth.login_failed")
        assert [e.actor_identity for e in failed] == ["bob", "nobody"]
        for event in failed:
            assert event.actor_type == "anonymous"
            assert event.actor_id is None
            assert event.details == {"reason": "invalid_credentials"}
            text = _row_text(event)
            assert "not-the-password" not in text
            assert "also-not-a-password" not in text
        assert await _events("auth.login_succeeded") == []
        await _assert_chain_valid()

    async def test_failed_login_clips_long_usernames(self):
        response = await _login("x" * 1000, "whatever-password")
        assert response.status_code == 401
        (event,) = await _events("auth.login_failed")
        assert event.actor_identity == "x" * 255

    async def test_register_and_profile_update(self):
        async with new_client() as client:
            response = await client.post(
                "/api/v1/auth/register",
                json={
                    "setup_token": SETUP_TOKEN,
                    "username": "first",
                    "password": PASSWORD,
                },
            )
            assert response.status_code == 201
            headers = {"Authorization": f"Bearer {response.json()['access_token']}"}
            response = await client.patch(
                "/api/v1/auth/me",
                headers=headers,
                json={
                    "current_password": PASSWORD,
                    "username": "renamed",
                    "new_password": "brand-new-password",
                },
            )
            assert response.status_code == 200

        (registered,) = await _events("auth.registered")
        assert registered.actor_identity == "first"
        assert registered.details["role"] == "owner"
        assert registered.details["first_user"] is True

        (updated,) = await _events("auth.profile_updated")
        assert updated.details == {
            "fields": ["username", "password"],
            "old_username": "first",
            "new_username": "renamed",
        }
        assert "brand-new-password" not in _row_text(updated)
        assert PASSWORD not in _row_text(registered) + _row_text(updated)
        await _assert_chain_valid()


class TestAdminEvents:
    async def test_user_create_role_change_and_delete(self, admin_headers):
        async with new_client() as client:
            response = await client.post(
                "/api/v1/users",
                headers=admin_headers,
                json={"username": "carol", "password": "carols-password", "role": "user"},
            )
            assert response.status_code == 201
            carol_id = response.json()["id"]

            response = await client.patch(
                f"/api/v1/users/{carol_id}",
                headers=admin_headers,
                json={"role": "auditor", "password": "carols-new-password"},
            )
            assert response.status_code == 200

            response = await client.delete(f"/api/v1/users/{carol_id}", headers=admin_headers)
            assert response.status_code == 204

        created, updated, deleted = (
            (await _events("user.created"))[0],
            (await _events("user.updated"))[0],
            (await _events("user.deleted"))[0],
        )
        for event in (created, updated, deleted):
            assert event.actor_type == "user"
            assert event.actor_identity == "admin"
            assert event.details["user_id"] == carol_id
            text = _row_text(event)
            assert "carols-password" not in text
            assert "carols-new-password" not in text

        assert created.details["role"] == "user"
        assert updated.details["fields"] == ["password", "role"]
        assert updated.details["role_from"] == "user"
        assert updated.details["role_to"] == "auditor"
        assert deleted.details["username"] == "carol"
        await _assert_chain_valid()

    async def test_rejected_change_leaves_no_event(self, admin_headers):
        async with new_client() as client:
            response = await client.post(
                "/api/v1/users",
                headers=admin_headers,
                json={"username": "admin", "password": PASSWORD, "role": "user"},
            )
        assert response.status_code == 409
        assert await _events("user.created") == []

    async def test_connection_events_hold_no_credentials(self, admin_headers):
        payload = {
            "type": "database",
            "name": "Warehouse",
            "db_type": "postgresql",
            "host": "db.internal",
            "port": 5432,
            "database": "dw",
            "username": "dw-login-name",
            "password": "dw-secret-password",
        }
        async with new_client() as client:
            response = await client.post("/api/v1/connections", headers=admin_headers, json=payload)
            assert response.status_code == 201
            connection_id = response.json()["id"]

            response = await client.put(
                f"/api/v1/connections/{connection_id}",
                headers=admin_headers,
                json={
                    "type": "database",
                    "host": "db2.internal",
                    "password": "rotated-secret-password",
                },
            )
            assert response.status_code == 200

        (created,) = await _events("connection.created")
        (updated,) = await _events("connection.updated")
        assert created.details == {
            "connection_id": connection_id,
            "connection_name": "Warehouse",
            "type": "database",
        }
        assert updated.details["fields"] == ["credentials", "host"]
        for event in (created, updated):
            assert event.actor_identity == "admin"
            text = _row_text(event)
            for secret in ("dw-login-name", "dw-secret-password", "rotated-secret-password"):
                assert secret not in text
        await _assert_chain_valid()

    async def test_group_membership_events(self, owner_headers):
        user, _ = await create_user_direct("dave", "user")
        async with new_client() as client:
            response = await client.post(
                "/api/v1/groups", headers=owner_headers, json={"name": "Analysts"}
            )
            group_id = response.json()["id"]
            response = await client.post(
                f"/api/v1/users/{user.id}/groups/{group_id}", headers=owner_headers
            )
            assert response.status_code == 201
            response = await client.delete(
                f"/api/v1/users/{user.id}/groups/{group_id}", headers=owner_headers
            )
            assert response.status_code == 204

        types = [e.event_type for e in await _events()]
        assert types == ["group.created", "group.member_added", "group.member_removed"]
        (added,) = await _events("group.member_added")
        assert added.details == {
            "user_id": str(user.id),
            "username": "dave",
            "group_id": group_id,
            "group_name": "Analysts",
        }
        await _assert_chain_valid()


class TestDenials:
    async def test_regular_user_on_admin_route_is_recorded(self, user_headers):
        async with new_client() as client:
            response = await client.post(
                "/api/v1/groups", headers=user_headers, json={"name": "Nope"}
            )
        assert response.status_code == 403
        assert "Insufficient permissions" in response.json()["detail"]

        (denied,) = await _events("access.denied")
        assert denied.actor_type == "user"
        assert denied.actor_identity == "testuser"
        assert denied.actor_id is not None
        assert denied.details == {"method": "POST", "path": "/api/v1/groups"}
        assert await _events("group.created") == []
        await _assert_chain_valid()

    async def test_in_route_denial_is_recorded_once(self, admin_headers):
        async with TestSessionLocal() as db:
            owner_id = (
                await db.execute(select(User.id).where(User.username == "owner"))
            ).scalar_one()
        async with new_client() as client:
            response = await client.delete(f"/api/v1/users/{owner_id}", headers=admin_headers)
        assert response.status_code == 403

        events = await _events()
        assert [e.event_type for e in events] == ["access.denied"]
        assert events[0].actor_identity == "admin"
        assert events[0].details == {"method": "DELETE", "path": f"/api/v1/users/{owner_id}"}

    async def test_csrf_rejection_is_recorded(self):
        async with https_client() as client:
            await register_owner(client)
            response = await client.post(
                "/api/v1/groups", json={"name": "Forged"}, headers={CSRF_HEADER: "wrong"}
            )
            assert response.status_code == 403
            assert client.cookies.get(CSRF_COOKIE)

        (rejected,) = await _events("access.csrf_rejected")
        assert rejected.actor_type == "anonymous"
        assert rejected.details == {"method": "POST", "path": "/api/v1/groups"}
        assert await _events("access.denied") == []
