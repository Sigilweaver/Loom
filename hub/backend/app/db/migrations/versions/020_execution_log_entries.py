"""Execution step logs.

``execution_log_entries`` holds the Hub's record of each step of a run
(queued, claimed, sent to the Server, finished, outputs stored), so the run
log can be read back after the run and survives a restart. Deleting an
execution deletes its entries.

Revision ID: 020
Revises: 019
Create Date: 2026-12-12
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "020"
down_revision = "019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "execution_log_entries",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column(
            "execution_id",
            UUID(as_uuid=True),
            sa.ForeignKey("executions.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("timestamp", sa.DateTime(timezone=True), nullable=False),
        sa.Column("level", sa.String(10), nullable=False),
        sa.Column("step", sa.String(50), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("tool_id", sa.String(255), nullable=True),
        sa.Column("details", JSONB(), nullable=False),
        sa.CheckConstraint(
            "level IN ('info', 'warning', 'error')", name="ck_execution_log_entries_level"
        ),
    )
    op.create_index(
        "idx_execution_log_entries_execution",
        "execution_log_entries",
        ["execution_id", "id"],
    )


def downgrade() -> None:
    op.drop_index("idx_execution_log_entries_execution", table_name="execution_log_entries")
    op.drop_table("execution_log_entries")
