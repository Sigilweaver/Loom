"""Failure notification webhooks.

The Hub-wide webhook is managed by admins and owners. A schedule's own webhook
is managed by the user who created the schedule; admins and owners may turn it
off by deleting it, and auditors may look at it. Every webhook is off until
someone turns it on. Signing secrets are never returned.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import CurrentUser, RequireAdmin
from app.db.database import get_db
from app.db.models import Schedule, WebhookDelivery
from app.domain.audit.requests import log_request_event
from app.domain.auth.roles import Role, get_role_level
from app.domain.auth.sessions import SessionInfo
from app.domain.notifications import service as webhooks
from app.domain.notifications.service import (
    MAX_DELIVERIES,
    MAX_SECRET_LENGTH,
    WebhookNotConfiguredError,
    WebhookSettingsError,
    WebhookUpdate,
    WebhookView,
)

router = APIRouter(prefix="/notifications", tags=["notifications"])
schedule_router = APIRouter(prefix="/schedules", tags=["schedules"])


class _Response(BaseModel):
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)


class WebhookSettingsResponse(_Response):
    enabled: bool = False
    url: str | None = Field(
        default=None,
        description="The full URL for those who manage the webhook; otherwise without query.",
    )
    has_secret: bool = False
    can_manage: bool = False
    updated_by: str | None = None
    updated_at: str | None = None


class WebhookSettingsUpdate(BaseModel):
    enabled: bool = False
    url: str | None = Field(default=None, max_length=4096)
    secret: str | None = Field(
        default=None,
        max_length=MAX_SECRET_LENGTH,
        description="A new signing secret. Leave out to keep the current one.",
    )
    clear_secret: bool = False


class WebhookDeliveryResponse(_Response):
    id: int
    scope: Literal["global", "schedule"]
    schedule_id: str | None = None
    execution_id: str | None = None
    event: str
    target: str
    status: Literal["delivered", "failed", "blocked"]
    http_status: int | None = None
    error: str | None = None
    attempts: int = 0
    duration_ms: int | None = None
    created_at: str


class WebhookDeliveriesResponse(_Response):
    deliveries: list[WebhookDeliveryResponse] = Field(default_factory=list)


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.isoformat()


def _settings_response(view: WebhookView, can_manage: bool) -> WebhookSettingsResponse:
    url = view.url if can_manage else webhooks.target_for_display(view.url)
    return WebhookSettingsResponse(
        enabled=view.enabled,
        url=url,
        has_secret=view.has_secret,
        can_manage=can_manage,
        updated_by=view.updated_by,
        updated_at=_iso(view.updated_at),
    )


def _delivery_response(row: WebhookDelivery) -> WebhookDeliveryResponse:
    return WebhookDeliveryResponse(
        id=row.id,
        scope=row.scope,
        schedule_id=str(row.schedule_id) if row.schedule_id else None,
        execution_id=str(row.execution_id) if row.execution_id else None,
        event=row.event,
        target=row.target,
        status=row.status,
        http_status=row.http_status,
        error=row.error,
        attempts=row.attempts,
        duration_ms=row.duration_ms,
        created_at=_iso(row.created_at) or "",
    )


def _update(body: WebhookSettingsUpdate) -> WebhookUpdate:
    return WebhookUpdate(
        enabled=body.enabled,
        url=body.url,
        secret=body.secret or None,
        clear_secret=body.clear_secret,
    )


def _audit_details(view: WebhookView, body: WebhookSettingsUpdate) -> dict[str, object]:
    # The target as scheme, host and port only (see display_target); never the secret.
    return {
        "enabled": view.enabled,
        "target": webhooks.target_for_display(view.url),
        "secret_changed": bool(body.secret) or body.clear_secret,
        "has_secret": view.has_secret,
    }


# ----------------------------------------------------------------- Hub-wide


@router.get("/webhook", response_model=WebhookSettingsResponse)
async def get_global_webhook(
    user: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
) -> WebhookSettingsResponse:
    """The Hub-wide webhook sent for every failed run."""
    return _settings_response(webhooks.view_global(await webhooks.get_global(db)), True)


@router.put("/webhook", response_model=WebhookSettingsResponse)
async def update_global_webhook(
    body: WebhookSettingsUpdate,
    request: Request,
    user: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
) -> WebhookSettingsResponse:
    try:
        row = await webhooks.save_global(db, _update(body), user.username)
    except WebhookSettingsError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    view = webhooks.view_global(row)
    await log_request_event(
        db, request, user, "notifications.webhook_updated", details=_audit_details(view, body)
    )
    await db.commit()
    await db.refresh(row)
    return _settings_response(webhooks.view_global(row), True)


@router.post("/webhook/test", response_model=WebhookDeliveryResponse)
async def test_global_webhook(
    request: Request,
    user: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
) -> WebhookDeliveryResponse:
    """Send a test event to the saved Hub-wide webhook, even while it is off."""
    row = await webhooks.get_global(db)
    try:
        result = await webhooks.send_test(
            db,
            scope="global",
            url=row.webhook_url if row else None,
            secret_encrypted=row.webhook_secret_encrypted if row else None,
        )
    except WebhookNotConfiguredError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    await log_request_event(
        db,
        request,
        user,
        "notifications.webhook_tested",
        details={"target": result.target, "status": result.status},
    )
    await db.commit()
    return _delivery_response(result)


@router.get("/webhook/deliveries", response_model=WebhookDeliveriesResponse)
async def list_webhook_deliveries(
    limit: int = Query(20, ge=1, le=MAX_DELIVERIES),
    user: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
) -> WebhookDeliveriesResponse:
    """Recent deliveries of every webhook, Hub-wide and per schedule, newest first."""
    rows = await webhooks.list_deliveries(db, limit=limit)
    return WebhookDeliveriesResponse(deliveries=[_delivery_response(r) for r in rows])


# ----------------------------------------------------------------- Per schedule


def _is_admin(user: SessionInfo) -> bool:
    return get_role_level(user.role) <= get_role_level(Role.ADMIN)


def _is_auditor(user: SessionInfo) -> bool:
    return get_role_level(user.role) <= get_role_level(Role.AUDITOR)


async def _schedule(db: AsyncSession, schedule_id: UUID) -> Schedule:
    schedule = await db.get(Schedule, schedule_id)
    if schedule is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=f"Schedule {schedule_id} not found"
        )
    return schedule


def _is_owner(schedule: Schedule, user: SessionInfo) -> bool:
    return schedule.created_by_id is not None and schedule.created_by_id == user.user_id


def _require_read(schedule: Schedule, user: SessionInfo) -> None:
    if not (_is_owner(schedule, user) or _is_auditor(user)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Cannot view schedules created by other users",
        )


def _require_owner(schedule: Schedule, user: SessionInfo) -> None:
    if not _is_owner(schedule, user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the user who created this schedule can change its webhook",
        )


@schedule_router.get("/{schedule_id}/webhook", response_model=WebhookSettingsResponse)
async def get_schedule_webhook(
    schedule_id: UUID,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> WebhookSettingsResponse:
    """This schedule's own webhook for its failed runs."""
    schedule = await _schedule(db, schedule_id)
    _require_read(schedule, user)
    row = await webhooks.get_schedule_webhook(db, schedule_id)
    return _settings_response(webhooks.view_schedule(row), _is_owner(schedule, user))


@schedule_router.put("/{schedule_id}/webhook", response_model=WebhookSettingsResponse)
async def update_schedule_webhook(
    schedule_id: UUID,
    body: WebhookSettingsUpdate,
    request: Request,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> WebhookSettingsResponse:
    schedule = await _schedule(db, schedule_id)
    _require_owner(schedule, user)
    try:
        row = await webhooks.save_schedule_webhook(db, schedule_id, _update(body), user.username)
    except WebhookSettingsError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    view = webhooks.view_schedule(row)
    await log_request_event(
        db,
        request,
        user,
        "schedule.webhook_updated",
        details={"schedule_id": str(schedule_id), **_audit_details(view, body)},
        workflow_id=schedule.workflow_id,
    )
    await db.commit()
    await db.refresh(row)
    return _settings_response(webhooks.view_schedule(row), True)


@schedule_router.delete("/{schedule_id}/webhook", status_code=status.HTTP_204_NO_CONTENT)
async def delete_schedule_webhook(
    schedule_id: UUID,
    request: Request,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> None:
    """Remove the schedule's webhook (its owner, or an admin or owner of the Hub)."""
    schedule = await _schedule(db, schedule_id)
    if not (_is_owner(schedule, user) or _is_admin(user)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the schedule's creator or an admin can remove its webhook",
        )
    if not await webhooks.delete_schedule_webhook(db, schedule_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="This schedule has no webhook"
        )
    await log_request_event(
        db,
        request,
        user,
        "schedule.webhook_removed",
        details={"schedule_id": str(schedule_id)},
        workflow_id=schedule.workflow_id,
    )
    await db.commit()


@schedule_router.post("/{schedule_id}/webhook/test", response_model=WebhookDeliveryResponse)
async def test_schedule_webhook(
    schedule_id: UUID,
    request: Request,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> WebhookDeliveryResponse:
    """Send a test event to the schedule's saved webhook, even while it is off."""
    schedule = await _schedule(db, schedule_id)
    _require_owner(schedule, user)
    row = await webhooks.get_schedule_webhook(db, schedule_id)
    try:
        result = await webhooks.send_test(
            db,
            scope="schedule",
            url=row.url if row else None,
            secret_encrypted=row.secret_encrypted if row else None,
            schedule_id=schedule_id,
        )
    except WebhookNotConfiguredError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    await log_request_event(
        db,
        request,
        user,
        "schedule.webhook_tested",
        details={
            "schedule_id": str(schedule_id),
            "target": result.target,
            "status": result.status,
        },
        workflow_id=schedule.workflow_id,
    )
    await db.commit()
    return _delivery_response(result)


@schedule_router.get("/{schedule_id}/webhook/deliveries", response_model=WebhookDeliveriesResponse)
async def list_schedule_webhook_deliveries(
    schedule_id: UUID,
    user: CurrentUser,
    limit: int = Query(20, ge=1, le=MAX_DELIVERIES),
    db: AsyncSession = Depends(get_db),
) -> WebhookDeliveriesResponse:
    """Recent deliveries of this schedule's webhook, newest first."""
    schedule = await _schedule(db, schedule_id)
    _require_read(schedule, user)
    rows = await webhooks.list_deliveries(db, schedule_id=schedule_id, limit=limit)
    return WebhookDeliveriesResponse(deliveries=[_delivery_response(r) for r in rows])
