"""Stop storing Server auth tokens as plain text.

``servers.auth_token`` held each Server's token in the clear, so a database
dump or read-only SQL access gave away every Server's identity. The token is
used in both directions: a Server presents it to Hub, and Hub presents it to
the Server. So it is replaced by two columns:

- ``auth_token_hash``: the SHA-256 hex digest, which Hub looks a Server up by
  (as it does for session and API tokens).
- ``auth_token_encrypted``: the token encrypted with Fernet under
  CONNECTION_ENCRYPTION_KEY, the key that already encrypts connection
  credentials. Hub decrypts it only to call the Server.

Existing tokens are converted in place, so registered Servers keep working.
An empty token was never a usable identity and becomes null. The upgrade needs
CONNECTION_ENCRYPTION_KEY when any Server has a token, and refuses to run
without a valid one rather than drop those tokens.

The downgrade decrypts the tokens back into ``auth_token``, with the same key,
because the code of 017 needs the plain token both to recognise a Server and
to call it; a downgrade that kept only hashes would leave every Server
unusable. It refuses to run, and changes nothing, when a token can't be
decrypted.

Revision ID: 018
Revises: 017
Create Date: 2026-12-11
"""

import hashlib

import sqlalchemy as sa
from alembic import op
from cryptography.fernet import Fernet, InvalidToken

from app.config import settings

revision = "018"
down_revision = "017"
branch_labels = None
depends_on = None


def _fernet(direction: str) -> Fernet:
    key = settings.connection_encryption_key
    if not key:
        raise RuntimeError(
            f"Migration 018 {direction} needs CONNECTION_ENCRYPTION_KEY: servers "
            "have auth tokens to convert. Set the key Hub runs with and retry."
        )
    try:
        return Fernet(key.encode())
    except Exception as e:
        raise RuntimeError(
            f"Migration 018 {direction}: CONNECTION_ENCRYPTION_KEY is not a valid "
            f"Fernet key ({e})."
        ) from e


def upgrade() -> None:
    op.add_column("servers", sa.Column("auth_token_hash", sa.String(64), nullable=True))
    op.add_column("servers", sa.Column("auth_token_encrypted", sa.Text(), nullable=True))

    conn = op.get_bind()
    rows = conn.execute(
        sa.text(
            "SELECT id, auth_token FROM servers "
            "WHERE auth_token IS NOT NULL AND auth_token <> ''"
        )
    ).all()
    if rows:
        fernet = _fernet("upgrade")
        for server_id, token in rows:
            conn.execute(
                sa.text(
                    "UPDATE servers SET auth_token_hash = :hash, "
                    "auth_token_encrypted = :encrypted WHERE id = :id"
                ),
                {
                    "id": server_id,
                    "hash": hashlib.sha256(token.encode()).hexdigest(),
                    "encrypted": fernet.encrypt(token.encode()).decode(),
                },
            )

    op.drop_column("servers", "auth_token")
    op.create_index("ix_servers_auth_token_hash", "servers", ["auth_token_hash"])
    op.create_check_constraint(
        "ck_servers_auth_token_forms",
        "servers",
        "(auth_token_hash IS NULL) = (auth_token_encrypted IS NULL)",
    )


def downgrade() -> None:
    op.add_column("servers", sa.Column("auth_token", sa.String(255), nullable=True))

    conn = op.get_bind()
    rows = conn.execute(
        sa.text(
            "SELECT id, name, auth_token_encrypted FROM servers "
            "WHERE auth_token_encrypted IS NOT NULL"
        )
    ).all()
    if rows:
        fernet = _fernet("downgrade")
        for server_id, name, encrypted in rows:
            try:
                token = fernet.decrypt(encrypted.encode()).decode()
            except InvalidToken:
                raise RuntimeError(
                    f"Migration 018 downgrade: the auth token of server {name!r} "
                    "can't be decrypted with CONNECTION_ENCRYPTION_KEY."
                ) from None
            conn.execute(
                sa.text("UPDATE servers SET auth_token = :token WHERE id = :id"),
                {"id": server_id, "token": token},
            )

    op.drop_constraint("ck_servers_auth_token_forms", "servers", type_="check")
    op.drop_index("ix_servers_auth_token_hash", table_name="servers")
    op.drop_column("servers", "auth_token_encrypted")
    op.drop_column("servers", "auth_token_hash")
