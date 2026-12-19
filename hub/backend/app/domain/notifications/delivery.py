"""Send one webhook and record what happened.

Each request carries the event as JSON and these headers:

- ``X-Loom-Event``: ``execution.failed`` or ``webhook.test``
- ``X-Loom-Delivery``: a random id, the same on a retry
- ``X-Loom-Timestamp``: Unix seconds when the payload was signed
- ``X-Loom-Signature``: ``sha256=<hex>`` HMAC-SHA256 of ``"<timestamp>.<body>"``
  with the signing secret, present only when a secret is set

Redirects are not followed (a redirect could lead to an internal address). A
connection error, a timeout, HTTP 429 or a 5xx answer is retried once. Each
attempt has an overall time limit, and the response body is never read.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx

from app.config import settings
from app.db.models import WebhookDelivery
from app.domain.notifications.url_guard import (
    UnsafeWebhookURLError,
    display_target,
    resolve_target,
)

logger = logging.getLogger(__name__)

USER_AGENT = "Loom-Hub-Webhook/1"
MAX_ATTEMPTS = 2
RETRY_DELAY_SECONDS = 1.0
MAX_ERROR_CHARS = 500

# Replaced in tests with an httpx.MockTransport.
transport: httpx.AsyncBaseTransport | None = None


@dataclass(frozen=True)
class DeliveryResult:
    status: str  # delivered | failed | blocked
    http_status: int | None
    error: str | None
    attempts: int
    duration_ms: int


def sign(secret: str, timestamp: str, body: bytes) -> str:
    """The X-Loom-Signature value for a body sent at ``timestamp``."""
    digest = hmac.new(
        secret.encode("utf-8"), timestamp.encode("ascii") + b"." + body, hashlib.sha256
    ).hexdigest()
    return f"sha256={digest}"


def encode_payload(event: str, data: dict[str, Any]) -> bytes:
    payload = {"event": event, "sent_at": datetime.now(UTC).isoformat(), **data}
    return json.dumps(payload, separators=(",", ":"), default=str).encode("utf-8")


def _short(text: str) -> str:
    return text if len(text) <= MAX_ERROR_CHARS else text[: MAX_ERROR_CHARS - 1] + "…"


def _retryable(status: int) -> bool:
    return status == 429 or status >= 500


async def _post_status(
    client: httpx.AsyncClient, url: str, body: bytes, headers: dict[str, str], host: str
) -> int:
    """POST and return the status code without reading the response body.

    Streaming keeps a target from making the Hub hold a large body in memory;
    leaving the block closes the connection.
    """
    async with client.stream(
        "POST", url, content=body, headers=headers, extensions={"sni_hostname": host}
    ) as response:
        return response.status_code


async def send(url: str, secret: str | None, event: str, body: bytes) -> DeliveryResult:
    """Deliver ``body`` to ``url``. Never raises; failures come back in the result."""
    started = time.monotonic()

    def elapsed() -> int:
        return int((time.monotonic() - started) * 1000)

    try:
        target = await resolve_target(url)
    except UnsafeWebhookURLError as exc:
        return DeliveryResult("blocked", None, _short(str(exc)), 0, elapsed())

    delivery_id = str(uuid.uuid4())
    timestamp = str(int(time.time()))
    headers = {
        "content-type": "application/json",
        "user-agent": USER_AGENT,
        "host": target.host_header,
        "x-loom-event": event,
        "x-loom-delivery": delivery_id,
        "x-loom-timestamp": timestamp,
    }
    if secret:
        headers["x-loom-signature"] = sign(secret, timestamp, body)

    last_status: int | None = None
    last_error: str | None = None
    attempts = 0
    async with httpx.AsyncClient(
        transport=transport,
        timeout=settings.webhook_timeout_seconds,
        follow_redirects=False,
        trust_env=False,
    ) as client:
        for attempt in range(1, MAX_ATTEMPTS + 1):
            attempts = attempt
            if attempt > 1:
                await asyncio.sleep(RETRY_DELAY_SECONDS)
            try:
                status = await asyncio.wait_for(
                    _post_status(client, target.url, body, headers, target.host),
                    timeout=settings.webhook_timeout_seconds,
                )
            except (httpx.TimeoutException, TimeoutError):
                last_status, last_error = None, "The target did not answer in time."
                continue
            except httpx.HTTPError as exc:
                last_status = None
                last_error = _short(f"Could not connect: {exc.__class__.__name__}: {exc}")
                continue
            last_status = status
            if 200 <= status < 300:
                return DeliveryResult("delivered", last_status, None, attempts, elapsed())
            if 300 <= status < 400:
                return DeliveryResult(
                    "failed",
                    last_status,
                    "The target answered with a redirect, which webhooks do not follow.",
                    attempts,
                    elapsed(),
                )
            last_error = f"The target answered HTTP {status}."
            if not _retryable(status):
                break
    return DeliveryResult("failed", last_status, last_error, attempts, elapsed())


def delivery_row(
    *,
    scope: str,
    url: str,
    event: str,
    result: DeliveryResult,
    schedule_id: uuid.UUID | None = None,
    execution_id: uuid.UUID | None = None,
) -> WebhookDelivery:
    return WebhookDelivery(
        scope=scope,
        schedule_id=schedule_id,
        execution_id=execution_id,
        event=event,
        target=display_target(url),
        status=result.status,
        http_status=result.http_status,
        error=result.error,
        attempts=result.attempts,
        duration_ms=result.duration_ms,
    )
