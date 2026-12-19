"""A Server re-registers every 30 seconds with the registration secret.

The heartbeat must neither be refused by RATE_LIMIT_SERVER_REGISTRATION nor
write an audit event each time.
"""

import pytest
from sqlalchemy import select

from app.config import settings
from app.db.models import AuditEvent, Server
from app.middleware.rate_limit import limiter
from tests.conftest import TestSessionLocal, new_client

pytestmark = pytest.mark.usefixtures("setup_database")

SECRET = "heartbeat-secret"
# Nothing listens on the discard port, so the health poll fails at once.
ENDPOINT = "http://127.0.0.1:9"


@pytest.fixture(autouse=True)
def _registration_secret():
    original = settings.server_registration_secret
    settings.server_registration_secret = SECRET
    yield
    settings.server_registration_secret = original


@pytest.fixture
def rate_limited():
    """Turn the Hub's limiter on for one test, with empty counters."""
    limiter.reset()
    limiter.enabled = True
    yield
    limiter.enabled = False
    limiter.reset()


def _payload(name: str = "server-1", endpoint: str = ENDPOINT) -> dict:
    return {"name": name, "endpoint_url": endpoint, "auth_token": "heartbeat-token"}


async def _register(client, payload: dict, secret: str = SECRET):
    return await client.post(
        "/api/v1/servers", json=payload, headers={"X-Registration-Secret": secret}
    )


async def _registered_events() -> list[AuditEvent]:
    async with TestSessionLocal() as db:
        query = (
            select(AuditEvent)
            .where(AuditEvent.event_type == "server.registered")
            .order_by(AuditEvent.timestamp, AuditEvent.id)
        )
        return list((await db.execute(query)).scalars().all())


@pytest.mark.asyncio
async def test_unchanged_heartbeat_is_audited_once():
    async with new_client() as client:
        for _ in range(3):
            assert (await _register(client, _payload())).status_code == 201

    events = await _registered_events()
    assert [e.details["created"] for e in events] == [True]


@pytest.mark.asyncio
async def test_new_name_or_address_is_audited():
    async with new_client() as client:
        await _register(client, _payload())
        await _register(client, _payload(name="server-renamed"))
        await _register(client, _payload(name="server-renamed"))
        await _register(client, _payload(name="server-renamed", endpoint="http://127.0.0.1:19"))

    events = await _registered_events()
    assert [(e.details["server_name"], e.details["endpoint_url"]) for e in events] == [
        ("server-1", ENDPOINT),
        ("server-renamed", ENDPOINT),
        ("server-renamed", "http://127.0.0.1:19"),
    ]
    async with TestSessionLocal() as db:
        assert len((await db.execute(select(Server))).scalars().all()) == 1


@pytest.mark.asyncio
async def test_admin_registration_is_always_audited(owner_headers):
    async with new_client() as client:
        for _ in range(2):
            response = await client.post(
                "/api/v1/servers", json=_payload(), headers=owner_headers
            )
            assert response.status_code == 201

    assert len(await _registered_events()) == 2


@pytest.mark.asyncio
async def test_heartbeat_is_not_rate_limited(rate_limited):
    allowed = int(settings.rate_limit_server_registration.split("/")[0])
    async with new_client() as client:
        for _ in range(allowed + 5):
            assert (await _register(client, _payload())).status_code == 201


@pytest.mark.asyncio
async def test_wrong_secret_is_still_rate_limited(rate_limited):
    allowed = int(settings.rate_limit_server_registration.split("/")[0])
    async with new_client() as client:
        statuses = [
            (await _register(client, _payload(), secret="wrong")).status_code
            for _ in range(allowed + 1)
        ]
    assert statuses[:allowed] == [401] * allowed
    assert statuses[-1] == 429
