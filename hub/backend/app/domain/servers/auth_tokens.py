"""A registered Server's auth token, kept hashed and encrypted at rest.

The token works in both directions:

- The Server presents it to Hub: when it registers (Hub tells Servers apart by
  it) and as the bearer token on ``/internal/authorize``. Hub only has to
  recognise it, so it looks the Server up by a SHA-256 hash, the same hash it
  keeps for session and API tokens.
- Hub presents it to the Server as a bearer token for health checks and the
  connection list. Hub needs the token itself for that, so it also keeps a
  copy encrypted with CONNECTION_ENCRYPTION_KEY, as it does for connection
  credentials, and decrypts it only to build the request.

Neither form is ever returned by the API, logged or written to the audit log.
"""

import hmac
import logging

from cryptography.fernet import InvalidToken

from app.db.models import Server
from app.domain.auth.sessions import hash_token
from app.domain.connections.store import EncryptionKeyError, connection_fernet

logger = logging.getLogger(__name__)


def hash_server_token(token: str) -> str:
    """The hash Hub stores, and looks a Server up by, for this token."""
    return hash_token(token)


def set_server_auth_token(server: Server, token: str | None) -> None:
    """Store a new token on ``server``; an empty or missing token clears it."""
    if not token:
        server.auth_token_hash = None
        server.auth_token_encrypted = None
        return
    server.auth_token_hash = hash_server_token(token)
    server.auth_token_encrypted = connection_fernet().encrypt(token.encode()).decode()


def server_token_matches(server: Server, token: str) -> bool:
    """Whether ``token`` is ``server``'s token, compared in constant time."""
    if not token or not server.auth_token_hash:
        return False
    return hmac.compare_digest(server.auth_token_hash, hash_server_token(token))


def server_auth_token(server: Server) -> str | None:
    """The token Hub presents to ``server``, or None if it has none.

    Returns None, and logs why, when the stored copy can't be decrypted
    (CONNECTION_ENCRYPTION_KEY changed or is missing). The Server then gets a
    request without a token, which a Server that checks one refuses.
    """
    encrypted = server.auth_token_encrypted
    if not encrypted:
        return None
    try:
        return connection_fernet().decrypt(encrypted.encode()).decode()
    except (InvalidToken, EncryptionKeyError):
        logger.error(
            "Cannot decrypt the auth token of server %s; check "
            "CONNECTION_ENCRYPTION_KEY or set the token again",
            server.name,
        )
        return None
