"""Security headers on every Hub response.

The Caddy setup in ``docker/Caddyfile`` adds similar headers, but a Hub run
without it (plain Docker, another proxy, or no proxy) would send none. These
are added only where the response does not already carry the header, so a
route that sets its own value keeps it.

HSTS is left to the TLS proxy, because Hub itself may be reached over plain
HTTP on a private network, and a full Content-Security-Policy is not set
because the API docs pages load scripts from a CDN.
"""

from starlette.types import ASGIApp, Message, Receive, Scope, Send

# Header names are lower case, as ASGI sends them.
SECURITY_HEADERS: tuple[tuple[bytes, bytes], ...] = (
    # Browsers must not guess a different content type, so an uploaded or
    # returned file cannot be run as script or HTML.
    (b"x-content-type-options", b"nosniff"),
    # No page of Hub may be framed by another site (clickjacking).
    (b"x-frame-options", b"DENY"),
    (b"content-security-policy", b"frame-ancestors 'none'"),
    # Links out of Hub send only the origin, never a path with ids in it.
    (b"referrer-policy", b"strict-origin-when-cross-origin"),
)

# API answers carry user data, so neither browsers nor shared proxies keep them.
NO_STORE: tuple[bytes, bytes] = (b"cache-control", b"no-store")
API_PREFIX = "/api/"


class SecurityHeadersMiddleware:
    """Pure ASGI middleware, so streamed responses (SSE) pass through as is."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        is_api = scope.get("path", "").startswith(API_PREFIX)

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                present = {name.lower() for name, _ in headers}
                wanted = SECURITY_HEADERS + ((NO_STORE,) if is_api else ())
                for name, value in wanted:
                    if name not in present:
                        headers.append((name, value))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_headers)
