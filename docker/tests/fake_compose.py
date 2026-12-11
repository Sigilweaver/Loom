"""A stand-in for ``docker compose`` that runs the backup scripts' commands here.

``exec -T postgres CMD`` runs CMD against the test PostgreSQL named by the
PG* environment variables, with the client tools of the server's own major
version, as the real postgres container has. With FAKE_PG_CONTAINER set to a
running PostgreSQL container, CMD runs inside it with ``docker exec``, exactly
as ``docker compose exec`` would. ``run ... --entrypoint E hub ARGS`` runs E with
``/app/data`` mapped to FAKE_DATA. ``exec -T hub curl ...`` answers with
FAKE_READY. Every call is appended to FAKE_LOG so tests can check order.
"""

import os
import shutil
import subprocess
import sys
from pathlib import Path

# Where Debian and Ubuntu put each installed PostgreSQL version's tools.
PG_LIB = Path("/usr/lib/postgresql")


def server_major() -> str:
    """The test server's major version, such as "16"."""
    who = []
    if os.environ.get("POSTGRES_USER"):
        who += ["-U", os.environ["POSTGRES_USER"]]
    if os.environ.get("POSTGRES_DB"):
        who += ["-d", os.environ["POSTGRES_DB"]]
    out = subprocess.run(
        ["psql", *who, "-Atqc", "SHOW server_version_num"],
        check=True, capture_output=True, text=True,
    ).stdout.strip()
    return str(int(out) // 10000)


def client_tool(name: str) -> str | None:
    """The path of a client tool that matches the server's major version.

    A newer pg_dump writes settings that an older server refuses on restore,
    so the tests must not mix versions. None when no matching tool is found.
    """
    major = server_major()
    versioned = PG_LIB / major / "bin" / name
    if versioned.is_file():
        return str(versioned)
    found = shutil.which(name)
    if found is None:
        return None
    version = subprocess.run(
        [found, "--version"], check=True, capture_output=True, text=True
    ).stdout.split()
    if len(version) >= 3 and version[2].split(".")[0] == major:
        return found
    return None


def main(argv: list[str]) -> int:
    args = list(argv)
    while args and args[0] in ("-f", "--file"):
        args = args[2:]
    with open(os.environ["FAKE_LOG"], "a") as log:
        log.write(" ".join(args) + "\n")
    if not args:
        return 2
    command, rest = args[0], args[1:]
    if command in ("stop", "up"):
        return 0
    if command == "exec":
        if rest[:1] == ["-T"]:
            rest = rest[1:]
        service, cmd = rest[0], rest[1:]
        if service == "postgres":
            container = os.environ.get("FAKE_PG_CONTAINER")
            if container:
                return subprocess.call(["docker", "exec", "-i", container, *cmd])
            tool = client_tool(cmd[0])
            if tool is None:
                sys.stderr.write(f"no {cmd[0]} for this server's PostgreSQL version\n")
                return 127
            return subprocess.call([tool, *cmd[1:]])
        if service == "hub" and cmd[:1] == ["curl"]:
            if os.environ.get("FAKE_READY") == "1":
                sys.stdout.write('{"status":"ready"}')
                return 0
            return 22
        return 2
    if command == "run":
        entrypoint = None
        while rest and rest[0].startswith("-"):
            flag = rest.pop(0)
            if flag == "--entrypoint":
                entrypoint = rest.pop(0)
        service, cmd = rest[0], rest[1:]
        if service != "hub" or entrypoint is None:
            return 2
        data = os.environ["FAKE_DATA"]
        mapped = [part.replace("/app/data", data) for part in cmd]
        return subprocess.call([entrypoint, *mapped])
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
