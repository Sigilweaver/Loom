"""External agent bridge routes.

Two groups:

- Studio routes (``/agent-bridge/...``) sit behind the normal session auth.
  Studio turns the bridge on and off, publishes the open workflow and polls
  for an agent's edits.
- Agent routes (``/agent-bridge/agent/...``) are for the Loom MCP server.
  They skip session auth (the agent never sees Studio's session token) and
  instead require the bridge token from the connection file, sent as
  ``X-Loom-Agent-Token``. They answer 403 while External Agent Access is off.

The bridge is not available in hub mode: a shared server must not hand a
local agent its users' workflows.
"""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

from app.config import settings
from app.domain.agent_bridge import inspection
from app.domain.agent_bridge.editing import default_output_socket, exclude_muted_tools
from app.domain.agent_bridge.live import (
    BridgeDisabledError,
    DocumentNotFoundError,
    LiveBridge,
    RevisionConflictError,
    get_bridge,
)
from app.domain.agent_bridge.validation import parse_workflow, validate_workflow
from app.domain.connections.resolver import ConnectionResolver, get_connection_resolver
from app.domain.execution.executor import WorkflowExecutor
from app.domain.models.workflow import Workflow
from app.utils.errors import LoomError

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/agent-bridge", tags=["agent-bridge"])

AGENT_TOKEN_HEADER = "X-Loom-Agent-Token"


def _require_local_mode() -> None:
    if settings.auth_mode == "hub":
        raise HTTPException(
            status_code=403, detail="External agent access is not available in hub mode"
        )


def _server_url() -> str:
    host = settings.host
    if host in ("", "0.0.0.0", "::"):
        host = "127.0.0.1"
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    return f"http://{host}:{settings.port}"


def _bridge_errors(exc: Exception) -> HTTPException:
    if isinstance(exc, BridgeDisabledError):
        return HTTPException(status_code=403, detail=str(exc))
    if isinstance(exc, DocumentNotFoundError):
        return HTTPException(status_code=404, detail=f"No shared workflow '{exc.args[0]}'")
    if isinstance(exc, RevisionConflictError):
        return HTTPException(
            status_code=409,
            detail={"message": str(exc), "currentRevision": exc.current_revision},
        )
    return HTTPException(status_code=500, detail=str(exc))


# ---------------------------------------------------------------------------
# Studio side
# ---------------------------------------------------------------------------


class BridgeStateRequest(BaseModel):
    enabled: bool
    allow_run: bool = Field(default=False, alias="allowRun")


class PublishRequest(BaseModel):
    name: str
    workflow: dict[str, Any]
    active: bool = True


@router.get("/status")
async def bridge_status() -> dict[str, Any]:
    """Whether the bridge is on, where the connection file is and what is shared."""
    if settings.auth_mode == "hub":
        return {"available": False, "reason": "Not available in hub mode", "enabled": False}
    return {"available": True, **get_bridge().status()}


@router.put("/state")
async def set_bridge_state(request: BridgeStateRequest) -> dict[str, Any]:
    """Turn the bridge on or off (Studio's External Agent Access switch)."""
    _require_local_mode()
    bridge = get_bridge()
    if settings.agent_bridge_file:
        bridge.connection_file = Path(settings.agent_bridge_file).expanduser()
    if request.enabled:
        try:
            bridge.enable(_server_url(), allow_run=request.allow_run)
        except OSError as exc:
            raise HTTPException(
                status_code=500, detail=f"Could not write the agent connection file: {exc}"
            )
    else:
        bridge.disable()
    return {"available": True, **bridge.status()}


@router.put("/documents/{doc_id}")
async def publish_document(doc_id: str, request: PublishRequest) -> dict[str, Any]:
    _require_local_mode()
    try:
        revision = get_bridge().publish(
            doc_id, request.name, request.workflow, active=request.active
        )
    except BridgeDisabledError as exc:
        raise _bridge_errors(exc)
    return {"revision": revision}


@router.get("/documents/{doc_id}/changes")
async def document_changes(doc_id: str, since: int = 0) -> dict[str, Any]:
    """The agent's newest edit after revision `since`, if there is one."""
    _require_local_mode()
    try:
        doc = get_bridge().changes_since(doc_id, since)
    except BridgeDisabledError as exc:
        raise _bridge_errors(exc)
    if doc is None:
        return {"changed": False}
    return {
        "changed": True,
        "revision": doc.revision,
        "workflow": doc.workflow,
        "note": doc.agent_note,
    }


@router.delete("/documents/{doc_id}", status_code=204)
async def remove_document(doc_id: str) -> None:
    _require_local_mode()
    get_bridge().remove(doc_id)


# ---------------------------------------------------------------------------
# Agent side
# ---------------------------------------------------------------------------


def require_agent(
    x_loom_agent_token: Annotated[str | None, Header()] = None,
) -> LiveBridge:
    """Dependency: the caller holds the bridge token and the bridge is on."""
    _require_local_mode()
    bridge = get_bridge()
    if not bridge.enabled:
        raise HTTPException(status_code=403, detail="External agent access is off in Studio")
    if not bridge.check_token(x_loom_agent_token):
        raise HTTPException(status_code=401, detail="Invalid or missing agent token")
    return bridge


AgentBridge = Annotated[LiveBridge, Depends(require_agent)]


class AgentUpdateRequest(BaseModel):
    workflow: dict[str, Any]
    base_revision: int = Field(alias="baseRevision")
    note: str | None = None


class AgentPreviewRequest(BaseModel):
    tool_id: str = Field(alias="toolId")
    socket_id: str | None = Field(default=None, alias="socketId")
    limit: int = Field(default=20, ge=1, le=1000)


class AgentSchemaRequest(BaseModel):
    tool_id: str = Field(alias="toolId")


class AgentProfileRequest(BaseModel):
    tool_id: str = Field(alias="toolId")
    socket_id: str | None = Field(default=None, alias="socketId")
    columns: list[str] | None = None
    limit: int = Field(default=inspection.DEFAULT_PROFILE_ROWS, ge=1)


class AgentValidateRequest(BaseModel):
    workflow: dict[str, Any] | None = None


@router.get("/agent/hello")
async def agent_hello(bridge: AgentBridge) -> dict[str, Any]:
    return {"ok": True, "allowRun": bridge.allow_run}


@router.get("/agent/documents")
async def agent_list_documents(bridge: AgentBridge) -> dict[str, Any]:
    try:
        return {"documents": bridge.list_documents()}
    except BridgeDisabledError as exc:
        raise _bridge_errors(exc)


def _doc_id(doc_id: str) -> str | None:
    return None if doc_id in ("active", "") else doc_id


@router.get("/agent/documents/{doc_id}")
async def agent_get_document(doc_id: str, bridge: AgentBridge) -> dict[str, Any]:
    try:
        doc = bridge.get(_doc_id(doc_id))
    except (BridgeDisabledError, DocumentNotFoundError) as exc:
        raise _bridge_errors(exc)
    return {**doc.info(), "workflow": doc.workflow}


@router.put("/agent/documents/{doc_id}")
async def agent_update_document(
    doc_id: str, request: AgentUpdateRequest, bridge: AgentBridge
) -> dict[str, Any]:
    try:
        target = bridge.get(_doc_id(doc_id)).doc_id
        parse_workflow(request.workflow)
        revision = bridge.agent_update(
            target, request.workflow, request.base_revision, request.note
        )
    except LoomError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except (BridgeDisabledError, DocumentNotFoundError, RevisionConflictError) as exc:
        raise _bridge_errors(exc)
    return {"id": target, "revision": revision}


@router.post("/agent/validate")
async def agent_validate(request: AgentValidateRequest, bridge: AgentBridge) -> dict[str, Any]:
    if request.workflow is None:
        raise HTTPException(status_code=400, detail="workflow is required")
    return await validate_workflow(request.workflow)


@asynccontextmanager
async def _executable(
    bridge: LiveBridge,
    doc_id: str,
    resolver: ConnectionResolver,
    *,
    skip_muted: bool = False,
) -> AsyncIterator[tuple[str, Workflow]]:
    try:
        doc = bridge.get(_doc_id(doc_id))
    except (BridgeDisabledError, DocumentNotFoundError) as exc:
        raise _bridge_errors(exc)
    raw = exclude_muted_tools(doc.workflow)[0] if skip_muted else doc.workflow
    try:
        workflow = parse_workflow(raw)
        resolved = resolver.resolve_workflow_connections(workflow, hub_connections=None)
        resolver.validate_client_connections(resolved)
    except LoomError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    yield doc.doc_id, resolved


def _first_output(workflow: Workflow, tool_id: str) -> str:
    for tool in workflow.tools:
        if tool.id == tool_id:
            socket_id = default_output_socket(tool.model_dump())
            if socket_id:
                return socket_id
            raise HTTPException(status_code=400, detail=f"Tool '{tool_id}' has no output socket")
    raise HTTPException(status_code=404, detail=f"No tool with id '{tool_id}'")


def _execution_error(exc: LoomError) -> HTTPException:
    detail: dict[str, Any] = {"message": str(exc), "errorType": type(exc).__name__}
    tool_id = getattr(exc, "tool_id", None)
    if tool_id:
        detail["toolId"] = tool_id
    return HTTPException(status_code=422, detail=detail)


@router.post("/agent/documents/{doc_id}/preview")
async def agent_preview(
    doc_id: str,
    request: AgentPreviewRequest,
    bridge: AgentBridge,
    resolver: ConnectionResolver = Depends(get_connection_resolver),
) -> dict[str, Any]:
    """Run a tool and its upstream tools and return the first rows of one output.

    Output (write) tools never run here: they have no output socket to
    preview, and only their upstream tools run.
    """
    limit = min(request.limit, settings.max_preview_rows)
    async with _executable(bridge, doc_id, resolver) as (_, workflow):
        socket_id = request.socket_id or _first_output(workflow, request.tool_id)
        try:
            return await WorkflowExecutor().execute_single_tool(
                workflow=workflow,
                tool_id=request.tool_id,
                socket_id=socket_id,
                preview_limit=limit,
            )
        except LoomError as exc:
            raise _execution_error(exc)


@router.post("/agent/documents/{doc_id}/run")
async def agent_run(
    doc_id: str,
    bridge: AgentBridge,
    resolver: ConnectionResolver = Depends(get_connection_resolver),
) -> dict[str, Any]:
    """Run the whole workflow, writing its outputs. Needs "Let agents run" in Studio."""
    if not bridge.allow_run:
        raise HTTPException(
            status_code=403,
            detail="Running whole workflows is off. Turn on 'Let agents run workflows' in Studio.",
        )
    # Like a Studio run, tools in muted containers stay out.
    async with _executable(bridge, doc_id, resolver, skip_muted=True) as (_, workflow):
        try:
            result = await WorkflowExecutor().execute_workflow(workflow=workflow, preview_limit=5)
        except LoomError as exc:
            raise _execution_error(exc)
    return result


@router.post("/agent/documents/{doc_id}/schema")
async def agent_tool_schema(
    doc_id: str,
    request: AgentSchemaRequest,
    bridge: AgentBridge,
    resolver: ConnectionResolver = Depends(get_connection_resolver),
) -> dict[str, Any]:
    """A tool's input and output columns and how its output differs from its input."""
    async with _executable(bridge, doc_id, resolver) as (_, workflow):
        try:
            return await inspection.inspect_tool_schema(workflow, request.tool_id)
        except inspection.InspectionError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except LoomError as exc:
            raise _execution_error(exc)


@router.post("/agent/documents/{doc_id}/profile")
async def agent_profile(
    doc_id: str,
    request: AgentProfileRequest,
    bridge: AgentBridge,
    resolver: ConnectionResolver = Depends(get_connection_resolver),
) -> dict[str, Any]:
    """Statistics over the first rows of a tool's output. Writes nothing."""
    async with _executable(bridge, doc_id, resolver) as (_, workflow):
        try:
            return await inspection.profile_tool_output(
                workflow,
                request.tool_id,
                socket_id=request.socket_id,
                columns=request.columns,
                limit=request.limit,
            )
        except inspection.InspectionError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except LoomError as exc:
            raise _execution_error(exc)
