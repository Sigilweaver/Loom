"""docker/backup.sh and docker/restore.sh, run against a real PostgreSQL.

Docker is not needed: COMPOSE points the scripts at fake_compose.py, which
runs the same pg_dump, psql, pg_restore and tar commands here. The test
database is a scratch one on the Hub test server (HUB_TEST_DB_PORT, default
25801); the tests skip when it or the PostgreSQL client tools are missing.
"""

import os
import shutil
import subprocess
import sys
import uuid
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
from fake_compose import client_tool

DOCKER_DIR = Path(__file__).resolve().parents[1]
FAKE = Path(__file__).with_name("fake_compose.py")
PORT = os.environ.get("HUB_TEST_DB_PORT", "25801")
USER = "sigilweaver_loom"
PASSWORD = "sigilweaver_loom"


def _psql(db: str, sql: str) -> str:
    env = {**os.environ, "PGHOST": "localhost", "PGPORT": PORT, "PGPASSWORD": PASSWORD}
    return subprocess.run(
        ["psql", "-U", USER, "-d", db, "-v", "ON_ERROR_STOP=1", "-Atqc", sql],
        env=env, check=True, capture_output=True, text=True,
    ).stdout.strip()


def _postgres_available() -> bool:
    if not shutil.which("psql"):
        return False
    try:
        _psql("postgres", "SELECT 1")
    except (subprocess.CalledProcessError, OSError):
        return False
    if os.environ.get("FAKE_PG_CONTAINER"):
        return shutil.which("docker") is not None
    env = {"PGHOST": "localhost", "PGPORT": PORT, "PGUSER": USER, "PGPASSWORD": PASSWORD,
           "PGDATABASE": "postgres"}
    saved = {key: os.environ.get(key) for key in env}
    os.environ.update(env)
    try:
        return all(client_tool(tool) for tool in ("pg_dump", "pg_restore", "psql"))
    finally:
        for key, value in saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


pytestmark = pytest.mark.skipif(
    not _postgres_available(),
    reason="needs the Hub test database and PostgreSQL client tools of the same major version",
)


@pytest.fixture
def deployment(tmp_path):
    """A scratch database with a little Hub data, and Hub's two data folders."""
    db = f"loom_backup_test_{uuid.uuid4().hex[:8]}"
    _psql("postgres", f"CREATE DATABASE {db}")
    _psql(db, "CREATE TABLE alembic_version (version_num varchar(32) PRIMARY KEY)")
    _psql(db, "INSERT INTO alembic_version VALUES ('016')")
    _psql(db, "CREATE TABLE users (id serial PRIMARY KEY, username text NOT NULL)")
    _psql(db, "INSERT INTO users (username) VALUES ('owner'), ('ada')")
    data = tmp_path / "data"
    (data / "workflows").mkdir(parents=True)
    (data / "artifacts" / "run-1").mkdir(parents=True)
    (data / "workflows" / "w1.json").write_text('{"name": "first"}')
    (data / "artifacts" / "run-1" / "out.csv").write_text("a,b\n1,2\n")
    log = tmp_path / "compose.log"
    env = {
        **os.environ,
        "COMPOSE": f"{sys.executable} {FAKE}",
        "POSTGRES_USER": USER,
        "POSTGRES_DB": db,
        "PGHOST": "localhost",
        "PGPORT": PORT,
        "PGPASSWORD": PASSWORD,
        "FAKE_DATA": str(data),
        "FAKE_LOG": str(log),
        "FAKE_READY": "1",
        "READY_TIMEOUT": "6",
    }
    yield {"db": db, "data": data, "env": env, "log": log, "tmp": tmp_path}
    _psql("postgres", f"DROP DATABASE IF EXISTS {db} WITH (FORCE)")


def _run(script: str, *args: str, env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(DOCKER_DIR / script), *args], env=env, capture_output=True, text=True
    )


def _backup(deployment) -> Path:
    out = deployment["tmp"] / "backups"
    out.mkdir()
    result = _run("backup.sh", "--output", str(out), env=deployment["env"])
    assert result.returncode == 0, result.stderr
    (folder,) = out.iterdir()
    return folder


def test_backup_writes_dump_files_and_manifest(deployment):
    folder = _backup(deployment)
    assert sorted(p.name for p in folder.iterdir()) == [
        "database.dump", "files.tar.gz", "manifest.txt",
    ]
    manifest = (folder / "manifest.txt").read_text()
    assert "format: 1" in manifest
    assert "migration: 016" in manifest
    checks = subprocess.run(
        ["sha256sum", "--check", "--quiet"],
        input="\n".join(line for line in manifest.splitlines() if "  " in line) + "\n",
        cwd=folder, capture_output=True, text=True,
    )
    assert checks.returncode == 0, checks.stdout
    # Only the owner can read it: it holds password hashes.
    assert oct(folder.stat().st_mode & 0o777) == "0o700"
    listing = subprocess.run(
        ["tar", "-tzf", str(folder / "files.tar.gz")], capture_output=True, text=True, check=True
    ).stdout
    assert "workflows/w1.json" in listing
    assert "artifacts/run-1/out.csv" in listing


def test_restore_brings_everything_back(deployment):
    folder = _backup(deployment)
    db, data = deployment["db"], deployment["data"]
    # Things change after the backup: data edited, a table added, files added.
    _psql(db, "DELETE FROM users WHERE username = 'ada'")
    _psql(db, "CREATE TABLE added_later (id int)")
    (data / "workflows" / "w1.json").write_text('{"name": "edited"}')
    (data / "workflows" / "w2.json").write_text("{}")

    result = _run("restore.sh", str(folder), "--yes", env=deployment["env"])
    assert result.returncode == 0, result.stderr
    assert "Hub is ready" in result.stdout

    assert _psql(db, "SELECT string_agg(username, ',' ORDER BY id) FROM users") == "owner,ada"
    assert _psql(db, "SELECT to_regclass('public.added_later') IS NULL") == "t"
    assert (data / "workflows" / "w1.json").read_text() == '{"name": "first"}'
    assert not (data / "workflows" / "w2.json").exists()
    assert (data / "artifacts" / "run-1" / "out.csv").read_text() == "a,b\n1,2\n"

    calls = deployment["log"].read_text().splitlines()
    stop = calls.index("stop hub server")
    restore = next(i for i, c in enumerate(calls) if "pg_restore" in c)
    start = calls.index("up -d hub server")
    assert stop < restore < start


def test_restore_asks_for_yes_and_changes_nothing(deployment):
    folder = _backup(deployment)
    _psql(deployment["db"], "DELETE FROM users WHERE username = 'ada'")
    result = _run("restore.sh", str(folder), env=deployment["env"])
    assert result.returncode == 1
    assert "--yes" in result.stderr
    assert _psql(deployment["db"], "SELECT count(*) FROM users") == "1"
    assert "stop hub server" not in deployment["log"].read_text()


def test_restore_refuses_a_damaged_backup(deployment):
    folder = _backup(deployment)
    with open(folder / "database.dump", "ab") as dump:
        dump.write(b"tampered")
    result = _run("restore.sh", str(folder), "--yes", env=deployment["env"])
    assert result.returncode == 1
    assert "do not match" in result.stderr
    assert "stop hub server" not in deployment["log"].read_text()


def test_restore_refuses_an_incomplete_backup(deployment):
    folder = _backup(deployment)
    (folder / "files.tar.gz").unlink()
    result = _run("restore.sh", str(folder), "--yes", env=deployment["env"])
    assert result.returncode == 1
    assert "files.tar.gz is missing" in result.stderr


def test_restore_reports_a_hub_that_is_not_ready(deployment):
    folder = _backup(deployment)
    env = {**deployment["env"], "FAKE_READY": "0"}
    result = _run("restore.sh", str(folder), "--yes", env=env)
    assert result.returncode == 1
    assert "did not report ready" in result.stderr
