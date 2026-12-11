"""Key workflow, schedule and execution ownership by user id.

Ownership was a username string (workflows.uploaded_by, schedules.created_by,
executions.triggered_by). Renaming a user cut them off from their own
workflows, and a new account that reused a deleted user's name inherited that
user's workflows and schedules, including the identity scheduled runs execute
as.

Each table gains a nullable foreign key to users.id (ON DELETE SET NULL),
backfilled from the username that matches today. The username columns stay as
display labels. Scheduled executions take their schedule's owner, so owners
can see their own scheduled runs.

Revision ID: 012
Revises: 011
Create Date: 2026-12-11
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "012"
down_revision = "011"
branch_labels = None
depends_on = None

# table, new id column, username column it is backfilled from, extra filter.
# A scheduled execution's label is "scheduler", which must never match a
# user who happens to have that name.
_OWNER_COLUMNS = [
    ("workflows", "uploaded_by_id", "uploaded_by", ""),
    ("schedules", "created_by_id", "created_by", ""),
    ("executions", "triggered_by_id", "triggered_by", "AND t.trigger_type <> 'scheduled'"),
]


def upgrade() -> None:
    for table, column, _, _ in _OWNER_COLUMNS:
        op.add_column(table, sa.Column(column, UUID(as_uuid=True), nullable=True))
        op.create_foreign_key(
            f"{table}_{column}_fkey",
            table,
            "users",
            [column],
            ["id"],
            ondelete="SET NULL",
        )
        op.create_index(f"ix_{table}_{column}", table, [column])

    for table, column, username_column, extra in _OWNER_COLUMNS:
        op.execute(
            f"UPDATE {table} t SET {column} = u.id FROM users u "
            f"WHERE u.username = t.{username_column} {extra}"
        )

    # Scheduled runs belong to the schedule's owner, not to "scheduler".
    op.execute(
        "UPDATE executions e SET triggered_by_id = s.created_by_id "
        "FROM schedules s "
        "WHERE e.schedule_id = s.id AND e.trigger_type = 'scheduled'"
    )


def downgrade() -> None:
    for table, column, _, _ in reversed(_OWNER_COLUMNS):
        op.drop_index(f"ix_{table}_{column}", table_name=table)
        op.drop_constraint(f"{table}_{column}_fkey", table, type_="foreignkey")
        op.drop_column(table, column)
