"""Allow at most one Owner.

The first account to register becomes the Owner. Registration counted users
and then inserted, so two first registrations at the same moment could both
see an empty Hub and both become Owner. A partial unique index over
``users.role`` where it is ``'owner'`` makes the database refuse the second.

A Hub that already has more than one Owner is left as it is and the upgrade
stops: choosing which account keeps the role is for an administrator.

Revision ID: 019
Revises: 018
Create Date: 2026-12-11
"""

import sqlalchemy as sa
from alembic import op

revision = "019"
down_revision = "018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    owners = op.get_bind().execute(
        sa.text("SELECT username FROM users WHERE role = 'owner' ORDER BY created_at")
    ).scalars().all()
    if len(owners) > 1:
        raise RuntimeError(
            "Migration 019 found more than one Owner: "
            + ", ".join(owners)
            + ". Change all but one of them to another role in the database, "
            "then run the upgrade again."
        )
    op.create_index(
        "uq_users_single_owner",
        "users",
        ["role"],
        unique=True,
        postgresql_where=sa.text("role = 'owner'"),
    )


def downgrade() -> None:
    op.drop_index("uq_users_single_owner", table_name="users")
