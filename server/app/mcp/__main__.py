"""Start the Loom MCP server on stdio.

    python -m app.mcp                         # the workflow open in Studio
    python -m app.mcp --workflow-root ~/etl   # .swwf files in a folder

Nothing is shared by default: live mode needs External Agent Access turned on
in Studio, and file mode only sees the folders named here. Running whole
workflows needs Studio's "Let agents run workflows" (live) or --allow-run
(files).
"""

import argparse
import asyncio
import logging
import os
import sys
from pathlib import Path


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="loom-mcp",
        description="Loom MCP server for outside agents (stdio).",
    )
    parser.add_argument(
        "--workflow-root",
        action="append",
        type=Path,
        default=[],
        metavar="DIR",
        help="Work on .swwf files under DIR instead of Studio (repeatable).",
    )
    parser.add_argument(
        "--allow-run",
        action="store_true",
        help="With --workflow-root: allow run_workflow, which writes outputs.",
    )
    parser.add_argument(
        "--read-only",
        action="store_true",
        help="Offer only the inspection, validation and preview tools.",
    )
    parser.add_argument(
        "--connection-file",
        type=Path,
        default=None,
        help="Live mode: the connection file Loom Server writes (default: per-user runtime dir).",
    )
    args = parser.parse_args(argv)
    if args.allow_run and not args.workflow_root:
        parser.error("--allow-run only applies with --workflow-root (Studio controls live runs)")
    return args


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    # stdout carries the protocol, so logs go to stderr.
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING)

    if args.workflow_root:
        # The engine runs in this process; keep it from writing caches and run archives.
        os.environ.setdefault("ARCHIVE_ENABLED", "false")
        os.environ.setdefault("CACHE_ENABLED", "false")
        for root in args.workflow_root:
            if not root.expanduser().is_dir():
                sys.exit(f"--workflow-root {root} is not a folder")

    from app.mcp.backends import Backend, FileBackend, LiveBackend
    from app.mcp.server import build_server

    backend: Backend
    if args.workflow_root:
        backend = FileBackend(args.workflow_root, allow_run=args.allow_run)
    else:
        backend = LiveBackend(args.connection_file)

    server = build_server(backend, read_only=args.read_only)

    async def serve() -> None:
        try:
            await server.run_stdio_async()
        finally:
            await backend.close()

    asyncio.run(serve())


if __name__ == "__main__":
    main()
