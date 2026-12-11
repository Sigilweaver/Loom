"""Single sign-on with an OpenID Connect provider.

See ``app.domain.auth.oidc`` for the flow. These routes only run it: they
send the browser to the provider, take it back, find or create the account,
and start a cookie session like a password sign-in does.
"""

import hmac
import logging
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.config import settings as _rl_settings
from app.db.database import get_db
from app.db.models import User
from app.domain.audit import AuditService
from app.domain.audit.requests import client_context
from app.domain.auth import oidc
from app.domain.auth.cookies import set_session_cookies
from app.domain.auth.roles import Role
from app.domain.auth.sessions import SessionManager
from app.middleware.rate_limit import limiter as _rl

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth/oidc")


class OidcConfigResponse(BaseModel):
    """Whether the sign-in page should offer single sign-on."""

    enabled: bool
    label: str


@router.get("/config", response_model=OidcConfigResponse)
async def oidc_config() -> OidcConfigResponse:
    return OidcConfigResponse(enabled=oidc.enabled(), label=settings.oidc_button_label)


def _to_login_page(code: str) -> RedirectResponse:
    response = RedirectResponse(f"/login?sso_error={code}", status_code=303)
    response.delete_cookie(oidc.STATE_COOKIE, path=oidc.STATE_COOKIE_PATH)
    return response


@router.get("/login", response_class=RedirectResponse, status_code=303)
@_rl.limit(_rl_settings.rate_limit_login)
async def oidc_login(request: Request) -> RedirectResponse:
    """Send the browser to the provider's sign-in page."""
    if not oidc.enabled():
        return _to_login_page("not_enabled")
    try:
        found = await oidc.provider()
    except oidc.OidcError as exc:
        logger.warning("OIDC sign-in could not start: %s", exc)
        return _to_login_page(exc.code)
    login = oidc.new_login_state()
    response = RedirectResponse(oidc.authorization_url(found, login), status_code=303)
    response.set_cookie(
        oidc.STATE_COOKIE,
        oidc.encode_state_cookie(login),
        max_age=oidc.STATE_MAX_AGE_SECONDS,
        path=oidc.STATE_COOKIE_PATH,
        httponly=True,
        secure=settings.session_cookie_secure,
        # Lax, not Strict: the provider sends the browser back here with a
        # top-level GET from its own site, which a Strict cookie would miss.
        samesite="lax",
    )
    return response


async def _audit(
    db: AsyncSession,
    request: Request,
    event_type: str,
    *,
    actor_type: str,
    actor_identity: str,
    actor_id: Any = None,
    details: dict[str, object] | None = None,
) -> None:
    client_ip, user_agent = client_context(request)
    await AuditService(db).log_event(
        event_type=event_type,
        actor_type=actor_type,
        actor_identity=actor_identity[:255],
        actor_id=actor_id,
        auth_method="oidc",
        client_ip=client_ip,
        user_agent=user_agent,
        details=details,
    )


async def _refuse(
    db: AsyncSession, request: Request, code: str, identity: str, detail: str = ""
) -> RedirectResponse:
    """Record a failed single sign-on and send the browser back to the sign-in page."""
    details: dict[str, object] = {"reason": code}
    if detail:
        details["detail"] = detail[:500]
    await _audit(
        db,
        request,
        "auth.login_failed",
        actor_type="anonymous",
        actor_identity=identity or "oidc",
        details=details,
    )
    await db.commit()
    return _to_login_page(code)


@router.get("/callback", response_class=RedirectResponse, status_code=303)
@_rl.limit(_rl_settings.rate_limit_login)
async def oidc_callback(request: Request, db: AsyncSession = Depends(get_db)) -> RedirectResponse:
    """Finish a sign-in: check the provider's answer and start a session."""
    if not oidc.enabled():
        return _to_login_page("not_enabled")
    params = request.query_params
    if "error" in params:
        # The provider refused, or the person cancelled. Its error code is a
        # short registered word; the description is free text and is kept
        # only in the audit log.
        return await _refuse(
            db, request, "provider_refused", "", f"{params.get('error', '')[:100]}"
        )
    try:
        login = oidc.decode_state_cookie(request.cookies.get(oidc.STATE_COOKIE))
    except oidc.OidcError as exc:
        return await _refuse(db, request, exc.code, "")
    state = params.get("state", "")
    code = params.get("code", "")
    # The state must be the one this browser was sent off with, so a sign-in
    # started by someone else cannot be finished in this browser.
    if not state or not hmac.compare_digest(state, login.state):
        return await _refuse(db, request, "state_mismatch", "")
    if not code:
        return await _refuse(db, request, "code_missing", "")
    try:
        found = await oidc.provider()
        id_token = await oidc.exchange_code(found, code, login)
        claims = await oidc.verify_id_token(found, id_token, login)
    except oidc.OidcError as exc:
        logger.warning("OIDC sign-in failed: %s", exc)
        return await _refuse(db, request, exc.code, "", str(exc))

    subject = oidc.subject_key(found.issuer, str(claims["sub"]))
    user = (
        await db.execute(select(User).where(User.oidc_subject == subject))
    ).scalar_one_or_none()
    claimed_name = oidc.username_from_claims(claims) or ""

    if user is None:
        result = await _create_user(db, request, subject, claims, claimed_name)
        if isinstance(result, RedirectResponse):
            return result
        user = result
    elif user.disabled_at is not None:
        return await _refuse(db, request, "account_disabled", user.username)
    else:
        await _sync_role(db, request, user, claims)

    user.last_login = datetime.now(UTC)
    await _audit(
        db,
        request,
        "auth.login_succeeded",
        actor_type="user",
        actor_identity=user.username,
        actor_id=user.id,
    )
    token = await SessionManager(db).create_session(
        user=user,
        user_agent=request.headers.get("User-Agent"),
        ip_address=request.client.host if request.client else None,
    )
    response = RedirectResponse("/", status_code=303)
    response.delete_cookie(oidc.STATE_COOKIE, path=oidc.STATE_COOKIE_PATH)
    set_session_cookies(response, token)
    return response


async def _create_user(
    db: AsyncSession,
    request: Request,
    subject: str,
    claims: dict[str, Any],
    username: str,
) -> User | RedirectResponse:
    """Make an account for a provider user Hub has not seen."""
    if not settings.oidc_allow_signup:
        return await _refuse(db, request, "signup_disabled", username)
    owner_count = select(func.count()).select_from(User).where(User.role == Role.OWNER.value)
    owners = (await db.execute(owner_count)).scalar_one()
    if owners == 0:
        # The first account is the Owner and is made on the setup page with
        # a password, so a provider account cannot claim the Hub.
        return await _refuse(db, request, "setup_required", username)
    if not username:
        return await _refuse(db, request, "username_missing", "")
    taken = (
        await db.execute(select(User.id).where(User.username == username))
    ).scalar_one_or_none()
    if taken is not None:
        # Never link to an existing account by name: anyone who can choose
        # their username at the provider could take that account over.
        return await _refuse(db, request, "username_taken", username)
    role = oidc.role_from_claims(claims) or Role.USER.value
    user = User(
        username=username,
        password_hash=oidc.NO_PASSWORD,
        role=role,
        oidc_subject=subject,
    )
    db.add(user)
    await db.flush()
    await _audit(
        db,
        request,
        "auth.registered",
        actor_type="user",
        actor_identity=user.username,
        actor_id=user.id,
        details={
            "user_id": str(user.id),
            "username": user.username,
            "role": role,
            "first_user": False,
            "method": "oidc",
        },
    )
    return user


async def _sync_role(
    db: AsyncSession, request: Request, user: User, claims: dict[str, Any]
) -> None:
    """Follow the provider's role claim, when one is configured."""
    role = oidc.role_from_claims(claims)
    if role is None or role == user.role or user.role == Role.OWNER.value:
        # The Owner is never changed from outside Hub.
        return
    old = user.role
    user.role = role
    await _audit(
        db,
        request,
        "user.updated",
        actor_type="system",
        actor_identity="oidc-role-sync",
        details={
            "user_id": str(user.id),
            "username": user.username,
            "fields": ["role"],
            "role_from": old,
            "role_to": role,
        },
    )
