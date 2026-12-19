"""Where a database's schema stands against the migrations this build ships.

Used by the readiness check, by ``hub db-status`` and by the startup check
that stops an older Hub from running against a database a newer Hub migrated.
"""

from functools import lru_cache
from pathlib import Path

from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"

# Schema states, as the readiness check reports them.
OK = "ok"  # at this build's newest migration
PENDING = "pending"  # migrations this build ships have not run yet
AHEAD = "ahead"  # migrated by a newer build, as after a rollback
MISSING = "missing"  # no migration has ever run


@lru_cache(maxsize=1)
def migration_heads() -> frozenset[str]:
    """The newest migration revisions this build ships."""
    return frozenset(ScriptDirectory(str(MIGRATIONS_DIR)).get_heads())


@lru_cache(maxsize=1)
def known_revisions() -> frozenset[str]:
    """Every migration revision this build ships."""
    script = ScriptDirectory(str(MIGRATIONS_DIR))
    return frozenset(rev.revision for rev in script.walk_revisions())


def schema_state(applied: frozenset[str] | None) -> str:
    """Classify the applied revisions; ``None`` when alembic_version is absent."""
    if applied is None:
        return MISSING
    if applied == migration_heads():
        return OK
    if applied <= known_revisions():
        return PENDING
    return AHEAD


async def applied_revisions(db: AsyncSession | AsyncConnection) -> frozenset[str] | None:
    """The revisions recorded in the database, or ``None`` if none ever ran."""
    exists = (
        await db.execute(text("SELECT to_regclass('public.alembic_version') IS NOT NULL"))
    ).scalar()
    if not exists:
        return None
    rows = (await db.execute(text("SELECT version_num FROM alembic_version"))).scalars()
    return frozenset(rows.all())
