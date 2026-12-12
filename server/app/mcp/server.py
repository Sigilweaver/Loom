"""MCP tools that let an outside agent inspect, edit, validate and run Loom workflows.

`build_server(backend)` returns a server ready for `run_stdio_async()`. The
backend decides where workflows live (see `app.mcp.backends`). Every edit is
read-modify-write against the workflow's revision, retried once when the
workflow changed in between, and answered with the new revision and a
validation report so the agent sees the effect of its change straight away.
"""

import copy
import json
from collections.abc import Callable
from typing import Any

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations

from app.domain.agent_bridge import catalog, editing, layout
from app.mcp.backends import Backend, BackendError, ConflictError, FileBackend, WorkflowHandle
from app.mcp.hub import HubClient, HubError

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

Before writing a config that names columns, inspect_tool_schema shows the
columns a tool receives and produces (and what it adds, drops, renames or
retypes); profile_tool_output shows nulls, distinct counts, ranges and top
values, so filters and joins use real column names and values.

Containers are titled frames that group tools on Studio's canvas
(create_container, update_container, ungroup_container); tools in a muted
container are left out of runs. auto_layout_workflow tidies tool positions.

Tool ids are opaque strings; use the ids get_workflow returns. When a workflow
id is optional, leaving it out means the workflow open in Studio (live mode).
"""

HUB_INSTRUCTIONS = """
This server is also connected to a Loom Hub (tools starting with hub_): list
Hub workflows, their versions, schedules, executions and run logs. Hub ids are
UUIDs from the hub_list_* tools. Hub workflows are read-only here.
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

    An `add_tool` or `create_container` edit may carry `"ref": "name"`; later
    edits can then name that tool or container as `"$name"`.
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
            elif op == "create_container":
                container = editing.create_container(
                    workflow,
                    [tool_id(t, "toolIds") for t in edit.get("toolIds") or []],
                    title=edit.get("title"),
                    color=edit.get("color"),
                    collapsed=bool(edit.get("collapsed", False)),
                    muted=bool(edit.get("muted", False)),
                )
                if isinstance(edit.get("ref"), str):
                    refs[edit["ref"]] = container["id"]
                results.append({"op": op, "containerId": container["id"]})
            elif op == "update_container":
                editing.update_container(
                    workflow,
                    tool_id(edit.get("containerId"), "containerId"),
                    title=edit.get("title"),
                    color=edit.get("color"),
                    collapsed=edit.get("collapsed"),
                    muted=edit.get("muted"),
                    tool_ids=None
                    if edit.get("toolIds") is None
                    else [tool_id(t, "toolIds") for t in edit["toolIds"]],
                    add_tool_ids=[tool_id(t, "addToolIds") for t in edit.get("addToolIds") or []],
                    remove_tool_ids=[
                        tool_id(t, "removeToolIds") for t in edit.get("removeToolIds") or []
                    ],
                )
                results.append({"op": op})
            elif op == "ungroup_container":
                freed = editing.ungroup_container(
                    workflow, tool_id(edit.get("containerId"), "containerId")
                )
                results.append({"op": op, "toolIds": freed})
            elif op == "auto_layout":
                laid = layout.auto_layout(
                    workflow,
                    tool_ids=None
                    if edit.get("toolIds") is None
                    else [tool_id(t, "toolIds") for t in edit["toolIds"]],
                    direction=edit.get("direction", "LR"),
                )
                results.append({"op": op, "moved": len(laid["positions"])})
            else:
                raise editing.EditError(
                    "op must be one of add_tool, update_config, set_comment, move, "
                    "remove_tool, connect, disconnect, create_container, update_container, "
                    "ungroup_container, auto_layout"
                )
        except (KeyError, TypeError, ValueError) as exc:
            raise editing.EditError(f"Edit {index + 1} ({op}): {exc}") from exc
    return results


def build_server(
    backend: Backend, *, read_only: bool = False, hub: HubClient | None = None
) -> MCPServer:
    """Create the Loom MCP server.

    With `read_only`, no edit or run tools are offered. With `hub`, Hub
    inspection tools are added (and hub_trigger_run when the client allows
    runs and the server is not read-only).
    """
    instructions = INSTRUCTIONS + (HUB_INSTRUCTIONS if hub is not None else "")
    server = MCPServer(SERVER_NAME, instructions=instructions)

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
            status = {**(await backend.status()), "readOnly": read_only}
        except BackendError as exc:
            status = {"mode": backend.mode, "connected": False, "message": str(exc)}
        if hub is not None:
            try:
                status["hub"] = await hub.status()
            except HubError as exc:
                status["hub"] = {"url": hub.base_url, "connected": False, "message": str(exc)}
            status["hub"]["runAllowed"] = hub.allow_run and not read_only
        return status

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

    @server.tool(
        name="inspect_tool_schema",
        description=(
            "The columns (name and type) on each input and output of a tool, and how its "
            "main output differs from its main input: added, removed, renamed and "
            "type-changed columns. Runs the tool and its upstream tools; writes nothing."
        ),
        annotations=READ,
    )
    async def inspect_tool_schema(tool_id: str, workflow_id: str | None = None) -> dict[str, Any]:
        try:
            handle = await backend.get_workflow(workflow_id)
            return await backend.inspect_schema(handle, tool_id)
        except BackendError as exc:
            raise _error(exc) from exc

    @server.tool(
        name="profile_tool_output",
        description=(
            "Statistics over the first rows (default 1000) of one of a tool's outputs: per "
            "column the null count and percent, distinct count, min/max/mean/median for "
            "numbers and dates, empty strings and the most common values. Use it to pick "
            "filter values, join keys and types. Writes nothing."
        ),
        annotations=READ,
    )
    async def profile_tool_output(
        tool_id: str,
        workflow_id: str | None = None,
        socket_id: str | None = None,
        columns: list[str] | None = None,
        limit: int = 1000,
    ) -> dict[str, Any]:
        limit = max(1, int(limit))
        try:
            handle = await backend.get_workflow(workflow_id)
            return await backend.profile(handle, tool_id, socket_id, columns, limit)
        except BackendError as exc:
            raise _error(exc) from exc

    if hub is not None:
        _add_hub_tools(server, hub, allow_trigger=hub.allow_run and not read_only)
    _add_resources(server, backend)
    _add_prompts(server, read_only=read_only, hub=hub is not None)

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
            "{fromTool, toTool, fromSocket?, toSocket?}, disconnect {same}, create_container "
            "{toolIds, title?, color?, collapsed?, muted?, ref?}, update_container "
            "{containerId, title?, color?, collapsed?, muted?, toolIds?, addToolIds?, "
            "removeToolIds?}, ungroup_container {containerId} or auto_layout {toolIds?, "
            'direction?}. A tool or container added with "ref": "src" can be named "$src" '
            "in later edits."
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
        name="create_container",
        description=(
            "Group tools into a titled container on Studio's canvas, sized around them. "
            "Tools leave any container they were in. color is one of blue, teal, green, "
            "amber, orange, red, pink, purple, gray. A muted container's tools are left "
            "out of runs. Returns the container id."
        ),
        annotations=EDIT,
    )
    async def create_container(
        tool_ids: list[str],
        title: str | None = None,
        color: str | None = None,
        collapsed: bool = False,
        muted: bool = False,
        workflow_id: str | None = None,
    ) -> dict[str, Any]:
        def mutate(wf: dict[str, Any]) -> dict[str, Any]:
            container = editing.create_container(
                wf, tool_ids, title=title, color=color, collapsed=collapsed, muted=muted
            )
            return {"containerId": container["id"], "container": container}

        return await edit(workflow_id, mutate, f"Grouped {len(tool_ids)} tools")

    @server.tool(
        name="update_container",
        description=(
            "Change a container: title, color, collapsed, muted, or its tools (tool_ids "
            "replaces the members; add_tool_ids and remove_tool_ids change them). The frame "
            "is refitted when its members change."
        ),
        annotations=EDIT,
    )
    async def update_container(
        container_id: str,
        title: str | None = None,
        color: str | None = None,
        collapsed: bool | None = None,
        muted: bool | None = None,
        tool_ids: list[str] | None = None,
        add_tool_ids: list[str] | None = None,
        remove_tool_ids: list[str] | None = None,
        workflow_id: str | None = None,
    ) -> dict[str, Any]:
        def mutate(wf: dict[str, Any]) -> dict[str, Any]:
            container = editing.update_container(
                wf,
                container_id,
                title=title,
                color=color,
                collapsed=collapsed,
                muted=muted,
                tool_ids=tool_ids,
                add_tool_ids=add_tool_ids,
                remove_tool_ids=remove_tool_ids,
            )
            return {"container": container}

        return await edit(workflow_id, mutate, "Changed a container")

    @server.tool(
        name="ungroup_container",
        description="Remove a container and keep its tools on the canvas where they are.",
        annotations=EDIT,
    )
    async def ungroup_container(
        container_id: str, workflow_id: str | None = None
    ) -> dict[str, Any]:
        def mutate(wf: dict[str, Any]) -> dict[str, Any]:
            return {"toolIds": editing.ungroup_container(wf, container_id)}

        return await edit(workflow_id, mutate, "Ungrouped a container")

    @server.tool(
        name="auto_layout_workflow",
        description=(
            "Tidy tool positions into columns that follow the data flow (direction LR, left "
            "to right, or TB, top to bottom), reducing wire crossings. With tool_ids, only "
            "those tools move. Containers are refitted around their tools."
        ),
        annotations=EDIT,
    )
    async def auto_layout_workflow(
        workflow_id: str | None = None,
        direction: str = "LR",
        tool_ids: list[str] | None = None,
        horizontal_spacing: float = layout.DEFAULT_HORIZONTAL_SPACING,
        vertical_spacing: float = layout.DEFAULT_VERTICAL_SPACING,
    ) -> dict[str, Any]:
        def mutate(wf: dict[str, Any]) -> dict[str, Any]:
            return layout.auto_layout(
                wf,
                tool_ids=tool_ids,
                direction=direction,  # type: ignore[arg-type]
                horizontal_spacing=horizontal_spacing,
                vertical_spacing=vertical_spacing,
            )

        return await edit(workflow_id, mutate, "Auto layout")

    @server.tool(
        name="run_workflow",
        description=(
            "Run the whole workflow, writing its outputs (files or database tables). Tools "
            "in muted containers are left out. Only works when the user allowed agents to "
            "run workflows."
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


# -- Hub mode -----------------------------------------------------------------


def _add_hub_tools(server: MCPServer, hub: HubClient, *, allow_trigger: bool) -> None:
    """Tools that read a Loom Hub, plus hub_trigger_run when runs are allowed."""
    hub_read = ToolAnnotations(read_only_hint=True, destructive_hint=False, open_world_hint=True)

    async def call(coro: Any) -> dict[str, Any]:
        try:
            result: dict[str, Any] = await coro
        except HubError as exc:
            raise _error(exc) from exc
        return result

    @server.tool(
        name="hub_list_workflows",
        description=(
            "List workflows published to the Loom Hub, optionally filtered by a search "
            "string, folder path or tag. Returns Hub workflow ids (UUIDs)."
        ),
        annotations=hub_read,
    )
    async def hub_list_workflows(
        search: str | None = None, folder: str | None = None, tag: str | None = None
    ) -> dict[str, Any]:
        return await call(hub.list_workflows(search, folder, tag))

    @server.tool(
        name="hub_get_workflow",
        description=(
            "One Hub workflow's details. With include_content, also its current workflow "
            "file and a summary of its tools and wires."
        ),
        annotations=hub_read,
    )
    async def hub_get_workflow(workflow_id: str, include_content: bool = False) -> dict[str, Any]:
        return await call(hub.get_workflow(workflow_id, include_content))

    @server.tool(
        name="hub_list_versions",
        description="The saved versions (revisions) of a Hub workflow, newest first.",
        annotations=hub_read,
    )
    async def hub_list_versions(workflow_id: str) -> dict[str, Any]:
        return await call(hub.list_versions(workflow_id))

    @server.tool(
        name="hub_list_schedules",
        description="Hub schedules, optionally for one workflow or only enabled ones.",
        annotations=hub_read,
    )
    async def hub_list_schedules(
        workflow_id: str | None = None, enabled: bool | None = None, limit: int = 50
    ) -> dict[str, Any]:
        return await call(hub.list_schedules(workflow_id, enabled, max(1, min(int(limit), 200))))

    @server.tool(
        name="hub_list_executions",
        description=(
            "Recent Hub runs, newest first, optionally for one workflow or with one status "
            "(queued, running, completed, failed, cancelled)."
        ),
        annotations=hub_read,
    )
    async def hub_list_executions(
        workflow_id: str | None = None, status: str | None = None, limit: int = 20
    ) -> dict[str, Any]:
        return await call(hub.list_executions(workflow_id, status, max(1, min(int(limit), 200))))

    @server.tool(
        name="hub_get_execution",
        description="One Hub run: status, timings and error. With include_logs, its log lines too.",
        annotations=hub_read,
    )
    async def hub_get_execution(execution_id: str, include_logs: bool = False) -> dict[str, Any]:
        return await call(hub.get_execution(execution_id, include_logs))

    @server.tool(
        name="hub_get_execution_logs",
        description="The log lines a finished Hub run wrote.",
        annotations=hub_read,
    )
    async def hub_get_execution_logs(execution_id: str) -> dict[str, Any]:
        return await call(hub.get_logs(execution_id))

    if not allow_trigger:
        return

    @server.tool(
        name="hub_trigger_run",
        description=(
            "Queue a run of a Hub workflow on the Hub's servers (optionally a specific "
            "server). The run writes that workflow's outputs. Returns the execution; follow "
            "it with hub_get_execution."
        ),
        annotations=RUN,
    )
    async def hub_trigger_run(workflow_id: str, server_id: str | None = None) -> dict[str, Any]:
        return await call(hub.trigger_run(workflow_id, server_id))


# -- Resources and prompts ----------------------------------------------------


def _add_resources(server: MCPServer, backend: Backend) -> None:
    @server.resource(
        "loom://workflows",
        name="workflows",
        title="Workflows",
        description="The workflows this server can reach (open Studio documents or files).",
        mime_type="application/json",
    )
    async def workflows_resource() -> str:
        try:
            workflows = await backend.list_workflows()
        except BackendError as exc:
            raise _error(exc) from exc
        return json.dumps({"mode": backend.mode, "workflows": workflows}, indent=2, default=str)

    @server.resource(
        "loom://tool-types",
        name="tool-types",
        title="Tool types",
        description="Every Loom tool type with its category, description and sockets.",
        mime_type="application/json",
    )
    def tool_types_resource() -> str:
        return json.dumps({"tools": catalog.list_tool_summaries()}, indent=2)


def _add_prompts(server: MCPServer, *, read_only: bool, hub: bool) -> None:
    edit_note = (
        "This server is read-only, so describe the changes instead of making them."
        if read_only
        else "Make the changes with the editing tools (apply_edit_list for several at once)."
    )

    @server.prompt(
        name="build-pipeline",
        title="Build a pipeline",
        description="Build a Loom workflow that does what you describe.",
    )
    def build_pipeline(goal: str, inputs: str = "", outputs: str = "") -> str:
        lines = [
            f"Build a Loom workflow that does this: {goal}",
            f"Inputs: {inputs}" if inputs else "",
            f"Outputs: {outputs}" if outputs else "",
            "",
            "Steps:",
            "1. Call loom_status, then get_workflow to see what is already there.",
            "2. Pick tools with list_tool_types and read each one's fields with get_tool_type.",
            "3. Add the input tools first, then use inspect_tool_schema and profile_tool_output "
            "on them so every later config names real columns and values.",
            "4. Add and wire the remaining tools, checking the schema after each step.",
            "5. Group related tools with create_container and tidy with auto_layout_workflow.",
            "6. Finish with validate_workflow and preview_tool_output on the last tool.",
            edit_note,
        ]
        return "\n".join(line for line in lines if line)

    @server.prompt(
        name="debug-workflow",
        title="Debug a workflow",
        description="Find out why a workflow fails or gives wrong results, and fix it.",
    )
    def debug_workflow(problem: str = "", workflow_id: str = "") -> str:
        target = f"workflow {workflow_id}" if workflow_id else "the open workflow"
        lines = [
            f"Debug {target}." + (f" The problem: {problem}" if problem else ""),
            "",
            "1. get_workflow and validate_workflow; fix config errors first.",
            "2. Walk the data flow from the inputs. For each tool, preview_tool_output and "
            "inspect_tool_schema; note where a column goes missing, changes type or the row "
            "count jumps or drops unexpectedly.",
            "3. Use profile_tool_output to find nulls, blanks or unexpected values that "
            "explain the failure (for example join keys that never match).",
            "4. Explain the cause in one or two sentences before changing anything.",
            edit_note,
        ]
        if hub:
            lines.insert(
                5,
                "If the workflow runs on the Hub, read its recent failed runs with "
                "hub_list_executions and hub_get_execution (include_logs).",
            )
        return "\n".join(lines)

    @server.prompt(
        name="optimize-workflow",
        title="Optimize a workflow",
        description="Make a workflow faster, simpler and easier to read without changing results.",
    )
    def optimize_workflow(workflow_id: str = "", focus: str = "") -> str:
        target = f"workflow {workflow_id}" if workflow_id else "the open workflow"
        lines = [
            f"Optimize {target} without changing what it produces."
            + (f" Focus on: {focus}" if focus else ""),
            "",
            "1. get_workflow and inspect_tool_schema on the main path.",
            "2. Look for filters and selects that could move earlier, columns carried but "
            "never used, repeated formulas, sorts that nothing needs, and joins on columns "
            "with many nulls (check with profile_tool_output).",
            "3. List each change with why it helps, then confirm the final output's schema "
            "and row count match the original with inspect_tool_schema and preview_tool_output.",
            "4. Group the result into containers by stage and run auto_layout_workflow.",
            edit_note,
        ]
        return "\n".join(lines)
