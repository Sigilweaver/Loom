"""Let admins disable an account without deleting it.

``users.disabled_at`` is null for an active account. While it is set, the
account cannot sign in, its sessions are refused, and its runs do not start.
Re-enabling clears it. Deleting stays available, but it removes the user's
history from their workflows and schedules; disabling keeps everything.

Revision ID: 014
Revises: 013
Create Date: 2026-12-11
"""

import sqlalchemy as sa
from alembic import op

revision = "014"
down_revision = "013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users", sa.Column("disabled_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("users", "disabled_at")
