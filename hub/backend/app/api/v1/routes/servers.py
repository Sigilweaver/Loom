"""Server registry routes"""

import logging
import secrets
from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.dependencies import CurrentUser, OptionalUser, RequireAdmin, RequireAuditor
from app.config import settings
from app.config import settings as _rl_settings
from app.db.database import get_db
from app.db.models import Execution, Group, Schedule, Server, ServerGroup
from app.domain.audit import AuditService
from app.domain.audit.requests import client_context, log_request_event
from app.domain.auth.roles import Role, get_role_level
from app.domain.auth.sessions import SessionInfo
from app.domain.servers.access import usable_by_condition
from app.domain.servers.auth_tokens import (
    hash_server_token,
    server_auth_token,
    set_server_auth_token,
)
from app.domain.servers.client import HealthResponse, ServerClient, ServerError
from app.middleware.rate_limit import _user_or_ip
from app.middleware.rate_limit import limiter as _rl

router = APIRouter(prefix="/servers")
logger = logging.getLogger(__name__)


class ServerCreate(BaseModel):
    """Request to register a new server"""

    name: str
    endpoint_url: str
    auth_token: str | None = None


class ServerUpdate(BaseModel):
    """Request to update server config"""

    name: str | None = None
    endpoint_url: str | None = None
    auth_token: str | None = None


class ServerResponse(BaseModel):
    """Server details"""

    id: UUID
    name: str
    endpoint_url: str
    status: str
    version: str | None
    last_poll: str | None
    last_healthy: str | None
    created_at: str

    model_config = {"from_attributes": True}


class ServerListResponse(BaseModel):
    """List of servers"""

    servers: list[ServerResponse]
    total: int


class ConnectionInfo(BaseModel):
    """Connection info from a server (read-only view)"""

    name: str
    type: str


class ServerConnectionsResponse(BaseModel):
    """Connections available on a server"""

    server_id: UUID
    connections: list[ConnectionInfo]


class ServerTestResponse(BaseModel):
    """Response from testing server connection"""

    success: bool
    status: str
    version: str | None
    message: str | None


class ServerGroupResponse(BaseModel):
    """Group assigned to a server."""

    group_id: UUID
    group_name: str
    assigned_at: str
    assigned_by: str


class ServerGroupsResponse(BaseModel):
    """Groups assigned to a server."""

    server_id: UUID
    server_name: str
    groups: list[ServerGroupResponse]
    total: int


def _server_to_response(server: Server) -> ServerResponse:
    """Convert database model to response"""
    return ServerResponse(
        id=server.id,
        name=server.name,
        endpoint_url=server.endpoint_url,
        status=server.status,
        version=server.version,
        last_poll=server.last_poll.isoformat() if server.last_poll else None,
        last_healthy=server.last_healthy.isoformat() if server.last_healthy else None,
        created_at=server.created_at.isoformat(),
    )


# =============================================================================
# Server Listing (role-filtered)
# =============================================================================


@router.get("", response_model=ServerListResponse)
async def list_servers(
    current_user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> ServerListResponse:
    """List servers.

    For regular users: Returns the servers they may run work on: those with no
    group assignment, and those assigned to one of their groups.
    For Auditor+: Returns all registered servers.
    """
    auditor_level = get_role_level(Role.AUDITOR)
    user_level = get_role_level(current_user.role)

    query = select(Server).order_by(Server.name)
    if user_level > auditor_level:
        query = query.where(usable_by_condition(current_user.user_id, current_user.role))
    result = await db.execute(query)

    servers = result.scalars().all()

    return ServerListResponse(
        servers=[_server_to_response(s) for s in servers],
        total=len(servers),
    )


# =============================================================================
# Server CRUD (by ID)
# =============================================================================


def _has_valid_registration_secret(request: Request) -> bool:
    """True when the request carries Hub's registration secret.

    Servers re-register every 30 seconds with the secret, so those requests
    are not counted against RATE_LIMIT_SERVER_REGISTRATION. The limit then
    applies to admin sessions and to every request without the right secret,
    which is where guessing it would show up.
    """
    expected = settings.server_registration_secret
    presented = request.headers.get("x-registration-secret")
    if not expected or not presented:
        return False
    return secrets.compare_digest(presented.encode(), expected.encode())


@router.post("", response_model=ServerResponse, status_code=status.HTTP_201_CREATED)
# Key by user id when an admin session is registering (falling back to IP for
# the machine self-registration path that carries X-Registration-Secret rather
# than a session). get_optional_user populates request.state.user_id when a
# session is present. The limiter finds the endpoint's Request and Response by
# the parameter names `request` and `response`, so the body is named `body`.
@_rl.limit(
    _rl_settings.rate_limit_server_registration,
    key_func=_user_or_ip,
    exempt_when=_has_valid_registration_secret,
)
async def register_server(
    body: ServerCreate,
    request: Request,
    response: Response,
    current_user: OptionalUser,
    db: AsyncSession = Depends(get_db),
    x_registration_secret: Annotated[str | None, Header()] = None,
) -> ServerResponse:
    """Register a new server or update existing one (idempotent).

    If a server with the same (non-empty) auth_token already exists, updates it.
    Registrations without a token always create a new server.
    This allows servers to re-register after restarts, even if their
    endpoint URL changes (e.g., different port).

    Two callers are accepted:
    - An admin/owner session (the "Add Server" GUI form).
    - A machine self-registering with a valid X-Registration-Secret header.
      Unlike a plain admin-required endpoint, the secret path has no
      session, so it always requires the header, even if
      server_registration_secret isn't configured - that previously left
      this endpoint unauthenticated whenever the secret was unset.
    """
    admin_level = get_role_level(Role.ADMIN)
    admin_user = (
        current_user
        if current_user is not None and get_role_level(current_user.role) <= admin_level
        else None
    )

    if admin_user is None:
        if not settings.server_registration_secret or not x_registration_secret:
            logger.warning("Server registration attempt without admin session or secret")
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Admin session or X-Registration-Secret header required",
            )
        if not secrets.compare_digest(x_registration_secret, settings.server_registration_secret):
            logger.warning("Server registration attempt with invalid secret")
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid registration secret",
            )

    # Normalize endpoint URL
    endpoint_url = body.endpoint_url.rstrip("/")

    # Identity is by token, not endpoint. A missing/empty token identifies nothing,
    # so it must never match (and overwrite) another server that also has no token.
    server = None
    if body.auth_token:
        existing = await db.execute(
            select(Server)
            .where(Server.auth_token_hash == hash_server_token(body.auth_token))
            .limit(2)
        )
        matches = existing.scalars().all()
        if len(matches) > 1:
            # Two registry entries share this token, so the token no longer
            # identifies one server. Refuse rather than update an arbitrary one.
            logger.error(
                "Registration token is shared by servers %s; refusing re-registration",
                ", ".join(m.name for m in matches),
            )
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This auth token is shared by more than one registered server",
            )
        server = matches[0] if matches else None

    created = server is None
    # A Server re-registers every 30 seconds. Its heartbeat is audited only
    # when it creates the record or changes the name or address; an admin's
    # registration is always audited.
    changed = created
    if server:
        # Update existing server (endpoint may have changed)
        changed = server.name != body.name or server.endpoint_url != endpoint_url
        server.name = body.name
        server.endpoint_url = endpoint_url
        server.status = "unknown"  # Will be updated by health check below
        # Re-encrypt the token, so a Server repairs Hub's copy after
        # CONNECTION_ENCRYPTION_KEY changes just by registering again.
        set_server_auth_token(server, body.auth_token)
        logger.log(
            logging.INFO if changed else logging.DEBUG,
            "Re-registered existing server: %s (%s)",
            server.name,
            server.endpoint_url,
        )
    else:
        # Create new server record
        server = Server(
            name=body.name,
            endpoint_url=endpoint_url,
            status="unknown",
            created_by=admin_user.username if admin_user is not None else "system",
        )
        set_server_auth_token(server, body.auth_token)
        db.add(server)
        logger.info("Registered new server: %s (%s)", server.name, server.endpoint_url)

    # Immediately poll the server to get initial status. The request carries
    # the token, and a matched server has the same one, so no decryption.
    client = ServerClient(server.endpoint_url, body.auth_token or None)
    result = await client.health()
    now = datetime.now(UTC)

    server.last_poll = now
    if isinstance(result, HealthResponse):
        server.status = "online"
        server.version = result.version
        server.last_healthy = now
    else:
        server.status = "offline"

    # Recorded after the health poll, so the audit chain lock is not held
    # across a network call. The auth token is never recorded.
    await db.flush()
    details = {
        "server_id": str(server.id),
        "server_name": server.name,
        "endpoint_url": server.endpoint_url,
        "created": created,
    }
    if admin_user is not None:
        await log_request_event(
            db, request, admin_user, "server.registered", server_id=server.id, details=details
        )
    elif changed:
        client_ip, user_agent = client_context(request)
        await AuditService(db).log_event(
            event_type="server.registered",
            actor_type="system",
            actor_identity="server-registration",
            auth_method="registration_secret",
            client_ip=client_ip,
            user_agent=user_agent,
            server_id=server.id,
            details=details,
        )

    await db.commit()
    await db.refresh(server)

    return _server_to_response(server)


@router.get("/{server_id}", response_model=ServerResponse)
async def get_server(
    server_id: UUID,
    _user: SessionInfo = RequireAuditor,
    db: AsyncSession = Depends(get_db),
) -> ServerResponse:
    """Get server details. Requires auditor role or higher."""
    result = await db.execute(select(Server).where(Server.id == server_id))
    server = result.scalar_one_or_none()

    if not server:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Server not found",
        )

    return _server_to_response(server)


@router.put("/{server_id}", response_model=ServerResponse)
async def update_server(
    server_id: UUID,
    request: ServerUpdate,
    http_request: Request,
    _admin: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
) -> ServerResponse:
    """Update server configuration. Requires admin role."""
    result = await db.execute(select(Server).where(Server.id == server_id))
    server = result.scalar_one_or_none()

    if not server:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Server not found",
        )

    changed: list[str] = []
    details: dict[str, object] = {
        "server_id": str(server.id),
        "server_name": server.name,
        "fields": changed,
    }

    if request.name is not None:
        if request.name != server.name:
            details["old_name"] = server.name
            details["new_name"] = request.name
            changed.append("name")
        server.name = request.name
    if request.endpoint_url is not None:
        endpoint_url = request.endpoint_url.rstrip("/")
        if endpoint_url != server.endpoint_url:
            changed.append("endpoint_url")
        server.endpoint_url = endpoint_url
    if request.auth_token is not None:
        # Recorded by name only; the token itself is a secret.
        changed.append("auth_token")
        if request.auth_token:
            clash = await db.execute(
                select(Server.id).where(
                    Server.auth_token_hash == hash_server_token(request.auth_token),
                    Server.id != server_id,
                )
            )
            if clash.first() is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Another server already uses this auth token",
                )
        set_server_auth_token(server, request.auth_token)

    if changed:
        await log_request_event(
            db, http_request, _admin, "server.updated", server_id=server.id, details=details
        )

    await db.commit()
    await db.refresh(server)

    logger.info("Updated server: %s", server.name)

    return _server_to_response(server)


@router.delete("/{server_id}", status_code=status.HTTP_204_NO_CONTENT)
async def unregister_server(
    server_id: UUID,
    http_request: Request,
    _admin: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
) -> None:
    """Remove a server from the registry. Requires admin role."""
    result = await db.execute(select(Server).where(Server.id == server_id))
    server = result.scalar_one_or_none()

    if not server:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Server not found",
        )

    executions = (
        await db.execute(
            select(func.count()).select_from(Execution).where(Execution.server_id == server_id)
        )
    ).scalar_one()
    schedules = (
        await db.execute(
            select(func.count())
            .select_from(Schedule)
            .where(Schedule.target_server_id == server_id)
        )
    ).scalar_one()
    if executions or schedules:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Server is the target of {schedules} schedule(s) and has "
                f"{executions} execution(s) in its history; retarget the "
                "schedules first. Servers with execution history are kept."
            ),
        )

    server_name = server.name
    await log_request_event(
        db,
        http_request,
        _admin,
        "server.deleted",
        server_id=server.id,
        details={"server_id": str(server.id), "server_name": server_name},
    )
    await db.delete(server)
    await db.commit()

    logger.info("Unregistered server: %s", server_name)


@router.post("/{server_id}/refresh", response_model=ServerResponse)
async def refresh_server_status(
    server_id: UUID,
    _admin: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
) -> ServerResponse:
    """Manually refresh server status by polling it now. Requires admin role."""
    result = await db.execute(select(Server).where(Server.id == server_id))
    server = result.scalar_one_or_none()

    if not server:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Server not found",
        )

    # Poll the server
    client = ServerClient(server.endpoint_url, server_auth_token(server))
    health_result = await client.health()
    now = datetime.now(UTC)

    server.last_poll = now
    if isinstance(health_result, HealthResponse):
        server.status = "online"
        server.version = health_result.version
        server.last_healthy = now
    else:
        server.status = "offline"

    await db.commit()
    await db.refresh(server)

    return _server_to_response(server)


@router.post("/test", response_model=ServerTestResponse)
async def test_server_connection(
    request: ServerCreate,
    _admin: SessionInfo = RequireAdmin,
) -> ServerTestResponse:
    """Test connection to a server before registering it. Requires admin role."""
    client = ServerClient(request.endpoint_url.rstrip("/"), request.auth_token)
    result = await client.health()

    if isinstance(result, HealthResponse):
        return ServerTestResponse(
            success=True,
            status="online",
            version=result.version,
            message=None,
        )
    elif isinstance(result, ServerError):
        return ServerTestResponse(
            success=False,
            status="offline",
            version=None,
            message=result.message,
        )
    else:
        return ServerTestResponse(
            success=False,
            status="error",
            version=None,
            message="Unknown error",
        )


@router.get("/{server_id}/connections", response_model=ServerConnectionsResponse)
async def get_server_connections(
    server_id: UUID,
    _user: SessionInfo = RequireAuditor,
    db: AsyncSession = Depends(get_db),
) -> ServerConnectionsResponse:
    """Get connections available on a server. Requires auditor role or higher."""
    result = await db.execute(select(Server).where(Server.id == server_id))
    server = result.scalar_one_or_none()

    if not server:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Server not found",
        )

    client = ServerClient(server.endpoint_url, server_auth_token(server))
    connections_result = await client.get_connections()

    if isinstance(connections_result, ServerError):
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Failed to get connections from server: {connections_result.message}",
        )

    return ServerConnectionsResponse(
        server_id=server_id,
        connections=[
            ConnectionInfo(name=c.get("name", ""), type=c.get("type", ""))
            for c in connections_result
        ],
    )


# =============================================================================
# Server-Group Assignment (Admin only)
# =============================================================================


@router.get("/{server_id}/groups", response_model=ServerGroupsResponse)
async def list_server_groups(
    server_id: UUID,
    _user: SessionInfo = RequireAuditor,
    db: AsyncSession = Depends(get_db),
) -> ServerGroupsResponse:
    """List groups assigned to a server. Requires auditor role or higher."""
    result = await db.execute(
        select(Server)
        .options(selectinload(Server.groups).selectinload(ServerGroup.group))
        .where(Server.id == server_id)
    )
    server = result.scalar_one_or_none()

    if not server:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Server not found",
        )

    return ServerGroupsResponse(
        server_id=server.id,
        server_name=server.name,
        groups=[
            ServerGroupResponse(
                group_id=sg.group.id,
                group_name=sg.group.name,
                assigned_at=sg.assigned_at.isoformat(),
                assigned_by=sg.assigned_by,
            )
            for sg in server.groups
        ],
        total=len(server.groups),
    )


@router.post(
    "/{server_id}/groups/{group_id}",
    status_code=status.HTTP_201_CREATED,
)
async def assign_server_to_group(
    server_id: UUID,
    group_id: UUID,
    http_request: Request,
    admin: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
) -> ServerGroupsResponse:
    """Assign a server to a group. Requires admin role.

    Users in the group will be able to see and target this server for executions.
    """
    # Verify server exists
    server_result = await db.execute(
        select(Server)
        .options(selectinload(Server.groups).selectinload(ServerGroup.group))
        .where(Server.id == server_id)
    )
    server = server_result.scalar_one_or_none()

    if not server:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Server not found",
        )

    # Verify group exists
    group_result = await db.execute(select(Group).where(Group.id == group_id))
    group = group_result.scalar_one_or_none()

    if not group:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Group not found",
        )

    # Check if already assigned
    existing = await db.execute(
        select(ServerGroup).where(
            ServerGroup.server_id == server_id,
            ServerGroup.group_id == group_id,
        )
    )
    if existing.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Server '{server.name}' is already assigned to group '{group.name}'",
        )

    # Create assignment
    assignment = ServerGroup(
        server_id=server_id,
        group_id=group_id,
        assigned_by=admin.username,
    )
    db.add(assignment)
    await log_request_event(
        db,
        http_request,
        admin,
        "server.group_added",
        server_id=server.id,
        details={
            "server_id": str(server.id),
            "server_name": server.name,
            "group_id": str(group.id),
            "group_name": group.name,
        },
    )
    await db.commit()

    logger.info(f"Assigned server '{server.name}' to group '{group.name}' by {admin.username}")

    # Refresh and return updated groups
    await db.refresh(server)
    result = await db.execute(
        select(Server)
        .options(selectinload(Server.groups).selectinload(ServerGroup.group))
        .where(Server.id == server_id)
    )
    server = result.scalar_one()

    return ServerGroupsResponse(
        server_id=server.id,
        server_name=server.name,
        groups=[
            ServerGroupResponse(
                group_id=sg.group.id,
                group_name=sg.group.name,
                assigned_at=sg.assigned_at.isoformat(),
                assigned_by=sg.assigned_by,
            )
            for sg in server.groups
        ],
        total=len(server.groups),
    )


@router.delete(
    "/{server_id}/groups/{group_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def remove_server_from_group(
    server_id: UUID,
    group_id: UUID,
    http_request: Request,
    admin: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
) -> None:
    """Remove a server from a group. Requires admin role.

    Users in the group will no longer be able to see or target this server.
    """
    # Verify server exists
    server_result = await db.execute(select(Server).where(Server.id == server_id))
    server = server_result.scalar_one_or_none()

    if not server:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Server not found",
        )

    # Find the assignment
    result = await db.execute(
        select(ServerGroup).where(
            ServerGroup.server_id == server_id,
            ServerGroup.group_id == group_id,
        )
    )
    assignment = result.scalar_one_or_none()

    if not assignment:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Server is not assigned to this group",
        )

    await log_request_event(
        db,
        http_request,
        admin,
        "server.group_removed",
        server_id=server.id,
        details={
            "server_id": str(server.id),
            "server_name": server.name,
            "group_id": str(group_id),
        },
    )
    await db.delete(assignment)
    await db.commit()

    logger.info(f"Removed server '{server.name}' from group {group_id} by {admin.username}")
