"""The Server fills in agent-written configs exactly as Studio does.

The cases come from Studio (studio/src/ai/__tests__/enrichCases.test.ts), which
records what its own `enrichToolConfig` makes of each input.
"""

import copy
import json
from pathlib import Path
from typing import Any

import pytest

from app.domain.agent_bridge import editing
from app.domain.agent_bridge.enrich import EnrichError, enrich_tool_config

CASES = json.loads((Path(__file__).parent / "fixtures" / "agent_enrich_cases.json").read_text())


def _without_ids(value: Any) -> Any:
    if isinstance(value, list):
        return [_without_ids(v) for v in value]
    if isinstance(value, dict):
        return {k: "<id>" if k in ("id", "_id") else _without_ids(v) for k, v in value.items()}
    return value


@pytest.mark.parametrize("case", CASES["cases"], ids=lambda c: c["name"])
def test_matches_studio(case: dict[str, Any]):
    result = enrich_tool_config(case["type"], copy.deepcopy(case["config"]))
    assert _without_ids(result) == case["expected"]


def test_structured_formula_operations_are_refused_with_a_way_forward():
    with pytest.raises(EnrichError, match="column_name and a Polars expression"):
        enrich_tool_config(
            "Formula", {"operations": [{"operationId": "upper", "sourceColumn": "a"}]}
        )


def test_editing_enriches_only_what_the_agent_sent():
    wf = editing.new_workflow()
    tool = editing.add_tool(
        wf, "Filter", {"conditions": [{"column": "age", "operator": "gt", "value": "1"}]}
    )
    assert tool["config"]["expression"] == 'pl.col("age") > 1'

    editing.update_tool_config(wf, tool["id"], {"combinator": "or"})
    assert tool["config"]["expression"] == 'pl.col("age") > 1'

    editing.update_tool_config(wf, tool["id"], {"expression": 'pl.col("age") < 5'})
    assert tool["config"]["mode"] == "Custom"
    assert tool["config"]["expression"] == 'pl.col("age") < 5'

    editing.update_tool_config(
        wf,
        tool["id"],
        {
            "conditions": [
                {"column": "a", "operator": "eq", "value": "x"},
                {"column": "b", "operator": "eq", "value": "y"},
            ]
        },
    )
    assert tool["config"]["mode"] == "Basic"
    assert tool["config"]["expression"] == '(pl.col("a") == "x") | (pl.col("b") == "y")'

    with pytest.raises(editing.EditError, match="operationId"):
        editing.add_tool(wf, "Formula", {"operations": [{"operationId": "upper"}]})
