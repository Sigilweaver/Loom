"""Audit helpers for events caused by an HTTP request.

Routes call :func:`log_request_event` to record who did what, with the
client address and user agent taken from the request, inside the route's own
transaction: the event commits together with the change it describes, or not
at all.

:func:`record_access_denied` records a 403 after the request has failed, in a
short transaction of its own, so the denial persists although the request's
own work is rolled back.
"""

import logging
from collections.abc import AsyncIterator, Callable
from typing import Any
from uuid import UUID

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.database import get_db
from app.domain.audit.service import AuditService
from app.domain.auth.sessions import SessionInfo

logger = logging.getLogger(__name__)

# Set on exceptions whose 403 is a CSRF rejection rather than a permission
# denial (see app.api.dependencies.CsrfRejected).
CSRF_EVENT = "access.csrf_rejected"
DENIED_EVENT = "access.denied"


def client_context(request: Request) -> tuple[str | None, str | None]:
    """Return ``(client_ip, user_agent)`` of a request."""
    client_ip = request.client.host if request.client else None
    return client_ip, request.headers.get("user-agent")


async def log_request_event(
    db: AsyncSession,
    request: Request,
    actor: SessionInfo,
    event_type: str,
    *,
    details: dict[str, Any] | None = None,
    server_id: UUID | None = None,
    workflow_id: UUID | None = None,
) -> None:
    """Record an event performed by ``actor`` during ``request``.

    The event is flushed into the caller's transaction and is not committed
    here; the route's own commit persists it together with the change.
    Never pass secrets (passwords, credentials, tokens) in ``details``.
    """
    client_ip, user_agent = client_context(request)
    await AuditService(db).log_event(
        event_type=event_type,
        actor_type="user",
        actor_identity=actor.username,
        actor_id=actor.user_id,
        auth_method=actor.auth_kind,
        client_ip=client_ip,
        user_agent=user_agent,
        server_id=server_id,
        workflow_id=workflow_id,
        details=details,
    )


def _session_provider(request: Request) -> Callable[[], AsyncIterator[AsyncSession]]:
    """Return the app's database session dependency, honouring overrides."""
    provider = request.app.dependency_overrides.get(get_db, get_db)
    return provider  # type: ignore[no-any-return]


async def record_access_denied(request: Request, *, csrf: bool = False) -> None:
    """Record a 403 for ``request`` in a transaction of its own.

    Called from the HTTPException handler, after the route's own database
    session has been closed and its work rolled back. The acting user is the
    session that :func:`app.api.dependencies.get_current_user` stored on
    ``request.state``; a request rejected before its session was validated
    (CSRF) is recorded as anonymous.

    A failure to write is logged and swallowed: the client still gets its 403.
    """
    actor: SessionInfo | None = getattr(request.state, "session_info", None)
    client_ip, user_agent = client_context(request)
    details = {"method": request.method, "path": request.url.path}
    try:
        async for db in _session_provider(request)():
            await AuditService(db).log_event(
                event_type=CSRF_EVENT if csrf else DENIED_EVENT,
                actor_type="user" if actor else "anonymous",
                actor_identity=actor.username if actor else "anonymous",
                actor_id=actor.user_id if actor else None,
                auth_method=actor.auth_kind if actor else None,
                client_ip=client_ip,
                user_agent=user_agent,
                details=details,
            )
            await db.commit()
    except Exception:
        logger.exception("Failed to record %s for %s %s", DENIED_EVENT, *details.values())
