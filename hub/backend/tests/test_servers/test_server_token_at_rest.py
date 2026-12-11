"""A Server's auth token is kept hashed and encrypted, never as plain text.

Hub recognises a Server by the hash of its token and decrypts its own copy
only to call the Server. See app.domain.servers.auth_tokens.
"""

import hashlib
import json
from unittest.mock import MagicMock

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import text

from app.api.v1.routes import internal
from app.api.v1.routes import servers as servers_routes
from app.config import settings
from app.db.models import Server
from app.domain.servers import auth_tokens
from app.domain.servers import health_poller as health_poller_module
from app.domain.servers.client import HealthResponse
from tests.conftest import TestSessionLocal, new_client

TOKEN = "srv-token-0123456789abcdef-at-rest"


class RecordingClient:
    """Stands in for ServerClient and records the token Hub presents."""

    tokens: list[str | None] = []

    def __init__(self, endpoint_url: str, auth_token: str | None = None) -> None:
        RecordingClient.tokens.append(auth_token)

    async def health(self) -> HealthResponse:
        return HealthResponse(status="healthy", version="test")


@pytest.fixture
def recording_client(monkeypatch, token_issuer):
    RecordingClient.tokens = []
    monkeypatch.setattr(servers_routes, "ServerClient", RecordingClient)
    # /internal/authorize looks the capability token up after it has
    # recognised the Server.
    monkeypatch.setattr(internal, "get_token_store", lambda: token_issuer.token_store)
    return RecordingClient


async def register(owner_headers, token: str | None = TOKEN, name: str = "At Rest") -> dict:
    async with new_client() as client:
        response = await client.post(
            "/api/v1/servers",
            headers=owner_headers,
            json={"name": name, "endpoint_url": "http://srv.invalid:25811", "auth_token": token},
        )
    assert response.status_code == 201, response.text
    return response.json()


async def stored_servers() -> list[dict]:
    """Every column of every servers row, as the database holds it."""
    async with TestSessionLocal() as db:
        rows = await db.execute(text("SELECT row_to_json(s)::text FROM servers s"))
        return [json.loads(r) for r in rows.scalars()]


async def audit_details() -> str:
    async with TestSessionLocal() as db:
        rows = await db.execute(text("SELECT coalesce(details::text, '') FROM audit_events"))
        return " ".join(rows.scalars())


async def authorize_as(bearer: str) -> int:
    async with new_client() as client:
        response = await client.post(
            "/api/v1/internal/authorize",
            headers={"Authorization": f"Bearer {bearer}"},
            json={"server_token": "not-issued", "request_type": "execute"},
        )
    return response.status_code


class TestTokenAtRest:
    @pytest.mark.asyncio
    async def test_registration_stores_no_plaintext(
        self, setup_database, owner_headers, recording_client
    ):
        body = await register(owner_headers)

        assert TOKEN not in json.dumps(body)
        [row] = await stored_servers()
        assert TOKEN not in json.dumps(row)
        assert "auth_token" not in row
        assert row["auth_token_hash"] == hashlib.sha256(TOKEN.encode()).hexdigest()
        assert row["auth_token_encrypted"]
        assert TOKEN not in await audit_details()
        # The registration health check presented the token it was given.
        assert recording_client.tokens == [TOKEN]

    @pytest.mark.asyncio
    async def test_tokenless_registration_stores_nothing(
        self, setup_database, owner_headers, recording_client
    ):
        await register(owner_headers, token="")

        [row] = await stored_servers()
        assert row["auth_token_hash"] is None
        assert row["auth_token_encrypted"] is None

    @pytest.mark.asyncio
    async def test_the_registered_token_authenticates_and_a_wrong_one_does_not(
        self, setup_database, owner_headers, recording_client
    ):
        await register(owner_headers)

        # 200 means the Server was recognised; the unissued capability token
        # is then refused in the body.
        assert await authorize_as(TOKEN) == 200
        assert await authorize_as(TOKEN + "x") == 401
        assert await authorize_as("") == 401
        # Presenting the stored hash instead of the token must not work.
        assert await authorize_as(hashlib.sha256(TOKEN.encode()).hexdigest()) == 401

    @pytest.mark.asyncio
    async def test_reregistration_finds_the_server_by_its_token(
        self, setup_database, owner_headers, recording_client
    ):
        first = await register(owner_headers, name="Before")
        second = await register(owner_headers, name="After")

        assert first["id"] == second["id"]
        assert len(await stored_servers()) == 1

    @pytest.mark.asyncio
    async def test_reregistration_repairs_the_copy_after_a_key_change(
        self, setup_database, owner_headers, admin_headers, recording_client, monkeypatch
    ):
        server = await register(owner_headers)
        monkeypatch.setattr(
            settings, "connection_encryption_key", Fernet.generate_key().decode()
        )
        recording_client.tokens = []

        async with new_client() as client:
            await client.post(f"/api/v1/servers/{server['id']}/refresh", headers=admin_headers)
            # The Server is still recognised: the hash does not use the key.
            assert await authorize_as(TOKEN) == 200
            await register(owner_headers)
            await client.post(f"/api/v1/servers/{server['id']}/refresh", headers=admin_headers)

        # Unreadable before the re-registration, readable after it.
        assert recording_client.tokens == [None, TOKEN, TOKEN]

    @pytest.mark.asyncio
    async def test_hub_presents_the_decrypted_token(
        self, setup_database, owner_headers, admin_headers, recording_client
    ):
        server = await register(owner_headers)
        recording_client.tokens = []

        async with new_client() as client:
            response = await client.post(
                f"/api/v1/servers/{server['id']}/refresh", headers=admin_headers
            )

        assert response.status_code == 200
        assert recording_client.tokens == [TOKEN]

    @pytest.mark.asyncio
    async def test_changing_the_token_replaces_both_forms(
        self, setup_database, owner_headers, admin_headers, recording_client
    ):
        server = await register(owner_headers)
        new_token = "srv-token-replacement-fedcba9876543210"

        async with new_client() as client:
            response = await client.put(
                f"/api/v1/servers/{server['id']}",
                headers=admin_headers,
                json={"auth_token": new_token},
            )
        assert response.status_code == 200
        assert new_token not in response.text

        [row] = await stored_servers()
        assert TOKEN not in json.dumps(row)
        assert new_token not in json.dumps(row)
        assert new_token not in await audit_details()
        assert await authorize_as(TOKEN) == 401
        assert await authorize_as(new_token) == 200

        async with new_client() as client:
            response = await client.put(
                f"/api/v1/servers/{server['id']}",
                headers=admin_headers,
                json={"auth_token": ""},
            )
        assert response.status_code == 200
        [row] = await stored_servers()
        assert row["auth_token_hash"] is None
        assert row["auth_token_encrypted"] is None
        assert await authorize_as(new_token) == 401


class TestTokenHelpers:
    def test_round_trip(self):
        server = Server(name="s", endpoint_url="http://s", created_by="t")
        auth_tokens.set_server_auth_token(server, TOKEN)

        assert server.auth_token_encrypted != TOKEN
        assert auth_tokens.server_auth_token(server) == TOKEN
        assert auth_tokens.server_token_matches(server, TOKEN)
        assert not auth_tokens.server_token_matches(server, TOKEN[:-1])
        assert not auth_tokens.server_token_matches(server, "")

    def test_each_encryption_differs(self):
        a = Server(name="a", endpoint_url="http://a", created_by="t")
        b = Server(name="b", endpoint_url="http://b", created_by="t")
        auth_tokens.set_server_auth_token(a, TOKEN)
        auth_tokens.set_server_auth_token(b, TOKEN)

        assert a.auth_token_hash == b.auth_token_hash
        assert a.auth_token_encrypted != b.auth_token_encrypted

    def test_a_changed_key_yields_no_token(self, monkeypatch, caplog):
        server = Server(name="rekeyed", endpoint_url="http://s", created_by="t")
        auth_tokens.set_server_auth_token(server, TOKEN)
        monkeypatch.setattr(
            settings, "connection_encryption_key", Fernet.generate_key().decode()
        )

        assert auth_tokens.server_auth_token(server) is None
        assert "rekeyed" in caplog.text
        assert TOKEN not in caplog.text
        # Recognising the Server does not depend on the key.
        assert auth_tokens.server_token_matches(server, TOKEN)

    @pytest.mark.asyncio
    async def test_health_poller_presents_the_decrypted_token(self, monkeypatch):
        RecordingClient.tokens = []
        monkeypatch.setattr(health_poller_module, "ServerClient", RecordingClient)
        server = Server(name="polled", endpoint_url="http://s", created_by="t", status="unknown")
        auth_tokens.set_server_auth_token(server, TOKEN)

        await health_poller_module.HealthPoller()._poll_server(MagicMock(), server)

        assert RecordingClient.tokens == [TOKEN]
        assert server.status == "online"
