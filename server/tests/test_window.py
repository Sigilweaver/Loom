"""Tests for the Window tool."""

import datetime as dt
from typing import Any

import polars as pl
import pytest
from polars.testing import assert_frame_equal

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.implementations.window import WindowTool
from app.domain.tools.sockets import CommonSockets
from app.utils.errors import ToolError
from app.utils.type_mapping import schema_from_polars

# Rows are deliberately out of order. Groups (g, by t ascending, nulls last):
#   A: rows 2 (t1, v1), 4 (t2, null), 0 (t3, v10), 6 (t4, v4)
#   B: rows 7 (t1, v2), 1 (t2, v5), 3 (t null, v7)
#   null group: row 5 (t1, v9)
G = ["A", "B", "A", "B", "A", None, "A", "B"]
T = [3, 2, 1, None, 2, 1, 4, 1]
V = [10, 5, 1, 7, None, 9, 4, 2]


@pytest.fixture
def tool() -> WindowTool:
    return WindowTool()


@pytest.fixture
def data() -> pl.LazyFrame:
    return pl.LazyFrame({"id": list(range(8)), "g": G, "t": T, "v": V})


def calc(function: str, output_name: str, column: str = "v", **params: Any) -> dict[str, Any]:
    op: dict[str, Any] = {"function": function, "output_name": output_name, **params}
    if function != "row_number":
        op["column"] = column
    return op


def grouped(*operations: dict[str, Any], descending: bool = False) -> dict[str, Any]:
    return {
        "group_by": ["g"],
        "order_by": [{"column": "t", "descending": descending}],
        "operations": list(operations),
    }


async def run(tool: WindowTool, lf: pl.LazyFrame, config: dict[str, Any]) -> pl.DataFrame:
    result = await tool.execute(config, {CommonSockets.INPUT: lf})
    return result[CommonSockets.OUTPUT].collect()


async def column(tool: WindowTool, lf: pl.LazyFrame, config: dict[str, Any]) -> list[Any]:
    """The values of the (single) new column, in input row order."""
    out = await run(tool, lf, config)
    return out[config["operations"][0]["output_name"]].to_list()


class TestRegistration:
    def test_registered_and_blocking(self, tool: WindowTool):
        from app.domain.tools.registry import ToolRegistry

        assert isinstance(ToolRegistry.get("Window"), WindowTool)
        assert tool.is_blocking({}) is True
        assert tool.should_cache({}) is True

    def test_cache_keys_ignore_editor_state(self, tool: WindowTool):
        config = {**grouped(calc("lag", "p")), "_emit": {"operations": True}}
        assert tool.cache_keys(config) == grouped(calc("lag", "p"))

    def test_studio_default_reports_no_unknown_keys(self, tool: WindowTool):
        assert tool.unknown_config_keys({"group_by": [], "order_by": [], "operations": []}) == []


class TestHandComputed:
    async def test_every_function_grouped_matches_expected_frame(
        self, tool: WindowTool, data: pl.LazyFrame
    ):
        config = grouped(
            calc("running_sum", "rsum"),
            calc("running_mean", "rmean"),
            calc("running_count", "rcount"),
            calc("row_number", "n"),
            calc("lag", "prev"),
            calc("lead", "next2", offset=2),
            calc("rank", "rk"),
            calc("moving_sum", "msum", window_size=2, min_periods=1),
            calc("moving_average", "mavg", window_size=2),
        )
        out = await run(tool, data, config)

        expected = pl.DataFrame(
            {
                "id": list(range(8)),
                "g": G,
                "t": T,
                "v": V,
                # A: 1, 1 (null carries), 11, 15. B: 2, 7, 14. Null group: 9.
                "rsum": [11, 7, 1, 14, 1, 9, 15, 2],
                "rmean": [5.5, 3.5, 1.0, 14 / 3, 1.0, 9.0, 5.0, 2.0],
                "rcount": pl.Series([2, 2, 1, 3, 1, 1, 3, 1], dtype=pl.UInt32),
                "n": pl.Series([3, 2, 1, 3, 2, 1, 4, 1], dtype=pl.UInt32),
                "prev": [None, 2, None, 5, 1, None, 10, None],
                "next2": [None, None, 10, None, 4, None, None, 7],
                "rk": pl.Series([3, 2, 1, 3, None, 1, 2, 1], dtype=pl.UInt32),
                # [1], [1, null], [null, 10], [10, 4] ...
                "msum": [10, 7, 1, 12, 1, 9, 14, 2],
                # Needs both rows of the window to hold a value.
                "mavg": [None, 3.5, None, 6.0, None, None, 7.0, None],
            }
        )
        assert_frame_equal(out, expected)

    async def test_whole_table_when_no_groups(self, tool: WindowTool, data: pl.LazyFrame):
        # Order by t, ties in input order, null last: rows 2,5,7,1,4,0,6,3.
        config = {
            "order_by": [{"column": "t"}],
            "operations": [calc("running_sum", "rsum"), calc("row_number", "n")],
        }
        out = await run(tool, data, config)
        assert out["rsum"].to_list() == [27, 17, 1, 38, 17, 10, 31, 12]
        assert out["n"].to_list() == [6, 4, 1, 8, 5, 2, 7, 3]

    async def test_no_order_follows_input_order(self, tool: WindowTool, data: pl.LazyFrame):
        config = {"group_by": ["g"], "operations": [calc("running_sum", "rsum")]}
        # A in input order: rows 0, 2, 4, 6 -> 10, 11, 11, 15.
        assert await column(tool, data, config) == [10, 5, 11, 12, 11, 9, 15, 14]

    async def test_empty_input(self, tool: WindowTool, data: pl.LazyFrame):
        out = await run(tool, data.head(0), grouped(calc("running_sum", "rsum")))
        assert out.height == 0
        assert out.columns == ["id", "g", "t", "v", "rsum"]


class TestDescendingOrder:
    async def test_row_number_and_running_sum(self, tool: WindowTool, data: pl.LazyFrame):
        # A by t descending: rows 6 (v4), 0 (v10), 4 (null), 2 (v1). B: 1, 7, then null t (3).
        config = grouped(calc("row_number", "n"), calc("running_sum", "rsum"), descending=True)
        out = await run(tool, data, config)
        assert out["n"].to_list() == [2, 1, 4, 3, 3, 1, 1, 2]
        assert out["rsum"].to_list() == [14, 5, 15, 14, 14, 9, 4, 7]

    async def test_mixed_directions_on_two_keys(self, tool: WindowTool):
        lf = pl.LazyFrame({"a": [1, 1, 2, 2], "b": ["x", "y", "x", "y"]})
        config = {
            "order_by": [{"column": "a", "descending": True}, {"column": "b"}],
            "operations": [calc("row_number", "n")],
        }
        # Order: (2,x), (2,y), (1,x), (1,y).
        assert await column(tool, lf, config) == [3, 4, 1, 2]


class TestNulls:
    async def test_running_sum_is_null_until_the_first_value(self, tool: WindowTool):
        lf = pl.LazyFrame({"v": [None, None, 3, None, 4]})
        config = {"operations": [calc("running_sum", "s"), calc("running_mean", "m")]}
        out = await run(tool, lf, config)
        assert out["s"].to_list() == [None, None, 3, 3, 7]
        assert out["m"].to_list() == [None, None, 3.0, 3.0, 3.5]

    async def test_running_count_counts_only_values(self, tool: WindowTool):
        lf = pl.LazyFrame({"v": [None, "a", None, "b"]})
        assert await column(tool, lf, {"operations": [calc("running_count", "c")]}) == [
            0,
            1,
            1,
            2,
        ]

    async def test_null_order_keys_sort_last_in_both_directions(self, tool: WindowTool):
        lf = pl.LazyFrame({"t": [None, 2, 1]})
        for descending, expected in ((False, [3, 2, 1]), (True, [3, 1, 2])):
            config = {
                "order_by": [{"column": "t", "descending": descending}],
                "operations": [calc("row_number", "n")],
            }
            assert await column(tool, lf, config) == expected

    async def test_null_group_key_is_its_own_group(self, tool: WindowTool, data: pl.LazyFrame):
        out = await run(tool, data, grouped(calc("row_number", "n")))
        assert out.filter(pl.col("g").is_null())["n"].to_list() == [1]

    async def test_rank_of_null_is_null(self, tool: WindowTool):
        lf = pl.LazyFrame({"v": [2, None, 1]})
        assert await column(tool, lf, {"operations": [calc("rank", "r")]}) == [2, None, 1]


class TestLagLead:
    async def test_offset_past_the_group_edge_is_null(self, tool: WindowTool, data: pl.LazyFrame):
        config = grouped(calc("lag", "p", offset=4), calc("lead", "n", offset=3))
        out = await run(tool, data, config)
        assert out["p"].to_list() == [None] * 8  # Largest group has 4 rows
        # A: row 2 sees row 6 (v4). Every other row runs off the end.
        assert out["n"].to_list() == [None, None, 4, None, None, None, None, None]

    async def test_whole_table_lag(self, tool: WindowTool):
        lf = pl.LazyFrame({"v": ["a", "b", "c"]})
        assert await column(tool, lf, {"operations": [calc("lag", "p")]}) == [None, "a", "b"]

    async def test_keeps_any_type(self, tool: WindowTool):
        lf = pl.LazyFrame({"d": [dt.date(2024, 1, 1), dt.date(2024, 1, 2)], "l": [[1], [2, 3]]})
        config = {"operations": [calc("lead", "dn", column="d"), calc("lag", "lp", column="l")]}
        out = await run(tool, lf, config)
        assert out["dn"].to_list() == [dt.date(2024, 1, 2), None]
        assert out["lp"].to_list() == [None, [1]]


class TestRank:
    @pytest.mark.parametrize(
        ("method", "expected"),
        [
            ("ordinal", [4, 1, 5, 3, 2]),
            ("dense", [3, 1, 3, 2, 1]),
            ("min", [4, 1, 4, 3, 1]),
        ],
    )
    async def test_ties_by_method(self, tool: WindowTool, method: str, expected: list[int]):
        lf = pl.LazyFrame({"v": [3, 1, 3, 2, 1]})
        config = {"operations": [calc("rank", "r", method=method)]}
        assert await column(tool, lf, config) == expected

    async def test_ordinal_ties_follow_the_window_order(self, tool: WindowTool):
        lf = pl.LazyFrame({"v": [3, 1, 3, 2, 1], "k": [1, 2, 3, 4, 5]})
        config = {
            "order_by": [{"column": "k", "descending": True}],
            "operations": [calc("rank", "r", method="ordinal")],
        }
        assert await column(tool, lf, config) == [5, 2, 4, 3, 1]

    async def test_descending_ranks_largest_first(self, tool: WindowTool):
        lf = pl.LazyFrame({"v": [3, 1, 3, 2, 1]})
        config = {"operations": [calc("rank", "r", descending=True)]}
        assert await column(tool, lf, config) == [1, 4, 1, 3, 4]

    async def test_ranks_per_group(self, tool: WindowTool):
        lf = pl.LazyFrame({"g": ["a", "b", "a", "b"], "v": [5, 5, 1, 9]})
        config = {"group_by": ["g"], "operations": [calc("rank", "r")]}
        assert await column(tool, lf, config) == [2, 1, 1, 2]

    async def test_ranks_text(self, tool: WindowTool):
        lf = pl.LazyFrame({"v": ["pear", "apple", "fig"]})
        assert await column(tool, lf, {"operations": [calc("rank", "r")]}) == [3, 1, 2]


class TestMovingWindow:
    async def test_default_min_periods_is_the_window_size(self, tool: WindowTool):
        lf = pl.LazyFrame({"v": [1, 2, 3, 4]})
        config = {"operations": [calc("moving_average", "m", window_size=3)]}
        assert await column(tool, lf, config) == [None, None, 2.0, 3.0]

    async def test_min_periods_fills_the_start(self, tool: WindowTool):
        lf = pl.LazyFrame({"v": [1, 2, 3, 4]})
        config = {"operations": [calc("moving_sum", "m", window_size=3, min_periods=1)]}
        assert await column(tool, lf, config) == [1, 3, 6, 9]

    async def test_window_of_one_is_the_value(self, tool: WindowTool):
        lf = pl.LazyFrame({"v": [1.5, None, 3.0]})
        config = {"operations": [calc("moving_average", "m", window_size=1)]}
        assert await column(tool, lf, config) == [1.5, None, 3.0]

    async def test_restarts_per_group(self, tool: WindowTool):
        lf = pl.LazyFrame({"g": ["a", "a", "b", "b"], "v": [1, 2, 10, 20]})
        config = {
            "group_by": ["g"],
            "operations": [calc("moving_sum", "m", window_size=2, min_periods=1)],
        }
        assert await column(tool, lf, config) == [1, 3, 10, 30]


class TestRowOrderAndTypes:
    async def test_input_rows_and_columns_are_unchanged(
        self, tool: WindowTool, data: pl.LazyFrame
    ):
        config = grouped(calc("running_sum", "rsum"), calc("rank", "rk"), descending=True)
        out = await run(tool, data, config)
        assert out.columns == ["id", "g", "t", "v", "rsum", "rk"]
        assert_frame_equal(out.select("id", "g", "t", "v"), data.collect())

    async def test_input_column_with_the_row_index_name_is_kept(self, tool: WindowTool):
        lf = pl.LazyFrame({"__window_row": ["x", "y", "z"], "t": [3, 1, 2]})
        config = {"order_by": [{"column": "t"}], "operations": [calc("row_number", "n")]}
        out = await run(tool, lf, config)
        assert out.columns == ["__window_row", "t", "n"]
        assert out["__window_row"].to_list() == ["x", "y", "z"]
        assert out["n"].to_list() == [3, 1, 2]

    async def test_new_column_with_the_row_index_name_is_kept(self, tool: WindowTool):
        lf = pl.LazyFrame({"g": ["x", "y", "z"], "t": [3, 1, 2]})
        config = {
            "order_by": [{"column": "t"}],
            "operations": [calc("row_number", "__window_row")],
        }
        out = await run(tool, lf, config)
        assert out.columns == ["g", "t", "__window_row"]
        assert out["g"].to_list() == ["x", "y", "z"]
        assert out["__window_row"].to_list() == [3, 1, 2]

    async def test_narrow_integer_totals_do_not_wrap(self, tool: WindowTool):
        lf = pl.LazyFrame({"v": pl.Series([2**31 - 1, 1], dtype=pl.Int32)})
        config = {
            "operations": [
                calc("running_sum", "s"),
                calc("moving_sum", "m", window_size=2, min_periods=1),
            ]
        }
        out = await run(tool, lf, config)
        assert out.schema["s"] == pl.Int64
        assert out["s"].to_list() == [2**31 - 1, 2**31]
        assert out["m"].to_list() == [2**31 - 1, 2**31]

    async def test_column_names_resolve_case_insensitively(
        self, tool: WindowTool, data: pl.LazyFrame
    ):
        config = {
            "group_by": ["G"],
            "order_by": [{"column": "T"}],
            "operations": [calc("running_sum", "rsum", column="V")],
        }
        out = await run(tool, data, config)
        assert out["rsum"].to_list() == [11, 7, 1, 14, 1, 9, 15, 2]


class TestOutputSchema:
    async def test_schema_matches_execution(self, tool: WindowTool):
        lf = pl.LazyFrame(
            {
                "g": ["a", "a"],
                "i32": pl.Series([1, 2], dtype=pl.Int32),
                "f32": pl.Series([1.0, 2.0], dtype=pl.Float32),
                "u64": pl.Series([1, 2], dtype=pl.UInt64),
                "s": ["x", "y"],
                "d": [dt.date(2024, 1, 1), dt.date(2024, 1, 2)],
            }
        )
        config = {
            "group_by": ["g"],
            "order_by": [{"column": "d"}],
            "operations": [
                calc("running_sum", "a", column="i32"),
                calc("running_mean", "b", column="i32"),
                calc("running_sum", "c", column="f32"),
                calc("moving_sum", "e", column="u64", window_size=2),
                calc("moving_average", "f", column="f32", window_size=2),
                calc("running_count", "h", column="s"),
                calc("row_number", "k"),
                calc("lag", "m", column="d"),
                calc("lead", "o", column="s"),
                calc("rank", "p", column="s", method="dense"),
            ],
        }
        input_schema = schema_from_polars(lf)
        input_schema.row_count = 2
        result = await tool.get_output_schema(config, {CommonSockets.INPUT: input_schema})
        schema = result[CommonSockets.OUTPUT]
        executed = schema_from_polars((await tool.execute(config, {CommonSockets.INPUT: lf}))[
            CommonSockets.OUTPUT
        ])
        assert [(c.name, c.dtype) for c in schema.columns] == [
            (c.name, c.dtype) for c in executed.columns
        ]
        assert schema.row_count == 2
        dtypes = {c.name: c.dtype for c in schema.columns}
        assert dtypes["a"] == PolarsDataType.INT64  # Int32 widened
        assert dtypes["e"] == PolarsDataType.UINT64

    async def test_lag_of_a_list_keeps_its_type(self, tool: WindowTool):
        schema = DataSchema(
            columns=[ColumnSchema(name="l", dtype=PolarsDataType.LIST, nullable=True)]
        )
        config = {"operations": [calc("lag", "p", column="l")]}
        result = await tool.get_output_schema(config, {CommonSockets.INPUT: schema})
        assert result[CommonSockets.OUTPUT].columns[-1].dtype == PolarsDataType.LIST


class TestValidation:
    async def errors(self, tool: WindowTool, **config: Any) -> list[str]:
        return await tool.validate_config({"operations": [calc("lag", "p")], **config})

    async def test_valid_config_passes(self, tool: WindowTool):
        assert await tool.validate_config(grouped(calc("lag", "p"))) == []

    async def test_needs_a_calculation(self, tool: WindowTool):
        assert await tool.validate_config({}) == ["Add at least one calculation"]

    async def test_unknown_function(self, tool: WindowTool):
        errors = await tool.validate_config({"operations": [calc("median", "m")]})
        assert errors and "unknown function 'median'" in errors[0]

    async def test_drifted_key_is_rejected(self, tool: WindowTool):
        op = calc("moving_sum", "m")
        op["window"] = 3
        errors = await tool.validate_config({"operations": [op]})
        assert errors == ["Calculation 1 has unknown key: 'window'"]

    async def test_missing_column_and_name(self, tool: WindowTool):
        errors = await tool.validate_config(
            {"operations": [{"function": "running_sum", "column": "", "output_name": " "}]}
        )
        assert errors == [
            "Calculation 1: choose the column for Running total",
            "Calculation 1: enter a name for the new column",
        ]

    async def test_row_number_needs_no_column(self, tool: WindowTool):
        assert await tool.validate_config({"operations": [calc("row_number", "n")]}) == []

    async def test_duplicate_output_names(self, tool: WindowTool):
        errors = await tool.validate_config(
            {"operations": [calc("lag", "x"), calc("lead", "x")]}
        )
        assert errors == ["New column name 'x' is used more than once"]

    @pytest.mark.parametrize("offset", [0, -1, 1.5, True, "2"])
    async def test_offset_must_be_one_or_more(self, tool: WindowTool, offset: Any):
        errors = await tool.validate_config({"operations": [calc("lead", "n", offset=offset)]})
        assert errors == ["Calculation 1: offset must be a whole number of 1 or more"]

    @pytest.mark.parametrize("size", [0, -2, 2.0, False])
    async def test_window_size_must_be_one_or_more(self, tool: WindowTool, size: Any):
        errors = await tool.validate_config(
            {"operations": [calc("moving_average", "m", window_size=size)]}
        )
        assert errors == ["Calculation 1: window size must be a whole number of 1 or more"]

    async def test_min_periods_range(self, tool: WindowTool):
        too_many = await tool.validate_config(
            {"operations": [calc("moving_sum", "m", window_size=2, min_periods=3)]}
        )
        assert too_many == [
            "Calculation 1: minimum values (3) cannot be more than the window size (2)"
        ]
        zero = await tool.validate_config(
            {"operations": [calc("moving_sum", "m", window_size=2, min_periods=0)]}
        )
        assert zero == ["Calculation 1: minimum values must be a whole number of 1 or more"]

    async def test_rank_method(self, tool: WindowTool):
        errors = await tool.validate_config({"operations": [calc("rank", "r", method="average")]})
        assert errors and "unknown rank method 'average'" in errors[0]

    async def test_group_and_order_shapes(self, tool: WindowTool):
        assert await self.errors(tool, group_by="g") == [
            "'group_by' must be a list of column names"
        ]
        assert await self.errors(tool, group_by=["g", "g"]) == [
            "Group by column 'g' is listed more than once"
        ]
        assert await self.errors(tool, order_by=[{"column": "t"}, {"column": "t"}]) == [
            "Order by column 't' is listed more than once"
        ]
        assert await self.errors(tool, order_by=[{"column": "t", "direction": "desc"}]) == [
            "Order by entry 1 has unknown key: 'direction'"
        ]
        assert await self.errors(tool, order_by=[{"column": "t", "descending": "yes"}]) == [
            "Order by entry 1: 'descending' must be true or false"
        ]
        assert await self.errors(tool, order_by=["t"]) == ["Order by entry 1 must be an object"]

    async def test_execute_raises_on_invalid_config(self, tool: WindowTool, data: pl.LazyFrame):
        with pytest.raises(ToolError, match="Add at least one calculation"):
            await run(tool, data, {})


class TestColumnChecks:
    """Checks that need the input schema, in execute and get_output_schema alike."""

    async def check_both(self, tool: WindowTool, lf: pl.LazyFrame, config: dict, match: str):
        with pytest.raises(ToolError, match=match):
            await run(tool, lf, config)
        with pytest.raises(ToolError, match=match):
            await tool.get_output_schema(config, {CommonSockets.INPUT: schema_from_polars(lf)})

    @pytest.mark.parametrize(
        ("config", "match"),
        [
            ({"group_by": ["nope"], "operations": [calc("lag", "p")]}, "group by column 'nope'"),
            (
                {"order_by": [{"column": "nope"}], "operations": [calc("lag", "p")]},
                "order by column 'nope'",
            ),
            ({"operations": [calc("lag", "p", column="nope")]}, "column 'nope' is not in"),
        ],
    )
    async def test_unknown_columns(
        self, tool: WindowTool, data: pl.LazyFrame, config: dict, match: str
    ):
        await self.check_both(tool, data, config, match)

    async def test_new_name_clashes_with_input(self, tool: WindowTool, data: pl.LazyFrame):
        config = {"operations": [calc("lag", "t"), calc("lead", "v")]}
        await self.check_both(tool, data, config, "would create 't', 'v'")

    async def test_numeric_function_on_text(self, tool: WindowTool, data: pl.LazyFrame):
        config = {"operations": [calc("moving_average", "m", column="g")]}
        await self.check_both(tool, data, config, "needs a number column, but 'g' holds String")

    async def test_boolean_is_not_numeric(self, tool: WindowTool):
        lf = pl.LazyFrame({"b": [True, False]})
        config = {"operations": [calc("running_sum", "s", column="b")]}
        await self.check_both(tool, lf, config, "needs a number column")

    async def test_rank_and_order_refuse_lists(self, tool: WindowTool):
        lf = pl.LazyFrame({"l": [[1], [2]], "v": [1, 2]})
        await self.check_both(
            tool, lf, {"operations": [calc("rank", "r", column="l")]}, "cannot rank 'l'"
        )
        await self.check_both(
            tool,
            lf,
            {"order_by": [{"column": "l"}], "operations": [calc("lag", "p")]},
            "cannot order by 'l'",
        )


class TestCodeExport:
    """The exported lines produce the same frame as execute()."""

    @pytest.mark.parametrize(
        "config",
        [
            grouped(
                calc("running_sum", "rsum"),
                calc("running_mean", "rmean"),
                calc("running_count", "rcount"),
                calc("row_number", "n"),
                calc("lag", "prev"),
                calc("lead", "next2", offset=2),
                calc("rank", "rk", method="ordinal", descending=True),
                calc("moving_sum", "msum", window_size=2, min_periods=1),
                calc("moving_average", "mavg", window_size=3),
            ),
            grouped(calc("running_mean", "m"), descending=True),
            {"operations": [calc("running_sum", "s"), calc("row_number", "n")]},
            {"order_by": [{"column": "t"}], "operations": [calc("lag", "p", column="g")]},
            {"order_by": [{"column": "t"}], "operations": [calc("row_number", "__window_row")]},
        ],
    )
    async def test_exported_code_matches_engine(
        self, tool: WindowTool, data: pl.LazyFrame, config: dict[str, Any]
    ):
        lf = data.with_columns(pl.col("v").cast(pl.Int32))
        lines, outputs = tool.to_python_code("w1", config, {CommonSockets.INPUT: "df_in"})
        namespace: dict[str, Any] = {"pl": pl, "df_in": lf}
        exec("\n".join(lines), namespace)
        exported = namespace[outputs[CommonSockets.OUTPUT]].collect()
        assert_frame_equal(exported, await run(tool, lf, config))

    def test_invalid_config_raises(self, tool: WindowTool):
        with pytest.raises(ToolError, match="Add at least one calculation"):
            tool.to_python_code("w1", {}, {CommonSockets.INPUT: "df_in"})
