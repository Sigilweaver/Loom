"""The Hub image's entrypoint: startup order and administration commands.

The entrypoint runs here with a stand-in ``python`` on PATH that records how
it was called, so no database or Hub install is needed.
"""

import os
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
ENTRYPOINT = REPO_ROOT / "hub" / "entrypoint.sh"

FAKE_PYTHON = """#!/bin/bash
echo "$*" >> "$CALLS"
if [ "$1 $2 $3" = "-m app.cli setup-token" ]; then
    echo "the-setup-token"
    exit 0
fi
if [ "$1 $2 $3" = "-m app.cli check-schema" ]; then
    if [ "${CHECK_EXIT:-0}" != 0 ]; then
        echo "ERROR: This database was created or upgraded by a newer Hub" >&2
    fi
    exit "${CHECK_EXIT:-0}"
fi
exit 0
"""


@pytest.fixture
def hub(tmp_path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "python"
    fake.write_text(FAKE_PYTHON)
    fake.chmod(0o755)
    calls = tmp_path / "calls"
    calls.touch()

    def run(*args: str, **env: str) -> tuple[subprocess.CompletedProcess[str], list[str]]:
        run_env = {
            "PATH": f"{bin_dir}:{os.environ['PATH']}",
            "CALLS": str(calls),
            "DATABASE_URL": "postgresql+asyncpg://hub:pw@postgres:5432/hub",
            "SESSION_SECRET": "session",
            "CONNECTION_ENCRYPTION_KEY": "key",
            "SERVER_REGISTRATION_SECRET": "registration",
            **env,
        }
        calls.write_text("")
        result = subprocess.run(
            ["bash", str(ENTRYPOINT), *args],
            env=run_env, check=False, capture_output=True, text=True, timeout=60,
        )
        return result, [line for line in calls.read_text().splitlines() if line]

    return run


def _module_calls(calls: list[str]) -> list[str]:
    return [line for line in calls if line.startswith("-m ")]


def test_serve_checks_the_schema_before_migrating(hub):
    result, calls = hub("serve")

    assert result.returncode == 0, result.stderr
    modules = _module_calls(calls)
    assert modules[0] == "-m app.cli check-schema"
    assert modules[1] == "-m alembic upgrade head"
    assert modules[2].startswith("-m uvicorn app.main:application")


def test_serve_stops_on_a_database_from_a_newer_hub(hub):
    result, calls = hub("serve", CHECK_EXIT="3")

    assert result.returncode == 3
    assert "newer Hub" in result.stderr
    assert not any("alembic" in line or "uvicorn" in line for line in calls)


def test_migrate_also_checks_the_schema(hub):
    result, calls = hub("migrate", CHECK_EXIT="3")

    assert result.returncode == 3
    assert not any("alembic" in line for line in calls)


@pytest.mark.parametrize(
    "command",
    [
        ["db-status"],
        ["setup-token"],
        ["create-owner", "--username", "ada"],
        ["reset-password", "ada", "--password-stdin"],
        ["unlock", "ada"],
    ],
)
def test_admin_commands_run_the_cli_without_migrating(hub, command):
    result, calls = hub(*command)

    assert result.returncode == 0, result.stderr
    assert _module_calls(calls) == ["-m app.cli " + " ".join(command)]


def test_help_lists_the_admin_commands(hub):
    result, _ = hub("help")

    assert result.returncode == 0
    for command in ("db-status", "create-owner", "reset-password", "unlock", "setup-token"):
        assert command in result.stdout


@pytest.mark.parametrize("command", ["help", "--help", "-h"])
def test_help_works_before_any_secret_is_set(hub, command):
    result, calls = hub(
        command,
        DATABASE_URL="",
        SESSION_SECRET="",
        CONNECTION_ENCRYPTION_KEY="",
        SERVER_REGISTRATION_SECRET="CHANGE_ME_IN_PRODUCTION",
    )

    assert result.returncode == 0, result.stderr
    assert "create-owner" in result.stdout
    assert "ERROR" not in result.stderr
    assert _module_calls(calls) == []


def test_setup_token_output_is_only_the_token(hub, tmp_path):
    # TOKEN=$(docker compose run --rm -T hub setup-token) must capture the
    # token alone, with the startup messages kept on stderr.
    secret = tmp_path / "session_secret"
    secret.write_text("from-a-file\n")

    result, _ = hub("setup-token", SESSION_SECRET_FILE=str(secret))

    assert result.returncode == 0, result.stderr
    assert result.stdout == "the-setup-token\n"
    assert "Loaded SESSION_SECRET from secret file" in result.stderr
    assert "Validating configuration" in result.stderr


def test_setup_token_can_come_from_a_file(hub, tmp_path):
    token_file = tmp_path / "setup_token"
    token_file.write_text("chosen-setup-token\n")

    result, _ = hub("printenv", "SETUP_TOKEN", SETUP_TOKEN_FILE=str(token_file))

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip().splitlines()[-1] == "chosen-setup-token"
