"""Link users to an OpenID Connect provider account.

``users.oidc_subject`` holds the provider's issuer and subject (``sub``) as
``issuer|sub`` for an account that signs in with single sign-on. It is the
only key a sign-in is matched on, so it is unique. Accounts that only use a
password leave it null.

Revision ID: 017
Revises: 016
Create Date: 2026-12-11
"""

import sqlalchemy as sa
from alembic import op

revision = "017"
down_revision = "016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("oidc_subject", sa.String(length=512), nullable=True))
    op.create_unique_constraint("uq_users_oidc_subject", "users", ["oidc_subject"])


def downgrade() -> None:
    op.drop_constraint("uq_users_oidc_subject", "users", type_="unique")
    op.drop_column("users", "oidc_subject")
