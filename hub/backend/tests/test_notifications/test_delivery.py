"""Sending a webhook: signing, retries, redirects and blocked targets."""

import hashlib
import hmac
import json

import httpx
import pytest

from app.domain.notifications import delivery
from tests.test_notifications.helpers import PUBLIC_IP, FakeTarget, install


@pytest.fixture
def target(monkeypatch):
    return install(monkeypatch, FakeTarget())


async def test_signed_delivery(target):
    body = delivery.encode_payload("webhook.test", {"execution": None})
    result = await delivery.send(
        "https://hooks.example.com/loom", "s" * 20, "webhook.test", body
    )
    assert result.status == "delivered"
    assert result.http_status == 204
    assert result.attempts == 1

    request = target.requests[0]
    # The request goes to the checked address with the original Host header.
    assert request.url.host == PUBLIC_IP
    assert request.headers["host"] == "hooks.example.com"
    assert request.extensions["sni_hostname"] == "hooks.example.com"
    assert request.headers["x-loom-event"] == "webhook.test"
    assert request.headers["user-agent"] == delivery.USER_AGENT
    timestamp = request.headers["x-loom-timestamp"]
    expected = hmac.new(
        b"s" * 20, timestamp.encode() + b"." + request.content, hashlib.sha256
    ).hexdigest()
    assert request.headers["x-loom-signature"] == f"sha256={expected}"
    assert json.loads(request.content)["event"] == "webhook.test"


async def test_unsigned_without_secret(target):
    result = await delivery.send("https://hooks.example.com/", None, "webhook.test", b"{}")
    assert result.status == "delivered"
    assert "x-loom-signature" not in target.requests[0].headers


async def test_server_error_is_retried_once_with_the_same_delivery_id(target):
    target.responses = [503, 200]
    result = await delivery.send("https://hooks.example.com/", None, "webhook.test", b"{}")
    assert result.status == "delivered"
    assert result.attempts == 2
    ids = {r.headers["x-loom-delivery"] for r in target.requests}
    assert len(ids) == 1


async def test_client_error_is_not_retried(target):
    target.responses = [404]
    result = await delivery.send("https://hooks.example.com/", None, "webhook.test", b"{}")
    assert result.status == "failed"
    assert result.http_status == 404
    assert result.attempts == 1
    assert "HTTP 404" in (result.error or "")


async def test_connection_errors_fail_after_two_attempts(target):
    target.responses = [httpx.ConnectError("refused"), httpx.ConnectError("refused")]
    result = await delivery.send("https://hooks.example.com/", None, "webhook.test", b"{}")
    assert result.status == "failed"
    assert result.attempts == 2
    assert result.http_status is None
    assert "Could not connect" in (result.error or "")


async def test_timeout_is_reported(target):
    target.responses = [httpx.ReadTimeout("slow"), httpx.ReadTimeout("slow")]
    result = await delivery.send("https://hooks.example.com/", None, "webhook.test", b"{}")
    assert result.status == "failed"
    assert "did not answer in time" in (result.error or "")


async def test_redirects_are_not_followed(target):
    target.responses = [302]
    result = await delivery.send("https://hooks.example.com/", None, "webhook.test", b"{}")
    assert result.status == "failed"
    assert result.http_status == 302
    assert "redirect" in (result.error or "")
    assert len(target.requests) == 1


async def test_private_target_is_blocked_without_a_request(target):
    target.dns["internal.example.com"] = ["10.0.0.9"]
    result = await delivery.send("https://internal.example.com/", None, "webhook.test", b"{}")
    assert result.status == "blocked"
    assert result.attempts == 0
    assert target.requests == []


def test_sign_matches_hmac_sha256():
    assert delivery.sign("k" * 16, "1700000000", b'{"a":1}') == (
        "sha256="
        + hmac.new(b"k" * 16, b'1700000000.{"a":1}', hashlib.sha256).hexdigest()
    )
