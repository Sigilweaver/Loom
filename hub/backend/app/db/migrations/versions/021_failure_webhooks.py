"""Failure notification webhooks.

``notification_settings`` holds one Hub-wide webhook for failed runs,
``schedule_webhooks`` a schedule's own webhook, and ``webhook_deliveries``
the recent delivery log. Every webhook starts switched off.

Revision ID: 021
Revises: 020
Create Date: 2026-12-12
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "021"
down_revision = "020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "notification_settings",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("webhook_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("webhook_url", sa.Text(), nullable=True),
        sa.Column("webhook_secret_encrypted", sa.Text(), nullable=True),
        sa.Column("updated_by", sa.String(255), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_notification_settings_singleton"),
    )
    op.create_table(
        "schedule_webhooks",
        sa.Column(
            "schedule_id",
            UUID(as_uuid=True),
            sa.ForeignKey("schedules.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("url", sa.Text(), nullable=False),
        sa.Column("secret_encrypted", sa.Text(), nullable=True),
        sa.Column("updated_by", sa.String(255), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "webhook_deliveries",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("scope", sa.String(10), nullable=False),
        sa.Column(
            "schedule_id",
            UUID(as_uuid=True),
            sa.ForeignKey("schedules.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column(
            "execution_id",
            UUID(as_uuid=True),
            sa.ForeignKey("executions.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("event", sa.String(50), nullable=False),
        sa.Column("target", sa.Text(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("http_status", sa.Integer(), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("duration_ms", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("scope IN ('global', 'schedule')", name="ck_webhook_deliveries_scope"),
        sa.CheckConstraint(
            "status IN ('delivered', 'failed', 'blocked')", name="ck_webhook_deliveries_status"
        ),
    )
    op.create_index(
        "idx_webhook_deliveries_scope_created", "webhook_deliveries", ["scope", "created_at"]
    )
    op.create_index(
        "idx_webhook_deliveries_schedule_created",
        "webhook_deliveries",
        ["schedule_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("idx_webhook_deliveries_schedule_created", table_name="webhook_deliveries")
    op.drop_index("idx_webhook_deliveries_scope_created", table_name="webhook_deliveries")
    op.drop_table("webhook_deliveries")
    op.drop_table("schedule_webhooks")
    op.drop_table("notification_settings")
