"""Webhook settings: the Hub-wide webhook and each schedule's own webhook."""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from cryptography.fernet import InvalidToken
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import NotificationSettings, ScheduleWebhook, WebhookDelivery
from app.domain.connections.store import EncryptionKeyError, connection_fernet
from app.domain.notifications import delivery
from app.domain.notifications.url_guard import (
    UnsafeWebhookURLError,
    check_url_shape,
    display_target,
    resolve_target,
)

logger = logging.getLogger(__name__)

GLOBAL_ID = 1
MIN_SECRET_LENGTH = 16
MAX_SECRET_LENGTH = 512
MAX_DELIVERIES = 100
EVENT_FAILED = "execution.failed"
EVENT_TEST = "webhook.test"


class WebhookSettingsError(ValueError):
    """The webhook settings cannot be saved as given."""


class WebhookNotConfiguredError(LookupError):
    """There is no webhook URL to send to."""


@dataclass(frozen=True)
class WebhookUpdate:
    enabled: bool
    url: str | None
    secret: str | None = None
    clear_secret: bool = False


@dataclass(frozen=True)
class WebhookView:
    enabled: bool
    url: str | None
    has_secret: bool
    updated_by: str | None
    updated_at: datetime | None


def encrypt_secret(secret: str) -> str:
    try:
        return connection_fernet().encrypt(secret.encode("utf-8")).decode("ascii")
    except EncryptionKeyError as exc:
        raise WebhookSettingsError(
            "A signing secret cannot be saved until the Hub operator sets"
            " CONNECTION_ENCRYPTION_KEY."
        ) from exc


class SecretUnreadableError(RuntimeError):
    """A stored signing secret cannot be decrypted."""


def decrypt_secret(encrypted: str | None) -> str | None:
    """The signing secret, or None when none is set.

    Raises:
        SecretUnreadableError: if the secret was saved under another key, so a
            delivery is not sent unsigned by mistake.
    """
    if not encrypted:
        return None
    try:
        return connection_fernet().decrypt(encrypted.encode("ascii")).decode("utf-8")
    except (EncryptionKeyError, InvalidToken, UnicodeDecodeError) as exc:
        raise SecretUnreadableError(
            "The signing secret could not be read (was CONNECTION_ENCRYPTION_KEY changed?)."
            " Save a new secret."
        ) from exc


def _check_secret(secret: str) -> str:
    if len(secret) < MIN_SECRET_LENGTH:
        raise WebhookSettingsError(
            f"The signing secret must be at least {MIN_SECRET_LENGTH} characters."
        )
    if len(secret) > MAX_SECRET_LENGTH:
        raise WebhookSettingsError(
            f"The signing secret must be at most {MAX_SECRET_LENGTH} characters."
        )
    return secret


async def _check_url(url: str | None, enabled: bool) -> str | None:
    """Trim and check a URL. A webhook being turned on is also resolved."""
    url = (url or "").strip() or None
    if url is None:
        if enabled:
            raise WebhookSettingsError("Enter a webhook URL before turning the webhook on.")
        return None
    try:
        if enabled:
            await resolve_target(url)
        else:
            check_url_shape(url)
    except UnsafeWebhookURLError as exc:
        raise WebhookSettingsError(str(exc)) from exc
    return url


def _new_secret(update: WebhookUpdate, current: str | None) -> str | None:
    if update.secret:
        return encrypt_secret(_check_secret(update.secret))
    if update.clear_secret:
        return None
    return current


def view_global(row: NotificationSettings | None) -> WebhookView:
    if row is None:
        return WebhookView(False, None, False, None, None)
    return WebhookView(
        enabled=row.webhook_enabled,
        url=row.webhook_url,
        has_secret=bool(row.webhook_secret_encrypted),
        updated_by=row.updated_by,
        updated_at=row.updated_at,
    )


def view_schedule(row: ScheduleWebhook | None) -> WebhookView:
    if row is None:
        return WebhookView(False, None, False, None, None)
    return WebhookView(
        enabled=row.enabled,
        url=row.url,
        has_secret=bool(row.secret_encrypted),
        updated_by=row.updated_by,
        updated_at=row.updated_at,
    )


async def get_global(db: AsyncSession) -> NotificationSettings | None:
    return await db.get(NotificationSettings, GLOBAL_ID)


async def save_global(db: AsyncSession, update: WebhookUpdate, actor: str) -> NotificationSettings:
    url = await _check_url(update.url, update.enabled)
    row = await get_global(db)
    if row is None:
        row = NotificationSettings(id=GLOBAL_ID, webhook_enabled=False)
        db.add(row)
    row.webhook_secret_encrypted = _new_secret(update, row.webhook_secret_encrypted)
    row.webhook_enabled = update.enabled
    row.webhook_url = url
    row.updated_by = actor
    await db.flush()
    return row


async def get_schedule_webhook(db: AsyncSession, schedule_id: uuid.UUID) -> ScheduleWebhook | None:
    return await db.get(ScheduleWebhook, schedule_id)


async def save_schedule_webhook(
    db: AsyncSession, schedule_id: uuid.UUID, update: WebhookUpdate, actor: str
) -> ScheduleWebhook:
    url = await _check_url(update.url, update.enabled)
    if url is None:
        raise WebhookSettingsError("Enter a webhook URL.")
    row = await get_schedule_webhook(db, schedule_id)
    if row is None:
        row = ScheduleWebhook(schedule_id=schedule_id, enabled=False, url=url)
        db.add(row)
    row.secret_encrypted = _new_secret(update, row.secret_encrypted)
    row.enabled = update.enabled
    row.url = url
    row.updated_by = actor
    await db.flush()
    return row


async def delete_schedule_webhook(db: AsyncSession, schedule_id: uuid.UUID) -> bool:
    row = await get_schedule_webhook(db, schedule_id)
    if row is None:
        return False
    await db.delete(row)
    await db.flush()
    return True


def sample_payload() -> dict[str, Any]:
    return {
        "message": "A test from Loom Hub. Real deliveries send event execution.failed.",
        "execution": None,
    }


async def send_test(
    db: AsyncSession,
    *,
    scope: str,
    url: str | None,
    secret_encrypted: str | None,
    schedule_id: uuid.UUID | None = None,
) -> WebhookDelivery:
    """Send a test event to a saved webhook (on or off) and log the delivery."""
    if not url:
        raise WebhookNotConfiguredError("Save a webhook URL before sending a test.")
    try:
        secret = decrypt_secret(secret_encrypted)
    except SecretUnreadableError as exc:
        result = delivery.DeliveryResult("failed", None, str(exc), 0, 0)
    else:
        body = delivery.encode_payload(EVENT_TEST, sample_payload())
        result = await delivery.send(url, secret, EVENT_TEST, body)
    row = delivery.delivery_row(
        scope=scope, url=url, event=EVENT_TEST, result=result, schedule_id=schedule_id
    )
    db.add(row)
    await db.flush()
    return row


async def list_deliveries(
    db: AsyncSession,
    *,
    schedule_id: uuid.UUID | None = None,
    limit: int = 20,
) -> list[WebhookDelivery]:
    """Newest deliveries first: all of them, or one schedule's."""
    query = select(WebhookDelivery)
    if schedule_id is not None:
        query = query.where(WebhookDelivery.schedule_id == schedule_id)
    query = query.order_by(WebhookDelivery.id.desc()).limit(max(1, min(limit, MAX_DELIVERIES)))
    return list((await db.execute(query)).scalars())


def target_for_display(url: str | None) -> str | None:
    return display_target(url) if url else None
