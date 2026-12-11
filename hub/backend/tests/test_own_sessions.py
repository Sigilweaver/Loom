"""A user's own list of sessions, and ending the other ones."""

import uuid

import pytest
from sqlalchemy import select

from app.db.models import AuditEvent
from app.domain.auth.cookies import CSRF_COOKIE, CSRF_HEADER
from tests.conftest import TestSessionLocal, create_user_direct, new_client
from tests.test_cookie_sessions import https_client, register_owner

pytestmark = pytest.mark.usefixtures("setup_database")

PASSWORD = "password123"  # every conftest user's password


async def _login(username: str, agent: str) -> str:
    async with new_client() as client:
        response = await client.post(
            "/api/v1/auth/login",
            json={"username": username, "password": PASSWORD},
            headers={"User-Agent": agent},
        )
    assert response.status_code == 200, response.text
    token: str = response.json()["access_token"]
    return token


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _list(token: str):
    async with new_client() as client:
        return await client.get("/api/v1/auth/sessions", headers=_auth(token))


async def _me(token: str) -> int:
    async with new_client() as client:
        return (await client.get("/api/v1/auth/me", headers=_auth(token))).status_code


async def _events(event_type: str) -> list[AuditEvent]:
    async with TestSessionLocal() as db:
        query = select(AuditEvent).where(AuditEvent.event_type == event_type)
        return list((await db.execute(query)).scalars().all())


class TestListSessions:
    async def test_lists_only_own_sessions_and_marks_the_current_one(self):
        await create_user_direct("alice", "user")
        await create_user_direct("bob", "user")
        laptop = await _login("alice", "laptop-browser")
        phone = await _login("alice", "phone-browser")
        await _login("bob", "bob-browser")

        response = await _list(laptop)
        assert response.status_code == 200
        sessions = response.json()
        agents = {s["user_agent"] for s in sessions}
        # create_user_direct's own session has no user agent.
        assert agents == {"laptop-browser", "phone-browser", None}
        current = [s for s in sessions if s["current"]]
        assert len(current) == 1
        assert current[0]["user_agent"] == "laptop-browser"
        assert all("token" not in key for s in sessions for key in s)

        from_phone = {s["user_agent"]: s["current"] for s in (await _list(phone)).json()}
        assert from_phone["phone-browser"] is True
        assert from_phone["laptop-browser"] is False

    async def test_needs_a_session(self):
        async with new_client() as client:
            assert (await client.get("/api/v1/auth/sessions")).status_code == 401


class TestRevokeOneSession:
    async def test_ends_another_of_my_sessions(self):
        await create_user_direct("alice", "user")
        laptop = await _login("alice", "laptop-browser")
        phone = await _login("alice", "phone-browser")
        phone_id = next(
            s["id"] for s in (await _list(laptop)).json() if s["user_agent"] == "phone-browser"
        )

        async with new_client() as client:
            response = await client.delete(
                f"/api/v1/auth/sessions/{phone_id}", headers=_auth(laptop)
            )
        assert response.status_code == 200
        assert await _me(phone) == 401
        assert await _me(laptop) == 200

        (event,) = await _events("auth.session_revoked")
        assert event.actor_identity == "alice"
        assert event.details == {"session_id": phone_id}

    async def test_cannot_end_someone_elses_session(self):
        await create_user_direct("alice", "user")
        await create_user_direct("bob", "user")
        alice = await _login("alice", "a")
        bob = await _login("bob", "b")
        bob_id = next(s["id"] for s in (await _list(bob)).json() if s["current"])

        async with new_client() as client:
            response = await client.delete(f"/api/v1/auth/sessions/{bob_id}", headers=_auth(alice))
        # The same answer as for a session that does not exist.
        assert response.status_code == 404
        assert await _me(bob) == 200
        assert await _events("auth.session_revoked") == []

    async def test_unknown_session_is_404(self):
        _, token = await create_user_direct("alice", "user")
        async with new_client() as client:
            response = await client.delete(
                f"/api/v1/auth/sessions/{uuid.uuid4()}", headers=_auth(token)
            )
        assert response.status_code == 404

    async def test_current_session_is_refused(self):
        await create_user_direct("alice", "user")
        token = await _login("alice", "laptop")
        current_id = next(s["id"] for s in (await _list(token)).json() if s["current"])
        async with new_client() as client:
            response = await client.delete(
                f"/api/v1/auth/sessions/{current_id}", headers=_auth(token)
            )
        assert response.status_code == 400
        assert await _me(token) == 200


class TestRevokeOtherSessions:
    async def test_ends_every_other_session_and_keeps_this_one(self):
        await create_user_direct("alice", "user")
        await create_user_direct("bob", "user")
        laptop = await _login("alice", "laptop")
        phone = await _login("alice", "phone")
        tablet = await _login("alice", "tablet")
        bob = await _login("bob", "b")

        async with new_client() as client:
            response = await client.delete("/api/v1/auth/sessions", headers=_auth(laptop))
        assert response.status_code == 200
        assert await _me(laptop) == 200
        assert await _me(phone) == 401
        assert await _me(tablet) == 401
        assert await _me(bob) == 200
        assert [s["current"] for s in (await _list(laptop)).json()] == [True]

        (event,) = await _events("auth.other_sessions_revoked")
        # Two logins plus create_user_direct's own session.
        assert event.details == {"count": 3}


class TestCookieSessions:
    async def test_cookie_session_needs_csrf_to_revoke(self):
        async with https_client() as client:
            assert (await register_owner(client)).status_code == 201
            assert (await client.get("/api/v1/auth/sessions")).status_code == 200

            refused = await client.delete("/api/v1/auth/sessions")
            assert refused.status_code == 403

            csrf = client.cookies.get(CSRF_COOKIE)
            assert csrf
            allowed = await client.delete("/api/v1/auth/sessions", headers={CSRF_HEADER: csrf})
            assert allowed.status_code == 200
