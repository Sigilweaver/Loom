"""A fresh Docker Compose deployment: secret files, compose files, Server token.

init-secrets.sh and the Server entrypoint run here directly. The compose
checks use `docker compose config`, which reads the files without starting
anything, and skip when Docker Compose is not installed.
"""

import base64
import json
import os
import shutil
import stat
import subprocess
from pathlib import Path

import pytest

DOCKER_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = DOCKER_DIR.parent
SECRETS = (
    "postgres_password",
    "session_secret",
    "connection_encryption_key",
    "server_registration_secret",
    "server_token",
)


@pytest.fixture
def docker_copy(tmp_path):
    """A copy of docker/ so the scripts never touch the real .secrets/."""
    copy = tmp_path / "docker"
    copy.mkdir()
    for name in ("init-secrets.sh", "docker-compose.yml", "docker-compose.dev.yml",
                 "docker-compose.tls.yml", "Caddyfile"):
        shutil.copy2(DOCKER_DIR / name, copy / name)
    return copy


# Variables init-secrets.sh reads; the tests' own environment must not leak in.
SCRIPT_VARIABLES = (
    "SECRETS_DIR",
    "POSTGRES_PASSWORD",
    "SESSION_SECRET",
    "CONNECTION_ENCRYPTION_KEY",
    "SERVER_REGISTRATION_SECRET",
    "HUB_SERVER_TOKEN",
)


def _init(directory: Path, check: bool = True, **env: str) -> subprocess.CompletedProcess[str]:
    run_env = {k: v for k, v in os.environ.items() if k not in SCRIPT_VARIABLES}
    run_env.update(env)
    return subprocess.run(
        ["bash", str(directory / "init-secrets.sh")],
        env=run_env, check=check, capture_output=True, text=True,
    )


def test_init_secrets_creates_every_secret(docker_copy):
    _init(docker_copy)
    secrets_dir = docker_copy / ".secrets"
    assert stat.S_IMODE(secrets_dir.stat().st_mode) == 0o700
    values = set()
    for name in SECRETS:
        path = secrets_dir / name
        value = path.read_text()
        assert len(value) >= 32, name
        assert "\n" not in value, name
        # Readable by the containers' user through the bind mount.
        assert stat.S_IMODE(path.stat().st_mode) == 0o644, name
        values.add(value)
    assert len(values) == len(SECRETS)
    # A Fernet key: 32 bytes in url-safe base64.
    key = (secrets_dir / "connection_encryption_key").read_text()
    assert len(base64.urlsafe_b64decode(key)) == 32
    # Survives URL-encoding untouched in the database URL.
    assert (secrets_dir / "postgres_password").read_text().isalnum()


def test_init_secrets_never_overwrites(docker_copy):
    secrets_dir = docker_copy / ".secrets"
    secrets_dir.mkdir()
    (secrets_dir / "session_secret").write_text("keep-me")
    (secrets_dir / "server_token").write_text("")  # empty: filled, with a warning
    result = _init(docker_copy)
    assert "server_token was empty" in result.stderr
    first = {name: (secrets_dir / name).read_text() for name in SECRETS}
    assert first["session_secret"] == "keep-me"
    assert first["server_token"]
    # A file with content wins over the variable it once came from.
    _init(docker_copy, HUB_SERVER_TOKEN="a-different-token")
    assert {name: (secrets_dir / name).read_text() for name in SECRETS} == first


@pytest.mark.parametrize("name", ["postgres_password", "connection_encryption_key"])
def test_init_secrets_refuses_to_replace_an_empty_data_key(docker_copy, name):
    # A new database password or encryption key would not match existing data.
    secrets_dir = docker_copy / ".secrets"
    secrets_dir.mkdir()
    (secrets_dir / name).write_text("")
    result = _init(docker_copy, check=False)
    assert result.returncode == 1
    assert f"{name} is empty" in result.stderr
    assert (secrets_dir / name).read_text() == ""
    # The other secrets are still created.
    assert all((secrets_dir / other).read_text() for other in SECRETS if other != name)


def test_init_secrets_keeps_an_upgraded_servers_token(docker_copy):
    # Older guides had HUB_SERVER_TOKEN in .env. Keeping it keeps the Server's
    # identity, and with it the schedules that run on it.
    (docker_copy / ".env").write_text(
        "VERSION=1.4.2\n"
        "HUB_SERVER_TOKEN='token-from-env-file'  # set by hand\n"
        "CONNECTION_ENCRYPTION_KEY=key-from-env-file # old style\n"
        "export SESSION_SECRET=\"session # not a comment\"\n"
        "SERVER_REGISTRATION_SECRET=\n"
    )
    result = _init(docker_copy)
    secrets_dir = docker_copy / ".secrets"
    assert (secrets_dir / "server_token").read_text() == "token-from-env-file"
    assert (secrets_dir / "connection_encryption_key").read_text() == "key-from-env-file"
    assert (secrets_dir / "session_secret").read_text() == "session # not a comment"
    # An empty variable gives a random value.
    assert len((secrets_dir / "server_registration_secret").read_text()) == 64
    assert "server_token (from HUB_SERVER_TOKEN)" in result.stdout


def test_init_secrets_prefers_the_environment(docker_copy):
    (docker_copy / ".env").write_text("HUB_SERVER_TOKEN=from-file\n")
    _init(docker_copy, HUB_SERVER_TOKEN="from-environment")
    assert (docker_copy / ".secrets" / "server_token").read_text() == "from-environment"


def test_init_secrets_lists_what_compose_mounts():
    result = subprocess.run(
        ["bash", str(DOCKER_DIR / "init-secrets.sh"), "--list"],
        check=True, capture_output=True, text=True,
    )
    assert tuple(result.stdout.split()) == SECRETS


@pytest.mark.parametrize(
    "line",
    ['SECRETS_DIR="./elsewhere"', "SECRETS_DIR='./elsewhere'", "SECRETS_DIR=./elsewhere  # mine"],
)
def test_init_secrets_honours_secrets_dir(docker_copy, tmp_path, line):
    (docker_copy / ".env").write_text(line + "\n")
    _init(docker_copy)
    assert (docker_copy / "elsewhere" / "server_token").is_file()
    assert not (docker_copy / ".secrets").exists()

    absolute = tmp_path / "abs-secrets"
    _init(docker_copy, SECRETS_DIR=str(absolute))
    assert (absolute / "session_secret").is_file()


def test_server_entrypoint_reads_the_token_file(tmp_path):
    token = tmp_path / "server_token"
    token.write_text("token-from-file\n")
    env = {
        "PATH": os.environ["PATH"],
        "HUB_URL": "http://hub:25802",
        "HUB_SERVER_TOKEN_FILE": str(token),
        "PUBLIC_ENDPOINT_URL": "http://server:25811",
    }
    result = subprocess.run(
        ["bash", str(REPO_ROOT / "server" / "entrypoint.sh"), "printenv", "HUB_SERVER_TOKEN"],
        env=env, check=True, capture_output=True, text=True,
    )
    assert result.stdout.strip().splitlines()[-1] == "token-from-file"
    assert "HUB_SERVER_TOKEN not set" not in result.stderr


def test_server_entrypoint_warns_without_a_token():
    env = {"PATH": os.environ["PATH"], "HUB_URL": "http://hub:25802"}
    result = subprocess.run(
        ["bash", str(REPO_ROOT / "server" / "entrypoint.sh"), "true"],
        env=env, check=True, capture_output=True, text=True,
    )
    assert "HUB_SERVER_TOKEN not set" in result.stderr


def _compose_available() -> bool:
    if not shutil.which("docker"):
        return False
    return subprocess.run(
        ["docker", "compose", "version"], capture_output=True, check=False
    ).returncode == 0


needs_compose = pytest.mark.skipif(not _compose_available(), reason="docker compose not installed")


def _config(directory: Path, *files: str) -> dict:
    args = ["docker", "compose"]
    for name in files:
        args += ["-f", name]
    env = {k: v for k, v in os.environ.items()
           if k not in ("VERSION", "PUBLIC_ENDPOINT_URL", "COMPOSE_FILE")}
    env.update(CADDY_DOMAIN="loom.example.com", ACME_EMAIL="admin@example.com",
               VERSION="1.4.2")
    result = subprocess.run(
        args + ["config", "--format", "json"],
        cwd=directory, env=env, check=True, capture_output=True, text=True,
    )
    return json.loads(result.stdout)


@needs_compose
def test_compose_names_a_missing_version(docker_copy):
    shutil.copy2(DOCKER_DIR / ".env.example", docker_copy / ".env")
    env = {k: v for k, v in os.environ.items() if k not in ("VERSION", "COMPOSE_FILE")}
    result = subprocess.run(
        ["docker", "compose", "config", "--quiet"],
        cwd=docker_copy, env=env, check=False, capture_output=True, text=True,
    )
    assert result.returncode != 0
    assert "Set VERSION in docker/.env" in result.stderr


@needs_compose
def test_plain_compose_up_is_the_production_stack(docker_copy):
    # No file is picked up implicitly: `docker compose up` runs what
    # `-f docker-compose.yml` runs.
    assert _config(docker_copy) == _config(docker_copy, "docker-compose.yml")


@needs_compose
def test_server_registers_itself_by_default(docker_copy):
    server = _config(docker_copy, "docker-compose.yml")["services"]["server"]
    env = server["environment"]
    assert env["HUB_SERVER_TOKEN_FILE"] == "/run/secrets/server_token"
    # The entrypoint lets the file win, so an empty fallback only confuses.
    assert "HUB_SERVER_TOKEN" not in env
    assert env["PUBLIC_ENDPOINT_URL"] == "http://server:25811"
    assert env["SERVER_NAME"] == "server-1"
    assert {s["source"] for s in server["secrets"]} >= {
        "server_registration_secret", "server_token"
    }


@needs_compose
def test_optional_env_files_reach_the_services(docker_copy):
    (docker_copy / "hub.env").write_text("SESSION_COOKIE_SECURE=false\n")
    (docker_copy / "server.env").write_text("MAX_EXECUTION_TIME_SECONDS=900\n")
    services = _config(docker_copy, "docker-compose.yml")["services"]
    assert services["hub"]["environment"]["SESSION_COOKIE_SECURE"] == "false"
    assert services["server"]["environment"]["MAX_EXECUTION_TIME_SECONDS"] == "900"


@needs_compose
def test_dev_overlay_keeps_secrets_and_loopback(docker_copy):
    services = _config(docker_copy, "docker-compose.yml", "docker-compose.dev.yml")["services"]
    postgres = services["postgres"]
    assert postgres["environment"]["POSTGRES_PASSWORD_FILE"] == "/run/secrets/postgres_password"
    assert "POSTGRES_PASSWORD" not in postgres["environment"]
    assert [p.get("host_ip") for p in postgres["ports"]] == ["127.0.0.1"]
    assert services["hub"]["environment"]["DATABASE_PASSWORD_FILE"] == (
        "/run/secrets/postgres_password"
    )


@needs_compose
def test_tls_overlay_resolves(docker_copy):
    services = _config(docker_copy, "docker-compose.yml", "docker-compose.tls.yml")["services"]
    assert "caddy" in services


@needs_compose
def test_rate_limit_is_left_to_hub(docker_copy):
    # Hub does not count Servers' heartbeats, so the compose file sets no
    # override that hub.env could not change.
    hub = _config(docker_copy, "docker-compose.yml")["services"]["hub"]
    assert "RATE_LIMIT_SERVER_REGISTRATION" not in hub["environment"]


@needs_compose
def test_throwaway_stack_server_registers_itself():
    services = _config(REPO_ROOT / "hub", "docker-compose.yml")["services"]
    env = services["server"]["environment"]
    assert env["HUB_SERVER_TOKEN"]
    assert env["HUB_REGISTRATION_SECRET"] == (
        services["hub"]["environment"]["SERVER_REGISTRATION_SECRET"]
    )
    assert env["PUBLIC_ENDPOINT_URL"] == "http://server:25811"


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads any file")
def test_hub_entrypoint_names_an_unreadable_secret(tmp_path):
    secret = tmp_path / "session_secret"
    secret.write_text("value")
    secret.chmod(0)
    env = {"PATH": os.environ["PATH"], "SESSION_SECRET_FILE": str(secret)}
    result = subprocess.run(
        ["bash", str(REPO_ROOT / "hub" / "entrypoint.sh"), "true"],
        env=env, check=False, capture_output=True, text=True,
    )
    assert result.returncode == 1
    assert "SESSION_SECRET_FILE points to" in result.stderr
