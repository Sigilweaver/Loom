"""Workflows Studio shares with an outside agent while External Agent Access is on.

Studio publishes the open workflow here as the user edits it and polls for
edits an agent makes. Nothing is shared until Studio turns the bridge on,
and turning it off forgets every shared workflow and removes the connection
file.

The connection file tells a local agent (the Loom MCP server) where the
Server is and which token to send. It is created with owner-only
permissions (0600 in a 0700 directory), so only the user who runs Studio
can read the token.
"""

import json
import logging
import os
import secrets
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

logger = logging.getLogger(__name__)

CONNECTION_FILE_NAME = "agent-bridge.json"
CONNECTION_FILE_VERSION = 1

UpdatedBy = Literal["studio", "agent"]


class BridgeDisabledError(RuntimeError):
    """External Agent Access is off in Studio."""


class DocumentNotFoundError(KeyError):
    """No shared workflow with that id."""


class RevisionConflictError(RuntimeError):
    """The workflow changed since the revision the caller started from."""

    def __init__(self, current_revision: int) -> None:
        super().__init__(
            f"The workflow changed in Studio (now at revision {current_revision}). "
            "Read it again and reapply your edit."
        )
        self.current_revision = current_revision


def default_connection_dir() -> Path:
    """Where the connection file lives: the user's runtime dir, else ~/.sigilweaver/loom."""
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    if runtime and Path(runtime).is_dir():
        return Path(runtime) / "sigilweaver-loom"
    return Path.home() / ".sigilweaver" / "loom"


def default_connection_file() -> Path:
    return default_connection_dir() / CONNECTION_FILE_NAME


def _write_private(path: Path, text: str) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        os.chmod(path.parent, 0o700)
    except OSError as exc:
        logger.warning("Could not restrict permissions on %s: %s", path.parent, exc)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{secrets.token_hex(6)}.tmp")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(tmp, flags, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp, path)
    except BaseException:
        try:
            tmp.unlink(missing_ok=True)
        except OSError as exc:
            logger.warning("Could not remove temporary connection file %s: %s", tmp, exc)
        raise


def read_connection_file(path: Path | None = None) -> dict[str, Any]:
    """Read the connection file a running Server wrote. Raises FileNotFoundError."""
    target = path or default_connection_file()
    with target.open(encoding="utf-8") as fh:
        data: dict[str, Any] = json.load(fh)
    return data


@dataclass
class LiveDocument:
    doc_id: str
    name: str
    workflow: dict[str, Any]
    revision: int
    updated_by: UpdatedBy
    updated_at: float
    active: bool = True
    agent_note: str | None = None

    def info(self) -> dict[str, Any]:
        return {
            "id": self.doc_id,
            "name": self.name,
            "revision": self.revision,
            "updatedBy": self.updated_by,
            "updatedAt": self.updated_at,
            "active": self.active,
            "toolCount": len(self.workflow.get("tools", [])),
        }


@dataclass
class LiveBridge:
    """Process-wide registry of shared workflows. Thread-safe."""

    connection_file: Path | None = None
    server_url: str = ""
    enabled: bool = False
    allow_run: bool = False
    token: str = ""
    agent_last_seen: float | None = None
    _documents: dict[str, LiveDocument] = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    # -- switch ------------------------------------------------------------

    def enable(self, server_url: str, *, allow_run: bool = False) -> None:
        with self._lock:
            prev_enabled = self.enabled
            prev_allow_run = self.allow_run
            prev_token = self.token
            prev_server_url = self.server_url
            if not self.enabled or not self.token:
                self.token = secrets.token_urlsafe(32)
            self.enabled = True
            self.allow_run = allow_run
            self.server_url = server_url
            try:
                self._write_connection_file()
            except OSError:
                self.enabled = prev_enabled
                self.allow_run = prev_allow_run
                self.token = prev_token
                self.server_url = prev_server_url
                raise

    def disable(self) -> None:
        with self._lock:
            self.enabled = False
            self.allow_run = False
            self.token = ""
            self.agent_last_seen = None
            self._documents.clear()
            self._remove_connection_file()

    def _connection_path(self) -> Path:
        return self.connection_file or default_connection_file()

    def _write_connection_file(self) -> None:
        payload = {
            "version": CONNECTION_FILE_VERSION,
            "url": self.server_url,
            "token": self.token,
            "pid": os.getpid(),
        }
        _write_private(self._connection_path(), json.dumps(payload, indent=2) + "\n")

    def _remove_connection_file(self) -> None:
        path = self._connection_path()
        try:
            data = read_connection_file(path)
        except FileNotFoundError:
            return
        except (OSError, ValueError) as exc:
            logger.warning("Could not read connection file %s during cleanup: %s", path, exc)
            return
        # Leave a file another Server process wrote alone.
        if data.get("pid") == os.getpid():
            try:
                path.unlink()
            except FileNotFoundError:
                return
            except OSError as exc:
                logger.warning("Could not remove connection file %s: %s", path, exc)

    def check_token(self, provided: str | None) -> bool:
        with self._lock:
            if not self.enabled or not self.token or not provided:
                return False
            ok = secrets.compare_digest(provided, self.token)
            if ok:
                self.agent_last_seen = time.time()
            return ok

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "enabled": self.enabled,
                "allowRun": self.allow_run,
                "connectionFile": str(self._connection_path()) if self.enabled else None,
                "agentLastSeen": self.agent_last_seen,
                "documents": [d.info() for d in self._documents.values()],
            }

    def _require_enabled(self) -> None:
        if not self.enabled:
            raise BridgeDisabledError("External agent access is off in Studio")

    # -- documents ---------------------------------------------------------

    def publish(
        self, doc_id: str, name: str, workflow: dict[str, Any], *, active: bool = True
    ) -> int:
        """Studio's copy of a workflow. Always wins: the canvas is the source of truth."""
        with self._lock:
            self._require_enabled()
            existing = self._documents.get(doc_id)
            if active:
                for other in self._documents.values():
                    other.active = False
            if existing is not None and existing.workflow == workflow:
                existing.name = name
                existing.active = active
                return existing.revision
            revision = (existing.revision + 1) if existing else 1
            self._documents[doc_id] = LiveDocument(
                doc_id=doc_id,
                name=name,
                workflow=workflow,
                revision=revision,
                updated_by="studio",
                updated_at=time.time(),
                active=active,
            )
            return revision

    def remove(self, doc_id: str) -> None:
        with self._lock:
            self._documents.pop(doc_id, None)

    def list_documents(self) -> list[dict[str, Any]]:
        with self._lock:
            self._require_enabled()
            return [d.info() for d in self._documents.values()]

    def get(self, doc_id: str | None = None) -> LiveDocument:
        """A shared workflow by id, or the active one when `doc_id` is None."""
        with self._lock:
            self._require_enabled()
            if doc_id is None:
                active = [d for d in self._documents.values() if d.active]
                if not active:
                    raise DocumentNotFoundError("No workflow is open in Studio")
                doc = active[0]
            else:
                found = self._documents.get(doc_id)
                if found is None:
                    raise DocumentNotFoundError(doc_id)
                doc = found
            return LiveDocument(
                **{**doc.__dict__, "workflow": json.loads(json.dumps(doc.workflow))}
            )

    def agent_update(
        self,
        doc_id: str,
        workflow: dict[str, Any],
        base_revision: int,
        note: str | None = None,
    ) -> int:
        """An agent's edit. Rejected when Studio changed the workflow meanwhile."""
        with self._lock:
            self._require_enabled()
            doc = self._documents.get(doc_id)
            if doc is None:
                raise DocumentNotFoundError(doc_id)
            if doc.revision != base_revision:
                raise RevisionConflictError(doc.revision)
            doc.workflow = workflow
            doc.revision += 1
            doc.updated_by = "agent"
            doc.updated_at = time.time()
            doc.agent_note = note
            return doc.revision

    def changes_since(self, doc_id: str, since: int) -> LiveDocument | None:
        """The agent's newest revision after `since`, or None."""
        with self._lock:
            self._require_enabled()
            doc = self._documents.get(doc_id)
            if doc is None or doc.revision <= since or doc.updated_by != "agent":
                return None
            return LiveDocument(
                **{**doc.__dict__, "workflow": json.loads(json.dumps(doc.workflow))}
            )


_bridge = LiveBridge()


def get_bridge() -> LiveBridge:
    return _bridge
