"""Tests for the AI proxy route (streaming and non-streaming).

Validates the reverse proxy behaviour including:
- Streaming SSE passthrough (chunked / text/event-stream)
- Non-streaming (buffered) JSON responses
- Provider URL resolution and base_url normalization
- Error handling (connection refused, timeouts, generic exceptions)
- Hop-by-hop header stripping
"""

import socket
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture
def client():
    return TestClient(app)


# ---------------------------------------------------------------------------
# Helpers - build mock httpx responses
# ---------------------------------------------------------------------------


def _mock_response(
    *,
    status_code: int = 200,
    headers: dict[str, str] | None = None,
    content: bytes = b'{"ok":true}',
    chunks: list[bytes] | None = None,
) -> MagicMock:
    """Create a mock httpx.Response suitable for stream=True usage.

    If *chunks* is provided the response behaves as a streaming response;
    otherwise it returns *content* via ``aread()``.
    """
    resp = MagicMock()
    resp.status_code = status_code
    resp.headers = httpx.Headers(headers or {"content-type": "application/json"})

    # Non-streaming path
    resp.aread = AsyncMock(return_value=content)
    resp.aclose = AsyncMock()

    # Streaming path
    if chunks is not None:

        async def _aiter_bytes():
            for chunk in chunks:
                yield chunk

        resp.aiter_bytes = _aiter_bytes

    return resp


# ---------------------------------------------------------------------------
# Non-streaming proxy
# ---------------------------------------------------------------------------


class TestNonStreamingProxy:
    """Proxy should buffer the full response for non-streaming content types."""

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_forwards_json_response(self, mock_client_cls, client):
        body = b'{"id":"msg_123","content":"Hello"}'
        mock_resp = _mock_response(content=body)
        mock_instance = MagicMock()
        mock_instance.build_request = MagicMock(return_value=MagicMock())
        mock_instance.send = AsyncMock(return_value=mock_resp)
        mock_instance.aclose = AsyncMock()
        mock_client_cls.return_value = mock_instance

        resp = client.post(
            "/api/ai/proxy/openai/v1/chat/completions",
            json={"model": "gpt-4", "messages": []},
        )

        assert resp.status_code == 200
        assert resp.json() == {"id": "msg_123", "content": "Hello"}
        mock_resp.aread.assert_awaited_once()
        mock_resp.aclose.assert_awaited_once()
        mock_instance.aclose.assert_awaited_once()

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_strips_hop_by_hop_headers(self, mock_client_cls, client):
        mock_resp = _mock_response(
            headers={
                "content-type": "application/json",
                "connection": "keep-alive",
                "x-request-id": "abc123",
            },
        )
        mock_instance = MagicMock()
        mock_instance.build_request = MagicMock(return_value=MagicMock())
        mock_instance.send = AsyncMock(return_value=mock_resp)
        mock_instance.aclose = AsyncMock()
        mock_client_cls.return_value = mock_instance

        resp = client.post("/api/ai/proxy/openai/v1/chat/completions", json={})

        assert "connection" not in resp.headers
        assert resp.headers.get("x-request-id") == "abc123"


# ---------------------------------------------------------------------------
# Streaming proxy (SSE)
# ---------------------------------------------------------------------------


class TestStreamingProxy:
    """Proxy should forward SSE chunks as they arrive."""

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_streams_sse_chunks(self, mock_client_cls, client):
        chunks = [
            b'data: {"delta":"Hello"}\n\n',
            b'data: {"delta":" world"}\n\n',
            b"data: [DONE]\n\n",
        ]
        mock_resp = _mock_response(
            headers={
                "content-type": "text/event-stream",
            },
            chunks=chunks,
        )
        mock_instance = MagicMock()
        mock_instance.build_request = MagicMock(return_value=MagicMock())
        mock_instance.send = AsyncMock(return_value=mock_resp)
        mock_instance.aclose = AsyncMock()
        mock_client_cls.return_value = mock_instance

        resp = client.post(
            "/api/ai/proxy/anthropic/v1/messages",
            json={"model": "claude-sonnet-4-20250514", "messages": []},
        )

        assert resp.status_code == 200
        # All chunks should be present in the response body
        body = resp.content
        assert b"Hello" in body
        assert b"world" in body
        assert b"[DONE]" in body

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_streams_chunked_transfer(self, mock_client_cls, client):
        """Chunked transfer-encoding should also trigger streaming."""
        chunks = [b'{"chunk":1}', b'{"chunk":2}']
        mock_resp = _mock_response(
            headers={
                "content-type": "application/json",
                "transfer-encoding": "chunked",
            },
            chunks=chunks,
        )
        mock_instance = MagicMock()
        mock_instance.build_request = MagicMock(return_value=MagicMock())
        mock_instance.send = AsyncMock(return_value=mock_resp)
        mock_instance.aclose = AsyncMock()
        mock_client_cls.return_value = mock_instance

        resp = client.post(
            "/api/ai/proxy/openai/v1/chat/completions",
            json={},
        )

        body = resp.content
        assert b'{"chunk":1}' in body
        assert b'{"chunk":2}' in body


# ---------------------------------------------------------------------------
# Provider URL resolution
# ---------------------------------------------------------------------------


class TestProviderURLResolution:
    """Proxy should resolve the correct upstream URL for each provider."""

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_openai_url(self, mock_client_cls, client):
        mock_resp = _mock_response()
        mock_instance = MagicMock()
        req = MagicMock()
        req.url = None
        mock_instance.build_request = MagicMock(return_value=req)
        mock_instance.send = AsyncMock(return_value=mock_resp)
        mock_instance.aclose = AsyncMock()
        mock_client_cls.return_value = mock_instance

        client.post("/api/ai/proxy/openai/v1/chat/completions", json={})

        call_kwargs = mock_instance.build_request.call_args
        assert "api.openai.com" in str(call_kwargs)

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_unknown_provider_returns_400(self, mock_client_cls, client):
        resp = client.post("/api/ai/proxy/unknown_provider/v1/chat", json={})
        assert resp.status_code == 400
        assert "unknown_provider" in resp.json()["detail"].lower()

    @patch("app.api.routes.ai.socket.getaddrinfo")
    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_openai_compatible_strips_trailing_slash(
        self, mock_client_cls, mock_getaddrinfo, client
    ):
        """Server strips trailing slashes from base_url to avoid double-slash.

        The upstream host is pinned to its resolved (public) IP, so the built
        URL targets the IP while the original hostname is preserved in the Host
        header for name-based routing and TLS SNI.
        """
        import socket as _socket

        mock_getaddrinfo.return_value = [
            (_socket.AF_INET, _socket.SOCK_STREAM, 6, "", ("93.184.216.34", 11434))
        ]
        mock_resp = _mock_response()
        mock_instance = MagicMock()
        mock_instance.build_request = MagicMock(return_value=MagicMock())
        mock_instance.send = AsyncMock(return_value=mock_resp)
        mock_instance.aclose = AsyncMock()
        mock_client_cls.return_value = mock_instance

        client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions"
            "?base_url=http://my-llm-server.example.com:11434/",
            json={},
        )

        _, kwargs = mock_instance.build_request.call_args
        url = str(kwargs["url"])
        # Trailing slash stripped - should NOT produce //v1
        assert "11434//v1" not in url
        assert "93.184.216.34:11434/v1/chat/completions" in url
        # Original hostname preserved for the Host header.
        assert kwargs["headers"].get("host") == "my-llm-server.example.com"


class TestSSRFProtection:
    """AI proxy must block requests to internal/private networks."""

    def test_blocks_localhost(self, client):
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions?base_url=http://localhost:11434",
            json={},
        )
        assert resp.status_code == 400
        assert "internal" in resp.json()["detail"].lower()

    def test_blocks_127_0_0_1(self, client):
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions?base_url=http://127.0.0.1:11434",
            json={},
        )
        assert resp.status_code == 400
        assert "private" in resp.json()["detail"].lower()

    def test_blocks_private_ip(self, client):
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions"
            "?base_url=http://192.168.1.100:8080",
            json={},
        )
        assert resp.status_code == 400

    def test_blocks_link_local(self, client):
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions"
            "?base_url=http://169.254.169.254/latest/meta-data",
            json={},
        )
        assert resp.status_code == 400

    @pytest.mark.parametrize(
        "host",
        [
            "100.100.100.200",  # CGNAT range, Alibaba Cloud metadata
            "100.64.0.1",
            "[::ffff:127.0.0.1]",  # IPv4-mapped loopback
            "[::ffff:169.254.169.254]",
            "[64:ff9b::7f00:1]",  # NAT64-embedded 127.0.0.1
            "[2002:7f00:1::]",  # 6to4-embedded 127.0.0.1
            "[fd00::1]",
            "[::1]",
            "0.0.0.0",
        ],
    )
    def test_blocks_non_global_addresses(self, client, host):
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions"
            f"?base_url=http://{host}:8080",
            json={},
        )
        assert resp.status_code == 400, host

    def test_allows_public_ip_literal(self):
        from app.api.routes.ai import _validate_upstream_url

        assert _validate_upstream_url("https://8.8.8.8") == "8.8.8.8"

    def test_allows_known_providers(self, client):
        """Known providers (openai, anthropic, etc.) are not blocked."""
        # This will fail with 502 (can't connect) not 400 (blocked)
        resp = client.post(
            "/api/ai/proxy/openai/v1/chat/completions",
            json={},
        )
        # Should NOT be 400 - known providers bypass SSRF check
        assert resp.status_code != 400

    def test_blocks_dns_name_resolving_to_loopback(self, client):
        """A DNS name (not an IP literal) that resolves to an internal address
        must be rejected - the classic DNS-rebinding / SSRF-via-DNS bypass."""
        import socket as _socket

        def _fake_getaddrinfo(host, port, *args, **kwargs):
            # Attacker-controlled name resolves to loopback.
            return [(_socket.AF_INET, _socket.SOCK_STREAM, 6, "", ("127.0.0.1", port or 80))]

        with patch("app.api.routes.ai.socket.getaddrinfo", side_effect=_fake_getaddrinfo):
            resp = client.post(
                "/api/ai/proxy/openai-compatible/v1/chat/completions"
                "?base_url=http://evil.example.com",
                json={},
            )
        assert resp.status_code == 400
        assert "private" in resp.json()["detail"].lower()

    def test_blocks_dns_name_resolving_to_metadata_ip(self, client):
        """DNS name resolving to the cloud metadata endpoint is rejected."""
        import socket as _socket

        def _fake_getaddrinfo(host, port, *args, **kwargs):
            return [
                (_socket.AF_INET, _socket.SOCK_STREAM, 6, "", ("169.254.169.254", port or 80))
            ]

        with patch("app.api.routes.ai.socket.getaddrinfo", side_effect=_fake_getaddrinfo):
            resp = client.post(
                "/api/ai/proxy/openai-compatible/v1/chat/completions"
                "?base_url=http://metadata.attacker.test",
                json={},
            )
        assert resp.status_code == 400


class TestUpstreamPinning:
    """The IP validated must be the IP actually connected to (no re-resolution)."""

    def test_pin_host_swaps_hostname_for_ip_and_preserves_host(self):
        from app.api.routes.ai import _pin_host

        pinned, host = _pin_host("https://api.example.com:8443", "203.0.113.7")
        assert pinned == "https://203.0.113.7:8443"
        assert host == "api.example.com"

    def test_pin_host_ipv6_is_bracketed(self):
        from app.api.routes.ai import _pin_host

        pinned, host = _pin_host("http://api.example.com", "2001:db8::1")
        assert pinned == "http://[2001:db8::1]"
        assert host == "api.example.com"

    def test_validate_returns_safe_public_ip_for_dns_name(self):
        import socket as _socket

        from app.api.routes.ai import _validate_upstream_url

        def _fake_getaddrinfo(host, port, *args, **kwargs):
            return [(_socket.AF_INET, _socket.SOCK_STREAM, 6, "", ("93.184.216.34", port or 443))]

        with patch("app.api.routes.ai.socket.getaddrinfo", side_effect=_fake_getaddrinfo):
            ip = _validate_upstream_url("https://api.example.com")
        assert ip == "93.184.216.34"


# ---------------------------------------------------------------------------
# Error handling
# ---------------------------------------------------------------------------


class TestProxyErrorHandling:
    """Proxy should return appropriate HTTP errors on upstream failures."""

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_connection_refused_returns_502(self, mock_client_cls, client):
        mock_instance = MagicMock()
        mock_instance.build_request = MagicMock(return_value=MagicMock())
        mock_instance.send = AsyncMock(side_effect=httpx.ConnectError("Connection refused"))
        mock_instance.aclose = AsyncMock()
        mock_client_cls.return_value = mock_instance

        resp = client.post("/api/ai/proxy/openai/v1/chat/completions", json={})

        assert resp.status_code == 502
        assert "connect" in resp.json()["detail"].lower()
        mock_instance.aclose.assert_awaited_once()

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_read_timeout_returns_504(self, mock_client_cls, client):
        mock_instance = MagicMock()
        mock_instance.build_request = MagicMock(return_value=MagicMock())
        mock_instance.send = AsyncMock(side_effect=httpx.ReadTimeout("Read timed out"))
        mock_instance.aclose = AsyncMock()
        mock_client_cls.return_value = mock_instance

        resp = client.post("/api/ai/proxy/openai/v1/chat/completions", json={})

        assert resp.status_code == 504
        assert "timeout" in resp.json()["detail"].lower()
        mock_instance.aclose.assert_awaited_once()

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_generic_exception_returns_502(self, mock_client_cls, client):
        mock_instance = MagicMock()
        mock_instance.build_request = MagicMock(return_value=MagicMock())
        mock_instance.send = AsyncMock(side_effect=RuntimeError("Something broke"))
        mock_instance.aclose = AsyncMock()
        mock_client_cls.return_value = mock_instance

        resp = client.post("/api/ai/proxy/anthropic/v1/messages", json={})

        assert resp.status_code == 502
        assert "Something broke" in resp.json()["detail"]
        mock_instance.aclose.assert_awaited_once()


def _capture_client(mock_client_cls: MagicMock) -> MagicMock:
    mock_instance = MagicMock()
    mock_instance.build_request = MagicMock(return_value=MagicMock())
    mock_instance.send = AsyncMock(return_value=_mock_response())
    mock_instance.aclose = AsyncMock()
    mock_client_cls.return_value = mock_instance
    return mock_instance


class TestUpstreamHeader:
    """Studio sends the openai-compatible upstream in a header."""

    @patch("app.api.routes.ai.socket.getaddrinfo")
    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_header_sets_upstream_and_is_not_forwarded(
        self, mock_client_cls, mock_getaddrinfo, client
    ):
        import socket as _socket

        mock_getaddrinfo.return_value = [
            (_socket.AF_INET, _socket.SOCK_STREAM, 6, "", ("93.184.216.34", 8000))
        ]
        mock_instance = _capture_client(mock_client_cls)

        client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions",
            headers={"x-loom-upstream-base-url": "http://llm.example.com:8000"},
            json={},
        )

        _, kwargs = mock_instance.build_request.call_args
        assert str(kwargs["url"]) == "http://93.184.216.34:8000/v1/chat/completions"
        assert "x-loom-upstream-base-url" not in {k.lower() for k in kwargs["headers"]}
        assert kwargs["params"] is None

    def test_header_upstream_gets_the_ssrf_guard(self, client):
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions",
            headers={"x-loom-upstream-base-url": "http://127.0.0.1:11434"},
            json={},
        )
        assert resp.status_code == 400
        assert "AI_ALLOWED_PRIVATE_UPSTREAMS" in resp.json()["detail"]


class TestAllowedPrivateUpstreams:
    """Operators can opt specific private model servers in."""

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_allowlisted_loopback_origin_is_reached(self, mock_client_cls, client, monkeypatch):
        from app.config import settings

        monkeypatch.setattr(settings, "ai_allowed_private_upstreams", ["http://127.0.0.1:11434"])
        mock_instance = _capture_client(mock_client_cls)

        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions",
            headers={"x-loom-upstream-base-url": "http://127.0.0.1:11434"},
            json={},
        )

        assert resp.status_code == 200
        _, kwargs = mock_instance.build_request.call_args
        assert str(kwargs["url"]) == "http://127.0.0.1:11434/v1/chat/completions"

    @patch("app.api.routes.ai.socket.getaddrinfo")
    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_allowlisted_localhost_name_is_resolved_and_pinned(
        self, mock_client_cls, mock_getaddrinfo, client, monkeypatch
    ):
        import socket as _socket

        from app.config import settings

        monkeypatch.setattr(settings, "ai_allowed_private_upstreams", ["http://localhost:11434"])
        mock_getaddrinfo.return_value = [
            (_socket.AF_INET6, _socket.SOCK_STREAM, 6, "", ("::1", 11434, 0, 0)),
            (_socket.AF_INET, _socket.SOCK_STREAM, 6, "", ("127.0.0.1", 11434)),
        ]
        mock_instance = _capture_client(mock_client_cls)

        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions",
            headers={"x-loom-upstream-base-url": "http://localhost:11434"},
            json={},
        )

        assert resp.status_code == 200
        _, kwargs = mock_instance.build_request.call_args
        assert str(kwargs["url"]) == "http://127.0.0.1:11434/v1/chat/completions"
        assert kwargs["headers"].get("host") == "localhost"

    def test_other_ports_and_hosts_stay_blocked(self, client, monkeypatch):
        from app.config import settings

        monkeypatch.setattr(settings, "ai_allowed_private_upstreams", ["http://localhost:11434"])
        for upstream in ("http://localhost:6379", "http://127.0.0.1:11434", "http://169.254.169.254"):
            resp = client.post(
                "/api/ai/proxy/openai-compatible/v1/chat/completions",
                headers={"x-loom-upstream-base-url": upstream},
                json={},
            )
            assert resp.status_code == 400, upstream


class TestPrivateUpstreamRefusalDetail:
    """A refusal names the exact origin to allow, so Studio can show it."""

    def test_refusal_names_the_refused_origin(self, client):
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions",
            headers={"x-loom-upstream-base-url": "http://127.0.0.1:1234"},
            json={},
        )
        assert resp.status_code == 400
        assert "(http://127.0.0.1:1234) to AI_ALLOWED_PRIVATE_UPSTREAMS" in resp.json()["detail"]

    def test_localhost_refusal_fills_in_the_default_port(self, client):
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions",
            headers={"x-loom-upstream-base-url": "http://LOCALHOST"},
            json={},
        )
        assert resp.status_code == 400
        assert "(http://localhost:80) to AI_ALLOWED_PRIVATE_UPSTREAMS" in resp.json()["detail"]

    def test_ipv6_refusal_brackets_the_host(self, client):
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions",
            headers={"x-loom-upstream-base-url": "http://[::1]:11434"},
            json={},
        )
        assert resp.status_code == 400
        assert "(http://[::1]:11434) to AI_ALLOWED_PRIVATE_UPSTREAMS" in resp.json()["detail"]

    def test_model_listing_keeps_the_refusal_status_and_detail(self, client):
        resp = client.post(
            "/api/ai/models",
            json={"provider": "openai-compatible", "base_url": "http://127.0.0.1:11434"},
        )
        assert resp.status_code == 400
        detail = resp.json()["detail"]
        assert detail.startswith("Upstream URL must not target")
        assert "(http://127.0.0.1:11434) to AI_ALLOWED_PRIVATE_UPSTREAMS" in detail

    def test_model_listing_reaches_an_allowed_local_origin(self, client, monkeypatch):
        from app.config import settings

        monkeypatch.setattr(settings, "ai_allowed_private_upstreams", ["http://127.0.0.1:11434"])
        upstream = MagicMock()
        upstream.raise_for_status = MagicMock()
        upstream.json = MagicMock(return_value={"data": [{"id": "llama3.2"}]})
        with patch("app.api.routes.ai.httpx.AsyncClient") as mock_client_cls:
            instance = MagicMock()
            instance.__aenter__ = AsyncMock(return_value=instance)
            instance.__aexit__ = AsyncMock(return_value=False)
            instance.build_request = MagicMock(return_value=MagicMock(extensions={}))
            instance.send = AsyncMock(return_value=upstream)
            mock_client_cls.return_value = instance
            resp = client.post(
                "/api/ai/models",
                json={"provider": "openai-compatible", "base_url": "http://127.0.0.1:11434"},
            )
        assert resp.status_code == 200
        assert resp.json()["models"][0]["id"] == "llama3.2"
        args, _ = instance.build_request.call_args
        assert args == ("GET", "http://127.0.0.1:11434/v1/models")


class TestModelListingUpstream:
    """Model listing goes only where chat requests would go."""

    def _mock_client(self, mock_client_cls):
        upstream = MagicMock()
        upstream.raise_for_status = MagicMock()
        upstream.json = MagicMock(return_value={"data": []})
        instance = MagicMock()
        instance.__aenter__ = AsyncMock(return_value=instance)
        instance.__aexit__ = AsyncMock(return_value=False)
        instance.build_request = MagicMock(return_value=MagicMock(extensions={}))
        instance.send = AsyncMock(return_value=upstream)
        mock_client_cls.return_value = instance
        return instance

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_openai_ignores_a_caller_base_url(self, mock_client_cls, client):
        instance = self._mock_client(mock_client_cls)
        resp = client.post(
            "/api/ai/models",
            json={"provider": "openai", "api_key": "k", "base_url": "http://169.254.169.254"},
        )
        assert resp.status_code == 200
        args, _ = instance.build_request.call_args
        assert args == ("GET", "https://api.openai.com/v1/models")

    def test_compatible_without_base_url_uses_the_default_and_its_guard(self, client):
        resp = client.post("/api/ai/models", json={"provider": "openai-compatible"})
        assert resp.status_code == 400
        assert "(http://localhost:11434) to AI_ALLOWED_PRIVATE_UPSTREAMS" in resp.json()["detail"]


class TestAllowedUpstreamsNeverReachLinkLocal:
    """An allowed origin never opens link-local, unspecified or multicast addresses."""

    @pytest.mark.parametrize(
        "allowed",
        [
            "http://169.254.169.254",
            "http://169.254.169.254:80",
            "http://[::ffff:169.254.169.254]:80",
            "http://[fe80::1]:11434",
            "http://[::]:80",
            "http://0.0.0.0:11434",
            "http://224.0.0.1:11434",
            "http://[ff02::1]:11434",
        ],
    )
    def test_allowed_literal_is_still_refused(self, client, monkeypatch, allowed):
        from app.config import settings

        monkeypatch.setattr(settings, "ai_allowed_private_upstreams", [allowed])
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions",
            headers={"x-loom-upstream-base-url": allowed},
            json={},
        )
        assert resp.status_code == 400, allowed
        assert "link-local" in resp.json()["detail"]

    @pytest.mark.parametrize(
        "resolved",
        [
            [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("169.254.169.254", 80))],
            [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("0.0.0.0", 80))],
            [(socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("fe80::1", 80, 0, 2))],
            [(socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("::ffff:169.254.169.254", 80, 0, 0))],
            # One bad answer among good ones refuses the whole request.
            [
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 80)),
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("169.254.169.254", 80)),
            ],
        ],
    )
    def test_allowed_name_resolving_to_link_local_is_refused(self, client, monkeypatch, resolved):
        from app.config import settings

        # Numeric and hex host names that the resolver reads as addresses.
        for name in ("2851995305", "0xa9.0xfe.0xa9.0xfe", "evil.lan"):
            monkeypatch.setattr(settings, "ai_allowed_private_upstreams", [f"http://{name}:80"])
            with patch("app.api.routes.ai.socket.getaddrinfo", return_value=resolved):
                resp = client.post(
                    "/api/ai/proxy/openai-compatible/v1/chat/completions",
                    headers={"x-loom-upstream-base-url": f"http://{name}:80"},
                    json={},
                )
            assert resp.status_code == 400, (name, resolved)
            assert "link-local" in resp.json()["detail"]

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_allowed_private_address_is_still_reached(self, mock_client_cls, client, monkeypatch):
        from app.config import settings

        monkeypatch.setattr(settings, "ai_allowed_private_upstreams", ["http://192.168.1.20:1234"])
        mock_instance = _capture_client(mock_client_cls)
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions",
            headers={"x-loom-upstream-base-url": "http://192.168.1.20:1234"},
            json={},
        )
        assert resp.status_code == 200
        _, kwargs = mock_instance.build_request.call_args
        assert str(kwargs["url"]) == "http://192.168.1.20:1234/v1/chat/completions"


class TestMalformedOrigins:
    """A bad port in a request or in the allow-list is a 400 or is skipped, never a 500."""

    @pytest.mark.parametrize(
        "upstream", ["http://127.0.0.1:99999", "http://127.0.0.1:abc", "http://127.0.0.1:0"]
    )
    def test_bad_port_in_the_request_is_refused(self, client, upstream):
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions",
            headers={"x-loom-upstream-base-url": upstream},
            json={},
        )
        assert resp.status_code == 400, upstream
        assert resp.json()["detail"] == "Invalid upstream URL"

    @patch("app.api.routes.ai.httpx.AsyncClient")
    def test_bad_entry_in_the_allow_list_is_skipped(self, mock_client_cls, client, monkeypatch):
        from app.config import settings

        monkeypatch.setattr(
            settings,
            "ai_allowed_private_upstreams",
            ["http://localhost:99999", "not a url", "http://127.0.0.1:11434"],
        )
        mock_instance = _capture_client(mock_client_cls)
        resp = client.post(
            "/api/ai/proxy/openai-compatible/v1/chat/completions",
            headers={"x-loom-upstream-base-url": "http://127.0.0.1:11434"},
            json={},
        )
        assert resp.status_code == 200
        assert mock_instance.build_request.called

    def test_origin_helper(self):
        from app.api.routes.ai import _origin

        assert _origin("HTTP://LocalHost") == "http://localhost:80"
        assert _origin("https://[::1]/v1") == "https://[::1]:443"
        assert _origin("http://127.0.0.1:1234/") == "http://127.0.0.1:1234"
        assert _origin("http://localhost:99999") is None
        assert _origin("http://localhost:0") is None
        assert _origin("not a url") is None
