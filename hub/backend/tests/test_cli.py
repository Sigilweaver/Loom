"""Administration commands (app.cli), run against the test database."""

import io
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError

from app import cli
from app.config import settings
from app.db.models import AuditEvent, Session, User
from app.db.revisions import migration_heads
from app.domain.auth.password import verify_password
from app.domain.auth.setup_token import setup_token
from tests.conftest import SETUP_TOKEN, TestSessionLocal, create_user_direct


class FakeConsole(cli.Console):
    def __init__(self, stdin: str = "", *, interactive: bool = False, secrets=()):
        answers = list(secrets)
        super().__init__(
            stdin=io.StringIO(stdin),
            stdout=io.StringIO(),
            stderr=io.StringIO(),
            ask_secret=lambda prompt: answers.pop(0),
            interactive=interactive,
        )

    @property
    def out(self) -> str:
        return self.stdout.getvalue()

    @property
    def err(self) -> str:
        return self.stderr.getvalue()


async def run(*argv: str, console: FakeConsole | None = None) -> tuple[int, FakeConsole]:
    console = console or FakeConsole()
    code = await cli.run(list(argv), TestSessionLocal, console)
    return code, console


async def get_user(username: str) -> User | None:
    async with TestSessionLocal() as db:
        return (
            await db.execute(select(User).where(User.username == username))
        ).scalar_one_or_none()


async def events(event_type: str) -> list[AuditEvent]:
    async with TestSessionLocal() as db:
        rows = await db.execute(select(AuditEvent).where(AuditEvent.event_type == event_type))
        return list(rows.scalars())


@pytest.fixture
async def alembic_version(setup_database):
    """Give the test database an alembic_version table, as a migrated Hub has."""

    async def set_versions(*versions: str) -> None:
        async with TestSessionLocal() as db:
            await db.execute(
                text("CREATE TABLE IF NOT EXISTS alembic_version (version_num varchar(32))")
            )
            await db.execute(text("DELETE FROM alembic_version"))
            for version in versions:
                await db.execute(text("INSERT INTO alembic_version VALUES (:v)"), {"v": version})
            await db.commit()

    await set_versions(*migration_heads())
    yield set_versions
    async with TestSessionLocal() as db:
        await db.execute(text("DROP TABLE IF EXISTS alembic_version"))
        await db.commit()


class TestCreateOwner:
    async def test_creates_the_owner_from_flags(self, alembic_version):
        code, console = await run(
            "create-owner",
            "--username",
            "ada",
            "--password-stdin",
            console=FakeConsole("a-long-password\n"),
        )

        assert code == cli.EXIT_OK, console.err
        user = await get_user("ada")
        assert user is not None and user.role == "owner"
        assert verify_password("a-long-password", user.password_hash)
        assert "a-long-password" not in console.out
        (event,) = await events("user.created")
        assert event.actor_type == "system"
        assert event.actor_identity == cli.ACTOR_IDENTITY
        assert event.details["role"] == "owner"

    async def test_prints_a_generated_password_without_a_terminal(self, alembic_version):
        code, console = await run("create-owner", "--username", "ada")

        assert code == cli.EXIT_OK, console.err
        password = console.out.split("New password for ada: ")[1].split()[0]
        user = await get_user("ada")
        assert user is not None
        assert verify_password(password, user.password_hash)

    async def test_asks_in_a_terminal(self, alembic_version):
        console = FakeConsole(
            "ada\n", interactive=True, secrets=["typed-password", "typed-password"]
        )

        code, console = await run("create-owner", console=console)

        assert code == cli.EXIT_OK, console.err
        user = await get_user("ada")
        assert user is not None and verify_password("typed-password", user.password_hash)

    async def test_mismatched_passwords_change_nothing(self, alembic_version):
        console = FakeConsole(
            "ada\n", interactive=True, secrets=["typed-password", "typo-password"]
        )

        code, console = await run("create-owner", console=console)

        assert code == cli.EXIT_FAILED
        assert "do not match" in console.err
        assert await get_user("ada") is None

    async def test_refuses_when_an_owner_exists(self, alembic_version):
        await create_user_direct("boss", "owner")

        code, console = await run("create-owner", "--username", "ada")

        assert code == cli.EXIT_FAILED
        assert "reset-password boss" in console.err
        assert await get_user("ada") is None

    async def test_refuses_a_taken_username(self, alembic_version):
        await create_user_direct("ada", "user")

        code, console = await run("create-owner", "--username", "ada")

        assert code == cli.EXIT_FAILED
        assert "already exists" in console.err
        user = await get_user("ada")
        assert user is not None and user.role == "user"

    async def test_needs_a_username_without_a_terminal(self, alembic_version):
        code, console = await run("create-owner")

        assert code == cli.EXIT_FAILED
        assert "--username" in console.err

    async def test_refuses_a_short_password(self, alembic_version):
        code, console = await run(
            "create-owner", "--username", "ada", "--password-stdin", console=FakeConsole("short\n")
        )

        assert code == cli.EXIT_FAILED
        assert "8 to 128" in console.err
        assert await get_user("ada") is None


class TestResetPassword:
    async def test_sets_a_new_password_and_signs_the_account_out(self, alembic_version):
        user, _token = await create_user_direct("ada", "owner")
        async with TestSessionLocal() as db:
            row = await db.get(User, user.id)
            assert row is not None
            row.failed_login_count = 2
            row.locked_until = datetime.now(UTC) + timedelta(minutes=10)
            await db.commit()

        code, console = await run("reset-password", "ada")

        assert code == cli.EXIT_OK, console.err
        password = console.out.split("New password for ada: ")[1].split()[0]
        updated = await get_user("ada")
        assert updated is not None
        assert verify_password(password, updated.password_hash)
        assert updated.locked_until is None and updated.failed_login_count == 0
        async with TestSessionLocal() as db:
            sessions = await db.execute(select(Session).where(Session.user_id == user.id))
            assert sessions.scalars().all() == []
        (changed,) = await events("user.updated")
        assert changed.details["fields"] == ["password"]
        assert changed.actor_identity == cli.ACTOR_IDENTITY
        assert len(await events("user.unlocked")) == 1

    async def test_the_password_and_sign_out_are_one_change(self, alembic_version, monkeypatch):
        # A password that is set but never shown would lock the account out.
        user, _token = await create_user_direct("ada", "owner")
        async with TestSessionLocal() as db:
            before = await db.get(User, user.id)
            assert before is not None
            old_hash = before.password_hash

        def fail(_result):
            raise SQLAlchemyError("connection lost")

        monkeypatch.setattr(cli, "rows_affected", fail)

        code, console = await run("reset-password", "ada")

        assert code == cli.EXIT_FAILED
        assert "New password" not in console.out
        after = await get_user("ada")
        assert after is not None and after.password_hash == old_hash
        assert await events("user.updated") == []

    async def test_reads_the_password_from_stdin(self, alembic_version):
        await create_user_direct("ada", "user")

        code, console = await run(
            "reset-password", "ada", "--password-stdin", console=FakeConsole("chosen-password\n")
        )

        assert code == cli.EXIT_OK, console.err
        user = await get_user("ada")
        assert user is not None and verify_password("chosen-password", user.password_hash)
        assert "chosen-password" not in console.out

    async def test_warns_that_a_disabled_account_stays_disabled(self, alembic_version):
        user, _ = await create_user_direct("ada", "user")
        async with TestSessionLocal() as db:
            row = await db.get(User, user.id)
            assert row is not None
            row.disabled_at = datetime.now(UTC)
            await db.commit()

        code, console = await run("reset-password", "ada")

        assert code == cli.EXIT_OK
        assert "disabled" in console.err

    async def test_names_an_unknown_user(self, alembic_version):
        code, console = await run("reset-password", "nobody")

        assert code == cli.EXIT_FAILED
        assert "no user named 'nobody'" in console.err


class TestUnlock:
    async def test_unlocks_a_locked_account(self, alembic_version):
        user, _ = await create_user_direct("ada", "user")
        async with TestSessionLocal() as db:
            row = await db.get(User, user.id)
            assert row is not None
            row.failed_login_count = 3
            row.locked_until = datetime.now(UTC) + timedelta(minutes=10)
            await db.commit()

        code, console = await run("unlock", "ada")

        assert code == cli.EXIT_OK
        assert "Unlocked" in console.out
        updated = await get_user("ada")
        assert updated is not None and updated.locked_until is None
        (event,) = await events("user.unlocked")
        assert event.actor_type == "system"

    async def test_says_when_an_account_was_not_locked(self, alembic_version):
        await create_user_direct("ada", "user")

        code, console = await run("unlock", "ada")

        assert code == cli.EXIT_OK
        assert "was not locked" in console.out
        assert await events("user.unlocked") == []


class TestSetupToken:
    async def test_prints_the_token_on_a_new_hub(self, setup_database):
        code, console = await run("setup-token")

        assert code == cli.EXIT_OK
        assert console.out == SETUP_TOKEN + "\n"

    async def test_is_not_needed_once_there_are_users(self, setup_database):
        await create_user_direct("ada", "owner")

        code, console = await run("setup-token")

        assert code == cli.EXIT_OK
        assert console.out == ""
        assert "no setup token" in console.err

    async def test_prints_the_derived_token(self, setup_database, monkeypatch):
        monkeypatch.setattr(settings, "setup_token", "")
        monkeypatch.setattr(settings, "session_secret", "a-session-secret")

        code, console = await run("setup-token")

        assert code == cli.EXIT_OK, console.err
        assert console.out.strip() == setup_token()

    @pytest.mark.parametrize("secret", ["", "CHANGE_ME_IN_PRODUCTION"])
    async def test_refuses_to_derive_from_no_session_secret(
        self, setup_database, monkeypatch, secret
    ):
        # A Hub with no SESSION_SECRET refused to start or made up its own,
        # so a token derived from it here would never be accepted.
        monkeypatch.setattr(settings, "setup_token", "")
        monkeypatch.setattr(settings, "session_secret", secret)

        code, console = await run("setup-token")

        assert code == cli.EXIT_FAILED
        assert console.out == ""
        assert "SESSION_SECRET" in console.err
        assert "init-secrets.sh" in console.err
        assert "token_urlsafe" in console.err

    async def test_refuses_a_short_configured_token(self, setup_database, monkeypatch):
        monkeypatch.setattr(settings, "setup_token", "too-short")

        code, console = await run("setup-token")

        assert code == cli.EXIT_FAILED
        assert console.out == ""
        assert "at least 16" in console.err


class TestNeedsACurrentSchema:
    COMMANDS = [
        ("create-owner", "--username", "ada"),
        ("reset-password", "ada"),
        ("unlock", "ada"),
    ]

    @pytest.mark.parametrize("argv", COMMANDS)
    async def test_an_unmigrated_database_asks_for_migrate(self, setup_database, argv):
        code, console = await run(*argv)

        assert code == cli.EXIT_FAILED
        assert "Run `migrate` or start the Hub first" in console.err
        assert "could not use the database" not in console.err

    @pytest.mark.parametrize("argv", COMMANDS)
    async def test_pending_migrations_ask_for_migrate(self, alembic_version, argv):
        await create_user_direct("ada", "user")
        await alembic_version("001")

        code, console = await run(*argv)

        assert code == cli.EXIT_FAILED
        assert "Run `migrate` or start the Hub first" in console.err
        user = await get_user("ada")
        assert user is not None and user.role == "user"

    @pytest.mark.parametrize("argv", COMMANDS)
    async def test_a_database_from_a_newer_hub_is_left_alone(self, alembic_version, argv):
        await alembic_version("999_from_a_newer_build")

        code, console = await run(*argv)

        assert code == cli.EXIT_DATABASE_AHEAD
        assert "newer Hub" in console.err
        assert await get_user("ada") is None


class TestSchemaChecks:
    async def test_current_schema_is_ok(self, alembic_version):
        await create_user_direct("ada", "owner")

        assert (await run("check-schema"))[0] == cli.EXIT_OK
        code, console = await run("db-status")
        assert code == cli.EXIT_OK
        assert "Schema:    ok" in console.out
        assert "Owner:     ada" in console.out

    async def test_pending_migrations_may_run(self, alembic_version):
        await alembic_version("001")

        assert (await run("check-schema"))[0] == cli.EXIT_OK
        code, console = await run("db-status")
        assert code == cli.EXIT_FAILED
        assert "pending" in console.out

    async def test_a_new_database_may_be_migrated(self, setup_database):
        assert (await run("check-schema"))[0] == cli.EXIT_OK

    async def test_a_database_from_a_newer_hub_stops_migration(self, alembic_version):
        await alembic_version("999_from_a_newer_build")

        code, console = await run("check-schema")

        assert code == cli.EXIT_DATABASE_AHEAD
        assert "newer Hub" in console.err
        assert "999_from_a_newer_build" in console.err
        assert "restore" in console.err

        code, console = await run("db-status")
        assert code == cli.EXIT_FAILED
        assert "ahead" in console.out


async def test_unknown_command_is_a_usage_error(capsys):
    assert (await run("frobnicate"))[0] == cli.EXIT_USAGE
