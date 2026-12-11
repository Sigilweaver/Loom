"""Personal API tokens: long-lived credentials for scripts and automation.

A token looks like ``lhub_<43 random characters>``. Hub stores only its
SHA-256 hash (as with sessions, the token has enough entropy that a fast
hash is safe) and its first characters for display. A token acts as its
user with the user's current role; it is refused once it expires or while
the user is disabled. A "read" token may only make GET, HEAD and OPTIONS
requests. No token can manage the account itself (its password, sessions
or tokens): that needs a password sign-in.
"""

import secrets
from datetime import UTC, datetime
from typing import Optional

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ApiToken, User
from app.domain.auth.sessions import SessionInfo, hash_token

API_TOKEN_PREFIX = "lhub_"
TOKEN_BYTES = 32
DISPLAY_PREFIX_LENGTH = 12
SCOPES = ("read", "write")
MAX_LIFETIME_DAYS = 365
MAX_TOKENS_PER_USER = 50


def generate_api_token() -> str:
    """A new random token, prefixed so it is recognisable in logs and leaks."""
    return API_TOKEN_PREFIX + secrets.token_urlsafe(TOKEN_BYTES)


def is_api_token(token: str) -> bool:
    return token.startswith(API_TOKEN_PREFIX)


async def validate_api_token(db: AsyncSession, token: str) -> Optional[SessionInfo]:
    """Return the identity a token acts as, or None if it is not valid now.

    Also records when the token was last used.
    """
    now = datetime.now(UTC)
    row = (
        await db.execute(
            select(ApiToken, User)
            .join(User, ApiToken.user_id == User.id)
            .where(ApiToken.token_hash == hash_token(token))
            .where(ApiToken.expires_at > now)
            .where(User.disabled_at.is_(None))
        )
    ).first()
    if row is None:
        return None
    api_token, user = row[0], row[1]
    await db.execute(
        update(ApiToken).where(ApiToken.id == api_token.id).values(last_used_at=now)
    )
    await db.commit()
    return SessionInfo(
        session_id=api_token.id,
        user_id=user.id,
        username=user.username,
        role=user.role,
        created_at=api_token.created_at,
        expires_at=api_token.expires_at,
        last_used_at=now,
        auth_kind="api_token",
        token_scope=api_token.scope,
    )
