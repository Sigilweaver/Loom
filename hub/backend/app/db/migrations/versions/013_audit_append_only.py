"""Make audit_events append-only at the database.

The application never updates or deletes audit rows, and the hash chain
detects tampering after the fact. This trigger refuses UPDATE and DELETE on
audit_events outright, so a bug or a stray statement cannot rewrite history.

It is a row trigger, and row triggers do not fire on TRUNCATE, which keeps
working (tests and deliberate resets rely on it). A role that owns the table
can still drop the trigger; this guards against mistakes and casual tampering,
not against the database owner.

Revision ID: 013
Revises: 012
Create Date: 2026-12-11
"""

from alembic import op

revision = "013"
down_revision = "012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE FUNCTION audit_events_append_only() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'audit_events is append-only: % is not allowed', TG_OP
                USING ERRCODE = 'insufficient_privilege';
        END;
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER audit_events_append_only
        BEFORE UPDATE OR DELETE ON audit_events
        FOR EACH ROW EXECUTE FUNCTION audit_events_append_only()
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS audit_events_append_only ON audit_events")
    op.execute("DROP FUNCTION IF EXISTS audit_events_append_only()")
