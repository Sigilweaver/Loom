"""Security headers on Hub responses."""

import pytest
from httpx import ASGITransport, AsyncClient
from starlette.applications import Starlette
from starlette.responses import JSONResponse, StreamingResponse
from starlette.routing import Route

from app.config import settings
from app.main import app
from app.middleware.security_headers import SecurityHeadersMiddleware

EXPECTED = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "content-security-policy": "frame-ancestors 'none'",
    "referrer-policy": "strict-origin-when-cross-origin",
}


def hub_client() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


def assert_security_headers(headers) -> None:
    for name, value in EXPECTED.items():
        assert headers.get(name) == value, name
    assert "strict-transport-security" not in headers


@pytest.mark.asyncio
async def test_api_response_has_headers_and_is_not_stored():
    async with hub_client() as client:
        response = await client.get("/api/v1/health")
    assert response.status_code == 200
    assert_security_headers(response.headers)
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.asyncio
async def test_error_and_unauthenticated_answers_have_headers():
    async with hub_client() as client:
        missing = await client.get("/api/v1/no-such-route")
        refused = await client.get("/api/v1/auth/me")
    assert missing.status_code == 404
    assert refused.status_code == 401
    for response in (missing, refused):
        assert_security_headers(response.headers)
        assert response.headers["cache-control"] == "no-store"


@pytest.mark.asyncio
async def test_cors_preflight_has_headers():
    origin = settings.cors_origins[0] if settings.cors_origins else "http://localhost"
    async with hub_client() as client:
        response = await client.options(
            "/api/v1/health",
            headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
        )
    assert_security_headers(response.headers)


@pytest.mark.asyncio
async def test_non_api_path_is_not_marked_no_store():
    async with hub_client() as client:
        response = await client.get("/docs")
    assert response.status_code == 200
    assert_security_headers(response.headers)
    assert response.headers.get("cache-control") != "no-store"


def _small_app() -> Starlette:
    async def own_headers(request):
        return JSONResponse(
            {"ok": True},
            headers={"Cache-Control": "no-cache", "X-Frame-Options": "SAMEORIGIN"},
        )

    async def stream(request):
        async def chunks():
            for part in (b"data: 1\n\n", b"data: 2\n\n"):
                yield part

        return StreamingResponse(chunks(), media_type="text/event-stream")

    inner = Starlette(
        routes=[Route("/api/own", own_headers), Route("/api/stream", stream)]
    )
    return SecurityHeadersMiddleware(inner)


@pytest.mark.asyncio
async def test_headers_a_route_sets_are_kept():
    async with AsyncClient(
        transport=ASGITransport(app=_small_app()), base_url="http://test"
    ) as client:
        response = await client.get("/api/own")
    assert response.headers["cache-control"] == "no-cache"
    assert response.headers["x-frame-options"] == "SAMEORIGIN"
    assert response.headers.get_list("x-frame-options") == ["SAMEORIGIN"]
    assert response.headers["x-content-type-options"] == "nosniff"


@pytest.mark.asyncio
async def test_streamed_response_passes_through():
    async with AsyncClient(
        transport=ASGITransport(app=_small_app()), base_url="http://test"
    ) as client:
        response = await client.get("/api/stream")
    assert response.text == "data: 1\n\ndata: 2\n\n"
    assert_security_headers(response.headers)
