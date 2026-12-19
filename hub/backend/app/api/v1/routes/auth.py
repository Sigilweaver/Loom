"""Authentication routes (API v1)"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Literal, NoReturn

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import (
    CsrfRejected,
    CurrentUser,
    SignedInUser,
    extract_session_token,
    get_optional_user,
)
from app.config import settings
from app.config import settings as _rl_settings
from app.db.database import get_db
from app.db.models import Session, User
from app.db.utils import rows_affected
from app.domain.audit import AuditService
from app.domain.audit.requests import client_context, log_request_event
from app.domain.auth.cookies import (
    clear_session_cookies,
    csrf_is_valid,
    set_session_cookies,
)
from app.domain.auth.password import (
    burn_password_check,
    has_usable_password,
    hash_password,
    verify_password,
)
from app.domain.auth.roles import Role
from app.domain.auth.sessions import SessionInfo, SessionManager, hash_token
from app.domain.auth.setup_token import setup_token_matches
from app.domain.ownership import relabel_owned_rows
from app.middleware.rate_limit import limiter as _rl

router = APIRouter(prefix="/auth")


# Request/Response models

SessionMode = Literal["bearer", "cookie"]

_SESSION_MODE_DESCRIPTION = (
    "How the new session is delivered. 'bearer' (API clients such as "
    "Studio) returns the token in access_token. 'cookie' (the Hub web "
    "app) sets an HttpOnly session cookie plus a CSRF cookie and returns "
    "no token."
)


class RegisterRequest(BaseModel):
    """Registration request body"""

    username: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=8, max_length=128)
    session_mode: SessionMode = Field("bearer", description=_SESSION_MODE_DESCRIPTION)
    setup_token: str | None = Field(
        None,
        max_length=255,
        description=(
            "Needed only for the first account (the Owner) on a Hub with no "
            "users: the setup token Hub logs at startup. Ignored afterwards."
        ),
    )


SETUP_TOKEN_REQUIRED = (
    "Creating the Owner account needs this Hub's setup token. Hub prints it in "
    "its log at startup ('docker compose logs hub'), and "
    "'docker compose run --rm hub setup-token' prints it again."
)


class LoginRequest(BaseModel):
    """Login request body"""

    username: str
    password: str
    session_mode: SessionMode = Field("bearer", description=_SESSION_MODE_DESCRIPTION)


class LoginResponse(BaseModel):
    """Login response.

    ``access_token`` is set only for ``session_mode='bearer'``. It is null for
    cookie sessions and when an administrator registers another user (no
    session is created for them).
    """

    access_token: str | None = None
    token_type: str = "bearer"
    user: "UserResponse"


class UserResponse(BaseModel):
    """User info response"""

    id: str  # UUID as string
    username: str
    role: str
    created_at: str


class UpdateProfileRequest(BaseModel):
    """Request to update own profile (requires re-authentication)"""

    current_password: str = Field(..., description="Current password for verification")
    username: str | None = Field(None, min_length=3, max_length=255, description="New username")
    new_password: str | None = Field(None, min_length=8, max_length=128, description="New password")


class MessageResponse(BaseModel):
    """Simple message response"""

    message: str


class AuthStatusResponse(BaseModel):
    """Authentication system status"""

    initialized: bool
    registration_open: bool = Field(
        description="True until the Owner account exists; creating it needs the setup token"
    )


# Helper functions


def _user_to_response(user: User) -> UserResponse:
    """Convert User model to response"""
    return UserResponse(
        id=str(user.id),
        username=user.username,
        role=user.role,
        created_at=user.created_at.isoformat() if user.created_at else "",
    )


async def _get_user_count(db: AsyncSession) -> int:
    """Get total number of users in database"""
    result = await db.execute(select(func.count()).select_from(User))
    return result.scalar() or 0


async def _get_user_by_username(db: AsyncSession, username: str) -> User | None:
    """Get user by username"""
    result = await db.execute(select(User).where(User.username == username))
    return result.scalar_one_or_none()


async def _log_user_event(
    db: AsyncSession,
    http_request: Request,
    user: User,
    event_type: str,
    *,
    auth_method: str | None,
    details: dict[str, object] | None = None,
) -> None:
    """Record an event whose actor is ``user`` (not yet holding a session)."""
    client_ip, user_agent = client_context(http_request)
    await AuditService(db).log_event(
        event_type=event_type,
        actor_type="user",
        actor_identity=user.username,
        actor_id=user.id,
        auth_method=auth_method,
        client_ip=client_ip,
        user_agent=user_agent,
        details=details,
    )


async def _start_session(
    db: AsyncSession,
    user: User,
    mode: SessionMode,
    http_request: Request,
    http_response: Response,
) -> LoginResponse:
    """Create a session and deliver it as a bearer token or as cookies."""
    session_manager = SessionManager(db)
    token = await session_manager.create_session(
        user=user,
        user_agent=http_request.headers.get("User-Agent"),
        ip_address=http_request.client.host if http_request.client else None,
    )
    if mode == "cookie":
        set_session_cookies(http_response, token)
        return LoginResponse(access_token=None, token_type="cookie", user=_user_to_response(user))
    return LoginResponse(access_token=token, token_type="bearer", user=_user_to_response(user))


# Routes


@router.post("/register", response_model=LoginResponse, status_code=status.HTTP_201_CREATED)
@_rl.limit(_rl_settings.rate_limit_register)
async def register(
    request: RegisterRequest,
    http_request: Request,
    http_response: Response,
    db: AsyncSession = Depends(get_db),
    current_user: SessionInfo | None = Depends(get_optional_user),
) -> LoginResponse:
    """Register a new user.

    The first user to register becomes the owner with full control, and
    must present the Hub's setup token. Subsequent registrations require an
    authenticated admin or owner.
    """
    # Check if this is the first user (will become owner)
    user_count = await _get_user_count(db)
    is_first_user = user_count == 0

    if is_first_user and not setup_token_matches(request.setup_token):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=SETUP_TOKEN_REQUIRED)

    if not is_first_user:
        # Require authentication for subsequent registrations
        if current_user is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Authentication required to create new users",
                headers={"WWW-Authenticate": "Bearer"},
            )

        # Only owner and admin can create users
        if current_user.role not in (Role.OWNER.value, Role.ADMIN.value):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Insufficient permissions to create users",
            )

    # Check if username already exists
    existing_user = await _get_user_by_username(db, request.username)
    if existing_user:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username already exists",
        )

    # Determine role
    role = Role.OWNER.value if is_first_user else Role.USER.value

    # Create user
    user = User(
        username=request.username,
        password_hash=hash_password(request.password),
        role=role,
    )
    db.add(user)
    try:
        await db.flush()
    except IntegrityError as e:
        # The checks above cannot see a row another request inserts at the
        # same moment; the unique indexes can. Two first registrations at
        # once both count no users, and the database lets only one become
        # Owner. Nothing of this request is kept.
        await db.rollback()
        if "uq_users_single_owner" in str(e.orig):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This Hub already has an owner",
            ) from e
        if "username" in str(e.orig):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Username already exists",
            ) from e
        raise

    details: dict[str, object] = {
        "user_id": str(user.id),
        "username": user.username,
        "role": role,
        "first_user": is_first_user,
    }
    if current_user is None:
        # First run: the new owner registers themselves.
        await _log_user_event(
            db, http_request, user, "auth.registered", auth_method="password", details=details
        )
    else:
        await log_request_event(db, http_request, current_user, "auth.registered", details=details)

    await db.commit()
    await db.refresh(user)

    if not is_first_user:
        # An administrator created this account. Signing them in as the new
        # user would hand them a live session for someone else's account.
        return LoginResponse(access_token=None, token_type="none", user=_user_to_response(user))

    # First run: sign the new owner in.
    return await _start_session(db, user, request.session_mode, http_request, http_response)


@router.post("/login", response_model=LoginResponse)
@_rl.limit(_rl_settings.rate_limit_login)
async def login(
    request: LoginRequest,
    http_request: Request,
    http_response: Response,
    db: AsyncSession = Depends(get_db),
) -> LoginResponse:
    """Authenticate user and return access token"""
    # Find user
    user = await _get_user_by_username(db, request.username)
    if user is None:
        # Take as long as a wrong password so timing does not reveal which
        # usernames exist.
        burn_password_check(request.password)
        await _reject_login(db, http_request, request.username)

    if not has_usable_password(user.password_hash):
        # An account made by single sign-on has no password until an admin
        # sets one. Answer as for an unknown user: same time, same reply, and
        # no wrong-password count, which would only lock out the SSO user.
        burn_password_check(request.password)
        await _reject_login(db, http_request, request.username)

    now = datetime.now(UTC)
    password_ok = verify_password(request.password, user.password_hash)

    # A locked account is refused even with the right password, with the same
    # answer as a wrong one. Wrong passwords during a lock are not counted,
    # so a guesser cannot keep the account locked for longer than one lock.
    if user.locked_until is not None and user.locked_until > now:
        await _reject_login(db, http_request, request.username, reason="account_locked")

    if not password_ok:
        await _count_failed_password(db, http_request, user, now)
        await _reject_login(db, http_request, request.username)

    # A disabled account gets the same answer as a wrong password, checked
    # only after the password so the answer reveals nothing to a guesser.
    if user.disabled_at is not None:
        await _reject_login(db, http_request, request.username, reason="account_disabled")

    # A good sign-in starts the count of wrong passwords again.
    user.failed_login_count = 0
    user.locked_until = None

    # Update last login. The audit row commits with the new session below.
    user.last_login = now
    await _log_user_event(db, http_request, user, "auth.login_succeeded", auth_method="password")

    return await _start_session(db, user, request.session_mode, http_request, http_response)


async def _count_failed_password(
    db: AsyncSession, http_request: Request, user: User, now: datetime
) -> None:
    """Count a wrong password, and lock the account when the count is reached.

    The count is raised in the database, so two guesses at once cannot both
    read the old value. Nothing is committed here: ``_reject_login`` commits
    this together with its own audit row.
    """
    threshold = settings.login_lockout_threshold
    if threshold <= 0:
        return
    count = (
        await db.execute(
            update(User)
            .where(User.id == user.id)
            .values(failed_login_count=User.failed_login_count + 1)
            .returning(User.failed_login_count)
        )
    ).scalar_one()
    if count < threshold:
        return
    locked_until = now + timedelta(minutes=settings.login_lockout_minutes)
    await db.execute(
        update(User)
        .where(User.id == user.id)
        .values(failed_login_count=0, locked_until=locked_until)
    )
    # Hub, not the person guessing, locks the account: the actor is the
    # system, and the details name the account.
    client_ip, user_agent = client_context(http_request)
    await AuditService(db).log_event(
        event_type="auth.account_locked",
        actor_type="system",
        actor_identity="login-lockout",
        auth_method="password",
        client_ip=client_ip,
        user_agent=user_agent,
        details={
            "user_id": str(user.id),
            "username": user.username,
            "failed_attempts": count,
            "locked_until": locked_until.isoformat(),
        },
    )


async def _reject_login(
    db: AsyncSession,
    http_request: Request,
    username: str,
    *,
    reason: str = "invalid_credentials",
) -> NoReturn:
    """Record a failed login and answer it with the usual 401.

    The row is committed here, because the 401 ends the request and the
    session dependency would otherwise roll it back. It is the same row for
    an unknown username and a wrong password, and holds neither the password
    nor whether the account exists. A correct password on a disabled account
    is recorded with ``reason="account_disabled"``, and any password on a
    locked account with ``reason="account_locked"``.
    """
    client_ip, user_agent = client_context(http_request)
    await AuditService(db).log_event(
        event_type="auth.login_failed",
        actor_type="anonymous",
        actor_identity=username[:255],
        auth_method="password",
        client_ip=client_ip,
        user_agent=user_agent,
        details={"reason": reason},
    )
    await db.commit()
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid username or password",
    )


@router.post("/logout", response_model=MessageResponse)
async def logout(
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    """Logout current user by invalidating session.

    Accepts a bearer token or the web app's session cookie. A cookie session
    must present its CSRF token, and its cookies are cleared.
    """
    token, from_cookie = extract_session_token(request)
    if not token:
        return MessageResponse(message="No session to invalidate")

    if from_cookie:
        if not csrf_is_valid(request, token):
            raise CsrfRejected()
        clear_session_cookies(response)

    # Record who is signing out; the row commits with the session's removal.
    owner = (
        await db.execute(
            select(User).join(Session, Session.user_id == User.id).where(
                Session.token_hash == hash_token(token)
            )
        )
    ).scalar_one_or_none()
    if owner is not None:
        await _log_user_event(
            db,
            request,
            owner,
            "auth.logout",
            auth_method="cookie" if from_cookie else "bearer",
        )

    # Invalidate session
    session_manager = SessionManager(db)
    invalidated = await session_manager.invalidate_session(token)

    if invalidated:
        return MessageResponse(message="Logged out successfully")
    return MessageResponse(message="Session not found or already expired")


@router.get("/me", response_model=UserResponse)
async def get_current_user_info(
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> UserResponse:
    """Get current user info"""
    # Fetch full user from database for latest data
    db_user = await _get_user_by_username(db, user.username)
    if db_user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )

    return _user_to_response(db_user)


@router.patch("/me", response_model=UserResponse)
async def update_profile(
    request: UpdateProfileRequest,
    current_user: SignedInUser,
    http_request: Request,
    db: AsyncSession = Depends(get_db),
) -> UserResponse:
    """Update own profile (username and/or password).

    Requires re-authentication with current password.
    Any user including owner can update their own profile.
    """
    # Fetch current user from database
    result = await db.execute(select(User).where(User.id == current_user.user_id))
    user = result.scalar_one_or_none()

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )

    # Verify current password
    if not verify_password(request.current_password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Current password is incorrect",
        )

    # Check if at least one field is being updated
    if request.username is None and request.new_password is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No changes provided. Specify username or new_password.",
        )

    changed: list[str] = []
    details: dict[str, object] = {"fields": changed}

    # Update username if provided
    if request.username is not None and request.username != user.username:
        # Check if new username already exists
        existing = await _get_user_by_username(db, request.username)
        if existing:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Username already exists",
            )
        details["old_username"] = user.username
        details["new_username"] = request.username
        user.username = request.username
        await relabel_owned_rows(db, user.id, request.username)
        changed.append("username")

    # Update password if provided
    password_changed = request.new_password is not None
    if request.new_password is not None:
        user.password_hash = hash_password(request.new_password)
        changed.append("password")

    if changed:
        await log_request_event(
            db, http_request, current_user, "auth.profile_updated", details=details
        )

    await db.commit()
    await db.refresh(user)

    if password_changed:
        # Whoever else holds a session for this account (another device, or
        # someone who learned the old password) is signed out. This one stays.
        await SessionManager(db).invalidate_other_user_sessions(
            user.id, keep_session_id=current_user.session_id
        )

    return _user_to_response(user)


class SessionResponse(BaseModel):
    """One of the signed-in user's own sessions."""

    id: str
    created_at: str
    last_used_at: str | None
    expires_at: str
    user_agent: str | None
    ip_address: str | None
    current: bool = Field(description="True for the session making this request")


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


@router.get("/sessions", response_model=list[SessionResponse])
async def list_own_sessions(
    current_user: SignedInUser,
    db: AsyncSession = Depends(get_db),
) -> list[SessionResponse]:
    """List the signed-in user's sessions that have not expired, newest use first."""
    rows = (
        await db.execute(
            select(Session)
            .where(Session.user_id == current_user.user_id)
            .where(Session.expires_at > datetime.now(UTC))
            .order_by(Session.last_used_at.desc().nulls_last(), Session.created_at.desc())
        )
    ).scalars().all()
    return [
        SessionResponse(
            id=str(row.id),
            created_at=_iso(row.created_at) or "",
            last_used_at=_iso(row.last_used_at),
            expires_at=_iso(row.expires_at) or "",
            user_agent=row.user_agent,
            ip_address=row.ip_address,
            current=row.id == current_user.session_id,
        )
        for row in rows
    ]


@router.delete("/sessions/{session_id}", response_model=MessageResponse)
async def revoke_own_session(
    session_id: uuid.UUID,
    current_user: SignedInUser,
    http_request: Request,
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    """End one of the signed-in user's other sessions.

    The session making the request is ended with ``POST /auth/logout``
    instead, so that a cookie session's cookies are cleared too.
    """
    if session_id == current_user.session_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This is your current session. Sign out to end it.",
        )
    result = await db.execute(
        delete(Session)
        .where(Session.id == session_id)
        .where(Session.user_id == current_user.user_id)
    )
    if rows_affected(result) == 0:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    await log_request_event(
        db, http_request, current_user, "auth.session_revoked",
        details={"session_id": str(session_id)},
    )
    await db.commit()
    return MessageResponse(message="Session ended")


@router.delete("/sessions", response_model=MessageResponse)
async def revoke_other_sessions(
    current_user: SignedInUser,
    http_request: Request,
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    """End every session of the signed-in user except the one making the request."""
    result = await db.execute(
        delete(Session)
        .where(Session.user_id == current_user.user_id)
        .where(Session.id != current_user.session_id)
    )
    count = rows_affected(result)
    await log_request_event(
        db, http_request, current_user, "auth.other_sessions_revoked",
        details={"count": count},
    )
    await db.commit()
    return MessageResponse(message=f"Ended {count} other session{'' if count == 1 else 's'}")


@router.get("/status", response_model=AuthStatusResponse)
async def auth_status(db: AsyncSession = Depends(get_db)) -> AuthStatusResponse:
    """Check authentication system status.

    Returns whether the system has been initialized (has users)
    and whether registration is open (first user not yet created). It does
    not say how many users there are.
    """
    user_count = await _get_user_count(db)

    return AuthStatusResponse(
        initialized=user_count > 0,
        registration_open=user_count == 0,
    )
