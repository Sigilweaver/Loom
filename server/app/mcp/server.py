"""MCP tools that let an outside agent inspect, edit, validate and run Loom workflows.

`build_server(backend)` returns a server ready for `run_stdio_async()`. The
backend decides where workflows live (see `app.mcp.backends`). Every edit is
read-modify-write against the workflow's revision, retried once when the
workflow changed in between, and answered with the new revision and a
validation report so the agent sees the effect of its change straight away.
"""

import copy
from collections.abc import Callable
from typing import Any

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations

from app.domain.agent_bridge import catalog, editing
from app.mcp.backends import Backend, BackendError, ConflictError, FileBackend, WorkflowHandle

SERVER_NAME = "loom"

INSTRUCTIONS = """\
Loom is a visual ETL tool. A workflow is a graph of tools (Input, Filter, Join,
Formula, Output, ...) joined by wires from an output socket to an input socket.

Suggested loop:
1. get_workflow to see the tools, their configs and wiring.
2. list_tool_types / get_tool_type to learn a tool's config fields and examples
   before adding or changing it.
3. Edit with add_tool, update_tool_config, connect_tools and friends, or several
   steps at once with apply_edits. Each edit returns the new revision and a
   validation report.
4. preview_tool_output to check the rows a tool produces.
5. run_workflow writes the workflow's outputs; it only works when the user
   allowed it.

Tool ids are opaque strings; use the ids get_workflow returns. When a workflow
id is optional, leaving it out means the workflow open in Studio (live mode).
"""

READ = ToolAnnotations(read_only_hint=True, destructive_hint=False, open_world_hint=False)
EDIT = ToolAnnotations(
    read_only_hint=False, destructive_hint=False, idempotent_hint=False, open_world_hint=False
)
REMOVE = ToolAnnotations(read_only_hint=False, destructive_hint=True, open_world_hint=False)
RUN = ToolAnnotations(read_only_hint=False, destructive_hint=True, open_world_hint=True)

Mutation = Callable[[dict[str, Any]], Any]


def _error(exc: Exception) -> ToolError:
    return ToolError(str(exc))


def _handle_info(handle: WorkflowHandle) -> dict[str, Any]:
    return {"id": handle.id, "name": handle.name, "revision": handle.revision}


def apply_edit_list(workflow: dict[str, Any], edits: list[dict[str, Any]]) -> list[Any]:
    """Apply a list of edit operations in order. Raises EditError on the first bad one.

    An `add_tool` edit may carry `"ref": "name"`; later edits can then name
    that tool as `"$name"` wherever a tool id is expected.
    """
    refs: dict[str, str] = {}

    def tool_id(value: Any, field: str) -> str:
        if not isinstance(value, str) or not value:
            raise editing.EditError(f"'{field}' must be a tool id")
        if value.startswith("$"):
            ref = value[1:]
            if ref not in refs:
                raise editing.EditError(f"Unknown ref '{value}' (refs come from earlier add_tool)")
            return refs[ref]
        return value

    results: list[Any] = []
    for index, edit in enumerate(edits):
        op = edit.get("op")
        try:
            if op == "add_tool":
                tool = editing.add_tool(
                    workflow,
                    str(edit.get("type", "")),
                    edit.get("config"),
                    x=edit.get("x"),
                    y=edit.get("y"),
                    comment=edit.get("comment"),
                )
                if isinstance(edit.get("ref"), str):
                    refs[edit["ref"]] = tool["id"]
                results.append({"op": op, "toolId": tool["id"]})
            elif op == "update_config":
                editing.update_tool_config(
                    workflow,
                    tool_id(edit.get("toolId"), "toolId"),
                    edit.get("config") or {},
                    replace=bool(edit.get("replace", False)),
                    remove_keys=edit.get("removeKeys"),
                )
                results.append({"op": op})
            elif op == "set_comment":
                editing.set_tool_comment(
                    workflow, tool_id(edit.get("toolId"), "toolId"), edit.get("comment")
                )
                results.append({"op": op})
            elif op == "move":
                editing.move_tool(
                    workflow,
                    tool_id(edit.get("toolId"), "toolId"),
                    float(edit["x"]),
                    float(edit["y"]),
                )
                results.append({"op": op})
            elif op == "remove_tool":
                removed = editing.remove_tool(workflow, tool_id(edit.get("toolId"), "toolId"))
                results.append({"op": op, "wiresRemoved": removed})
            elif op == "connect":
                wire = editing.connect_tools(
                    workflow,
                    tool_id(edit.get("fromTool"), "fromTool"),
                    tool_id(edit.get("toTool"), "toTool"),
                    from_socket=edit.get("fromSocket"),
                    to_socket=edit.get("toSocket"),
                )
                results.append({"op": op, "wire": wire})
            elif op == "disconnect":
                removed = editing.disconnect_tools(
                    workflow,
                    tool_id(edit.get("fromTool"), "fromTool"),
                    tool_id(edit.get("toTool"), "toTool"),
                    from_socket=edit.get("fromSocket"),
                    to_socket=edit.get("toSocket"),
                )
                results.append({"op": op, "wiresRemoved": removed})
            else:
                raise editing.EditError(
                    "op must be one of add_tool, update_config, set_comment, move, "
                    "remove_tool, connect, disconnect"
                )
        except (KeyError, TypeError, ValueError) as exc:
            raise editing.EditError(f"Edit {index + 1} ({op}): {exc}") from exc
    return results


def build_server(backend: Backend, *, read_only: bool = False) -> MCPServer:
    """Create the Loom MCP server. With `read_only`, no edit or run tools are offered."""
    server = MCPServer(SERVER_NAME, instructions=INSTRUCTIONS)

    async def edit(workflow_id: str | None, mutate: Mutation, note: str | None) -> dict[str, Any]:
        last_conflict: ConflictError | None = None
        for _ in range(2):
            try:
                handle = await backend.get_workflow(workflow_id)
                workflow = copy.deepcopy(handle.workflow)
                result = mutate(workflow)
                revision = await backend.save_workflow(handle, workflow, note)
            except ConflictError as exc:
                last_conflict = exc
                continue
            except (BackendError, editing.EditError) as exc:
                raise _error(exc) from exc
            try:
                validation = await backend.validate(workflow)
            except BackendError as exc:
                validation = {
                    "available": False,
                    "error": f"Changes were saved, but validation could not run: {exc}",
                }
            return {
                "workflow": {**_handle_info(handle), "revision": revision},
                "result": result,
                "validation": validation,
            }
        raise ToolError(f"The workflow kept changing while editing: {last_conflict}")

    # -- Inspection ---------------------------------------------------------

    @server.tool(
        name="loom_status",
        description="Where this server reads workflows from and whether running is allowed.",
        annotations=READ,
    )
    async def loom_status() -> dict[str, Any]:
        try:
            status = await backend.status()
        except BackendError as exc:
            return {"mode": backend.mode, "connected": False, "message": str(exc)}
        return {**status, "readOnly": read_only}

    @server.tool(
        name="list_workflows",
        description=(
            "List the workflows available: in live mode, the workflows Studio is sharing "
            "(one is marked active); in file mode, the .swwf files in the allowed folders."
        ),
        annotations=READ,
    )
    async def list_workflows() -> dict[str, Any]:
        try:
            return {"workflows": await backend.list_workflows()}
        except BackendError as exc:
            raise _error(exc) from exc

    @server.tool(
        name="get_workflow",
        description=(
            "Read a workflow: a compact summary of its tools and wiring, plus the full "
            "workflow JSON (tool configs included) unless summary_only is true. Leave "
            "workflow_id out for the workflow open in Studio."
        ),
        annotations=READ,
    )
    async def get_workflow(
        workflow_id: str | None = None, summary_only: bool = False
    ) -> dict[str, Any]:
        try:
            handle = await backend.get_workflow(workflow_id)
        except BackendError as exc:
            raise _error(exc) from exc
        result: dict[str, Any] = {
            **_handle_info(handle),
            "summary": editing.summarize_workflow(handle.workflow),
        }
        if not summary_only:
            result["workflow"] = handle.workflow
        return result

    @server.tool(
        name="list_tool_types",
        description="List the kinds of tool a workflow can use, with a one-line description each.",
        annotations=READ,
    )
    async def list_tool_types() -> dict[str, Any]:
        return {"toolTypes": catalog.list_tool_summaries()}

    @server.tool(
        name="get_tool_type",
        description=(
            "Full reference for one tool type: sockets, default config, config fields, "
            "worked examples and the Server's config schema. Accepts the type or its name."
        ),
        annotations=READ,
    )
    async def get_tool_type(tool_type: str) -> dict[str, Any]:
        resolved = catalog.resolve_tool_type(tool_type)
        entry = catalog.get_tool_entry(resolved) if resolved else None
        if entry is None:
            raise ToolError(
                f"Unknown tool type '{tool_type}'. Known: {', '.join(catalog.tool_types())}"
            )
        return entry

    @server.tool(
        name="validate_workflow",
        description=(
            "Check a workflow for problems without running it: unknown tool types, bad "
            "configs, loops, dangling wires and unconnected inputs."
        ),
        annotations=READ,
    )
    async def validate_workflow(workflow_id: str | None = None) -> dict[str, Any]:
        try:
            handle = await backend.get_workflow(workflow_id)
            return {**_handle_info(handle), **(await backend.validate(handle.workflow))}
        except BackendError as exc:
            raise _error(exc) from exc

    @server.tool(
        name="preview_tool_output",
        description=(
            "Run one tool and the tools upstream of it, and return the first rows and the "
            "schema of one of its outputs. Writes no output files."
        ),
        annotations=READ,
    )
    async def preview_tool_output(
        tool_id: str,
        workflow_id: str | None = None,
        socket_id: str | None = None,
        limit: int = 20,
    ) -> dict[str, Any]:
        limit = max(1, min(int(limit), 1000))
        try:
            handle = await backend.get_workflow(workflow_id)
            return await backend.preview(handle, tool_id, socket_id, limit)
        except BackendError as exc:
            raise _error(exc) from exc

    if read_only:
        return server

    # -- Editing ------------------------------------------------------------

    @server.tool(
        name="add_tool",
        description=(
            "Add a tool. config is merged over the type's defaults; position is chosen "
            "for you unless x and y are given. Returns the new tool's id."
        ),
        annotations=EDIT,
    )
    async def add_tool(
        tool_type: str,
        config: dict[str, Any] | None = None,
        workflow_id: str | None = None,
        x: float | None = None,
        y: float | None = None,
        comment: str | None = None,
        connect_from: str | None = None,
    ) -> dict[str, Any]:
        """`connect_from` wires an existing tool's main output into the new tool."""

        def mutate(wf: dict[str, Any]) -> dict[str, Any]:
            tool = editing.add_tool(wf, tool_type, config, x=x, y=y, comment=comment)
            result: dict[str, Any] = {"toolId": tool["id"], "type": tool["type"]}
            if connect_from:
                result["wire"] = editing.connect_tools(wf, connect_from, tool["id"])
            return result

        return await edit(workflow_id, mutate, f"Added {tool_type}")

    @server.tool(
        name="update_tool_config",
        description=(
            "Change a tool's config. Top-level keys in config are merged into the current "
            "config (replace=true swaps the whole config); remove_keys deletes keys."
        ),
        annotations=EDIT,
    )
    async def update_tool_config(
        tool_id: str,
        config: dict[str, Any],
        workflow_id: str | None = None,
        replace: bool = False,
        remove_keys: list[str] | None = None,
    ) -> dict[str, Any]:
        def mutate(wf: dict[str, Any]) -> dict[str, Any]:
            tool = editing.update_tool_config(
                wf, tool_id, config, replace=replace, remove_keys=remove_keys
            )
            return {"toolId": tool_id, "config": tool["config"]}

        return await edit(workflow_id, mutate, "Changed a tool's settings")

    @server.tool(
        name="set_tool_comment",
        description="Set the short comment shown on a tool in Studio. An empty comment removes it.",
        annotations=EDIT,
    )
    async def set_tool_comment(
        tool_id: str, comment: str, workflow_id: str | None = None
    ) -> dict[str, Any]:
        def mutate(wf: dict[str, Any]) -> dict[str, Any]:
            editing.set_tool_comment(wf, tool_id, comment)
            return {"toolId": tool_id}

        return await edit(workflow_id, mutate, "Commented a tool")

    @server.tool(
        name="remove_tool",
        description="Remove a tool and every wire connected to it.",
        annotations=REMOVE,
    )
    async def remove_tool(tool_id: str, workflow_id: str | None = None) -> dict[str, Any]:
        def mutate(wf: dict[str, Any]) -> dict[str, Any]:
            return {"toolId": tool_id, "wiresRemoved": editing.remove_tool(wf, tool_id)}

        return await edit(workflow_id, mutate, "Removed a tool")

    @server.tool(
        name="connect_tools",
        description=(
            "Wire an output of one tool to an input of another. The output defaults to the "
            "tool's main output (Join: output-match, Filter: output-true) and the input to "
            "the first input; name sockets for the others (Join inputs: input-left, "
            "input-right; Filter: output-false)."
        ),
        annotations=EDIT,
    )
    async def connect_tools(
        from_tool: str,
        to_tool: str,
        from_socket: str | None = None,
        to_socket: str | None = None,
        workflow_id: str | None = None,
    ) -> dict[str, Any]:
        def mutate(wf: dict[str, Any]) -> dict[str, Any]:
            wire = editing.connect_tools(
                wf, from_tool, to_tool, from_socket=from_socket, to_socket=to_socket
            )
            return {"wire": wire}

        return await edit(workflow_id, mutate, "Connected tools")

    @server.tool(
        name="disconnect_tools",
        description="Remove the wires from one tool to another (optionally only given sockets).",
        annotations=REMOVE,
    )
    async def disconnect_tools(
        from_tool: str,
        to_tool: str,
        from_socket: str | None = None,
        to_socket: str | None = None,
        workflow_id: str | None = None,
    ) -> dict[str, Any]:
        def mutate(wf: dict[str, Any]) -> dict[str, Any]:
            removed = editing.disconnect_tools(
                wf, from_tool, to_tool, from_socket=from_socket, to_socket=to_socket
            )
            return {"wiresRemoved": removed}

        return await edit(workflow_id, mutate, "Disconnected tools")

    @server.tool(
        name="apply_edits",
        description=(
            "Apply several edits as one change (all or nothing; one Undo step in Studio). "
            "Each edit is an object with op: add_tool {type, config?, x?, y?, comment?, "
            "ref?}, update_config {toolId, config, replace?, removeKeys?}, set_comment "
            "{toolId, comment}, move {toolId, x, y}, remove_tool {toolId}, connect "
            "{fromTool, toTool, fromSocket?, toSocket?} or disconnect {same}. A tool added "
            'with "ref": "src" can be named "$src" in later edits.'
        ),
        annotations=REMOVE,
    )
    async def apply_edits(
        edits: list[dict[str, Any]],
        workflow_id: str | None = None,
        note: str | None = None,
    ) -> dict[str, Any]:
        if not edits:
            raise ToolError("edits is empty")

        def mutate(wf: dict[str, Any]) -> list[Any]:
            return apply_edit_list(wf, edits)

        return await edit(workflow_id, mutate, note or f"{len(edits)} edits")

    @server.tool(
        name="run_workflow",
        description=(
            "Run the whole workflow, writing its outputs (files or database tables). "
            "Only works when the user allowed agents to run workflows."
        ),
        annotations=RUN,
    )
    async def run_workflow(workflow_id: str | None = None) -> dict[str, Any]:
        try:
            handle = await backend.get_workflow(workflow_id)
            return await backend.run(handle)
        except BackendError as exc:
            raise _error(exc) from exc

    if isinstance(backend, FileBackend):
        file_backend = backend

        @server.tool(
            name="create_workflow",
            description=(
                "Create a new, empty workflow file (path ends in .swwf, inside an allowed "
                "folder). Refuses to overwrite an existing file."
            ),
            annotations=EDIT,
        )
        async def create_workflow(path: str, name: str, description: str = "") -> dict[str, Any]:
            handle = WorkflowHandle(id=path, name=name, revision=0, workflow={})
            try:
                revision = await file_backend.save_workflow(
                    handle, editing.new_workflow(name, description), None
                )
                created = await file_backend.get_workflow(path)
            except BackendError as exc:
                raise _error(exc) from exc
            return {**_handle_info(created), "revision": revision}

    return server
