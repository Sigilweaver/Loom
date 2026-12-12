"""Turn the friendly config shapes agents write into what the engine and Studio expect.

Studio's own assistant writes Filter, Summarize, Formula and Join configs in a
simple form (Filter conditions instead of a Polars expression, lowercase
aggregation names, ...) and Studio fills in the rest before the tool reaches
the canvas. An outside agent editing through the Loom MCP server writes the
same shapes, so this module does the same filling in on the Server side.

It mirrors `enrichToolConfig` in studio/src/ai/tools/canvas.ts. A shared
fixture (server/tests/fixtures/agent_enrich_cases.json, written by Studio's
tests) keeps the two in step: tests/test_agent_bridge_enrich.py checks this
module against it.
"""

import re
import uuid
from typing import Any


class EnrichError(ValueError):
    """A config shape the Server cannot turn into an engine config."""


# ---------------------------------------------------------------------------
# Filter
# ---------------------------------------------------------------------------


def _py_string(value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
    return f'"{escaped}"'


# The strings JavaScript's Number() reads as a number (after trimming).
_JS_NUMBER = re.compile(
    r"[+-]?(?:Infinity|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+"
)


def _is_number(text: str) -> bool:
    """Matches Studio's `value.trim() !== '' && !isNaN(Number(value))`."""
    stripped = text.strip()
    return stripped != "" and _JS_NUMBER.fullmatch(stripped) is not None


def _condition_to_expr(condition: dict[str, Any]) -> str | None:
    column = condition.get("column")
    if not column:
        return None
    col = f"pl.col({_py_string(str(column))})"
    raw = condition.get("value")
    value = "" if raw is None else str(raw)
    formatted = value.strip() if _is_number(value) else _py_string(value)
    literal = _py_string(value)
    operator = condition.get("operator")
    templates = {
        "eq": f"{col} == {formatted}",
        "neq": f"{col} != {formatted}",
        "gt": f"{col} > {formatted}",
        "lt": f"{col} < {formatted}",
        "gte": f"{col} >= {formatted}",
        "lte": f"{col} <= {formatted}",
        "contains": f"{col}.str.contains({literal})",
        "not_contains": f"~({col}.str.contains({literal}))",
        "starts_with": f"{col}.str.starts_with({literal})",
        "ends_with": f"{col}.str.ends_with({literal})",
        "is_null": f"{col}.is_null()",
        "is_not_null": f"{col}.is_not_null()",
        "is_true": f"{col} == True",
        "is_false": f"{col} == False",
    }
    return templates.get(str(operator))


def _join_exprs(parts: list[str], combinator: str) -> str:
    if not parts:
        return ""
    if len(parts) == 1:
        return parts[0]
    op = "|" if combinator == "or" else "&"
    return f" {op} ".join(f"({p})" for p in parts)


def _conditions(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    return [c for c in value if isinstance(c, dict)]


def _new_id() -> str:
    return str(uuid.uuid4())


def _condition_node(condition: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": _new_id(),
        "type": "condition",
        "column": condition.get("column"),
        "operator": condition.get("operator"),
        "value": condition.get("value") if condition.get("value") is not None else "",
    }


def enrich_filter(config: dict[str, Any]) -> dict[str, Any]:
    conditions = _conditions(config.get("conditions"))
    raw_groups = config.get("groups")
    groups = [g for g in raw_groups if isinstance(g, dict)] if isinstance(raw_groups, list) else []
    if not conditions and not groups:
        return config

    combinator = config.get("combinator") or "and"
    parts = [e for e in (_condition_to_expr(c) for c in conditions) if e]
    children = [_condition_node(c) for c in conditions]
    for group in groups:
        group_conditions = _conditions(group.get("conditions"))
        group_combinator = group.get("combinator") or "and"
        group_parts = [e for e in (_condition_to_expr(c) for c in group_conditions) if e]
        if group_parts:
            parts.append(_join_exprs(group_parts, group_combinator))
        children.append(
            {
                "id": _new_id(),
                "type": "group",
                "combinator": group_combinator,
                "children": [_condition_node(c) for c in group_conditions],
            }
        )

    rest = {k: v for k, v in config.items() if k != "groups"}
    return {
        **rest,
        "mode": "Basic",
        "expression": _join_exprs(parts, combinator),
        "conditions": [
            {
                "id": _new_id(),
                "column": c.get("column"),
                "operator": c.get("operator"),
                "value": c.get("value") if c.get("value") is not None else "",
            }
            for c in conditions
        ],
        "combinator": combinator,
        "conditionGroup": {
            "id": _new_id(),
            "type": "group",
            "combinator": combinator,
            "children": children,
        },
    }


# ---------------------------------------------------------------------------
# Summarize
# ---------------------------------------------------------------------------

_SUMMARIZE_OPS = {
    name.lower(): name
    for name in (
        "Sum",
        "Mean",
        "Median",
        "Min",
        "Max",
        "Std",
        "Var",
        "Count",
        "CountDistinct",
        "First",
        "Last",
        "Concat",
    )
}
_SUMMARIZE_OPS["count_distinct"] = "CountDistinct"


def enrich_summarize(config: dict[str, Any]) -> dict[str, Any]:
    aggregations = config.get("aggregations")
    group_by = config.get("groupByColumns")
    if aggregations is None and group_by is None:
        return config

    actions: list[dict[str, Any]] = []
    normalized_group_by: list[dict[str, Any]] = []
    if isinstance(group_by, list):
        for entry in group_by:
            column = entry if isinstance(entry, str) else (entry or {}).get("column")
            action_id = _new_id()
            actions.append(
                {"_id": action_id, "column": column, "action": "GroupBy", "outputName": column}
            )
            normalized_group_by.append({"_id": action_id, "column": column})

    normalized_aggs: list[dict[str, Any]] = []
    if isinstance(aggregations, list):
        for agg in aggregations:
            if not isinstance(agg, dict):
                continue
            operation = str(agg.get("operation", ""))
            op = _SUMMARIZE_OPS.get(operation.lower(), operation)
            output = agg.get("outputName") or agg.get("alias") or f"{agg.get('column')}_{op}"
            action_id = _new_id()
            actions.append(
                {"_id": action_id, "column": agg.get("column"), "action": op, "outputName": output}
            )
            normalized_aggs.append(
                {
                    "_id": action_id,
                    "column": agg.get("column"),
                    "operation": op,
                    "outputName": output,
                }
            )

    return {
        **config,
        "actions": actions,
        "groupByColumns": normalized_group_by,
        "aggregations": normalized_aggs,
    }


# ---------------------------------------------------------------------------
# Formula
# ---------------------------------------------------------------------------


def _first(op: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        if op.get(key) is not None:
            return op[key]
    return None


def enrich_formula(config: dict[str, Any]) -> dict[str, Any]:
    result = dict(config)
    if isinstance(result.get("formulas"), list) and not isinstance(result.get("operations"), list):
        result["operations"] = [
            {
                "column_name": _first(f, "column_name", "columnName", "column", "name")
                or "new_column",
                "expression": f.get("expression") or "",
            }
            for f in result["formulas"]
            if isinstance(f, dict)
        ]
        del result["formulas"]

    if isinstance(result.get("operations"), list):
        normalized = []
        for op in result["operations"]:
            if not isinstance(op, dict):
                continue
            if isinstance(op.get("operationId"), str) and op["operationId"]:
                # Studio resolves these through its catalog of Basic-mode
                # operations, which the Server does not have.
                raise EnrichError(
                    "Formula operations with operationId can only be built in Studio. "
                    "Give each operation a column_name and a Polars expression instead, "
                    'for example {"column_name": "total", "expression": '
                    "\"pl.col('price') * pl.col('qty')\"}."
                )
            normalized.append(
                {
                    "column_name": _first(op, "column_name", "columnName", "column", "name")
                    or "new_column",
                    "expression": op.get("expression") or "",
                }
            )
        result["operations"] = normalized

    single_name = result.get("column_name") or result.get("columnName")
    if not isinstance(result.get("operations"), list) and single_name and result.get("expression"):
        result["operations"] = [{"column_name": single_name, "expression": result["expression"]}]

    if isinstance(result.get("operations"), list) and result["operations"]:
        result.pop("formulas", None)
    return result


# ---------------------------------------------------------------------------
# Join
# ---------------------------------------------------------------------------


def enrich_join(config: dict[str, Any]) -> dict[str, Any]:
    result = dict(config)
    if isinstance(result.get("joinType"), str):
        result["joinType"] = result["joinType"].lower()
    for key in ("leftKeys", "rightKeys"):
        if isinstance(result.get(key), list) and not result[key]:
            del result[key]
    return result


_ENRICHERS = {
    "Filter": enrich_filter,
    "Summarize": enrich_summarize,
    "Formula": enrich_formula,
    "Join": enrich_join,
}


def enrich_tool_config(tool_type: str, config: dict[str, Any]) -> dict[str, Any]:
    """Return `config` in the form Studio and the engine expect for `tool_type`."""
    enricher = _ENRICHERS.get(tool_type)
    return enricher(config) if enricher else config
