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
