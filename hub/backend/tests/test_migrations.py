"""The migrated schema matches the models, and individual migrations behave."""

import asyncio
import hashlib
import json
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from app.db.models import Base, Server
from app.domain.servers.auth_tokens import server_auth_token, server_token_matches
from tests.conftest import _DB_URL_PREFIX, admin_engine

BACKEND_DIR = Path(__file__).resolve().parent.parent


@pytest.fixture
async def scratch_db():
    name = f"sigilweaver_loom_hub_mig_{uuid.uuid4().hex[:8]}"
    async with admin_engine.connect() as conn:
        await conn.execute(text(f"CREATE DATABASE {name}"))
    url = f"{_DB_URL_PREFIX}/{name}"
    engine = create_async_engine(url, poolclass=NullPool)

    async def alembic(
        *args: str, env: dict[str, str] | None = None
    ) -> subprocess.CompletedProcess[str]:
        return await asyncio.to_thread(
            subprocess.run,
            [sys.executable, "-m", "alembic", *args],
            cwd=BACKEND_DIR,
            env={**os.environ, "DATABASE_URL": url, **(env or {})},
            capture_output=True,
            text=True,
        )

    try:
        yield engine, alembic
    finally:
        await engine.dispose()
        async with admin_engine.connect() as conn:
            await conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))


async def test_migrations_match_models(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "head")).returncode == 0

    def diff(sync_conn):
        ctx = MigrationContext.configure(sync_conn, opts={"compare_type": True})
        return compare_metadata(ctx, Base.metadata)

    async with engine.connect() as conn:
        assert await conn.run_sync(diff) == []


async def test_011_backfills_model_defaults(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "010")).returncode == 0
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO groups (id, name, description, created_by, created_at, updated_at) "
                "VALUES (gen_random_uuid(), 'g', NULL, 'test', now(), now())"
            )
        )
    assert (await alembic("upgrade", "011")).returncode == 0
    async with engine.connect() as conn:
        assert (await conn.execute(text("SELECT description FROM groups"))).scalar() == ""
    assert (await alembic("downgrade", "010")).returncode == 0


async def test_011_refuses_to_rewrite_audit_details(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "010")).returncode == 0
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO audit_events (id, timestamp, event_type, actor_type, "
                "actor_identity, details, event_hash, hash_version) VALUES "
                "(gen_random_uuid(), now(), 'x', 'user', 'u', NULL, 'h', 2)"
            )
        )
    result = await alembic("upgrade", "011")
    assert result.returncode != 0
    assert "audit_events.details (1 row(s))" in result.stderr
    async with engine.connect() as conn:
        version = (await conn.execute(text("SELECT version_num FROM alembic_version"))).scalar()
    assert version == "010"


async def test_012_backfills_owner_ids(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "011")).returncode == 0
    alice, scheduler_user = uuid.uuid4(), uuid.uuid4()
    async with engine.begin() as conn:
        # A user literally named "scheduler" must not be given scheduled runs.
        for user_id, name in [(alice, "alice"), (scheduler_user, "scheduler")]:
            await conn.execute(
                text(
                    "INSERT INTO users (id, username, password_hash, role, created_at) "
                    "VALUES (:id, :name, 'x', 'user', now())"
                ),
                {"id": user_id, "name": name},
            )
        await conn.execute(
            text(
                "INSERT INTO workflows (id, name, description, author, workflow_id, "
                "folder_path, tags, file_path, checksum, uploaded_by, created_at, updated_at) "
                "VALUES ('00000000-0000-0000-0000-0000000000a1', 'w', '', '', 'w', '/', '', "
                "'p', 'c', 'alice', now(), now()), "
                "('00000000-0000-0000-0000-0000000000a2', 'w2', '', '', 'w2', '/', '', "
                "'p', 'c', 'gone', now(), now())"
            )
        )
        await conn.execute(
            text(
                "INSERT INTO servers (id, name, endpoint_url, status, created_by, created_at) "
                "VALUES ('00000000-0000-0000-0000-0000000000b1', 's', 'http://s', 'online', "
                "'alice', now())"
            )
        )
        await conn.execute(
            text(
                "INSERT INTO schedules (id, workflow_id, cron_expression, timezone, enabled, "
                "created_by, created_at) VALUES ('00000000-0000-0000-0000-0000000000c1', "
                "'00000000-0000-0000-0000-0000000000a1', '* * * * *', 'UTC', true, 'alice', now())"
            )
        )
        await conn.execute(
            text(
                "INSERT INTO executions (id, workflow_id, server_id, trigger_type, triggered_by, "
                "schedule_id, status, queued_at) VALUES "
                "('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', "
                "'00000000-0000-0000-0000-0000000000b1', 'manual', 'alice', NULL, "
                "'completed', now()), "
                "('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1', "
                "'00000000-0000-0000-0000-0000000000b1', 'scheduled', 'scheduler', "
                "'00000000-0000-0000-0000-0000000000c1', 'completed', now())"
            )
        )
    assert (await alembic("upgrade", "012")).returncode == 0
    async with engine.connect() as conn:
        workflows = dict(
            (await conn.execute(text("SELECT name, uploaded_by_id FROM workflows"))).all()
        )
        schedule_owner = (
            await conn.execute(text("SELECT created_by_id FROM schedules"))
        ).scalar_one()
        executions = dict(
            (await conn.execute(text("SELECT trigger_type, triggered_by_id FROM executions"))).all()
        )
    assert workflows == {"w": alice, "w2": None}
    assert schedule_owner == alice
    assert executions == {"manual": alice, "scheduled": alice}
    assert (await alembic("downgrade", "011")).returncode == 0


_INSERT_AUDIT_ROW = text(
    "INSERT INTO audit_events (id, timestamp, event_type, actor_type, "
    "actor_identity, details, event_hash, hash_version) VALUES "
    "(gen_random_uuid(), now(), 'x', 'user', 'u', '{}'::jsonb, 'h', 2)"
)


async def test_013_makes_audit_events_append_only(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "head")).returncode == 0

    async with engine.begin() as conn:
        await conn.execute(_INSERT_AUDIT_ROW)

    for statement in (
        "UPDATE audit_events SET event_type = 'rewritten'",
        "DELETE FROM audit_events",
    ):
        with pytest.raises(DBAPIError, match="append-only"):
            async with engine.begin() as conn:
                await conn.execute(text(statement))

    async with engine.connect() as conn:
        rows = (await conn.execute(text("SELECT event_type FROM audit_events"))).all()
    assert [r[0] for r in rows] == ["x"]

    # Row triggers do not fire on TRUNCATE, which stays available for resets.
    async with engine.begin() as conn:
        await conn.execute(text("TRUNCATE audit_events"))

    # The downgrade removes the trigger again.
    assert (await alembic("downgrade", "012")).returncode == 0
    async with engine.begin() as conn:
        await conn.execute(_INSERT_AUDIT_ROW)
        await conn.execute(text("DELETE FROM audit_events"))


async def test_014_adds_disabled_at_to_users(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "014")).returncode == 0
    column_query = text(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'users' AND column_name = 'disabled_at'"
    )
    async with engine.connect() as conn:
        assert (await conn.execute(column_query)).scalar() == "disabled_at"
    assert (await alembic("downgrade", "013")).returncode == 0
    async with engine.connect() as conn:
        assert (await conn.execute(column_query)).scalar() is None


async def test_015_adds_login_lockout_columns(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "014")).returncode == 0
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO users (id, username, password_hash, role, created_at) "
                "VALUES (gen_random_uuid(), 'existing', 'x', 'user', now())"
            )
        )
    assert (await alembic("upgrade", "015")).returncode == 0
    column_query = text(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'users' AND column_name IN ('failed_login_count', 'locked_until') "
        "ORDER BY column_name"
    )
    async with engine.connect() as conn:
        assert (await conn.execute(column_query)).scalars().all() == [
            "failed_login_count",
            "locked_until",
        ]
        # Existing users start with no wrong passwords and no lock.
        row = (
            await conn.execute(
                text(
                    "SELECT failed_login_count, locked_until FROM users "
                    "WHERE username = 'existing'"
                )
            )
        ).one()
        assert tuple(row) == (0, None)
    assert (await alembic("downgrade", "014")).returncode == 0
    async with engine.connect() as conn:
        assert (await conn.execute(column_query)).scalars().all() == []


async def test_016_adds_api_tokens_and_drops_api_key(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "016")).returncode == 0
    table_query = text("SELECT to_regclass('public.api_tokens') IS NOT NULL")
    api_key_query = text(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'users' AND column_name = 'api_key'"
    )
    async with engine.connect() as conn:
        assert (await conn.execute(table_query)).scalar() is True
        assert (await conn.execute(api_key_query)).scalar() is None
    assert (await alembic("downgrade", "015")).returncode == 0
    async with engine.connect() as conn:
        assert (await conn.execute(table_query)).scalar() is False
        assert (await conn.execute(api_key_query)).scalar() == "api_key"


async def test_017_adds_a_unique_oidc_subject(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "017")).returncode == 0
    insert = text(
        "INSERT INTO users (id, username, password_hash, role, created_at, oidc_subject) "
        "VALUES (gen_random_uuid(), :name, '!oidc', 'user', now(), 'https://idp|1')"
    )
    async with engine.begin() as conn:
        await conn.execute(insert, {"name": "first"})
    with pytest.raises(Exception, match="uq_users_oidc_subject"):
        async with engine.begin() as conn:
            await conn.execute(insert, {"name": "second"})
    assert (await alembic("downgrade", "016")).returncode == 0
    column_query = text(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'users' AND column_name = 'oidc_subject'"
    )
    async with engine.connect() as conn:
        assert (await conn.execute(column_query)).scalar() is None


async def _insert_legacy_servers(engine) -> None:
    async with engine.begin() as conn:
        for name, token in [("tokened", "legacy-plain-token"), ("none", None), ("empty", "")]:
            await conn.execute(
                text(
                    "INSERT INTO servers (id, name, endpoint_url, auth_token, status, "
                    "created_at, created_by) VALUES (gen_random_uuid(), :name, "
                    "'http://s.invalid', :token, 'unknown', now(), 'test')"
                ),
                {"name": name, "token": token},
            )


async def test_018_hashes_and_encrypts_existing_server_tokens(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "017")).returncode == 0
    await _insert_legacy_servers(engine)

    result = await alembic("upgrade", "018")
    assert result.returncode == 0, result.stderr
    async with engine.connect() as conn:
        rows = {
            r["name"]: r
            for r in (
                json.loads(row)
                for row in (
                    await conn.execute(text("SELECT row_to_json(s)::text FROM servers s"))
                ).scalars()
            )
        }
    assert "legacy-plain-token" not in json.dumps(rows)
    assert "auth_token" not in rows["tokened"]
    tokened = rows["tokened"]
    assert tokened["auth_token_hash"] == hashlib.sha256(b"legacy-plain-token").hexdigest()
    # The converted row works with Hub's own code: it recognises the Server
    # by its token and can present the token to it.
    server = Server(
        name="tokened",
        auth_token_hash=tokened["auth_token_hash"],
        auth_token_encrypted=tokened["auth_token_encrypted"],
    )
    assert server_token_matches(server, "legacy-plain-token")
    assert not server_token_matches(server, "legacy-plain-tokem")
    assert server_auth_token(server) == "legacy-plain-token"
    for name in ("none", "empty"):
        assert rows[name]["auth_token_hash"] is None
        assert rows[name]["auth_token_encrypted"] is None

    # The downgrade decrypts the tokens back for 017's code.
    assert (await alembic("downgrade", "017")).returncode == 0
    async with engine.connect() as conn:
        restored = dict(
            (await conn.execute(text("SELECT name, auth_token FROM servers"))).tuples().all()
        )
    assert restored == {"tokened": "legacy-plain-token", "none": None, "empty": None}


async def test_018_refuses_to_drop_tokens_without_the_key(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "017")).returncode == 0
    await _insert_legacy_servers(engine)

    result = await alembic("upgrade", "018", env={"CONNECTION_ENCRYPTION_KEY": ""})
    assert result.returncode != 0
    assert "needs CONNECTION_ENCRYPTION_KEY" in result.stderr
    async with engine.connect() as conn:
        version = (await conn.execute(text("SELECT version_num FROM alembic_version"))).scalar()
        token = (
            await conn.execute(text("SELECT auth_token FROM servers WHERE name = 'tokened'"))
        ).scalar()
    assert version == "017"
    assert token == "legacy-plain-token"


async def test_018_runs_without_the_key_when_no_server_has_a_token(scratch_db):
    _, alembic = scratch_db
    result = await alembic("upgrade", "018", env={"CONNECTION_ENCRYPTION_KEY": ""})
    assert result.returncode == 0, result.stderr


async def test_019_allows_one_owner(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "019")).returncode == 0
    insert = text(
        "INSERT INTO users (id, username, password_hash, role, created_at) "
        "VALUES (gen_random_uuid(), :name, 'x', :role, now())"
    )
    async with engine.begin() as conn:
        await conn.execute(insert, {"name": "owner", "role": "owner"})
        await conn.execute(insert, {"name": "admin1", "role": "admin"})
        await conn.execute(insert, {"name": "admin2", "role": "admin"})
    with pytest.raises(Exception, match="uq_users_single_owner"):
        async with engine.begin() as conn:
            await conn.execute(insert, {"name": "second", "role": "owner"})
    assert (await alembic("downgrade", "018")).returncode == 0
    async with engine.begin() as conn:
        await conn.execute(insert, {"name": "second", "role": "owner"})


async def test_019_refuses_a_hub_with_two_owners(scratch_db):
    engine, alembic = scratch_db
    assert (await alembic("upgrade", "018")).returncode == 0
    insert = text(
        "INSERT INTO users (id, username, password_hash, role, created_at) "
        "VALUES (gen_random_uuid(), :name, 'x', 'owner', now())"
    )
    async with engine.begin() as conn:
        await conn.execute(insert, {"name": "alice"})
        await conn.execute(insert, {"name": "bob"})
    result = await alembic("upgrade", "019")
    assert result.returncode != 0
    assert "more than one Owner" in result.stderr
    async with engine.connect() as conn:
        version = (await conn.execute(text("SELECT version_num FROM alembic_version"))).scalar()
    assert version == "018"
