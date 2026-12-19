"""Auto layout for a workflow held as a plain dict, for agents without a canvas.

A layered layout in the spirit of Studio's Auto Layout: tools go into columns
by their longest path from a source, each column is ordered to reduce wire
crossings (a few barycenter sweeps that respect socket order), and each tool
lines up with the tool feeding its first input. Unconnected tools go in a
column after the rest. Containers are refitted around their moved members.

The spacing defaults match Studio's (280 between columns, 120 between rows,
starting at 100, 100), so a workflow laid out here looks familiar there.
"""

import math
from collections import defaultdict
from typing import Any, Literal

from app.domain.agent_bridge import editing

Direction = Literal["LR", "TB"]

DEFAULT_HORIZONTAL_SPACING = 280.0
DEFAULT_VERTICAL_SPACING = 120.0
DEFAULT_START = 100.0
_SWEEPS = 8


def _socket_fraction(tool: dict[str, Any], socket_id: str, direction: str) -> float:
    sockets = [s.get("id") for s in tool.get("sockets", []) if s.get("direction") == direction]
    if len(sockets) <= 1 or socket_id not in sockets:
        return 0.0
    return sockets.index(socket_id) / len(sockets)


def auto_layout(
    workflow: dict[str, Any],
    *,
    tool_ids: list[str] | None = None,
    direction: Direction = "LR",
    horizontal_spacing: float = DEFAULT_HORIZONTAL_SPACING,
    vertical_spacing: float = DEFAULT_VERTICAL_SPACING,
) -> dict[str, Any]:
    """Reposition tools in place. Returns the new positions and refitted containers.

    With `tool_ids`, only those tools move: their sub-graph is laid out from
    the top-left corner of their current bounding box.
    """
    if direction not in ("LR", "TB"):
        raise editing.EditError("direction must be 'LR' (left to right) or 'TB' (top to bottom)")
    if not all(math.isfinite(v) and v > 0 for v in (horizontal_spacing, vertical_spacing)):
        raise editing.EditError("Spacing must be a positive number")
    all_tools = workflow.get("tools") or []
    by_id = {str(t.get("id")): t for t in all_tools if isinstance(t, dict)}
    if tool_ids is not None:
        missing = [t for t in tool_ids if t not in by_id]
        if missing:
            raise editing.EditError(f"No tool with id {', '.join(map(repr, missing))}")
        selected = list(dict.fromkeys(tool_ids))
    else:
        selected = list(by_id)
    if not selected:
        return {"positions": [], "containersRefitted": []}

    chosen = set(selected)
    if tool_ids is not None:
        start_x = min(float(by_id[t].get("x", 0)) for t in selected)
        start_y = min(float(by_id[t].get("y", 0)) for t in selected)
    else:
        start_x = start_y = DEFAULT_START

    # Edges inside the chosen set: (source, target, from_socket, to_socket).
    outgoing: dict[str, list[tuple[str, str, str]]] = defaultdict(list)
    incoming: dict[str, list[tuple[str, str, str]]] = defaultdict(list)
    for wire in workflow.get("wires") or []:
        src = str(wire.get("from", {}).get("tool"))
        dst = str(wire.get("to", {}).get("tool"))
        if src in chosen and dst in chosen and src != dst:
            from_socket = str(wire.get("from", {}).get("socket"))
            to_socket = str(wire.get("to", {}).get("socket"))
            outgoing[src].append((dst, from_socket, to_socket))
            incoming[dst].append((src, from_socket, to_socket))

    connected = {t for t in selected if outgoing.get(t) or incoming.get(t)}

    # Columns by longest path (Kahn). Tools on a loop never reach in-degree 0.
    depth: dict[str, int] = {}
    in_degree = {t: len(incoming.get(t, [])) for t in connected}
    queue = [t for t in selected if t in connected and in_degree[t] == 0]
    for t in queue:
        depth[t] = 0
    order: list[str] = []
    while queue:
        current = queue.pop(0)
        order.append(current)
        for target, _, _ in outgoing.get(current, []):
            depth[target] = max(depth.get(target, 0), depth[current] + 1)
            in_degree[target] -= 1
            if in_degree[target] == 0:
                queue.append(target)

    columns: dict[int, list[str]] = defaultdict(list)
    for t in order:
        columns[depth[t]].append(t)
    last = max(columns) if columns else -1
    placed = set(order)
    looped = [t for t in selected if t in connected and t not in placed]
    loose = [t for t in selected if t not in connected]
    for group in (looped, loose):
        if group:
            last += 1
            columns[last] = group
            for t in group:
                depth[t] = last
    col_keys = sorted(columns)

    # Order each column by the average row of its neighbours (barycenter),
    # sweeping forwards then backwards until the order settles.
    row = {t: i for k in col_keys for i, t in enumerate(columns[k])}

    def priority(tool: str, edges: list[tuple[str, str, str]], forward: bool) -> float | None:
        values = []
        for other, from_socket, to_socket in edges:
            if other not in row:
                continue
            if forward:
                frac = _socket_fraction(by_id[other], from_socket, "output")
            else:
                frac = _socket_fraction(by_id[other], to_socket, "input")
            values.append(row[other] + frac)
        return sum(values) / len(values) if values else None

    for _ in range(_SWEEPS):
        before = [list(columns[k]) for k in col_keys]
        for forward, keys in ((True, col_keys[1:]), (False, list(reversed(col_keys[:-1])))):
            for k in keys:
                col = columns[k]
                edges = incoming if forward else outgoing
                keyed = {}
                for t in col:
                    p = priority(t, edges.get(t, []), forward)
                    keyed[t] = row[t] if p is None else p
                col.sort(key=lambda t: keyed[t])
                for i, t in enumerate(col):
                    row[t] = i
        if [columns[k] for k in col_keys] == before:
            break

    # Rows: line up with the tool on the first input, pushing down to avoid overlap.
    y_of: dict[str, float] = {}
    for k in col_keys:
        ideal: list[float] = []
        for t in columns[k]:
            preds = [
                (_socket_fraction(by_id[t], to_socket, "input"), y_of[src])
                for src, _, to_socket in incoming.get(t, [])
                if src in y_of
            ]
            if preds:
                ideal.append(min(preds)[1])
            else:
                ideal.append(start_y + row[t] * vertical_spacing)
        for i in range(1, len(ideal)):
            ideal[i] = max(ideal[i], ideal[i - 1] + vertical_spacing)
        for t, y in zip(columns[k], ideal, strict=True):
            y_of[t] = y

    positions = []
    for index, k in enumerate(col_keys):
        for t in columns[k]:
            across = start_x + index * horizontal_spacing
            down = y_of[t]
            if direction == "TB":
                # Lay out left to right, then turn it: columns become rows.
                across, down = start_x + (down - start_y), start_y + index * horizontal_spacing
            by_id[t]["x"] = float(across)
            by_id[t]["y"] = float(down)
            positions.append({"id": t, "x": float(across), "y": float(down)})

    refitted = []
    for container in editing.list_containers(workflow):
        if chosen & set(container.get("toolIds", [])):
            editing.refit_container(workflow, container)
            refitted.append(container["id"])
    return {"positions": positions, "containersRefitted": refitted}
