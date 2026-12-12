"""Where the Loom MCP server reads and writes workflows.

- `LiveBackend`: the workflow open in Studio, through a running Loom Server
  (the agent bridge). Studio must have External Agent Access on; edits land
  on the canvas and in Undo history.
- `FileBackend`: `.swwf` files under folders given on the command line.
  Previews and runs happen in this process with the Server's engine.

Both use optimistic concurrency: a save names the revision it started from
and fails with `ConflictError` when the workflow changed meanwhile.
"""

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import quote

import httpx

# File mode runs the engine in this process, so every tool must be registered.
import app.domain.tools.register as _register  # noqa: F401
from app.domain.agent_bridge import inspection
from app.domain.agent_bridge.editing import default_output_socket, exclude_muted_tools
from app.domain.agent_bridge.live import default_connection_file, read_connection_file
from app.domain.agent_bridge.validation import parse_workflow, validate_workflow
from app.domain.models.workflow import Workflow
from app.utils.errors import LoomError

WORKFLOW_SUFFIX = ".swwf"


class BackendError(RuntimeError):
    """A request the backend could not carry out, with a message for the agent."""


class ConflictError(BackendError):
    """The workflow changed since it was read."""


@dataclass
class WorkflowHandle:
    id: str
    name: str
    revision: int
    workflow: dict[str, Any]


class Backend(Protocol):
    mode: str

    async def status(self) -> dict[str, Any]: ...

    async def list_workflows(self) -> list[dict[str, Any]]: ...

    async def get_workflow(self, workflow_id: str | None) -> WorkflowHandle: ...

    async def save_workflow(
        self, handle: WorkflowHandle, workflow: dict[str, Any], note: str | None
    ) -> int: ...

    async def validate(self, workflow: dict[str, Any]) -> dict[str, Any]: ...

    async def preview(
        self, handle: WorkflowHandle, tool_id: str, socket_id: str | None, limit: int
    ) -> dict[str, Any]: ...

    async def run(self, handle: WorkflowHandle) -> dict[str, Any]: ...

    async def inspect_schema(self, handle: WorkflowHandle, tool_id: str) -> dict[str, Any]: ...

    async def profile(
        self,
        handle: WorkflowHandle,
        tool_id: str,
        socket_id: str | None,
        columns: list[str] | None,
        limit: int,
    ) -> dict[str, Any]: ...

    def can_run(self) -> bool: ...

    async def close(self) -> None: ...


# ---------------------------------------------------------------------------
# Live (Studio through the Server)
# ---------------------------------------------------------------------------


class LiveBackend:
    """Talks to the Server's agent bridge, using the connection file it writes."""

    mode = "live"

    def __init__(
        self,
        connection_file: Path | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout: float = 120.0,
    ) -> None:
        self.connection_file = connection_file or default_connection_file()
        self._transport = transport
        self._timeout = timeout
        self._client: httpx.AsyncClient | None = None
        self._client_key: tuple[str, str] | None = None
        self._allow_run = False

    def _connection(self) -> tuple[str, str]:
        try:
            data = read_connection_file(self.connection_file)
        except FileNotFoundError:
            raise BackendError(
                "Loom is not sharing a workflow. In Studio, open Settings -> AI and turn on "
                "'External agent access (MCP)', and keep Studio running."
            )
        except (OSError, ValueError) as exc:
            raise BackendError(f"Could not read {self.connection_file}: {exc}")
        url, token = data.get("url"), data.get("token")
        if not isinstance(url, str) or not isinstance(token, str):
            raise BackendError(f"{self.connection_file} is missing url or token")
        return url.rstrip("/"), token

    async def _http(self) -> httpx.AsyncClient:
        key = self._connection()
        if self._client is None or self._client_key != key:
            if self._client is not None:
                await self._client.aclose()
            self._client = httpx.AsyncClient(
                base_url=f"{key[0]}/api/agent-bridge/agent",
                headers={"X-Loom-Agent-Token": key[1]},
                timeout=self._timeout,
                transport=self._transport,
            )
            self._client_key = key
        return self._client

    async def _request(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        client = await self._http()
        try:
            response = await client.request(method, path, **kwargs)
        except httpx.HTTPError as exc:
            raise BackendError(
                f"Could not reach the Loom Server ({exc}). Is Studio still running?"
            ) from exc
        if response.status_code == 409:
            raise ConflictError(_detail(response))
        if response.status_code >= 400:
            raise BackendError(_detail(response))
        data: dict[str, Any] = response.json()
        return data

    async def status(self) -> dict[str, Any]:
        hello = await self._request("GET", "/hello")
        self._allow_run = bool(hello.get("allowRun"))
        return {"mode": self.mode, "connected": True, "runAllowed": self._allow_run}

    async def list_workflows(self) -> list[dict[str, Any]]:
        data = await self._request("GET", "/documents")
        docs: list[dict[str, Any]] = data.get("documents", [])
        return docs

    async def get_workflow(self, workflow_id: str | None) -> WorkflowHandle:
        doc_id = quote(workflow_id, safe="") if workflow_id else "active"
        data = await self._request("GET", f"/documents/{doc_id}")
        return WorkflowHandle(
            id=str(data["id"]),
            name=str(data.get("name", "")),
            revision=int(data["revision"]),
            workflow=data["workflow"],
        )

    async def save_workflow(
        self, handle: WorkflowHandle, workflow: dict[str, Any], note: str | None
    ) -> int:
        doc_id = quote(handle.id, safe="")
        data = await self._request(
            "PUT",
            f"/documents/{doc_id}",
            json={"workflow": workflow, "baseRevision": handle.revision, "note": note},
        )
        return int(data["revision"])

    async def validate(self, workflow: dict[str, Any]) -> dict[str, Any]:
        return await self._request("POST", "/validate", json={"workflow": workflow})

    async def preview(
        self, handle: WorkflowHandle, tool_id: str, socket_id: str | None, limit: int
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"toolId": tool_id, "limit": limit}
        if socket_id:
            body["socketId"] = socket_id
        doc_id = quote(handle.id, safe="")
        return await self._request("POST", f"/documents/{doc_id}/preview", json=body)

    async def run(self, handle: WorkflowHandle) -> dict[str, Any]:
        doc_id = quote(handle.id, safe="")
        return await self._request("POST", f"/documents/{doc_id}/run")

    async def inspect_schema(self, handle: WorkflowHandle, tool_id: str) -> dict[str, Any]:
        doc_id = quote(handle.id, safe="")
        return await self._request("POST", f"/documents/{doc_id}/schema", json={"toolId": tool_id})

    async def profile(
        self,
        handle: WorkflowHandle,
        tool_id: str,
        socket_id: str | None,
        columns: list[str] | None,
        limit: int,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"toolId": tool_id, "limit": limit}
        if socket_id:
            body["socketId"] = socket_id
        if columns:
            body["columns"] = columns
        doc_id = quote(handle.id, safe="")
        return await self._request("POST", f"/documents/{doc_id}/profile", json=body)

    def can_run(self) -> bool:
        return self._allow_run

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None


def _detail(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        return f"HTTP {response.status_code}: {response.text[:300]}"
    detail = body.get("detail", body) if isinstance(body, dict) else body
    if isinstance(detail, dict):
        message = detail.get("message") or json.dumps(detail)
        return str(message)
    return str(detail)


# ---------------------------------------------------------------------------
# Files
# ---------------------------------------------------------------------------


class FileBackend:
    """Workflow files under the given folders. Paths outside them are refused."""

    mode = "files"

    def __init__(self, roots: list[Path], *, allow_run: bool = False) -> None:
        if not roots:
            raise ValueError("FileBackend needs at least one folder")
        self.roots = [r.expanduser().resolve() for r in roots]
        self._allow_run = allow_run

    def _resolve(self, workflow_id: str) -> Path:
        candidate = Path(workflow_id).expanduser()
        options = [candidate] if candidate.is_absolute() else [r / candidate for r in self.roots]
        for option in options:
            resolved = option.resolve()
            if not any(resolved.is_relative_to(root) for root in self.roots):
                continue
            if resolved.suffix != WORKFLOW_SUFFIX:
                raise BackendError(f"Workflow files end in {WORKFLOW_SUFFIX}: {workflow_id}")
            return resolved
        roots = ", ".join(str(r) for r in self.roots)
        raise BackendError(f"'{workflow_id}' is not inside the allowed folders ({roots})")

    def _display_id(self, path: Path) -> str:
        for root in self.roots:
            if path.is_relative_to(root):
                rel = path.relative_to(root).as_posix()
                return rel if len(self.roots) == 1 else str(path)
        return str(path)

    async def status(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "folders": [str(r) for r in self.roots],
            "runAllowed": self._allow_run,
        }

    async def list_workflows(self) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []
        for root in self.roots:
            for path in sorted(root.rglob(f"*{WORKFLOW_SUFFIX}")):
                if any(part.startswith(".") for part in path.relative_to(root).parts):
                    continue
                resolved = path.resolve()
                if not any(resolved.is_relative_to(r) for r in self.roots):
                    continue
                entry: dict[str, Any] = {"id": self._display_id(resolved)}
                try:
                    data = json.loads(resolved.read_text(encoding="utf-8"))
                    entry["name"] = data.get("meta", {}).get("name")
                    entry["toolCount"] = len(data.get("tools", []))
                except (OSError, ValueError) as exc:
                    entry["error"] = f"unreadable: {exc}"
                found.append(entry)
        return found

    async def get_workflow(self, workflow_id: str | None) -> WorkflowHandle:
        if not workflow_id:
            raise BackendError("Name the workflow file (see list_workflows)")
        path = self._resolve(workflow_id)
        try:
            text = path.read_text(encoding="utf-8")
            revision = path.stat().st_mtime_ns
        except FileNotFoundError:
            raise BackendError(f"No workflow file '{workflow_id}'")
        except OSError as exc:
            raise BackendError(f"Could not read '{workflow_id}': {exc}")
        try:
            workflow = json.loads(text)
        except ValueError as exc:
            raise BackendError(f"'{workflow_id}' is not valid JSON: {exc}")
        return WorkflowHandle(
            id=self._display_id(path),
            name=str(workflow.get("meta", {}).get("name", path.stem)),
            revision=revision,
            workflow=workflow,
        )

    async def save_workflow(
        self, handle: WorkflowHandle, workflow: dict[str, Any], note: str | None
    ) -> int:
        path = self._resolve(handle.id)
        if path.exists():
            if handle.revision == 0:
                raise BackendError(f"'{handle.id}' already exists")
            if path.stat().st_mtime_ns != handle.revision:
                raise ConflictError(f"'{handle.id}' changed on disk since it was read")
        try:
            parse_workflow(workflow)
        except LoomError as exc:
            raise BackendError(str(exc)) from exc
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        tmp.write_text(json.dumps(workflow, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, path)
        return path.stat().st_mtime_ns

    async def validate(self, workflow: dict[str, Any]) -> dict[str, Any]:
        return await validate_workflow(workflow)

    async def preview(
        self, handle: WorkflowHandle, tool_id: str, socket_id: str | None, limit: int
    ) -> dict[str, Any]:
        from app.domain.execution.executor import WorkflowExecutor

        workflow = _executable(handle.workflow)
        if socket_id is None:
            tool = next((t for t in workflow.tools if t.id == tool_id), None)
            if tool is None:
                raise BackendError(f"No tool with id '{tool_id}'")
            socket_id = default_output_socket(tool.model_dump())
            if socket_id is None:
                raise BackendError(f"Tool '{tool_id}' has no output to preview")
        try:
            return await WorkflowExecutor().execute_single_tool(
                workflow=workflow, tool_id=tool_id, socket_id=socket_id, preview_limit=limit
            )
        except LoomError as exc:
            raise _execution_error(exc) from exc

    async def run(self, handle: WorkflowHandle) -> dict[str, Any]:
        from app.domain.execution.executor import WorkflowExecutor

        if not self._allow_run:
            raise BackendError("Running workflows is off; start the server with --allow-run")
        # Like a Studio run, tools in muted containers stay out.
        raw, muted = exclude_muted_tools(handle.workflow)
        workflow = _executable(raw)
        try:
            result = await WorkflowExecutor().execute_workflow(workflow=workflow, preview_limit=5)
        except LoomError as exc:
            raise _execution_error(exc) from exc
        if muted:
            result = {**result, "mutedToolsSkipped": muted}
        return result

    async def inspect_schema(self, handle: WorkflowHandle, tool_id: str) -> dict[str, Any]:
        workflow = _executable(handle.workflow)
        try:
            return await inspection.inspect_tool_schema(workflow, tool_id)
        except inspection.InspectionError as exc:
            raise BackendError(str(exc)) from exc
        except LoomError as exc:
            raise _execution_error(exc) from exc

    async def profile(
        self,
        handle: WorkflowHandle,
        tool_id: str,
        socket_id: str | None,
        columns: list[str] | None,
        limit: int,
    ) -> dict[str, Any]:
        workflow = _executable(handle.workflow)
        try:
            return await inspection.profile_tool_output(
                workflow, tool_id, socket_id=socket_id, columns=columns, limit=limit
            )
        except inspection.InspectionError as exc:
            raise BackendError(str(exc)) from exc
        except LoomError as exc:
            raise _execution_error(exc) from exc

    def can_run(self) -> bool:
        return self._allow_run

    async def close(self) -> None:
        return None


def _executable(raw: dict[str, Any]) -> Workflow:
    """Parse a workflow and resolve its saved connections, as the Server does."""
    from app.domain.connections.resolver import get_connection_resolver

    resolver = get_connection_resolver()
    try:
        workflow = parse_workflow(raw)
        resolved = resolver.resolve_workflow_connections(workflow, hub_connections=None)
        resolver.validate_client_connections(resolved)
    except LoomError as exc:
        raise BackendError(str(exc)) from exc
    return resolved


def _execution_error(exc: LoomError) -> BackendError:
    tool_id = getattr(exc, "tool_id", None)
    where = f" (tool {tool_id})" if tool_id else ""
    return BackendError(f"{type(exc).__name__}{where}: {exc}")
