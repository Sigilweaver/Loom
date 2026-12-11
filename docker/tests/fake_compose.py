"""A stand-in for ``docker compose`` that runs the backup scripts' commands here.

``exec -T postgres CMD`` runs CMD against the test PostgreSQL named by the
PG* environment variables. ``run ... --entrypoint E hub ARGS`` runs E with
``/app/data`` mapped to FAKE_DATA. ``exec -T hub curl ...`` answers with
FAKE_READY. Every call is appended to FAKE_LOG so tests can check order.
"""

import os
import subprocess
import sys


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
            return subprocess.call(cmd)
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
