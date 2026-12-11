"""Personal API tokens: creation, scopes, and what a token may not do."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, text, update

from app.db.models import ApiToken, AuditEvent, User
from tests.conftest import TestSessionLocal, create_user_direct, new_client

pytestmark = pytest.mark.usefixtures("setup_database")


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _create(session_token: str, scope: str = "write", days: int = 30, name: str = "ci"):
    async with new_client() as client:
        return await client.post(
            "/api/v1/auth/tokens",
            json={"name": name, "scope": scope, "expires_in_days": days},
            headers=_auth(session_token),
        )


async def _token(session_token: str, scope: str = "write") -> str:
    response = await _create(session_token, scope)
    assert response.status_code == 201, response.text
    token: str = response.json()["token"]
    return token


async def _get(path: str, token: str) -> int:
    async with new_client() as client:
        return (await client.get(f"/api/v1{path}", headers=_auth(token))).status_code


async def _create_group(token: str, name: str) -> int:
    async with new_client() as client:
        response = await client.post(
            "/api/v1/groups", json={"name": name}, headers=_auth(token)
        )
    return response.status_code


async def _events(event_type: str) -> list[AuditEvent]:
    async with TestSessionLocal() as db:
        query = select(AuditEvent).where(AuditEvent.event_type == event_type)
        return list((await db.execute(query)).scalars().all())


class TestCreateAndList:
    async def test_token_is_shown_once_and_only_a_hash_is_stored(self):
        _, session = await create_user_direct("alice", "user")
        response = await _create(session, "read", 30, "nightly export")
        assert response.status_code == 201
        body = response.json()
        token = body["token"]
        assert token.startswith("lhub_") and len(token) > 40
        assert body["prefix"] == token[:12]
        assert body["scope"] == "read"

        async with new_client() as client:
            listed = (await client.get("/api/v1/auth/tokens", headers=_auth(session))).json()
        assert [t["name"] for t in listed] == ["nightly export"]
        assert "token" not in listed[0]

        async with TestSessionLocal() as db:
            dump = (await db.execute(text("SELECT * FROM api_tokens"))).all()
        assert token not in str(dump)

        (event,) = await _events("auth.api_token_created")
        assert event.details is not None
        assert event.details["scope"] == "read"
        assert token not in str(event.details)

    @pytest.mark.parametrize(
        "payload",
        [
            {"name": "x", "scope": "write", "expires_in_days": 0},
            {"name": "x", "scope": "write", "expires_in_days": 366},
            {"name": "x", "scope": "admin", "expires_in_days": 30},
            {"name": "", "scope": "read", "expires_in_days": 30},
        ],
    )
    async def test_rejects_bad_requests(self, payload):
        _, session = await create_user_direct("alice", "user")
        async with new_client() as client:
            response = await client.post(
                "/api/v1/auth/tokens", json=payload, headers=_auth(session)
            )
        assert response.status_code == 422

    async def test_limit_per_user(self, monkeypatch):
        monkeypatch.setattr("app.api.v1.routes.api_tokens.MAX_TOKENS_PER_USER", 2)
        _, session = await create_user_direct("alice", "user")
        assert (await _create(session)).status_code == 201
        assert (await _create(session)).status_code == 201
        assert (await _create(session)).status_code == 400


class TestUsingAToken:
    async def test_acts_as_its_user_and_records_last_use(self):
        _, session = await create_user_direct("alice", "user")
        token = await _token(session, "read")
        async with new_client() as client:
            me = await client.get("/api/v1/auth/me", headers=_auth(token))
        assert me.status_code == 200
        assert me.json()["username"] == "alice"
        async with TestSessionLocal() as db:
            row = (await db.execute(select(ApiToken))).scalar_one()
        assert row.last_used_at is not None

    async def test_read_token_reads_but_cannot_change(self):
        _, session = await create_user_direct("admin", "admin")
        token = await _token(session, "read")
        assert await _get("/groups", token) == 200
        assert await _create_group(token, "analysts") == 403
        denied = await _events("access.denied")
        assert denied and denied[-1].actor_identity == "admin"
        assert denied[-1].auth_method == "api_token"

    async def test_write_token_can_change_and_is_audited_as_a_token(self):
        _, session = await create_user_direct("admin", "admin")
        token = await _token(session, "write")
        assert await _create_group(token, "analysts") == 201
        (event,) = await _events("group.created")
        assert event.auth_method == "api_token"
        assert event.actor_identity == "admin"

    async def test_token_follows_the_users_current_role(self):
        admin, session = await create_user_direct("admin", "admin")
        token = await _token(session, "write")
        async with TestSessionLocal() as db:
            await db.execute(update(User).where(User.id == admin.id).values(role="user"))
            await db.commit()
        assert await _create_group(token, "analysts") == 403

    async def test_expired_token_is_refused(self):
        _, session = await create_user_direct("alice", "user")
        token = await _token(session)
        async with TestSessionLocal() as db:
            await db.execute(
                update(ApiToken).values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
            )
            await db.commit()
        assert await _get("/auth/me", token) == 401

    async def test_unknown_token_is_refused(self):
        assert await _get("/auth/me", "lhub_" + "x" * 43) == 401

    async def test_token_in_the_session_cookie_is_not_accepted(self):
        _, session = await create_user_direct("alice", "user")
        token = await _token(session)
        async with new_client() as client:
            client.cookies.set("loom_hub_session", token)
            assert (await client.get("/api/v1/auth/me")).status_code == 401


class TestTokensCannotManageTheAccount:
    @pytest.mark.parametrize(
        ("method", "path", "body"),
        [
            ("GET", "/api/v1/auth/tokens", None),
            ("POST", "/api/v1/auth/tokens", {"name": "x", "scope": "write", "expires_in_days": 1}),
            (
                "PATCH",
                "/api/v1/auth/me",
                {"current_password": "password123", "new_password": "hijacked1"},
            ),
            ("GET", "/api/v1/auth/sessions", None),
            ("DELETE", "/api/v1/auth/sessions", None),
        ],
    )
    async def test_refused_even_with_write_scope(self, method, path, body):
        _, session = await create_user_direct("alice", "user")
        token = await _token(session, "write")
        async with new_client() as client:
            response = await client.request(method, path, json=body, headers=_auth(token))
        assert response.status_code == 403
        assert await _get("/auth/me", session) == 200


class TestRevoking:
    async def test_revoke_stops_the_token_at_once(self):
        _, session = await create_user_direct("alice", "user")
        created = (await _create(session)).json()
        async with new_client() as client:
            response = await client.delete(
                f"/api/v1/auth/tokens/{created['id']}", headers=_auth(session)
            )
        assert response.status_code == 200
        assert await _get("/auth/me", created["token"]) == 401
        (event,) = await _events("auth.api_token_revoked")
        assert event.details == {"token_id": created["id"]}

    async def test_cannot_revoke_someone_elses_token(self):
        _, alice = await create_user_direct("alice", "user")
        _, bob = await create_user_direct("bob", "user")
        created = (await _create(bob)).json()
        async with new_client() as client:
            response = await client.delete(
                f"/api/v1/auth/tokens/{created['id']}", headers=_auth(alice)
            )
        assert response.status_code == 404
        assert await _get("/auth/me", created["token"]) == 200

    async def test_disabling_the_user_revokes_their_tokens(self):
        _, owner = await create_user_direct("owner", "owner")
        alice, session = await create_user_direct("alice", "user")
        token = await _token(session)
        async with new_client() as client:
            response = await client.patch(
                f"/api/v1/users/{alice.id}", json={"disabled": True}, headers=_auth(owner)
            )
            assert response.status_code == 200
            assert await _get("/auth/me", token) == 401
            await client.patch(
                f"/api/v1/users/{alice.id}", json={"disabled": False}, headers=_auth(owner)
            )
        # Enabling the account again does not bring the token back.
        assert await _get("/auth/me", token) == 401

    async def test_admin_sign_out_everywhere_revokes_tokens(self):
        _, owner = await create_user_direct("owner", "owner")
        alice, session = await create_user_direct("alice", "user")
        token = await _token(session)
        async with new_client() as client:
            response = await client.delete(
                f"/api/v1/users/{alice.id}/sessions", headers=_auth(owner)
            )
        assert response.status_code == 204
        assert await _get("/auth/me", token) == 401

    async def test_password_change_keeps_tokens(self):
        _, session = await create_user_direct("alice", "user")
        token = await _token(session)
        async with new_client() as client:
            response = await client.patch(
                "/api/v1/auth/me",
                json={"current_password": "password123", "new_password": "another-pass"},
                headers=_auth(session),
            )
        assert response.status_code == 200
        assert await _get("/auth/me", token) == 200
