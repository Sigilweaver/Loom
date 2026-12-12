"""Checks an agent can run on a workflow before previewing or saving it.

Errors stop a run; warnings are things a run tolerates but an agent should
probably fix (an unconnected input, a config key the engine ignores).
"""

from typing import Any

from pydantic import ValidationError as PydanticValidationError

from app.domain.execution.planner import ExecutionPlanner
from app.domain.models.workflow import Workflow
from app.domain.tools.registry import ToolRegistry
from app.utils.errors import ToolError
from app.utils.errors import ValidationError as LoomValidationError


def _issue(message: str, tool_id: str | None = None) -> dict[str, Any]:
    issue: dict[str, Any] = {"message": message}
    if tool_id is not None:
        issue["toolId"] = tool_id
    return issue


def parse_workflow(raw: dict[str, Any]) -> Workflow:
    """Parse a workflow dict, raising LoomValidationError with a readable message."""
    try:
        return Workflow.model_validate(raw)
    except PydanticValidationError as exc:
        parts = []
        for err in exc.errors()[:10]:
            location = ".".join(str(p) for p in err.get("loc", ()))
            parts.append(f"{location}: {err.get('msg')}")
        raise LoomValidationError("Invalid workflow format: " + "; ".join(parts)) from exc


async def validate_workflow(raw: dict[str, Any]) -> dict[str, Any]:
    """Validate structure, wiring and every tool config.

    Returns ``{"valid": bool, "errors": [...], "warnings": [...]}`` where each
    entry is ``{"message": str, "toolId"?: str}``.
    """
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    try:
        workflow = parse_workflow(raw)
    except LoomValidationError as exc:
        return {"valid": False, "errors": [_issue(str(exc))], "warnings": []}

    seen: set[str] = set()
    for tool in workflow.tools:
        if tool.id in seen:
            errors.append(_issue(f"Duplicate tool id '{tool.id}'", tool.id))
        seen.add(tool.id)

    errors.extend(_issue(message) for message in ExecutionPlanner(workflow).validate())

    connected_inputs = {(w.to.tool, w.to.socket) for w in workflow.wires}
    for tool in workflow.tools:
        engine = workflow.get_engine_for_tool(tool)
        try:
            impl = ToolRegistry.get(tool.type, engine=engine)
        except ToolError as exc:
            errors.append(_issue(str(exc), tool.id))
            continue
        for message in await impl.validate_config(tool.config):
            errors.append(_issue(f"{tool.type}: {message}", tool.id))
        for key in impl.unknown_config_keys(tool.config):
            warnings.append(
                _issue(f"{tool.type}: config key '{key}' is not read by the engine", tool.id)
            )
        for socket in tool.sockets:
            if socket.direction == "input" and (tool.id, socket.id) not in connected_inputs:
                warnings.append(
                    _issue(f"{tool.type}: input '{socket.id}' is not connected", tool.id)
                )

    return {"valid": not errors, "errors": errors, "warnings": warnings}
