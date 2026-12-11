"""Lock an account for a while after repeated wrong passwords.

``users.failed_login_count`` counts wrong passwords since the last
successful sign-in or lock. When it reaches the configured threshold,
``users.locked_until`` is set and the count starts again from zero. Until
that time passes, sign-in is refused even with the right password. An
admin can unlock the account early, and a password reset unlocks it too.

Revision ID: 015
Revises: 014
Create Date: 2026-12-11
"""

import sqlalchemy as sa
from alembic import op

revision = "015"
down_revision = "014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("failed_login_count", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "users", sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("users", "locked_until")
    op.drop_column("users", "failed_login_count")
