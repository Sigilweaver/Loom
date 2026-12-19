"""Serving the built web app.

The web app routes in the browser (``/workflows``, ``/admin/users``, ...), so
those addresses are not files on disk. A reload, a bookmark or a redirect to
one of them (single sign-on sends the browser to ``/login?sso_error=...``)
must get ``index.html``, and the app then shows the right page.

Everything else keeps a real 404: unknown ``/api`` addresses answer in JSON,
and a missing script, stylesheet or image is not answered with a web page.

``index.html`` is sent with ``Cache-Control: no-cache``, so a browser checks
for a newer one on every load. After an upgrade it then gets the page that
names the new build's scripts, not a cached page naming files that are gone.
"""

import os

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import Response
from starlette.types import Scope

# Top-level folders that never hold web app routes.
_NOT_APP_ROUTES = frozenset({"api", "assets"})


def is_app_route(path: str, scope: Scope) -> bool:
    """Whether a request for ``path`` (relative to the mount) is a page load."""
    if scope["method"] not in ("GET", "HEAD"):
        return False
    parts = [part for part in path.replace("\\", "/").split("/") if part not in ("", ".")]
    if parts and parts[0] in _NOT_APP_ROUTES:
        return False
    # The web app's own addresses have no file extension; a missing file does.
    if parts and "." in parts[-1]:
        return False
    return "text/html" in Headers(scope=scope).get("accept", "")


class WebAppFiles(StaticFiles):
    """Static files, with ``index.html`` for the web app's own addresses."""

    def file_response(
        self,
        full_path: str | os.PathLike[str],
        stat_result: os.stat_result,
        scope: Scope,
        status_code: int = 200,
    ) -> Response:
        response = super().file_response(full_path, stat_result, scope, status_code)
        if os.path.basename(full_path) == "index.html":
            # Also on a 304, which keeps the browser revalidating.
            response.headers["Cache-Control"] = "no-cache"
        return response

    async def get_response(self, path: str, scope: Scope) -> Response:
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            if exc.status_code != 404 or not is_app_route(path, scope):
                raise
        return await super().get_response("index.html", scope)


def mount_web_app(application: FastAPI, directory: str) -> None:
    """Serve the web app in ``directory`` at ``/``, after every API route."""
    application.mount("/", WebAppFiles(directory=directory, html=True), name="static")
