"""The Hub's own rate-limited routes, called with rate limiting switched on.

The rest of the suite runs with RATE_LIMIT_ENABLED=false (tests/conftest.py),
so these tests switch the Hub's limiter on for their own duration. slowapi
finds the starlette request and response by the parameter names ``request``
and ``response``, so a limited route that names them otherwise fails on every
call once limiting is on.
"""

from collections.abc import Callable

import pytest
from limits import parse

from app.api.v1.routes import auth, capabilities, internal, oidc
from app.middleware.rate_limit import limiter
from tests import db_helpers
from tests.conftest import SETUP_TOKEN, create_user_direct, new_client

SERVER_SECRET = "rate-limited-server-secret"


@pytest.fixture
def rate_limited(monkeypatch):
    """Switch the Hub's limiter on, with empty buckets, for one test."""
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()
    yield
    limiter.reset()


def lower_limit(monkeypatch, route: Callable, limit: str) -> None:
    """Give a limited route a smaller limit for one test, so the test need not
    send hundreds of requests to reach the configured one."""
    name = f"{route.__module__}.{route.__name__}"
    limits = limiter._route_limits[name]
    assert limits, f"{name} has no rate limit"
    for item in limits:
        monkeypatch.setattr(item, "limit", parse(limit))


def assert_limit_headers(response) -> None:
    assert "x-ratelimit-limit" in response.headers
    assert "x-ratelimit-remaining" in response.headers


@pytest.fixture
async def capability_context(setup_database, token_issuer, monkeypatch):
    user, session = await create_user_direct("limited-user", "user")
    server = await db_helpers.make_server(auth_token=SERVER_SECRET)
    monkeypatch.setattr(internal, "get_token_store", lambda: token_issuer.token_store)
    return server, {"Authorization": f"Bearer {session}"}


async def _issue(client, headers, server):
    return await client.post(
        "/api/v1/capabilities/token", headers=headers, json={"server_id": str(server.id)}
    )


async def _authorize(client, token):
    return await client.post(
        "/api/v1/internal/authorize",
        headers={"Authorization": f"Bearer {SERVER_SECRET}"},
        json={"server_token": token, "request_type": "execute", "connection_ids": []},
    )


class TestRegister:
    async def test_first_user_registers(self, setup_database, rate_limited):
        async with new_client() as client:
            response = await client.post(
                "/api/v1/auth/register",
                json={"setup_token": SETUP_TOKEN, "username": "first", "password": "password123"},
            )
        assert response.status_code == 201, response.text
        assert response.json()["user"]["role"] == "owner"
        assert_limit_headers(response)

    async def test_refused_past_the_limit(self, setup_database, rate_limited, monkeypatch):
        lower_limit(monkeypatch, auth.register, "2/minute")
        body = {"setup_token": SETUP_TOKEN, "username": "first", "password": "password123"}
        async with new_client() as client:
            statuses = [
                (await client.post("/api/v1/auth/register", json=body)).status_code
                for _ in range(3)
            ]
        # The first registers the owner, the second is refused for want of a
        # session, and the third is over the limit.
        assert statuses == [201, 401, 429]


class TestLogin:
    async def test_signs_in(self, setup_database, rate_limited):
        await create_user_direct("someone", "user")
        async with new_client() as client:
            response = await client.post(
                "/api/v1/auth/login",
                json={"username": "someone", "password": "password123"},
            )
        assert response.status_code == 200, response.text
        assert response.json()["access_token"]
        assert_limit_headers(response)

    async def test_cookie_mode_keeps_its_cookies(self, setup_database, rate_limited):
        await create_user_direct("someone", "user")
        async with new_client() as client:
            response = await client.post(
                "/api/v1/auth/login",
                json={"username": "someone", "password": "password123", "session_mode": "cookie"},
            )
        assert response.status_code == 200, response.text
        assert response.json()["token_type"] == "cookie"
        assert response.cookies
        assert_limit_headers(response)

    async def test_wrong_password_is_still_401(self, setup_database, rate_limited):
        await create_user_direct("someone", "user")
        async with new_client() as client:
            response = await client.post(
                "/api/v1/auth/login",
                json={"username": "someone", "password": "wrong-password"},
            )
        assert response.status_code == 401, response.text

    async def test_refused_past_the_limit(self, setup_database, rate_limited, monkeypatch):
        lower_limit(monkeypatch, auth.login, "2/minute")
        await create_user_direct("someone", "user")
        body = {"username": "someone", "password": "password123"}
        async with new_client() as client:
            statuses = [
                (await client.post("/api/v1/auth/login", json=body)).status_code
                for _ in range(3)
            ]
        assert statuses == [200, 200, 429]


class TestCapabilityToken:
    async def test_issues_a_token(self, capability_context, rate_limited):
        server, headers = capability_context
        async with new_client() as client:
            response = await _issue(client, headers, server)
        assert response.status_code == 200, response.text
        assert response.json()["token"]
        assert_limit_headers(response)

    async def test_refused_past_the_limit(self, capability_context, rate_limited, monkeypatch):
        lower_limit(monkeypatch, capabilities.request_token, "2/minute")
        server, headers = capability_context
        async with new_client() as client:
            statuses = [(await _issue(client, headers, server)).status_code for _ in range(3)]
        assert statuses == [200, 200, 429]


class TestInternalAuthorize:
    async def test_authorizes(self, capability_context, rate_limited):
        server, headers = capability_context
        async with new_client() as client:
            token = (await _issue(client, headers, server)).json()["token"]
            response = await _authorize(client, token)
        assert response.status_code == 200, response.text
        assert response.json()["authorized"] is True
        assert_limit_headers(response)

    async def test_refused_past_the_limit(self, capability_context, rate_limited, monkeypatch):
        lower_limit(monkeypatch, internal.authorize, "2/minute")
        server, headers = capability_context
        async with new_client() as client:
            statuses = [(await _authorize(client, "no-such-token")).status_code for _ in range(3)]
        # An unknown token is answered with authorized=false, not an error.
        assert statuses == [200, 200, 429]


class TestOidcLogin:
    async def test_redirects(self, setup_database, rate_limited):
        async with new_client() as client:
            response = await client.get("/api/v1/auth/oidc/login")
        assert response.status_code == 303
        assert_limit_headers(response)

    async def test_refused_past_the_limit(self, setup_database, rate_limited, monkeypatch):
        lower_limit(monkeypatch, oidc.oidc_login, "2/minute")
        async with new_client() as client:
            statuses = [
                (await client.get("/api/v1/auth/oidc/login")).status_code for _ in range(3)
            ]
        assert statuses == [303, 303, 429]
