"""Tests for the Split Text tool."""

from typing import Any

import polars as pl
import pytest
from polars.testing import assert_frame_equal

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.implementations.split_text import SplitTextTool
from app.domain.tools.sockets import CommonSockets
from app.utils.errors import ToolError


@pytest.fixture
def tool() -> SplitTextTool:
    return SplitTextTool()


@pytest.fixture
def data() -> pl.LazyFrame:
    return pl.LazyFrame(
        {
            "id": [1, 2, 3, 4],
            "tags": ["red, green ,blue", None, "solo", "a,,b"],
            "n": [10, 20, 30, 40],
        }
    )


@pytest.fixture
def schema() -> DataSchema:
    return DataSchema(
        columns=[
            ColumnSchema(name="id", dtype=PolarsDataType.INT64, nullable=False),
            ColumnSchema(name="tags", dtype=PolarsDataType.STRING, nullable=True),
            ColumnSchema(name="n", dtype=PolarsDataType.INT64, nullable=False),
        ],
        row_count=4,
    )


async def run(tool: SplitTextTool, lf: pl.LazyFrame, **config: Any) -> pl.DataFrame:
    result = await tool.execute(config, {CommonSockets.INPUT: lf})
    return result[CommonSockets.OUTPUT].collect()


class TestBlocking:
    def test_is_not_blocking(self, tool: SplitTextTool):
        assert tool.is_blocking({}) is False
        assert tool.should_cache({"mode": "rows"}) is False

    def test_registered(self):
        from app.domain.tools.registry import ToolRegistry

        assert isinstance(ToolRegistry.get("SplitText"), SplitTextTool)


class TestColumnsMode:
    async def test_splits_into_numbered_columns_after_the_original(
        self, tool: SplitTextTool, data: pl.LazyFrame
    ):
        df = await run(tool, data, column="tags", delimiter=",", count=3)
        assert df.columns == ["id", "tags", "tags_1", "tags_2", "tags_3", "n"]
        assert df.row(0) == (1, "red, green ,blue", "red", "green", "blue", 10)

    async def test_missing_pieces_are_null(self, tool: SplitTextTool, data: pl.LazyFrame):
        df = await run(tool, data, column="tags", count=3)
        assert df.filter(pl.col("id") == 3).select("tags_1", "tags_2", "tags_3").row(0) == (
            "solo",
            None,
            None,
        )

    async def test_empty_piece_is_empty_string_not_null(
        self, tool: SplitTextTool, data: pl.LazyFrame
    ):
        df = await run(tool, data, column="tags", count=3)
        assert df.filter(pl.col("id") == 4).select("tags_1", "tags_2", "tags_3").row(0) == (
            "a",
            "",
            "b",
        )

    async def test_null_input_gives_all_null_columns(
        self, tool: SplitTextTool, data: pl.LazyFrame
    ):
        df = await run(tool, data, column="tags", count=3)
        row = df.filter(pl.col("id") == 2).select("tags_1", "tags_2", "tags_3").row(0)
        assert row == (None, None, None)

    async def test_drop_original(self, tool: SplitTextTool, data: pl.LazyFrame):
        df = await run(tool, data, column="tags", count=2, keep_original=False)
        assert df.columns == ["id", "tags_1", "tags_2", "n"]

    async def test_extra_drop_discards_the_rest(self, tool: SplitTextTool, data: pl.LazyFrame):
        df = await run(tool, data, column="tags", count=2, extra="drop")
        assert df.select("tags_1", "tags_2").row(0) == ("red", "green")

    async def test_extra_keep_in_last_keeps_the_rest(
        self, tool: SplitTextTool, data: pl.LazyFrame
    ):
        df = await run(tool, data, column="tags", count=2, extra="keep_in_last")
        # The remainder is one piece: trimmed at its ends only.
        assert df.select("tags_1", "tags_2").row(0) == ("red", "green ,blue")

    async def test_keep_in_last_with_one_column_keeps_whole_text(
        self, tool: SplitTextTool, data: pl.LazyFrame
    ):
        df = await run(tool, data, column="tags", count=1, extra="keep_in_last", trim=False)
        assert df["tags_1"].to_list() == ["red, green ,blue", None, "solo", "a,,b"]

    async def test_trim_on_by_default(self, tool: SplitTextTool, data: pl.LazyFrame):
        df = await run(tool, data, column="tags", count=3)
        assert df.select("tags_1", "tags_2", "tags_3").row(0) == ("red", "green", "blue")

    async def test_trim_off_keeps_whitespace(self, tool: SplitTextTool, data: pl.LazyFrame):
        df = await run(tool, data, column="tags", count=3, trim=False)
        assert df.select("tags_1", "tags_2", "tags_3").row(0) == ("red", " green ", "blue")

    async def test_delimiter_is_literal_not_regex(self, tool: SplitTextTool):
        lf = pl.LazyFrame({"v": ["a.b.c", "x|y"]})
        dot = await run(tool, lf, column="v", delimiter=".", count=3, keep_original=False)
        assert dot.row(0) == ("a", "b", "c")
        assert dot.row(1) == ("x|y", None, None)
        pipe = await run(tool, lf, column="v", delimiter="|", count=2, keep_original=False)
        assert pipe.row(1) == ("x", "y")

    async def test_multi_character_delimiter(self, tool: SplitTextTool):
        lf = pl.LazyFrame({"v": ["a::b::c"]})
        df = await run(tool, lf, column="v", delimiter="::", count=3, keep_original=False)
        assert df.row(0) == ("a", "b", "c")

    async def test_non_string_column_is_split_as_text(self, tool: SplitTextTool):
        lf = pl.LazyFrame({"v": [12, 345]})
        df = await run(tool, lf, column="v", delimiter="4", count=2, keep_original=False)
        assert df.rows() == [("12", None), ("3", "5")]

    async def test_column_name_casing_is_resolved(self, tool: SplitTextTool, data: pl.LazyFrame):
        df = await run(tool, data, column="TAGS", count=1)
        assert "tags_1" in df.columns

    async def test_stays_lazy(self, tool: SplitTextTool, data: pl.LazyFrame):
        result = await tool.execute({"column": "tags"}, {CommonSockets.INPUT: data})
        assert isinstance(result[CommonSockets.OUTPUT], pl.LazyFrame)


class TestRowsMode:
    async def test_one_row_per_piece_with_other_columns_repeated(
        self, tool: SplitTextTool, data: pl.LazyFrame
    ):
        df = await run(tool, data, column="tags", mode="rows")
        assert df.columns == ["id", "tags", "n"]
        assert df.filter(pl.col("id") == 1).rows() == [
            (1, "red", 10),
            (1, "green", 10),
            (1, "blue", 10),
        ]

    async def test_null_input_keeps_one_null_row(self, tool: SplitTextTool, data: pl.LazyFrame):
        df = await run(tool, data, column="tags", mode="rows")
        assert df.filter(pl.col("id") == 2).rows() == [(2, None, 20)]

    async def test_order_is_preserved(self, tool: SplitTextTool, data: pl.LazyFrame):
        df = await run(tool, data, column="tags", mode="rows")
        assert df["id"].to_list() == [1, 1, 1, 2, 3, 4, 4, 4]

    async def test_empty_pieces_kept_by_default(self, tool: SplitTextTool, data: pl.LazyFrame):
        df = await run(tool, data, column="tags", mode="rows")
        assert df.filter(pl.col("id") == 4)["tags"].to_list() == ["a", "", "b"]

    async def test_skip_empty_drops_empty_pieces(self, tool: SplitTextTool, data: pl.LazyFrame):
        df = await run(tool, data, column="tags", mode="rows", skip_empty=True)
        assert df.filter(pl.col("id") == 4)["tags"].to_list() == ["a", "b"]

    async def test_skip_empty_applies_after_trim(self, tool: SplitTextTool):
        lf = pl.LazyFrame({"k": [1], "v": ["x, ,y"]})
        trimmed = await run(tool, lf, column="v", mode="rows", skip_empty=True)
        assert trimmed["v"].to_list() == ["x", "y"]
        untrimmed = await run(tool, lf, column="v", mode="rows", skip_empty=True, trim=False)
        assert untrimmed["v"].to_list() == ["x", " ", "y"]

    async def test_value_with_only_empty_pieces_keeps_one_null_row(self, tool: SplitTextTool):
        lf = pl.LazyFrame({"k": [1, 2], "v": [",,", "a"]})
        df = await run(tool, lf, column="v", mode="rows", skip_empty=True)
        assert df.rows() == [(1, None), (2, "a")]

    async def test_trim_off_keeps_whitespace(self, tool: SplitTextTool, data: pl.LazyFrame):
        df = await run(tool, data, column="tags", mode="rows", trim=False)
        assert df.filter(pl.col("id") == 1)["tags"].to_list() == ["red", " green ", "blue"]

    async def test_count_and_extra_are_ignored(self, tool: SplitTextTool, data: pl.LazyFrame):
        base = await run(tool, data, column="tags", mode="rows")
        other = await run(tool, data, column="tags", mode="rows", count=1, extra="keep_in_last")
        assert_frame_equal(base, other)


class TestOutputSchema:
    async def test_columns_mode_schema(self, tool: SplitTextTool, schema: DataSchema):
        out = await tool.get_output_schema(
            {"column": "tags", "count": 3}, {CommonSockets.INPUT: schema}
        )
        result = out[CommonSockets.OUTPUT]
        assert [c.name for c in result.columns] == ["id", "tags", "tags_1", "tags_2", "tags_3", "n"]
        new = [c for c in result.columns if c.name.startswith("tags_")]
        assert all(c.dtype == PolarsDataType.STRING and c.nullable for c in new)
        assert result.row_count == 4

    async def test_columns_mode_schema_without_original(
        self, tool: SplitTextTool, schema: DataSchema
    ):
        out = await tool.get_output_schema(
            {"column": "tags", "count": 2, "keep_original": False}, {CommonSockets.INPUT: schema}
        )
        assert [c.name for c in out[CommonSockets.OUTPUT].columns] == [
            "id",
            "tags_1",
            "tags_2",
            "n",
        ]

    async def test_rows_mode_schema(self, tool: SplitTextTool, schema: DataSchema):
        out = await tool.get_output_schema(
            {"column": "tags", "mode": "rows"}, {CommonSockets.INPUT: schema}
        )
        result = out[CommonSockets.OUTPUT]
        assert [c.name for c in result.columns] == ["id", "tags", "n"]
        assert result.columns[1].dtype == PolarsDataType.STRING
        assert result.row_count is None

    @pytest.mark.parametrize(
        "config",
        [
            {"column": "tags", "count": 3},
            {"column": "tags", "count": 2, "keep_original": False, "extra": "keep_in_last"},
            {"column": "tags", "mode": "rows"},
            {"column": "n", "count": 2, "delimiter": "0"},
            {"column": "n", "mode": "rows", "delimiter": "0"},
        ],
    )
    async def test_schema_matches_execution(
        self, tool: SplitTextTool, data: pl.LazyFrame, schema: DataSchema, config: dict[str, Any]
    ):
        predicted = (await tool.get_output_schema(config, {CommonSockets.INPUT: schema}))[
            CommonSockets.OUTPUT
        ]
        actual = (await tool.execute(config, {CommonSockets.INPUT: data}))[
            CommonSockets.OUTPUT
        ].collect_schema()
        assert [c.name for c in predicted.columns] == actual.names()
        assert [c.dtype.value for c in predicted.columns] == [str(d) for d in actual.dtypes()]

    async def test_missing_column_is_an_error(self, tool: SplitTextTool, schema: DataSchema):
        with pytest.raises(ToolError, match="column 'nope' is not in the input"):
            await tool.get_output_schema({"column": "nope"}, {CommonSockets.INPUT: schema})

    async def test_list_column_is_an_error(self, tool: SplitTextTool):
        schema = DataSchema(
            columns=[ColumnSchema(name="l", dtype=PolarsDataType.LIST, nullable=True)]
        )
        with pytest.raises(ToolError, match="cannot be split as text"):
            await tool.get_output_schema({"column": "l"}, {CommonSockets.INPUT: schema})

    async def test_invalid_config_is_an_error(self, tool: SplitTextTool, schema: DataSchema):
        with pytest.raises(ToolError, match="delimiter"):
            await tool.get_output_schema(
                {"column": "tags", "delimiter": ""}, {CommonSockets.INPUT: schema}
            )

    async def test_requires_input(self, tool: SplitTextTool):
        with pytest.raises(ToolError, match="input"):
            await tool.get_output_schema({"column": "tags"}, {})


class TestNameClash:
    @pytest.fixture
    def clash_schema(self) -> DataSchema:
        return DataSchema(
            columns=[
                ColumnSchema(name="name", dtype=PolarsDataType.STRING, nullable=True),
                ColumnSchema(name="name_2", dtype=PolarsDataType.STRING, nullable=True),
            ]
        )

    async def test_schema_names_the_clash(self, tool: SplitTextTool, clash_schema: DataSchema):
        with pytest.raises(ToolError, match="'name_2'") as exc:
            await tool.get_output_schema(
                {"column": "name", "count": 3}, {CommonSockets.INPUT: clash_schema}
            )
        assert "'name_1'" not in str(exc.value)
        assert "'name_3'" not in str(exc.value)

    async def test_execute_names_the_clash(self, tool: SplitTextTool):
        lf = pl.LazyFrame({"name": ["a b"], "name_1": ["x"], "name_2": ["y"]})
        with pytest.raises(ToolError, match="'name_1', 'name_2'"):
            await tool.execute({"column": "name", "delimiter": " "}, {CommonSockets.INPUT: lf})

    async def test_no_clash_when_count_avoids_it(
        self, tool: SplitTextTool, clash_schema: DataSchema
    ):
        out = await tool.get_output_schema(
            {"column": "name", "count": 1}, {CommonSockets.INPUT: clash_schema}
        )
        assert [c.name for c in out[CommonSockets.OUTPUT].columns] == ["name", "name_1", "name_2"]

    async def test_rows_mode_never_clashes(self, tool: SplitTextTool, clash_schema: DataSchema):
        out = await tool.get_output_schema(
            {"column": "name", "mode": "rows"}, {CommonSockets.INPUT: clash_schema}
        )
        assert [c.name for c in out[CommonSockets.OUTPUT].columns] == ["name", "name_2"]


class TestValidation:
    async def test_valid_defaults_with_column(self, tool: SplitTextTool):
        assert await tool.validate_config({"column": "tags"}) == []

    async def test_column_required(self, tool: SplitTextTool):
        errors = await tool.validate_config({"column": "", "delimiter": ","})
        assert errors == ["Choose the column to split"]

    async def test_column_missing_key(self, tool: SplitTextTool):
        assert "Choose the column to split" in await tool.validate_config({})

    async def test_delimiter_required(self, tool: SplitTextTool):
        errors = await tool.validate_config({"column": "a", "delimiter": ""})
        assert errors == ["Enter a delimiter to split on"]

    async def test_whitespace_delimiter_is_allowed(self, tool: SplitTextTool):
        assert await tool.validate_config({"column": "a", "delimiter": " "}) == []

    @pytest.mark.parametrize("count", [0, 101, -1])
    async def test_count_out_of_range(self, tool: SplitTextTool, count: int):
        errors = await tool.validate_config({"column": "a", "count": count})
        assert errors == [f"Number of columns must be from 1 to 100, got {count}"]

    @pytest.mark.parametrize("count", [1, 100])
    async def test_count_bounds_are_inclusive(self, tool: SplitTextTool, count: int):
        assert await tool.validate_config({"column": "a", "count": count}) == []

    @pytest.mark.parametrize("count", ["3", 2.5, True])
    async def test_count_must_be_an_integer(self, tool: SplitTextTool, count: Any):
        errors = await tool.validate_config({"column": "a", "count": count})
        assert errors == ["Number of columns must be a whole number"]

    async def test_count_not_checked_in_rows_mode(self, tool: SplitTextTool):
        assert await tool.validate_config({"column": "a", "mode": "rows", "count": 0}) == []

    async def test_invalid_mode(self, tool: SplitTextTool):
        errors = await tool.validate_config({"column": "a", "mode": "cells"})
        assert errors == ["Invalid split mode: 'cells'. Must be one of: columns, rows"]

    async def test_invalid_extra(self, tool: SplitTextTool):
        errors = await tool.validate_config({"column": "a", "extra": "merge"})
        assert errors == ["Invalid extra option: 'merge'. Must be one of: drop, keep_in_last"]

    async def test_boolean_options_must_be_booleans(self, tool: SplitTextTool):
        errors = await tool.validate_config({"column": "a", "trim": "yes"})
        assert errors == ["'trim' must be true or false"]

    async def test_execute_rejects_invalid_config(self, tool: SplitTextTool, data: pl.LazyFrame):
        with pytest.raises(ToolError, match="Number of columns"):
            await tool.execute({"column": "tags", "count": 500}, {CommonSockets.INPUT: data})

    def test_studio_default_config_has_no_unknown_keys(self, tool: SplitTextTool):
        studio_default = {
            "column": "",
            "mode": "columns",
            "delimiter": ",",
            "count": 2,
            "extra": "drop",
            "keep_original": True,
            "trim": True,
            "skip_empty": False,
        }
        assert tool.unknown_config_keys(studio_default) == []


class TestCodeGeneration:
    @pytest.mark.parametrize(
        "config",
        [
            {"column": "tags", "count": 3},
            {"column": "tags", "count": 2, "extra": "keep_in_last", "keep_original": False},
            {"column": "tags", "count": 3, "trim": False},
            {"column": "tags", "mode": "rows"},
            {"column": "tags", "mode": "rows", "skip_empty": True, "trim": False},
            {"column": "tags", "mode": "rows", "delimiter": '"\t\\'},
        ],
    )
    async def test_generated_code_matches_execute(
        self, tool: SplitTextTool, data: pl.LazyFrame, config: dict[str, Any]
    ):
        lines, outputs = tool.to_python_code("split 1", config, {CommonSockets.INPUT: "df_in"})
        assert outputs == {CommonSockets.OUTPUT: "df_split_1"}
        namespace: dict[str, Any] = {"pl": pl, "df_in": data}
        exec("\n".join(lines), namespace)
        expected = (await tool.execute(config, {CommonSockets.INPUT: data}))[
            CommonSockets.OUTPUT
        ].collect()
        assert_frame_equal(namespace["df_split_1"].collect(), expected)

    def test_rows_code_uses_literal_split_and_explode(self, tool: SplitTextTool):
        lines, _ = tool.to_python_code("t", {"column": "c", "mode": "rows"}, {"input": "df"})
        code = "\n".join(lines)
        assert 'str.split(",", literal=True)' in code
        assert 'explode("c", empty_as_null=True, keep_nulls=True)' in code
