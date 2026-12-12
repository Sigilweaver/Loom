"""Edit operations on a workflow held as a plain dict (the .swwf JSON shape).

Each operation changes the dict in place and raises `EditError` with a
message an agent can act on when the edit is not allowed. The rules are the
ones Studio's canvas applies: wires go from an output socket to an input
socket, an input that is not `multiple` takes one wire, and wires may not
form a loop.
"""

import copy
import uuid
from datetime import UTC, datetime
from typing import Any

from app.domain.agent_bridge import catalog, enrich
from app.domain.models.workflow import DEFAULT_ENGINE

# Spacing used when an agent adds a tool without a position.
_GRID_X = 220.0
_GRID_Y = 140.0


class EditError(ValueError):
    """An edit that cannot be applied, with the reason."""


def new_workflow(name: str = "New Workflow", description: str = "") -> dict[str, Any]:
    """An empty workflow in the file format Studio writes."""
    now = datetime.now(UTC)
    return {
        "version": "1.0",
        "meta": {
            "name": name,
            "description": description,
            "author": "",
            "workflowId": f"wf_{int(now.timestamp() * 1000)}",
            "created": now.isoformat().replace("+00:00", "Z"),
            "defaultEngine": DEFAULT_ENGINE,
        },
        "tools": [],
        "wires": [],
    }


def _tools(workflow: dict[str, Any]) -> list[dict[str, Any]]:
    tools = workflow.setdefault("tools", [])
    if not isinstance(tools, list):
        raise EditError("Workflow 'tools' must be a list")
    return tools


def _wires(workflow: dict[str, Any]) -> list[dict[str, Any]]:
    wires = workflow.setdefault("wires", [])
    if not isinstance(wires, list):
        raise EditError("Workflow 'wires' must be a list")
    return wires


def find_tool(workflow: dict[str, Any], tool_id: str) -> dict[str, Any]:
    for tool in _tools(workflow):
        if tool.get("id") == tool_id:
            return tool
    known = ", ".join(str(t.get("id")) for t in _tools(workflow)) or "none"
    raise EditError(f"No tool with id '{tool_id}'. Tool ids in this workflow: {known}")


def _socket(tool: dict[str, Any], socket_id: str, direction: str) -> dict[str, Any]:
    for socket in tool.get("sockets", []):
        if socket.get("id") == socket_id:
            if socket.get("direction") != direction:
                raise EditError(
                    f"Socket '{socket_id}' on tool '{tool['id']}' is an "
                    f"{socket.get('direction')} socket, not an {direction} socket"
                )
            return dict(socket)
    choices = [s.get("id") for s in tool.get("sockets", []) if s.get("direction") == direction]
    raise EditError(
        f"Tool '{tool['id']}' ({tool.get('type')}) has no {direction} socket "
        f"'{socket_id}'. Its {direction} sockets: {', '.join(map(str, choices)) or 'none'}"
    )


def _next_position(workflow: dict[str, Any]) -> tuple[float, float]:
    tools = _tools(workflow)
    if not tools:
        return 100.0, 100.0
    max_x = max(float(t.get("x", 0)) for t in tools)
    min_y = min(float(t.get("y", 0)) for t in tools)
    return max_x + _GRID_X, min_y


def add_tool(
    workflow: dict[str, Any],
    tool_type: str,
    config: dict[str, Any] | None = None,
    *,
    x: float | None = None,
    y: float | None = None,
    comment: str | None = None,
    tool_id: str | None = None,
) -> dict[str, Any]:
    """Add a tool with the type's default sockets and config merged with `config`."""
    resolved = catalog.resolve_tool_type(tool_type)
    if resolved is None:
        raise EditError(
            f"Unknown tool type '{tool_type}'. Known types: {', '.join(catalog.tool_types())}"
        )
    new_id = tool_id or str(uuid.uuid4())
    if any(t.get("id") == new_id for t in _tools(workflow)):
        raise EditError(f"A tool with id '{new_id}' already exists")
    merged = catalog.default_config(resolved)
    if config:
        merged.update(_enrich(resolved, copy.deepcopy(config), merged))
    if x is None or y is None:
        auto_x, auto_y = _next_position(workflow)
        x = auto_x if x is None else x
        y = auto_y if y is None else y
    tool: dict[str, Any] = {
        "id": new_id,
        "type": resolved,
        "x": float(x),
        "y": float(y),
        "config": merged,
        "sockets": catalog.default_sockets(resolved),
    }
    if comment is not None:
        tool["comment"] = comment
    _tools(workflow).append(tool)
    return tool


def _enrich(tool_type: str, patch: dict[str, Any], current: dict[str, Any]) -> dict[str, Any]:
    """Fill in what Studio derives from the friendly config shape (see enrich.py).

    Only the keys the agent sent are enriched, so a stale Basic-mode condition
    list cannot overwrite an expression the agent just wrote.
    """
    if tool_type == "Filter":
        if "conditions" in patch or "groups" in patch:
            if "combinator" not in patch and "combinator" in current:
                patch["combinator"] = current["combinator"]
        elif "expression" in patch and "mode" not in patch:
            patch["mode"] = "Custom"
    elif tool_type == "Summarize" and ("aggregations" in patch or "groupByColumns" in patch):
        if "groupByColumns" not in patch and "groupByColumns" in current:
            patch["groupByColumns"] = copy.deepcopy(current["groupByColumns"])
        if "aggregations" not in patch and "aggregations" in current:
            patch["aggregations"] = copy.deepcopy(current["aggregations"])
    try:
        return enrich.enrich_tool_config(tool_type, patch)
    except enrich.EnrichError as exc:
        raise EditError(str(exc)) from exc


def update_tool_config(
    workflow: dict[str, Any],
    tool_id: str,
    config: dict[str, Any],
    *,
    replace: bool = False,
    remove_keys: list[str] | None = None,
) -> dict[str, Any]:
    """Merge `config` into the tool's config (top level), or replace it."""
    tool = find_tool(workflow, tool_id)
    current = tool.get("config") or {}
    patch = _enrich(str(tool.get("type")), copy.deepcopy(config), {} if replace else current)
    new_config = patch if replace else {**current, **patch}
    for key in remove_keys or []:
        new_config.pop(key, None)
    tool["config"] = new_config
    return tool


def set_tool_comment(workflow: dict[str, Any], tool_id: str, comment: str | None) -> dict[str, Any]:
    tool = find_tool(workflow, tool_id)
    if comment is None or comment == "":
        tool.pop("comment", None)
    else:
        tool["comment"] = comment
    return tool


def move_tool(workflow: dict[str, Any], tool_id: str, x: float, y: float) -> dict[str, Any]:
    tool = find_tool(workflow, tool_id)
    tool["x"] = float(x)
    tool["y"] = float(y)
    return tool


def remove_tool(workflow: dict[str, Any], tool_id: str) -> int:
    """Remove a tool and every wire touching it. Returns the wires removed."""
    find_tool(workflow, tool_id)
    workflow["tools"] = [t for t in _tools(workflow) if t.get("id") != tool_id]
    before = len(_wires(workflow))
    workflow["wires"] = [
        w
        for w in _wires(workflow)
        if w.get("from", {}).get("tool") != tool_id and w.get("to", {}).get("tool") != tool_id
    ]
    return before - len(workflow["wires"])


def _downstream(workflow: dict[str, Any], start: str) -> set[str]:
    reached: set[str] = set()
    frontier = [start]
    while frontier:
        current = frontier.pop()
        for wire in _wires(workflow):
            if wire.get("from", {}).get("tool") == current:
                target = wire.get("to", {}).get("tool")
                if isinstance(target, str) and target not in reached:
                    reached.add(target)
                    frontier.append(target)
    return reached


# The output an agent most likely means when it names none: a Join's matches,
# a Filter's passing rows. Otherwise the first output.
_MAIN_OUTPUTS = ("output", "output-match", "output-true")


def default_output_socket(tool: dict[str, Any]) -> str | None:
    outputs = [s["id"] for s in tool.get("sockets", []) if s.get("direction") == "output"]
    for preferred in _MAIN_OUTPUTS:
        if preferred in outputs:
            return preferred
    return outputs[0] if outputs else None


def default_input_socket(tool: dict[str, Any]) -> str | None:
    inputs = [s["id"] for s in tool.get("sockets", []) if s.get("direction") == "input"]
    return inputs[0] if inputs else None


def connect_tools(
    workflow: dict[str, Any],
    from_tool: str,
    to_tool: str,
    *,
    from_socket: str | None = None,
    to_socket: str | None = None,
) -> dict[str, Any]:
    """Wire an output socket to an input socket (first socket of each by default)."""
    source = find_tool(workflow, from_tool)
    target = find_tool(workflow, to_tool)
    if from_tool == to_tool:
        raise EditError("A tool cannot be connected to itself")
    from_socket = from_socket or default_output_socket(source)
    to_socket = to_socket or default_input_socket(target)
    if from_socket is None:
        raise EditError(f"Tool '{from_tool}' ({source.get('type')}) has no output sockets")
    if to_socket is None:
        raise EditError(f"Tool '{to_tool}' ({target.get('type')}) has no input sockets")
    _socket(source, from_socket, "output")
    target_socket = _socket(target, to_socket, "input")

    for wire in _wires(workflow):
        same_from = wire.get("from") == {"tool": from_tool, "socket": from_socket}
        same_to = wire.get("to") == {"tool": to_tool, "socket": to_socket}
        if same_from and same_to:
            raise EditError("These sockets are already connected")
    if not target_socket.get("multiple"):
        for wire in _wires(workflow):
            if wire.get("to") == {"tool": to_tool, "socket": to_socket}:
                raise EditError(
                    f"Input '{to_socket}' on tool '{to_tool}' already has a connection; "
                    "disconnect it first"
                )
    if from_tool in _downstream(workflow, to_tool):
        raise EditError("This connection would create a loop")

    wire = {
        "from": {"tool": from_tool, "socket": from_socket},
        "to": {"tool": to_tool, "socket": to_socket},
    }
    _wires(workflow).append(wire)
    return wire


def disconnect_tools(
    workflow: dict[str, Any],
    from_tool: str,
    to_tool: str,
    *,
    from_socket: str | None = None,
    to_socket: str | None = None,
) -> int:
    """Remove wires from one tool to another (optionally only between given sockets)."""

    def matches(wire: dict[str, Any]) -> bool:
        src, dst = wire.get("from", {}), wire.get("to", {})
        return (
            src.get("tool") == from_tool
            and dst.get("tool") == to_tool
            and (from_socket is None or src.get("socket") == from_socket)
            and (to_socket is None or dst.get("socket") == to_socket)
        )

    before = len(_wires(workflow))
    workflow["wires"] = [w for w in _wires(workflow) if not matches(w)]
    removed = before - len(workflow["wires"])
    if removed == 0:
        raise EditError(f"No connection from '{from_tool}' to '{to_tool}' matches")
    return removed


def summarize_workflow(workflow: dict[str, Any]) -> dict[str, Any]:
    """A compact view: tools with their wiring, without full configs."""
    wires = _wires(workflow)
    tools = []
    for tool in _tools(workflow):
        tid = tool.get("id")
        tools.append(
            {
                "id": tid,
                "type": tool.get("type"),
                "comment": tool.get("comment"),
                "position": {"x": tool.get("x"), "y": tool.get("y")},
                "inputs": [
                    {"socket": w["to"]["socket"], "from": w["from"]}
                    for w in wires
                    if w.get("to", {}).get("tool") == tid
                ],
                "outputs": [
                    {"socket": w["from"]["socket"], "to": w["to"]}
                    for w in wires
                    if w.get("from", {}).get("tool") == tid
                ],
            }
        )
    meta = workflow.get("meta", {})
    return {
        "name": meta.get("name"),
        "description": meta.get("description"),
        "toolCount": len(tools),
        "wireCount": len(wires),
        "tools": tools,
    }
