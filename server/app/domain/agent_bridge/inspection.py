"""What a tool sees and produces, so an agent can write configs without guessing.

- `inspect_tool_schema`: the columns on each of a tool's inputs and outputs,
  and how the output differs from the main input (added, removed, renamed
  and type-changed columns).
- `profile_tool_output`: statistics over the first rows of a tool's output
  (nulls, distinct counts, min/max/mean/median, top values).

Both run the tool and its upstream tools with the Server's engine, never
Output writers, so nothing is written.
"""

from typing import Any

from app.config import settings
from app.domain.agent_bridge.editing import default_output_socket
from app.domain.models.common import DataSchema
from app.domain.models.workflow import Workflow

# Statistics an agent needs to write a filter, join or formula; the string
# quality checks Studio's profiler panel shows are left out to keep replies short.
AGENT_PROFILE_METRICS = [
    "count",
    "null_count",
    "null_percent",
    "unique_count",
    "min",
    "max",
    "mean",
    "median",
    "empty_count",
    "top_values",
]
DEFAULT_PROFILE_ROWS = 1000


class InspectionError(ValueError):
    """The tool or socket asked about does not exist."""


def _columns(schema: DataSchema) -> list[dict[str, str]]:
    return [{"name": c.name, "dtype": c.dtype.value} for c in schema.columns]


def _select_renames(config: dict[str, Any]) -> dict[str, str]:
    """old name -> new name, from a Select tool's column settings."""
    renames: dict[str, str] = {}
    for entry in config.get("columnConfigs") or []:
        if not isinstance(entry, dict) or entry.get("selected", True) is False:
            continue
        name, rename = entry.get("name"), entry.get("rename")
        if isinstance(name, str) and isinstance(rename, str) and rename.strip():
            if rename.strip() != name:
                renames[name] = rename.strip()
    return renames


def schema_diff(
    before: list[dict[str, str]],
    after: list[dict[str, str]],
    renames: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Compare two column lists ({name, dtype}).

    Renames come from `renames` when the tool says so (Select). Otherwise a
    removed and an added column are paired as a likely rename only when they
    are the single removal and single addition and share a type.
    """
    old = {c["name"]: c["dtype"] for c in before}
    new = {c["name"]: c["dtype"] for c in after}
    removed = [n for n in old if n not in new]
    added = [n for n in new if n not in old]
    renamed: list[dict[str, Any]] = []
    for source, target in (renames or {}).items():
        if source in removed and target in added:
            renamed.append({"from": source, "to": target, "dtype": new[target], "likely": False})
            removed.remove(source)
            added.remove(target)
    if len(removed) == 1 and len(added) == 1 and old[removed[0]] == new[added[0]]:
        renamed.append({"from": removed[0], "to": added[0], "dtype": new[added[0]], "likely": True})
        removed, added = [], []
    type_changed = [
        {"column": n, "from": old[n], "to": new[n]} for n in old if n in new and old[n] != new[n]
    ]
    return {
        "added": [{"name": n, "dtype": new[n]} for n in added],
        "removed": [{"name": n, "dtype": old[n]} for n in removed],
        "renamed": renamed,
        "typeChanged": type_changed,
        "unchangedCount": sum(1 for n in old if n in new and old[n] == new[n]),
    }


def _find_tool(workflow: Workflow, tool_id: str) -> Any:
    for tool in workflow.tools:
        if tool.id == tool_id:
            return tool
    known = ", ".join(t.id for t in workflow.tools) or "none"
    raise InspectionError(f"No tool with id '{tool_id}'. Tool ids in this workflow: {known}")


async def inspect_tool_schema(workflow: Workflow, tool_id: str) -> dict[str, Any]:
    """Input and output columns of a tool, and the output's difference from its main input."""
    from app.domain.execution.executor import WorkflowExecutor

    tool = _find_tool(workflow, tool_id)
    io = await WorkflowExecutor().get_tool_io_schemas(workflow, tool_id)

    inputs: dict[str, Any] = {}
    for socket_id, sources in io["inputs"].items():
        inputs[socket_id] = [
            {"fromTool": src, "fromSocket": sock, "columns": _columns(schema)}
            for src, sock, schema in sources
        ]
    for socket in tool.sockets:
        if socket.direction == "input":
            inputs.setdefault(socket.id, [])
    outputs = {socket_id: _columns(schema) for socket_id, schema in io["outputs"].items()}

    result: dict[str, Any] = {
        "toolId": tool_id,
        "type": tool.type,
        "inputs": inputs,
        "outputs": outputs,
    }
    connected = [(sid, sources) for sid, sources in inputs.items() if sources]
    main_output = default_output_socket(tool.model_dump())
    if connected and main_output in outputs:
        main_input_socket, sources = connected[0]
        renames = _select_renames(tool.config) if tool.type == "Select" else None
        result["diff"] = {
            "input": main_input_socket,
            "output": main_output,
            **schema_diff(sources[0]["columns"], outputs[main_output], renames),
        }
    if not connected and any(s.direction == "input" for s in tool.sockets):
        result["note"] = "No input is connected, so there is nothing to compare."
    return result


async def profile_tool_output(
    workflow: Workflow,
    tool_id: str,
    socket_id: str | None = None,
    columns: list[str] | None = None,
    limit: int = DEFAULT_PROFILE_ROWS,
) -> dict[str, Any]:
    """Statistics over the first `limit` rows of one of a tool's outputs."""
    from app.domain.execution.executor import WorkflowExecutor

    tool = _find_tool(workflow, tool_id)
    if socket_id is None:
        socket_id = default_output_socket(tool.model_dump())
        if socket_id is None:
            raise InspectionError(f"Tool '{tool_id}' has no output to profile")
    limit = max(1, min(int(limit), settings.max_profile_rows))
    profile = await WorkflowExecutor().profile_columns(
        workflow,
        tool_id,
        socket_id,
        columns=columns,
        metrics=AGENT_PROFILE_METRICS,
        row_limit=limit,
    )
    found = profile.get("columns", {})
    result: dict[str, Any] = {
        "toolId": tool_id,
        "socketId": socket_id,
        "rowsProfiled": profile.get("row_count"),
        "moreRows": bool(profile.get("sampled")),
        "columns": [{"name": name, **stats} for name, stats in found.items()],
    }
    if columns:
        missing = [c for c in columns if c not in found]
        if missing:
            result["missingColumns"] = missing
    return result
