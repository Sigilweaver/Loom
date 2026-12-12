"""Exported Python must produce the same data as the engine.

Builds a workflow, runs it through the executor, runs the generated script,
and compares the written files. Guards the "code as truth" promise for the
tools that share operation builders between execute() and to_python_code().
"""

import subprocess
import sys
from pathlib import Path
from typing import Any

import polars as pl
import pytest
from polars.testing import assert_frame_equal

from app.domain.execution.executor import WorkflowExecutor
from app.domain.models.workflow import Socket, Tool, Wire, WireEndpoint, Workflow, WorkflowMeta
from app.domain.workflow.code_generator import PythonCodeGenerator

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture(autouse=True)
def _no_archive(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.config import settings

    monkeypatch.setattr(settings, "archive_enabled", False)


_SOCKETS: dict[str, tuple[list[str], list[str]]] = {
    "Input": ([], ["output"]),
    "Output": (["input"], []),
    "Filter": (["input"], ["output-true", "output-false"]),
    "Sort": (["input"], ["output"]),
    "Sample": (["input"], ["output"]),
    "Summarize": (["input"], ["output"]),
    "Union": (["input"], ["output"]),
    "Unique": (["input"], ["output-unique", "output-duplicate"]),
    "SplitText": (["input"], ["output"]),
    "Window": (["input"], ["output"]),
    "TopN": (["input"], ["output"]),
    "FindReplace": (["input", "input-lookup"], ["output"]),
    "Bin": (["input"], ["output"]),
    "JSONParse": (["input"], ["output"]),
    "NearestJoin": (["input-left", "input-right"], ["output"]),
    "Cleanse": (["input"], ["output"]),
    "TextInput": ([], ["output"]),
    "GenerateRows": ([], ["output"]),
}


def _tool(tool_id: str, tool_type: str, config: dict[str, Any]) -> Tool:
    ins, outs = _SOCKETS[tool_type]
    sockets = [Socket(id=i, direction="input") for i in ins]
    sockets += [Socket(id=o, direction="output") for o in outs]
    return Tool(id=tool_id, type=tool_type, x=0, y=0, config=config, sockets=sockets)


def _wire(src: str, src_socket: str, dst: str, dst_socket: str = "input") -> Wire:
    return Wire(
        from_=WireEndpoint(tool=src, socket=src_socket),
        to=WireEndpoint(tool=dst, socket=dst_socket),
    )


def _workflow(tools: list[Tool], wires: list[Wire]) -> Workflow:
    return Workflow(
        meta=WorkflowMeta(
            name="Parity",
            description="",
            author="test",
            workflowId="wf-parity",
            created="2026-01-01T00:00:00Z",
        ),
        tools=tools,
        wires=wires,
    )


def _csv_input(tool_id: str) -> Tool:
    return _tool(
        tool_id,
        "Input",
        {
            "category": "file",
            "type": "csv",
            "source": str(FIXTURES / "titanic.csv"),
            "csvMode": "scan",
        },
    )


def _csv_output(tool_id: str, path: Path) -> Tool:
    return _tool(tool_id, "Output", {"type": "csv", "destination": str(path), "csvMode": "sink"})


async def _run_both(workflow: Workflow, tmp_path: Path, out_names: list[str]) -> None:
    """Run engine and exported script into separate dirs, compare each output file."""
    engine_dir = tmp_path / "engine"
    script_dir = tmp_path / "script"
    engine_dir.mkdir()
    script_dir.mkdir()

    def retarget(directory: Path) -> Workflow:
        copy = workflow.model_copy(deep=True)
        for tool in copy.tools:
            if tool.type == "Output":
                tool.config["destination"] = str(directory / Path(tool.config["destination"]).name)
        return copy

    await WorkflowExecutor().execute_workflow(retarget(engine_dir))

    code = PythonCodeGenerator(retarget(script_dir)).generate()
    assert "# ERROR" not in code
    assert "# TODO" not in code
    script = tmp_path / "exported.py"
    script.write_text(code)
    proc = subprocess.run(
        [sys.executable, str(script)], capture_output=True, text=True, timeout=120, check=False
    )
    assert proc.returncode == 0, proc.stderr

    for name in out_names:
        engine = pl.read_csv(engine_dir / name)
        exported = pl.read_csv(script_dir / name)
        assert engine.height > 0, name
        # Same rows, order, columns and dtypes. Floats are compared to a
        # relative tolerance: Polars does not promise the same summation order
        # for a grouped mean across runs (2.2 differs in the last bit), so
        # bit-exact equality would test Polars, not the exporter.
        assert_frame_equal(engine, exported, check_exact=False, rel_tol=1e-12, abs_tol=0.0)


@pytest.mark.asyncio
async def test_filter_sort_summarize_export_matches_engine(tmp_path: Path):
    tools = [
        _csv_input("in1"),
        _tool("flt", "Filter", {"expression": "pl.col('Age') > 30"}),
        _tool(
            "srt",
            "Sort",
            {"sortColumns": [{"column": "Fare", "direction": "desc", "nullsFirst": False}]},
        ),
        _tool(
            "sum",
            "Summarize",
            {
                "groupByColumns": ["Pclass", "Sex"],
                "aggregations": [
                    {"column": "Fare", "operation": "Mean", "outputName": "avg_fare"},
                    {"column": "PassengerId", "operation": "Count", "outputName": "n"},
                ],
            },
        ),
        _csv_output("out_main", tmp_path / "main.csv"),
    ]
    wires = [
        _wire("in1", "output", "flt"),
        _wire("flt", "output-true", "srt"),
        _wire("srt", "output", "sum"),
        _wire("sum", "output", "out_main"),
    ]
    await _run_both(_workflow(tools, wires), tmp_path, ["main.csv"])


@pytest.mark.asyncio
async def test_filter_false_branch_keeps_null_rows_in_export(tmp_path: Path):
    """Age is null for some Titanic rows; both paths must route them to False."""
    tools = [
        _csv_input("in1"),
        _tool("flt", "Filter", {"expression": "pl.col('Age') > 30"}),
        _csv_output("out_f", tmp_path / "false.csv"),
    ]
    wires = [_wire("in1", "output", "flt"), _wire("flt", "output-false", "out_f")]
    await _run_both(_workflow(tools, wires), tmp_path, ["false.csv"])
    total = pl.read_csv(FIXTURES / "titanic.csv").height
    engine_false = pl.read_csv(tmp_path / "engine" / "false.csv")
    older = pl.read_csv(FIXTURES / "titanic.csv").filter(pl.col("Age") > 30).height
    assert engine_false.height == total - older


@pytest.mark.asyncio
async def test_unique_union_join_export_matches_engine(tmp_path: Path):
    tools = [
        _csv_input("in1"),
        _tool("uni", "Unique", {"columns": ["Pclass", "Sex"], "mode": "First"}),
        _tool("un", "Union", {"mode": "ByName"}),
        _csv_output("out_u", tmp_path / "union.csv"),
    ]
    wires = [
        _wire("in1", "output", "uni"),
        _wire("uni", "output-unique", "un"),
        _wire("uni", "output-duplicate", "un"),
        _wire("un", "output", "out_u"),
    ]
    await _run_both(_workflow(tools, wires), tmp_path, ["union.csv"])


@pytest.mark.asyncio
async def test_split_text_export_matches_engine(tmp_path: Path):
    """Name has commas and a title ending in "."; Cabin is space-separated and often null."""
    tools = [
        _csv_input("in1"),
        _tool(
            "cols",
            "SplitText",
            {"column": "Name", "delimiter": ",", "count": 2, "extra": "keep_in_last"},
        ),
        _tool("rows", "SplitText", {"column": "Cabin", "delimiter": " ", "mode": "rows"}),
        _tool(
            "drop",
            "SplitText",
            {"column": "Name_2", "delimiter": ".", "count": 2, "keep_original": False},
        ),
        _csv_output("out_s", tmp_path / "split.csv"),
    ]
    wires = [
        _wire("in1", "output", "cols"),
        _wire("cols", "output", "rows"),
        _wire("rows", "output", "drop"),
        _wire("drop", "output", "out_s"),
    ]
    await _run_both(_workflow(tools, wires), tmp_path, ["split.csv"])


@pytest.mark.asyncio
async def test_window_export_matches_engine(tmp_path: Path):
    """Age and Cabin have nulls; Fare has ties, so ordinal ranks depend on the order."""
    tools = [
        _csv_input("in1"),
        _tool(
            "grp",
            "Window",
            {
                "group_by": ["Pclass", "Sex"],
                "order_by": [
                    {"column": "Fare", "descending": True},
                    {"column": "Age"},
                ],
                "operations": [
                    {"function": "running_sum", "column": "Fare", "output_name": "fare_total"},
                    {"function": "running_mean", "column": "Age", "output_name": "age_mean"},
                    {"function": "running_count", "column": "Cabin", "output_name": "cabins"},
                    {"function": "row_number", "output_name": "n"},
                    {"function": "lag", "column": "Name", "output_name": "prev_name"},
                    {"function": "lead", "column": "Age", "output_name": "next_age", "offset": 2},
                    {
                        "function": "rank",
                        "column": "Fare",
                        "output_name": "fare_rank",
                        "method": "ordinal",
                    },
                    {
                        "function": "moving_average",
                        "column": "Age",
                        "output_name": "age_ma",
                        "window_size": 3,
                        "min_periods": 1,
                    },
                ],
            },
        ),
        _tool(
            "all",
            "Window",
            {
                "operations": [
                    {"function": "moving_sum", "column": "SibSp", "output_name": "sib_ms"},
                    {"function": "rank", "column": "Age", "output_name": "age_rank"},
                ],
            },
        ),
        _csv_output("out_w", tmp_path / "window.csv"),
    ]
    wires = [
        _wire("in1", "output", "grp"),
        _wire("grp", "output", "all"),
        _wire("all", "output", "out_w"),
    ]
    await _run_both(_workflow(tools, wires), tmp_path, ["window.csv"])


@pytest.mark.asyncio
async def test_top_n_export_matches_engine(tmp_path: Path):
    """Fare has ties (include keeps them); Age, Cabin and Embarked have nulls."""
    tools = [
        _csv_input("in1"),
        _tool(
            "grp",
            "TopN",
            {
                "n": 3,
                "group_by": ["Pclass", "Sex"],
                "order_by": [{"column": "Fare", "descending": True}, {"column": "Age"}],
                "ties": "include",
            },
        ),
        _tool("all", "TopN", {"n": 10, "order_by": [{"column": "Age"}]}),
        _tool(
            "nul",
            "TopN",
            {
                "n": 2,
                "group_by": ["Embarked"],
                "order_by": [{"column": "Cabin", "descending": True}],
                "ties": "exact",
            },
        ),
        _csv_output("out_g", tmp_path / "top_grp.csv"),
        _csv_output("out_a", tmp_path / "top_all.csv"),
        _csv_output("out_n", tmp_path / "top_nul.csv"),
    ]
    wires = [
        _wire("in1", "output", "grp"),
        _wire("in1", "output", "all"),
        _wire("in1", "output", "nul"),
        _wire("grp", "output", "out_g"),
        _wire("all", "output", "out_a"),
        _wire("nul", "output", "out_n"),
    ]
    await _run_both(
        _workflow(tools, wires), tmp_path, ["top_grp.csv", "top_all.csv", "top_nul.csv"]
    )


@pytest.mark.asyncio
async def test_find_replace_export_matches_engine(tmp_path: Path):
    """Embarked has nulls and the lookup repeats a code in another case; Pclass is a
    whole number matched against text codes, so keys are compared as text."""
    ports = {
        "columns": [{"name": "code", "type": "String"}, {"name": "port", "type": "String"}],
        "rows": [["s", "Southampton"], ["C", "Cherbourg"], ["S", "second S"], ["", "empty"]],
    }
    classes = {
        "columns": [{"name": "class", "type": "String"}, {"name": "label", "type": "String"}],
        "rows": [["1", "First"], ["2", "Second"], ["1", "duplicate"]],
    }
    tools = [
        _csv_input("in1"),
        _tool("ports", "TextInput", ports),
        _tool("classes", "TextInput", classes),
        _tool(
            "emb",
            "FindReplace",
            {
                "column": "Embarked",
                "findColumn": "code",
                "replaceColumn": "port",
                "caseSensitive": False,
            },
        ),
        _tool(
            "cls",
            "FindReplace",
            {
                "column": "Pclass",
                "findColumn": "class",
                "replaceColumn": "label",
                "outputColumn": "class_name",
                "unmatched": "null",
            },
        ),
        _tool(
            "num",
            "FindReplace",
            {"column": "Pclass", "findColumn": "class", "replaceColumn": "label"},
        ),
        _csv_output("out_e", tmp_path / "fr_emb.csv"),
        _csv_output("out_c", tmp_path / "fr_cls.csv"),
        _csv_output("out_n", tmp_path / "fr_num.csv"),
    ]
    wires = [
        _wire("in1", "output", "emb"),
        _wire("ports", "output", "emb", "input-lookup"),
        _wire("in1", "output", "cls"),
        _wire("classes", "output", "cls", "input-lookup"),
        _wire("in1", "output", "num"),
        _wire("classes", "output", "num", "input-lookup"),
        _wire("emb", "output", "out_e"),
        _wire("cls", "output", "out_c"),
        _wire("num", "output", "out_n"),
    ]
    await _run_both(
        _workflow(tools, wires), tmp_path, ["fr_emb.csv", "fr_cls.csv", "fr_num.csv"]
    )


@pytest.mark.asyncio
async def test_bin_export_matches_engine(tmp_path: Path):
    """Age has nulls and Fare has ties and zeros; SibSp and Parch repeat a lot,
    so some quantile tiles are empty."""
    configs: dict[str, dict[str, Any]] = {
        "width": {"column": "Age", "count": 5, "groupBy": ["Pclass"]},
        "width_lbl": {
            "column": "Fare",
            "count": 3,
            "output": "label",
            "leftClosed": True,
            "outputColumn": "fare_bin",
        },
        "tile": {"column": "SibSp", "method": "quantile", "count": 4, "groupBy": ["Sex"]},
        "tile_lbl": {"column": "Fare", "method": "quantile", "count": 10, "output": "label"},
        "brk": {"column": "Age", "method": "breaks", "breaks": [12, 18, 40.5, 65]},
        "brk_lbl": {
            "column": "Parch",
            "method": "breaks",
            "breaks": [0, 2],
            "output": "label",
            "leftClosed": True,
        },
    }
    tools = [_csv_input("in1")]
    wires = []
    for name, config in configs.items():
        tools += [_tool(name, "Bin", config), _csv_output(f"out_{name}", tmp_path / f"{name}.csv")]
        wires += [_wire("in1", "output", name), _wire(name, "output", f"out_{name}")]
    await _run_both(_workflow(tools, wires), tmp_path, [f"{name}.csv" for name in configs])


@pytest.mark.asyncio
async def test_json_parse_export_matches_engine(tmp_path: Path):
    """Nested keys, an array index, every type, bad casts, invalid JSON, a
    missing key, a JSON null, an empty cell and unicode."""
    rows = [
        ['{"a": {"b": "x"}, "n": 3, "f": 1.5, "t": true, "items": [{"p": 2}], "u": "Zoë ✓"}'],
        ['{"a": {"b": "y"}, "n": "4", "f": "nope", "t": "false", "items": [], "u": null}'],
        ["not json at all"],
        [""],
        ['{"n": 2.5, "t": 1, "a": "flat"}'],
    ]
    config_all = {
        "column": "data",
        "fields": [
            {"path": "a.b"},
            {"path": "n", "type": "integer"},
            {"path": "f", "type": "float"},
            {"path": "t", "type": "boolean"},
            {"path": "items.0.p", "type": "integer", "name": "first price"},
            {"path": "a", "type": "json"},
            {"path": "u"},
            {"path": "missing.key"},
        ],
    }
    config_drop = {
        "column": "data",
        "fields": [{"path": "items", "type": "json"}],
        "keep_original": False,
    }
    tools = [
        _tool("txt", "TextInput", {"columns": [{"name": "data", "type": "String"}], "rows": rows}),
        _tool("all", "JSONParse", config_all),
        _tool("drp", "JSONParse", config_drop),
        _csv_output("out_a", tmp_path / "json_all.csv"),
        _csv_output("out_d", tmp_path / "json_drop.csv"),
    ]
    wires = [
        _wire("txt", "output", "all"),
        _wire("txt", "output", "drp"),
        _wire("all", "output", "out_a"),
        _wire("drp", "output", "out_d"),
    ]
    await _run_both(_workflow(tools, wires), tmp_path, ["json_all.csv", "json_drop.csv"])


@pytest.mark.asyncio
async def test_nearest_join_export_matches_engine(tmp_path: Path):
    """Age (float, with nulls) against PassengerId (int); Fare has ties; dates
    from Text Input tables with a duration tolerance."""

    def dates(rows: list[list[str]]) -> dict[str, Any]:
        return {
            "columns": [{"name": "day", "type": "Date"}, {"name": "n", "type": "Int64"}],
            "rows": rows,
        }

    tools = [
        _csv_input("in1"),
        _tool("flt", "Filter", {"expression": "pl.col('Survived') == 1"}),
        _tool("smp", "Sample", {"mode": "FirstN", "n": 300}),
        _tool(
            "nj_age",
            "NearestJoin",
            {
                "leftOn": "Age",
                "rightOn": "PassengerId",
                "byLeft": ["Sex"],
                "byRight": ["Sex"],
                "direction": "nearest",
                "tolerance": 3,
            },
        ),
        _tool(
            "nj_fare",
            "NearestJoin",
            {
                "leftOn": "Fare",
                "rightOn": "Fare",
                "byLeft": ["Pclass", "Embarked"],
                "byRight": ["Pclass", "Embarked"],
                "direction": "forward",
                "allowExactMatches": False,
                "rightSuffix": "_next",
            },
        ),
        _tool(
            "left_days", "TextInput", dates([["2024-01-05", "1"], ["", "2"], ["2024-01-01", "3"]])
        ),
        _tool("right_days", "TextInput", dates([["2024-01-03", "10"], ["2024-01-04", "20"]])),
        _tool("nj_day", "NearestJoin", {"leftOn": "day", "rightOn": "day", "tolerance": "2d"}),
        _csv_output("out_age", tmp_path / "nj_age.csv"),
        _csv_output("out_fare", tmp_path / "nj_fare.csv"),
        _csv_output("out_day", tmp_path / "nj_day.csv"),
    ]
    wires = [
        _wire("in1", "output", "flt"),
        _wire("in1", "output", "smp"),
        _wire("in1", "output", "nj_age", "input-left"),
        _wire("flt", "output-true", "nj_age", "input-right"),
        _wire("in1", "output", "nj_fare", "input-left"),
        _wire("smp", "output", "nj_fare", "input-right"),
        _wire("left_days", "output", "nj_day", "input-left"),
        _wire("right_days", "output", "nj_day", "input-right"),
        _wire("nj_age", "output", "out_age"),
        _wire("nj_fare", "output", "out_fare"),
        _wire("nj_day", "output", "out_day"),
    ]
    await _run_both(_workflow(tools, wires), tmp_path, ["nj_age.csv", "nj_fare.csv", "nj_day.csv"])


@pytest.mark.asyncio
async def test_cleanse_export_matches_engine(tmp_path: Path):
    """Name has punctuation, digits, mixed case and runs of spaces; Cabin and
    Embarked are often null; Age is a number column with nulls."""
    tools = [
        _csv_input("in1"),
        _tool(
            "names",
            "Cleanse",
            {
                "columns": ["Name", "Ticket", "Age", "Pclass", "Sex"],
                "trim": "both",
                "collapse_whitespace": True,
                "remove_digits": True,
                "remove_punctuation": True,
                "case": "title",
                "blanks_to_null": True,
                "nulls_to_zero": True,
            },
        ),
        _tool(
            "text",
            "Cleanse",
            {"all_text_columns": True, "trim": "end", "case": "upper", "nulls_to_blank": True},
        ),
        _csv_output("out_c", tmp_path / "cleanse.csv"),
    ]
    wires = [
        _wire("in1", "output", "names"),
        _wire("names", "output", "text"),
        _wire("text", "output", "out_c"),
    ]
    await _run_both(_workflow(tools, wires), tmp_path, ["cleanse.csv"])


@pytest.mark.asyncio
async def test_every_aggregation_export_matches_engine(tmp_path: Path):
    """Cabin and Age contain nulls, so null handling is compared too."""
    ops = [
        ("Age", "Sum"), ("Age", "Mean"), ("Age", "Median"), ("Age", "Min"), ("Age", "Max"),
        ("Age", "Std"), ("Age", "Var"), ("Age", "Count"), ("Cabin", "CountDistinct"),
        ("Cabin", "First"), ("Cabin", "Last"), ("Cabin", "Concat"),
    ]
    tools = [
        _csv_input("in1"),
        _tool(
            "sum",
            "Summarize",
            {
                "groupByColumns": ["Pclass"],
                "aggregations": [
                    {"column": col, "operation": op, "outputName": f"{col}_{op}"}
                    for col, op in ops
                ],
            },
        ),
        _csv_output("out_main", tmp_path / "aggs.csv"),
    ]
    wires = [_wire("in1", "output", "sum"), _wire("sum", "output", "out_main")]
    await _run_both(_workflow(tools, wires), tmp_path, ["aggs.csv"])


@pytest.mark.asyncio
async def test_first_percent_export_matches_engine(tmp_path: Path):
    tools = [
        _csv_input("in1"),
        _tool("smp", "Sample", {"mode": "FirstPercent", "percent": 12.5}),
        _csv_output("out_s", tmp_path / "sample.csv"),
    ]
    wires = [_wire("in1", "output", "smp"), _wire("smp", "output", "out_s")]
    await _run_both(_workflow(tools, wires), tmp_path, ["sample.csv"])


@pytest.mark.asyncio
async def test_text_input_export_matches_engine(tmp_path: Path):
    """Every column type, an empty row, quotes and a leap day in the cells."""
    config = {
        "columns": [
            {"name": "city", "type": "String"},
            {"name": "count", "type": "Int64"},
            {"name": "share", "type": "Float64"},
            {"name": "open", "type": "Boolean"},
            {"name": "since", "type": "Date"},
        ],
        "rows": [
            ["Oslo", "3", "0.25", "yes", "2024-02-29"],
            ["", "", "", "", ""],
            ['Say "hi"', "-7", "1e3", "FALSE", "1999-12-31"],
        ],
    }
    tools = [
        _tool("txt", "TextInput", config),
        _csv_output("out_t", tmp_path / "text.csv"),
    ]
    wires = [_wire("txt", "output", "out_t")]
    await _run_both(_workflow(tools, wires), tmp_path, ["text.csv"])


@pytest.mark.asyncio
async def test_generate_rows_export_matches_engine(tmp_path: Path):
    """Whole numbers counting down, floats that land on the end, month steps
    from the 31st, and quarter-hours."""
    configs = {
        "ints": {"start": 20, "end": -7, "step": -3, "columnName": "n"},
        "floats": {"start": 0, "end": 2.5, "step": 0.1},
        "months": {"kind": "date", "start": "2024-01-31", "end": "2025-03-31", "step": "1mo"},
        "times": {
            "kind": "datetime",
            "start": "2024-03-30T22:45",
            "end": "2024-04-01T01:00:30",
            "step": "15m",
            "columnName": "at",
        },
    }
    tools = [_tool(f"gen_{name}", "GenerateRows", c) for name, c in configs.items()]
    tools += [_csv_output(f"out_{name}", tmp_path / f"gen_{name}.csv") for name in configs]
    wires = [_wire(f"gen_{name}", "output", f"out_{name}") for name in configs]
    await _run_both(_workflow(tools, wires), tmp_path, [f"gen_{name}.csv" for name in configs])
