"""Text Input: a small typed table stored in the workflow."""

from datetime import date
from typing import Any

import polars as pl
import pytest

from app.domain.models.common import PolarsDataType
from app.domain.tools.implementations.text_input import (
    MAX_CELL_CHARS,
    MAX_CELLS,
    MAX_COLUMNS,
    MAX_ROWS,
    TextInputTool,
    parse_cell,
)
from app.utils.errors import ToolError


def _config(columns: list[tuple[str, str]], rows: list[list[Any]]) -> dict[str, Any]:
    return {"columns": [{"name": n, "type": t} for n, t in columns], "rows": rows}


ALL_TYPES = [
    ("city", "String"),
    ("count", "Int64"),
    ("share", "Float64"),
    ("open", "Boolean"),
    ("since", "Date"),
]


async def _frame(config: dict[str, Any]) -> pl.DataFrame:
    out = await TextInputTool().execute(config, {})
    return out["output"].collect()


class TestExecute:
    async def test_every_type_is_parsed(self):
        df = await _frame(_config(ALL_TYPES, [["Oslo", "3", "0.25", "yes", "2024-02-29"]]))
        assert df.schema == {
            "city": pl.String,
            "count": pl.Int64,
            "share": pl.Float64,
            "open": pl.Boolean,
            "since": pl.Date,
        }
        assert df.row(0) == ("Oslo", 3, 0.25, True, date(2024, 2, 29))

    async def test_empty_cells_are_null(self):
        df = await _frame(_config(ALL_TYPES, [["", "", "", "", ""], [None] * 5]))
        assert df.height == 2
        assert all(v is None for row in df.rows() for v in row)

    async def test_short_rows_are_padded_with_null(self):
        df = await _frame(_config(ALL_TYPES, [["Rome", "1"]]))
        assert df.row(0) == ("Rome", 1, None, None, None)

    async def test_no_rows_gives_an_empty_table_with_the_columns(self):
        df = await _frame(_config([("a", "Int64"), ("b", "String")], []))
        assert df.height == 0
        assert df.schema == {"a": pl.Int64, "b": pl.String}

    async def test_text_is_kept_as_typed(self):
        df = await _frame(_config([("t", "String")], [["  padded  "], ["   "], ['a "quote"']]))
        assert df["t"].to_list() == ["  padded  ", "   ", 'a "quote"']

    async def test_numbers_and_booleans_from_the_assistant_are_accepted(self):
        df = await _frame(
            _config([("n", "Int64"), ("x", "Float64"), ("b", "Boolean")], [[5, 2.5, True]])
        )
        assert df.row(0) == (5, 2.5, True)

    async def test_default_config_is_one_empty_text_cell(self):
        df = await _frame({})
        assert df.schema == {"Column1": pl.String}
        assert df["Column1"].to_list() == [None]

    async def test_a_bad_cell_names_its_row_and_column(self):
        with pytest.raises(ToolError, match=r"row 2, column 'count': 'many' is not a whole number"):
            await _frame(_config([("count", "Int64")], [["1"], ["many"]]))

    async def test_structure_errors_stop_the_run(self):
        with pytest.raises(ToolError, match="Column names must be unique"):
            await _frame(_config([("a", "String"), ("a", "Int64")], [["x", "1"]]))


class TestParseCell:
    @pytest.mark.parametrize(
        "text,expected",
        [("0", 0), ("+12", 12), ("-3", -3), (" 42 ", 42), (str(2**63 - 1), 2**63 - 1)],
    )
    def test_whole_numbers(self, text, expected):
        assert parse_cell(text, "Int64") == expected

    @pytest.mark.parametrize(
        "text", ["1.5", "1_000", "1,000", "12a", "0x10", str(2**63), "\u0661\u0662"]
    )
    def test_not_whole_numbers(self, text):
        with pytest.raises(ValueError):
            parse_cell(text, "Int64")

    @pytest.mark.parametrize(
        "text,expected",
        [("1.5", 1.5), ("-0.25", -0.25), (".5", 0.5), ("3.", 3.0), ("1e3", 1000.0), ("7", 7.0)],
    )
    def test_numbers(self, text, expected):
        assert parse_cell(text, "Float64") == expected

    @pytest.mark.parametrize("text", ["nan", "inf", "1e999", "1,5", "one", "1.2.3"])
    def test_not_numbers(self, text):
        with pytest.raises(ValueError):
            parse_cell(text, "Float64")

    @pytest.mark.parametrize(
        "text,expected",
        [
            ("true", True),
            ("TRUE", True),
            ("Yes", True),
            ("1", True),
            ("false", False),
            ("no", False),
            ("0", False),
        ],
    )
    def test_booleans(self, text, expected):
        assert parse_cell(text, "Boolean") is expected

    @pytest.mark.parametrize("text", ["y", "maybe", "2"])
    def test_not_booleans(self, text):
        with pytest.raises(ValueError):
            parse_cell(text, "Boolean")

    def test_dates(self):
        assert parse_cell("2024-02-29", "Date") == date(2024, 2, 29)

    @pytest.mark.parametrize(
        "text", ["2023-02-29", "2024-13-01", "20240101", "1/2/2024", "2024-1-1"]
    )
    def test_not_dates(self, text):
        with pytest.raises(ValueError):
            parse_cell(text, "Date")

    def test_blank_text_in_a_typed_column_is_null(self):
        assert parse_cell("  ", "Int64") is None

    def test_a_list_is_not_a_cell(self):
        with pytest.raises(ValueError):
            parse_cell(["a"], "String")


class TestValidateConfig:
    async def _errors(self, config: dict[str, Any]) -> list[str]:
        return await TextInputTool().validate_config(config)

    async def test_default_and_good_configs_are_valid(self):
        assert await self._errors({}) == []
        assert await self._errors(_config(ALL_TYPES, [["a", "1", "1", "no", "2020-01-01"]])) == []

    async def test_no_columns(self):
        assert await self._errors(_config([], [])) == ["Add at least one column"]

    async def test_unnamed_and_duplicate_columns(self):
        errors = await self._errors(_config([("", "String"), ("a", "String"), ("a", "Int64")], []))
        assert "Column 1 has no name" in errors
        assert any("Two columns are named 'a'" in e for e in errors)

    async def test_unknown_type(self):
        errors = await self._errors(_config([("a", "Datetime")], []))
        assert errors == [
            "Column 1 has type 'Datetime'. Use one of: String, Int64, Float64, Boolean, Date"
        ]

    async def test_row_wider_than_the_table(self):
        errors = await self._errors(_config([("a", "String")], [["x", "y"]]))
        assert errors == ["Row 1 has 2 cells but the table has 1 columns"]

    async def test_bad_shapes(self):
        assert await self._errors({"columns": "a,b"}) == ["'columns' must be a list of columns"]
        assert await self._errors({"rows": ["a"]}) == [
            "'rows' must be a list of rows, each a list of cells"
        ]
        assert await self._errors({"columns": ["a"], "rows": []}) == [
            "Column 1 must have a name and a type"
        ]

    async def test_size_limits(self):
        many_columns = _config([(f"c{i}", "String") for i in range(MAX_COLUMNS + 1)], [])
        assert any("at most 100 columns" in e for e in await self._errors(many_columns))
        many_rows = _config([("a", "String")], [[""]] * (MAX_ROWS + 1))
        assert any("at most 1000 rows" in e for e in await self._errors(many_rows))
        cells = _config([(f"c{i}", "String") for i in range(30)], [[""] * 30] * 700)
        assert len(cells["columns"]) * len(cells["rows"]) > MAX_CELLS
        assert any("cells" in e for e in await self._errors(cells))
        long_cell = _config([("a", "String")], [["x" * (MAX_CELL_CHARS + 1)]])
        assert any("longer than 1000 characters" in e for e in await self._errors(long_cell))
        long_name = _config([("n" * 201, "String")], [])
        assert any("longer than 200 characters" in e for e in await self._errors(long_name))

    async def test_a_bad_cell_is_a_validation_error(self):
        errors = await self._errors(_config([("d", "Date")], [["2023-02-29"]]))
        assert errors == ["row 1, column 'd': '2023-02-29' is not a real date"]

    def test_unknown_top_level_keys_are_reported(self):
        tool = TextInputTool()
        assert tool.unknown_config_keys({"columns": [], "rows": [], "colums": []}) == ["colums"]


class TestSchema:
    async def test_schema_types_rows_and_nullability(self):
        config = _config(
            ALL_TYPES, [["Oslo", "3", "", "yes", "2024-01-01"], ["Rome", "4", "1", "no", ""]]
        )
        out = await TextInputTool().get_output_schema(config, {})
        schema = out["output"]
        assert [c.name for c in schema.columns] == [n for n, _ in ALL_TYPES]
        assert [c.dtype for c in schema.columns] == [
            PolarsDataType.STRING,
            PolarsDataType.INT64,
            PolarsDataType.FLOAT64,
            PolarsDataType.BOOLEAN,
            PolarsDataType.DATE,
        ]
        assert [c.nullable for c in schema.columns] == [False, False, True, False, True]
        assert schema.row_count == 2

    async def test_schema_matches_execution(self):
        config = _config(ALL_TYPES, [["a", "1", "2", "true", "2024-05-05"]])
        out = await TextInputTool().get_output_schema(config, {})
        df = await _frame(config)
        assert [c.name for c in out["output"].columns] == df.columns

    async def test_invalid_config_has_no_schema(self):
        with pytest.raises(ToolError):
            await TextInputTool().get_output_schema(_config([], []), {})


class TestToolBehaviour:
    def test_does_not_block_streaming(self):
        assert TextInputTool().is_blocking({}) is False

    def test_cache_key_changes_with_a_cell(self):
        tool = TextInputTool()
        a = tool.cache_keys(_config([("a", "String")], [["x"]]))
        b = tool.cache_keys(_config([("a", "String")], [["y"]]))
        assert a != b

    def test_code_export_parses_dates(self):
        lines, outputs = TextInputTool().to_python_code(
            "T 1", _config([("d", "Date")], [["2024-02-29"]]), {}
        )
        code = "\n".join(lines)
        assert outputs == {"output": "df_t_1"}
        assert "'2024-02-29'" in code
        assert 'str.to_date("%Y-%m-%d")' in code
