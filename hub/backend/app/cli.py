"""Administration commands for a Hub's database.

Run them in the Hub image through its entrypoint, which builds DATABASE_URL
from the secret files the same way as for the Hub itself:

    docker compose run --rm hub db-status
    docker compose run --rm hub create-owner
    docker compose run --rm hub reset-password alice
    docker compose run --rm hub unlock alice
    docker compose run --rm hub setup-token

Outside Docker, run ``python -m app.cli <command>`` from hub/backend with
DATABASE_URL (and SESSION_SECRET, for setup-token) set.

Changes are recorded in the audit log with the actor ``system`` and the
identity ``hub-cli``.
"""

import argparse
import asyncio
import getpass
import secrets
import sys
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import TextIO, cast

from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db import revisions
from app.db.models import Session, User
from app.db.utils import rows_affected
from app.domain.audit import AuditService
from app.domain.auth.password import hash_password
from app.domain.auth.roles import Role
from app.domain.auth.setup_token import (
    derived_token_unknown,
    setup_token,
    setup_token_problem,
)

ACTOR_IDENTITY = "hub-cli"

# The same limits as registration in the API.
USERNAME_LENGTH = (3, 255)
PASSWORD_LENGTH = (8, 128)

# Exit codes.
EXIT_OK = 0
EXIT_FAILED = 1
EXIT_USAGE = 2
EXIT_DATABASE_AHEAD = 3


class CommandError(Exception):
    """A command could not do what was asked; the message says why."""

    def __init__(self, message: str, exit_code: int = EXIT_FAILED) -> None:
        super().__init__(message)
        self.exit_code = exit_code


@dataclass
class Console:
    """Where a command reads and writes, so tests can stand in for a terminal."""

    stdin: TextIO = field(default_factory=lambda: sys.stdin)
    stdout: TextIO = field(default_factory=lambda: sys.stdout)
    stderr: TextIO = field(default_factory=lambda: sys.stderr)
    ask_secret: Callable[[str], str] = getpass.getpass
    interactive: bool | None = None

    def is_interactive(self) -> bool:
        if self.interactive is not None:
            return self.interactive
        return self.stdin.isatty()

    def say(self, text: str = "") -> None:
        print(text, file=self.stdout)

    def warn(self, text: str) -> None:
        print(text, file=self.stderr)

    def ask(self, prompt: str) -> str:
        self.stdout.write(prompt)
        self.stdout.flush()
        return self.stdin.readline().strip()


SessionMaker = async_sessionmaker[AsyncSession]


# =============================================================================
# Helpers
# =============================================================================


def _check_length(what: str, value: str, bounds: tuple[int, int]) -> None:
    low, high = bounds
    if not low <= len(value) <= high:
        raise CommandError(f"The {what} must be {low} to {high} characters long.")


def _generated_password() -> str:
    return secrets.token_urlsafe(15)


def _read_password(args: argparse.Namespace, console: Console, *, may_prompt: bool) -> str | None:
    """The password the command should set, or None to generate one."""
    if args.password_stdin:
        password = console.stdin.readline().rstrip("\r\n")
        if not password:
            raise CommandError("--password-stdin was given, but standard input was empty.")
        _check_length("password", password, PASSWORD_LENGTH)
        return password
    if may_prompt and console.is_interactive():
        password = console.ask_secret("Password (leave empty to generate one): ")
        if not password:
            return None
        _check_length("password", password, PASSWORD_LENGTH)
        if console.ask_secret("Repeat the password: ") != password:
            raise CommandError("The passwords do not match. Nothing was changed.")
        return password
    return None


def _show_generated_password(console: Console, username: str, password: str) -> None:
    console.say(f"New password for {username}: {password}")
    console.say(
        "It is shown only now. Sign in with it, then change it from the profile menu."
    )


async def _find_user(db: AsyncSession, username: str) -> User:
    user = (await db.execute(select(User).where(User.username == username))).scalar_one_or_none()
    if user is None:
        raise CommandError(f"There is no user named {username!r}.")
    return user


async def _user_count(db: AsyncSession) -> int:
    """How many accounts exist; none before Hub has created its tables."""
    exists = (await db.execute(text("SELECT to_regclass('public.users') IS NOT NULL"))).scalar()
    if not exists:
        return 0
    return (await db.execute(select(func.count()).select_from(User))).scalar_one()


async def _owner(db: AsyncSession) -> User | None:
    return (
        await db.execute(select(User).where(User.role == Role.OWNER.value))
    ).scalar_one_or_none()


async def _audit(db: AsyncSession, event_type: str, details: dict[str, object]) -> None:
    await AuditService(db).log_event(
        event_type=event_type,
        actor_type="system",
        actor_identity=ACTOR_IDENTITY,
        details=details,
    )


async def _require_current_schema(db: AsyncSession) -> None:
    """Stop a command that changes accounts unless the schema is up to date."""
    applied = await revisions.applied_revisions(db)
    state = revisions.schema_state(applied)
    if state == revisions.AHEAD:
        raise CommandError(_ahead_message(applied or frozenset()), EXIT_DATABASE_AHEAD)
    if state != revisions.OK:
        what = (
            "has no Hub tables yet"
            if state == revisions.MISSING
            else "has migrations this Hub has not applied yet"
        )
        raise CommandError(
            f"The database {what}. Run `migrate` or start the Hub first, "
            "then run this command again."
        )


def _is_locked(user: User) -> bool:
    return user.locked_until is not None and user.locked_until > datetime.now(UTC)


# =============================================================================
# Commands
# =============================================================================


def _ahead_message(applied: frozenset[str]) -> str:
    newest = ", ".join(sorted(revisions.migration_heads()))
    found = ", ".join(sorted(applied))
    return (
        f"This database was created or upgraded by a newer Hub (its migration is "
        f"{found}; this Hub image knows migrations up to {newest}). An older Hub "
        "cannot run against it. Start the newer Hub image again, or restore a "
        "backup made by this version with docker/restore.sh."
    )


async def check_schema(
    args: argparse.Namespace, maker: SessionMaker, console: Console
) -> int:
    """Refuse to migrate a database that a newer Hub has migrated."""
    async with maker() as db:
        applied = await revisions.applied_revisions(db)
    if revisions.schema_state(applied) == revisions.AHEAD:
        assert applied is not None
        console.warn("ERROR: " + _ahead_message(applied))
        return EXIT_DATABASE_AHEAD
    return EXIT_OK


async def db_status(args: argparse.Namespace, maker: SessionMaker, console: Console) -> int:
    """Print where the schema stands and who owns this Hub."""
    async with maker() as db:
        applied = await revisions.applied_revisions(db)
        state = revisions.schema_state(applied)
        users = await _user_count(db)
        owner = await _owner(db) if users else None

    heads = ", ".join(sorted(revisions.migration_heads()))
    found = ", ".join(sorted(applied)) if applied else "none"
    explanation = {
        revisions.OK: "up to date",
        revisions.PENDING: "migrations pending; starting Hub applies them",
        revisions.AHEAD: "migrated by a newer Hub; this image cannot run against it",
        revisions.MISSING: "no migrations have run; starting Hub applies them",
    }[state]
    console.say("Database:  reachable")
    console.say(f"Schema:    {state} ({explanation})")
    console.say(f"Migration: {found} (this image ships {heads})")
    console.say(f"Users:     {users}")
    if owner is not None:
        console.say(f"Owner:     {owner.username}")
    else:
        console.say("Owner:     none yet; run create-owner, or use the setup token")
    if state == revisions.AHEAD:
        console.warn(_ahead_message(applied or frozenset()))
    return EXIT_OK if state == revisions.OK else EXIT_FAILED


async def print_setup_token(
    args: argparse.Namespace, maker: SessionMaker, console: Console
) -> int:
    """Print the first-run setup token while the Hub has no users."""
    async with maker() as db:
        users = await _user_count(db)
    if users:
        # On stderr, so that TOKEN=$(... setup-token) does not take it for a token.
        console.warn("This Hub already has users, so creating an account needs no setup token.")
        return EXIT_OK
    problem = setup_token_problem() or derived_token_unknown()
    if problem:
        raise CommandError(problem.rstrip(".") + ".")
    console.say(setup_token())
    return EXIT_OK


async def create_owner(args: argparse.Namespace, maker: SessionMaker, console: Console) -> int:
    """Create the Owner account of a Hub that has none."""
    async with maker() as db:
        await _require_current_schema(db)
        owner = await _owner(db)
        if owner is not None:
            raise CommandError(
                f"This Hub already has an Owner, {owner.username!r}, and a Hub has only "
                f"one. To get back into that account, run: reset-password {owner.username}"
            )

        username = args.username
        if not username:
            if not console.is_interactive():
                raise CommandError("Give --username, or run the command in a terminal.")
            username = console.ask("Owner username: ")
        _check_length("username", username, USERNAME_LENGTH)
        existing = (
            await db.execute(select(User).where(User.username == username))
        ).scalar_one_or_none()
        if existing is not None:
            raise CommandError(f"A user named {username!r} already exists. Choose another name.")

        password = _read_password(args, console, may_prompt=True)
        generated = password is None
        if password is None:
            password = _generated_password()

        user = User(username=username, password_hash=hash_password(password), role=Role.OWNER.value)
        db.add(user)
        try:
            await db.flush()
        except IntegrityError as exc:
            await db.rollback()
            raise CommandError(
                "Another Owner or a user with that name was created at the same time. "
                "Nothing was changed."
            ) from exc
        await _audit(
            db,
            "user.created",
            {"user_id": str(user.id), "username": username, "role": Role.OWNER.value},
        )
        await db.commit()

    console.say(f"Created the Owner account {username!r}.")
    if generated:
        _show_generated_password(console, username, password)
    return EXIT_OK


async def reset_password(
    args: argparse.Namespace, maker: SessionMaker, console: Console
) -> int:
    """Set a new password for an account, ending its sessions and any lock."""
    password = _read_password(args, console, may_prompt=False)
    generated = password is None
    if password is None:
        password = _generated_password()

    async with maker() as db:
        await _require_current_schema(db)
        user = await _find_user(db, args.username)
        was_locked = _is_locked(user)
        user.password_hash = hash_password(password)
        user.failed_login_count = 0
        user.locked_until = None
        details: dict[str, object] = {
            "user_id": str(user.id),
            "username": user.username,
            "fields": ["password"],
        }
        await _audit(db, "user.updated", details)
        if was_locked:
            await _audit(db, "user.unlocked", {"user_id": str(user.id), "username": user.username})
        # Whoever was using the account is signed out, as when an admin sets
        # a password in the web app. API tokens are kept. In the same commit as
        # the password, so the new password is never set without being shown.
        ended = rows_affected(await db.execute(delete(Session).where(Session.user_id == user.id)))
        await db.commit()
        disabled = user.disabled_at is not None
        username = user.username

    console.say(f"Set a new password for {username!r} and ended {ended} session(s).")
    if generated:
        _show_generated_password(console, username, password)
    if disabled:
        console.warn(
            f"{username!r} is disabled and still cannot sign in. Enable it in Admin > Users."
        )
    return EXIT_OK


async def unlock(args: argparse.Namespace, maker: SessionMaker, console: Console) -> int:
    """End a sign-in lock after repeated wrong passwords."""
    async with maker() as db:
        await _require_current_schema(db)
        user = await _find_user(db, args.username)
        was_locked = _is_locked(user)
        user.failed_login_count = 0
        user.locked_until = None
        if was_locked:
            await _audit(db, "user.unlocked", {"user_id": str(user.id), "username": user.username})
        await db.commit()
        username = user.username
    if was_locked:
        console.say(f"Unlocked {username!r}. They can sign in again now.")
    else:
        console.say(f"{username!r} was not locked. Its count of wrong passwords is reset.")
    return EXIT_OK


# =============================================================================
# Entry point
# =============================================================================


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="hub",
        description="Administration commands for a Loom Hub's database.",
    )
    commands = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")

    status = commands.add_parser(
        "db-status", help="Show the database's migration, its users and its Owner"
    )
    status.set_defaults(handler=db_status)

    check = commands.add_parser(
        "check-schema",
        help="Fail if a newer Hub migrated the database (run before migrating)",
    )
    check.set_defaults(handler=check_schema)

    token = commands.add_parser(
        "setup-token", help="Print the token that creating the first account needs"
    )
    token.set_defaults(handler=print_setup_token)

    create = commands.add_parser("create-owner", help="Create the Owner account of a Hub with none")
    create.add_argument("--username", help="The Owner's username (asked for if left out)")
    create.add_argument(
        "--password-stdin",
        action="store_true",
        help="Read the password from standard input. Otherwise it is asked for in a "
        "terminal, or generated and printed.",
    )
    create.set_defaults(handler=create_owner)

    reset = commands.add_parser(
        "reset-password",
        help="Set a new password for an account, ending its sessions and any lock",
    )
    reset.add_argument("username")
    reset.add_argument(
        "--password-stdin",
        action="store_true",
        help="Read the new password from standard input instead of generating one",
    )
    reset.set_defaults(handler=reset_password)

    unlock_cmd = commands.add_parser(
        "unlock", help="Let an account locked after wrong passwords sign in again"
    )
    unlock_cmd.add_argument("username")
    unlock_cmd.set_defaults(handler=unlock)
    return parser


async def run(argv: list[str], maker: SessionMaker, console: Console | None = None) -> int:
    """Run one command and return its exit code."""
    console = console or Console()
    try:
        args = build_parser().parse_args(argv)
    except SystemExit as exc:
        return int(exc.code or 0)
    handler = cast(
        Callable[[argparse.Namespace, SessionMaker, Console], Awaitable[int]], args.handler
    )
    try:
        return await handler(args, maker, console)
    except CommandError as exc:
        console.warn(f"ERROR: {exc}")
        return exc.exit_code
    except (SQLAlchemyError, OSError) as exc:
        console.warn(f"ERROR: could not use the database: {exc}")
        return EXIT_FAILED


async def _main(argv: list[str]) -> int:
    from sqlalchemy.ext.asyncio import create_async_engine
    from sqlalchemy.pool import NullPool

    from app.config import settings

    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        maker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
        return await run(argv, maker)
    finally:
        await engine.dispose()


def main() -> None:
    sys.exit(asyncio.run(_main(sys.argv[1:])))


if __name__ == "__main__":
    main()
