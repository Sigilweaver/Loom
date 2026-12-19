"""The built web app is served for its own addresses, so reloads work."""

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.web_app import mount_web_app

INDEX = "<!doctype html><title>Loom Hub</title>"
HTML = {"Accept": "text/html,application/xhtml+xml,*/*;q=0.8"}


@pytest.fixture
def site(tmp_path):
    (tmp_path / "index.html").write_text(INDEX)
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets" / "app.js").write_text("console.log('hub')")
    (tmp_path / "favicon.ico").write_bytes(b"icon")

    application = FastAPI()

    @application.get("/api/v1/ping")
    async def ping() -> dict[str, str]:
        return {"pong": "yes"}

    mount_web_app(application, str(tmp_path))
    return AsyncClient(transport=ASGITransport(app=application), base_url="http://hub.test")


@pytest.mark.parametrize(
    "path",
    ["/", "/workflows", "/admin/users", "/admin/grant-groups/", "/login?sso_error=state_expired"],
)
async def test_page_loads_get_the_web_app(site, path):
    async with site as client:
        response = await client.get(path, headers=HTML)

    assert response.status_code == 200
    assert response.text == INDEX
    assert response.headers["content-type"].startswith("text/html")


async def test_files_are_served_as_they_are(site):
    async with site as client:
        script = await client.get("/assets/app.js", headers=HTML)
        icon = await client.get("/favicon.ico")

    assert script.text == "console.log('hub')"
    assert icon.content == b"icon"


async def test_api_routes_still_answer(site):
    async with site as client:
        response = await client.get("/api/v1/ping", headers=HTML)

    assert response.json() == {"pong": "yes"}


@pytest.mark.parametrize(
    ("path", "headers"),
    [
        # Unknown API addresses keep their JSON 404, even from a browser.
        ("/api/v1/nothing-here", HTML),
        ("/api", HTML),
        # A missing script or image is not answered with a web page.
        ("/assets/missing.js", HTML),
        ("/assets/chunk", HTML),
        ("/logo.svg", HTML),
        # A client that does not ask for HTML is not handed one.
        ("/workflows", {"Accept": "application/json"}),
        ("/workflows", {}),
    ],
)
async def test_everything_else_is_a_real_404(site, path, headers):
    async with site as client:
        response = await client.get(path, headers=headers)

    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}


async def test_only_reads_get_the_web_app(site):
    async with site as client:
        response = await client.post("/workflows", headers=HTML)

    assert response.status_code == 405


async def test_head_request_for_a_page(site):
    async with site as client:
        response = await client.head("/executions", headers=HTML)

    assert response.status_code == 200
