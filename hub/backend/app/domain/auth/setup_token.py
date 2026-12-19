"""The setup token that guards a new Hub's first account.

A Hub with no users makes its first registered account the Owner. Without a
secret, whoever reaches a freshly started Hub first could claim it. So while
the user table is empty, registration also needs this token, which only
someone who can read Hub's configuration or log has.

The token is ``SETUP_TOKEN`` when that is set (the Docker entrypoint also
reads it from ``SETUP_TOKEN_FILE``). Otherwise it is derived from
``SESSION_SECRET``, so it stays the same across restarts and is the same in
every Hub process that shares the secret. Hub logs it at startup while there
are no users, and ``hub setup-token`` prints it. Once the Owner exists the
token is not asked for again.
"""

import hashlib
import hmac
import logging

from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import settings
from app.db.models import User

logger = logging.getLogger(__name__)

# Changing this label changes every derived token.
_DERIVATION_LABEL = b"sigilweaver-loom-hub/first-run-setup-token/v1"

# A configured token shorter than this is refused: it guards the Owner account.
MIN_SETUP_TOKEN_LENGTH = 16

# The value in the example .env files, which is as public as an empty one.
_PLACEHOLDER = "CHANGE_ME_IN_PRODUCTION"

_TOKEN_RECIPE = 'python3 -c "import secrets; print(secrets.token_urlsafe(32))"'


def setup_token_problem() -> str | None:
    """Why ``SETUP_TOKEN`` cannot be used as set, or None when it can."""
    configured = settings.setup_token.strip()
    if configured and len(configured) < MIN_SETUP_TOKEN_LENGTH:
        return (
            f"SETUP_TOKEN is {len(configured)} characters long; it must be at least "
            f"{MIN_SETUP_TOKEN_LENGTH}. Generate one with: {_TOKEN_RECIPE}, or leave "
            "SETUP_TOKEN unset to derive it from SESSION_SECRET"
        )
    return None


def derived_token_unknown() -> str | None:
    """Why the setup token cannot be worked out here, or None when it can.

    With no ``SETUP_TOKEN``, the token comes from ``SESSION_SECRET``. When that
    is empty or the placeholder, a running Hub either refused to start or
    (with ``ALLOW_INSECURE_DEFAULTS``) made up a secret of its own, so a token
    derived here would not be the one it accepts.
    """
    if settings.setup_token.strip():
        return None
    if settings.session_secret.strip() in ("", _PLACEHOLDER):
        return (
            "SETUP_TOKEN is not set and SESSION_SECRET is empty or still "
            f"{_PLACEHOLDER}, so the setup token cannot be worked out. Set "
            "SESSION_SECRET (with the Docker Compose files, run docker/init-secrets.sh; "
            f"otherwise generate one with: {_TOKEN_RECIPE}) or set SETUP_TOKEN, and "
            "restart Hub. A Hub started with ALLOW_INSECURE_DEFAULTS=1 logs its "
            "setup token at startup instead."
        )
    return None


def setup_token() -> str:
    """The token the first registration must present."""
    configured = settings.setup_token.strip()
    if configured:
        return configured
    digest = hmac.new(
        settings.session_secret.encode(), _DERIVATION_LABEL, hashlib.sha256
    ).hexdigest()
    # 128 bits, in groups that are easy to read off a log line.
    return "-".join(digest[i : i + 8] for i in range(0, 32, 8))


def setup_token_matches(candidate: str | None) -> bool:
    """Whether ``candidate`` is the setup token, compared in constant time."""
    if not candidate:
        return False
    return hmac.compare_digest(candidate.strip().encode(), setup_token().encode())


def setup_token_message(token: str) -> str:
    """The log line that hands the token to whoever runs Hub."""
    return (
        "First run: this Hub has no Owner yet. Create the Owner account in a "
        "browser with the setup token, or run "
        "'docker compose run --rm hub create-owner'. The token is needed only "
        f"until the Owner exists. Setup token: {token}"
    )


async def announce_setup_token(session_maker: async_sessionmaker[AsyncSession]) -> None:
    """Log the setup token when the Hub has no users yet."""
    try:
        async with session_maker() as db:
            users = (await db.execute(select(func.count()).select_from(User))).scalar_one()
    except SQLAlchemyError:
        logger.warning("Could not check whether this Hub has users yet", exc_info=True)
        return
    if users == 0:
        logger.warning(setup_token_message(setup_token()))
