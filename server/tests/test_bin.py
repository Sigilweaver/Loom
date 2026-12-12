"""Tests for the Bin tool."""

import warnings
from decimal import Decimal
from typing import Any

import polars as pl
import pytest
from polars.testing import assert_frame_equal

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.expr_builder import bin_break_labels
from app.domain.tools.implementations.bin import BinTool
from app.domain.tools.sockets import CommonSockets
from app.utils.errors import ToolError
from app.utils.type_mapping import schema_from_polars

NAN = float("nan")
INF = float("inf")

STUDIO_DEFAULT: dict[str, Any] = {
    "column": "",
    "method": "equalWidth",
    "count": 4,
    "breaks": [],
    "groupBy": [],
    "output": "number",
    "outputColumn": "Bin",
    "leftClosed": False,
}


@pytest.fixture
def tool() -> BinTool:
    return BinTool()


def cfg(column: str = "x", **config: Any) -> dict[str, Any]:
    return {"column": column, **config}


async def run(tool: BinTool, lf: pl.LazyFrame, config: dict[str, Any]) -> pl.DataFrame:
    result = await tool.execute(config, {CommonSockets.INPUT: lf})
    return result[CommonSockets.OUTPUT].collect()


async def bins(tool: BinTool, values: list[Any], config: dict[str, Any], **schema: Any) -> list:
    """The new column for a frame with one column x of ``values``."""
    lf = pl.LazyFrame({"x": values}, schema=schema or None)
    name = config.get("outputColumn", "Bin")
    return (await run(tool, lf, config))[name].to_list()


class TestRegistration:
    def test_registered(self):
        from app.domain.tools.registry import ToolRegistry

        assert isinstance(ToolRegistry.get("Bin"), BinTool)

    def test_blocking_unless_breaks(self, tool: BinTool):
        assert tool.is_blocking(None) is True
        assert tool.is_blocking({}) is True
        assert tool.is_blocking({"method": "quantile"}) is True
        assert tool.is_blocking({"method": "breaks"}) is False
        assert tool.should_cache({"method": "breaks"}) is False

    def test_cache_keys_fill_defaults_and_ignore_editor_state(self, tool: BinTool):
        config = {"column": "x", "_emit": {"column": True}}
        assert tool.cache_keys(config) == {**STUDIO_DEFAULT, "column": "x"}
        assert tool.cache_keys(config) == tool.cache_keys({**STUDIO_DEFAULT, "column": "x"})

    def test_studio_default_reports_no_unknown_keys(self, tool: BinTool):
        assert tool.unknown_config_keys(STUDIO_DEFAULT) == []


class TestEqualWidth:
    async def test_four_bins_from_min_to_max(self, tool: BinTool):
        values = [0.0, 2.0, 2.5, 3.0, 5.0, 7.5, 9.9, 10.0]
        # Edges 2.5, 5 and 7.5, right-closed: an edge value is in the lower bin.
        assert await bins(tool, values, cfg()) == [1, 1, 1, 2, 2, 3, 4, 4]

    async def test_left_closed_puts_edge_values_in_the_upper_bin(self, tool: BinTool):
        values = [0.0, 2.0, 2.5, 3.0, 5.0, 7.5, 9.9, 10.0]
        assert await bins(tool, values, cfg(leftClosed=True)) == [1, 1, 2, 2, 3, 4, 4, 4]

    @pytest.mark.parametrize("left_closed", [False, True])
    @pytest.mark.parametrize("count", [1, 2, 3, 7, 1000])
    async def test_min_is_bin_one_and_max_is_the_last_bin(
        self, tool: BinTool, count: int, left_closed: bool
    ):
        out = await bins(tool, [3, -4, 17, 9, 0], cfg(count=count, leftClosed=left_closed))
        assert out[1] == 1
        assert out[2] == count
        assert all(1 <= b <= count for b in out)

    @pytest.mark.parametrize("left_closed", [False, True])
    async def test_all_values_equal_is_bin_one(self, tool: BinTool, left_closed: bool):
        config = cfg(count=5, leftClosed=left_closed)
        assert await bins(tool, [4.0, 4.0, None, 4.0], config) == [1, 1, None, 1]
        assert await bins(tool, [7], config) == [1]

    async def test_whole_number_column(self, tool: BinTool):
        # 0..10 in three bins: edges 3.33 and 6.67, so 3 | 4..6 | 7..10.
        assert await bins(tool, list(range(11)), cfg(count=3)) == [1] * 4 + [2] * 3 + [3] * 4
        assert await bins(tool, list(range(11)), cfg(count=3, leftClosed=True)) == (
            [1] * 4 + [2] * 3 + [3] * 4
        )

    async def test_negative_and_narrow_types(self, tool: BinTool):
        out = await bins(tool, [-128, 0, 127], cfg(count=3), x=pl.Int8)
        assert out == [1, 2, 3]
        out = await bins(tool, [0, 200, 255], cfg(count=2), x=pl.UInt8)
        assert out == [1, 2, 2]

    async def test_decimal_column(self, tool: BinTool):
        values = [Decimal("1.50"), Decimal("2.50"), Decimal("9.00")]
        assert await bins(tool, values, cfg(count=2)) == [1, 1, 2]

    async def test_nulls_stay_null(self, tool: BinTool):
        assert await bins(tool, [None, 1.0, None, 3.0], cfg(count=2)) == [None, 1, None, 2]

    async def test_all_null(self, tool: BinTool):
        assert await bins(tool, [None, None], cfg(), x=pl.Float64) == [None, None]

    async def test_nan_and_infinity_get_no_bin_and_do_not_stretch_the_range(self, tool: BinTool):
        values = [0.0, NAN, 10.0, INF, -INF, 6.0]
        assert await bins(tool, values, cfg(count=2)) == [1, None, 2, None, None, 2]

    async def test_float32(self, tool: BinTool):
        assert await bins(tool, [0.1, 0.2, 0.3], cfg(count=2), x=pl.Float32) == [1, 1, 2]


class TestQuantile:
    async def test_quartiles(self, tool: BinTool):
        out = await bins(tool, list(range(1, 11)), cfg(method="quantile"))
        assert out == [1, 1, 1, 2, 2, 3, 3, 4, 4, 4]

    async def test_tiles_have_about_equal_counts(self, tool: BinTool):
        values = [v * 7 % 100 for v in range(100)]  # 0..99 shuffled
        out = await bins(tool, values, cfg(method="quantile", count=5))
        counts = pl.Series(out).value_counts(sort=True)["count"].to_list()
        assert sorted(counts) == [20, 20, 20, 20, 20]

    async def test_left_closed(self, tool: BinTool):
        out = await bins(tool, list(range(1, 11)), cfg(method="quantile", leftClosed=True))
        assert out == [1, 1, 2, 2, 3, 3, 4, 4, 4, 4]

    async def test_ties_share_a_tile_and_do_not_error(self, tool: BinTool):
        # Every quartile break is 1, so tiles 2 and 3 are empty: numbers skip.
        values = [1, 1, 1, 1, 2]
        assert await bins(tool, values, cfg(method="quantile")) == [1, 1, 1, 1, 4]

    async def test_many_ties_label_order_matches_number_order(self, tool: BinTool):
        # Every quartile break is 1, so the numbers in use are 1 and 4, and the
        # labels follow the same order.
        values = [2, 1, 1, 1, 3, 1, 1, 1]
        numbers = await bins(tool, values, cfg(method="quantile"))
        labels = await bins(tool, values, cfg(method="quantile", output="label"))
        assert numbers == [4, 1, 1, 1, 4, 1, 1, 1]
        assert labels == ["(1, inf]", *["(-inf, 1]"] * 3, "(1, inf]", *["(-inf, 1]"] * 3]

    async def test_all_values_equal(self, tool: BinTool):
        assert await bins(tool, [5, 5, 5], cfg(method="quantile")) == [1, 1, 1]

    async def test_count_larger_than_the_rows(self, tool: BinTool):
        out = await bins(tool, [3, 1, 2], cfg(method="quantile", count=1000))
        assert out == [1000, 1, 500]

    async def test_one_tile(self, tool: BinTool):
        assert await bins(tool, [3, 1, 2], cfg(method="quantile", count=1)) == [1, 1, 1]

    async def test_nulls_and_nan(self, tool: BinTool):
        values = [None, 1.0, NAN, 2.0, 3.0, 4.0]
        assert await bins(tool, values, cfg(method="quantile", count=2)) == [
            None,
            1,
            None,
            1,
            2,
            2,
        ]

    async def test_infinity_is_the_largest_value(self, tool: BinTool):
        values = [1.0, INF, 2.0, -INF]
        assert await bins(tool, values, cfg(method="quantile", count=2)) == [1, 2, 2, 1]


class TestBreaks:
    async def test_n_breaks_make_n_plus_one_bins(self, tool: BinTool):
        config = cfg(method="breaks", breaks=[0, 10])
        values = [-5, 0, 1, 10, 11, 1000]
        assert await bins(tool, values, config) == [1, 1, 2, 2, 3, 3]

    async def test_left_closed(self, tool: BinTool):
        config = cfg(method="breaks", breaks=[0, 10], leftClosed=True)
        assert await bins(tool, [-5, 0, 1, 10, 11], config) == [1, 2, 2, 3, 3]

    async def test_one_break(self, tool: BinTool):
        config = cfg(method="breaks", breaks=[2.5])
        assert await bins(tool, [1, 2, 3], config) == [1, 1, 2]

    async def test_float_breaks_on_a_whole_number_column(self, tool: BinTool):
        config = cfg(method="breaks", breaks=[0.5, 1, 2.5])
        assert await bins(tool, [0, 1, 2, 3], config) == [1, 2, 3, 4]

    async def test_breaks_outside_the_type_range(self, tool: BinTool):
        config = cfg(method="breaks", breaks=[-1, 100, 300])
        assert await bins(tool, [0, 5, 200], config, x=pl.UInt8) == [2, 2, 3]

    async def test_nulls_nan_and_infinity(self, tool: BinTool):
        config = cfg(method="breaks", breaks=[0])
        values = [None, NAN, INF, -INF, 1.0]
        assert await bins(tool, values, config) == [None, None, 2, 1, 2]

    async def test_decimal_column(self, tool: BinTool):
        config = cfg(method="breaks", breaks=[2])
        assert await bins(tool, [Decimal("1.5"), Decimal("2.0"), Decimal("2.5")], config) == [
            1,
            1,
            2,
        ]

    async def test_group_by_is_not_used(self, tool: BinTool):
        lf = pl.LazyFrame({"g": ["a", "b"], "x": [1, 5]})
        config = cfg(method="breaks", breaks=[3], groupBy=["g", "not_a_column"])
        assert (await run(tool, lf, config))["Bin"].to_list() == [1, 2]

    async def test_count_is_not_used(self, tool: BinTool):
        config = cfg(method="breaks", breaks=[3], count=0)
        assert await bins(tool, [1, 5], config) == [1, 2]


class TestLabels:
    async def test_breaks_labels(self, tool: BinTool):
        config = cfg(method="breaks", breaks=[0, 10], output="label")
        assert await bins(tool, [-1, 5, 10, 11, None], config) == [
            "(-inf, 0]",
            "(0, 10]",
            "(0, 10]",
            "(10, inf]",
            None,
        ]

    async def test_breaks_labels_left_closed_keep_each_break_as_written(self, tool: BinTool):
        config = cfg(method="breaks", breaks=[0, 2.5, 10], output="label", leftClosed=True)
        assert await bins(tool, [-1.0, 2.5, 10.0], config) == [
            "[-inf, 0)",
            "[2.5, 10)",
            "[10, inf)",
        ]

    def test_break_labels_helper(self):
        assert bin_break_labels([1], left_closed=False) == ["(-inf, 1]", "(1, inf]"]
        assert bin_break_labels([1, 2.5], left_closed=True) == [
            "[-inf, 1)",
            "[1, 2.5)",
            "[2.5, inf)",
        ]

    async def test_equal_width_labels(self, tool: BinTool):
        config = cfg(count=2, output="label")
        assert await bins(tool, [0.0, 5.0, 10.0, None, NAN], config) == [
            "(-inf, 5.0]",
            "(-inf, 5.0]",
            "(5.0, inf]",
            None,
            None,
        ]
        config = cfg(count=2, output="label", leftClosed=True)
        assert await bins(tool, [0.0, 5.0, 10.0], config) == [
            "[-inf, 5.0)",
            "[5.0, inf)",
            "[5.0, inf)",
        ]

    async def test_equal_width_labels_of_whole_numbers(self, tool: BinTool):
        config = cfg(count=3, output="label")
        assert await bins(tool, [0, 3, 4, 10], config) == [
            "(-inf, 3]",
            "(-inf, 3]",
            "(3, 6]",
            "(6, inf]",
        ]

    async def test_one_bin_label(self, tool: BinTool):
        assert await bins(tool, [1, 2], cfg(count=1, output="label")) == ["(-inf, inf]"] * 2

    async def test_quantile_labels(self, tool: BinTool):
        config = cfg(method="quantile", count=2, output="label")
        assert await bins(tool, [1, 2, 3, 4], config) == [
            "(-inf, 2]",
            "(-inf, 2]",
            "(2, inf]",
            "(2, inf]",
        ]

    @pytest.mark.parametrize("method", ["equalWidth", "quantile"])
    @pytest.mark.parametrize("left_closed", [False, True])
    async def test_labels_sort_like_numbers(self, tool: BinTool, method: str, left_closed: bool):
        values = [9.0, 1.0, 5.5, 3.0, 7.0, 2.0, 8.0, 4.0]
        base = cfg(method=method, count=4, leftClosed=left_closed)
        numbers = await bins(tool, values, base)
        labels = await bins(tool, values, {**base, "output": "label"})
        # One label per number, and the same number always has the same label.
        assert len(set(zip(numbers, labels, strict=True))) == len(set(numbers))

    async def test_label_column_type_is_text(self, tool: BinTool):
        lf = pl.LazyFrame({"x": [1, 2]})
        for method in ("equalWidth", "quantile"):
            out = await run(tool, lf, cfg(method=method, output="label"))
            assert out.schema["Bin"] == pl.String
        out = await run(tool, lf, cfg(method="breaks", breaks=[1], output="label"))
        assert out.schema["Bin"] == pl.String


class TestGroupBy:
    @pytest.fixture
    def data(self) -> pl.LazyFrame:
        return pl.LazyFrame(
            {
                "g": ["a", "b", "a", "b", "a", None, "b", "c", "c"],
                "x": [0.0, 100.0, 10.0, 200.0, 5.0, 1.0, None, 7.0, 7.0],
            }
        )

    async def test_equal_width_uses_each_groups_own_range(self, tool: BinTool, data: pl.LazyFrame):
        out = await run(tool, data, cfg(count=2, groupBy=["g"]))
        # a: 0..10, b: 100..200, null group: one value, c: all equal.
        assert out["Bin"].to_list() == [1, 1, 2, 2, 1, 1, None, 1, 1]

    async def test_equal_width_labels_per_group(self, tool: BinTool, data: pl.LazyFrame):
        out = await run(tool, data, cfg(count=2, groupBy=["g"], output="label"))
        assert out["Bin"].to_list()[:4] == [
            "(-inf, 5.0]",
            "(-inf, 150.0]",
            "(5.0, inf]",
            "(150.0, inf]",
        ]

    async def test_quantile_per_group(self, tool: BinTool):
        lf = pl.LazyFrame({"g": ["a"] * 4 + ["b"] * 4, "x": [1, 2, 3, 4, 100, 200, 300, 400]})
        out = await run(tool, lf, cfg(method="quantile", count=2, groupBy=["g"]))
        assert out["Bin"].to_list() == [1, 1, 2, 2, 1, 1, 2, 2]
        whole = await run(tool, lf, cfg(method="quantile", count=2))
        assert whole["Bin"].to_list() == [1, 1, 1, 1, 2, 2, 2, 2]

    async def test_two_group_columns(self, tool: BinTool):
        lf = pl.LazyFrame({"g": ["a", "a", "a", "a"], "h": [1, 1, 2, 2], "x": [0, 10, 0, 1000]})
        out = await run(tool, lf, cfg(count=2, groupBy=["g", "h"]))
        assert out["Bin"].to_list() == [1, 2, 1, 2]

    async def test_group_names_resolve_case_insensitively(self, tool: BinTool, data: pl.LazyFrame):
        out = await run(tool, data, cfg(column="X", count=2, groupBy=["G"]))
        assert out["Bin"].to_list() == [1, 1, 2, 2, 1, 1, None, 1, 1]


class TestRowsAndColumns:
    async def test_rows_order_and_columns_are_kept(self, tool: BinTool):
        lf = pl.LazyFrame({"id": [3, 1, 2, 0], "g": ["b", "a", "b", "a"], "x": [9, 1, 5, 3]})
        for config in (
            cfg(count=3, groupBy=["g"]),
            cfg(method="quantile", count=2, groupBy=["g"], output="label"),
            cfg(method="breaks", breaks=[4]),
        ):
            out = await run(tool, lf, config)
            assert_frame_equal(out.drop("Bin"), lf.collect())
            assert out.columns == ["id", "g", "x", "Bin"]

    async def test_number_is_uint32(self, tool: BinTool):
        lf = pl.LazyFrame({"x": [1, 2]})
        for config in (cfg(), cfg(method="quantile"), cfg(method="breaks", breaks=[1])):
            assert (await run(tool, lf, config)).schema["Bin"] == pl.UInt32

    async def test_output_column_name(self, tool: BinTool):
        out = await run(tool, pl.LazyFrame({"x": [1, 2]}), cfg(outputColumn="Age band"))
        assert out.columns == ["x", "Age band"]

    async def test_empty_input(self, tool: BinTool):
        lf = pl.LazyFrame({"x": []}, schema={"x": pl.Float64})
        for config in (
            cfg(),
            cfg(method="quantile", output="label"),
            cfg(method="breaks", breaks=[1]),
        ):
            out = await run(tool, lf, config)
            assert out.height == 0
            assert out.columns == ["x", "Bin"]

    async def test_stays_lazy(self, tool: BinTool):
        result = await tool.execute(cfg(), {CommonSockets.INPUT: pl.LazyFrame({"x": [1, 2]})})
        assert isinstance(result[CommonSockets.OUTPUT], pl.LazyFrame)

    async def test_no_deprecation_warnings(self, tool: BinTool):
        lf = pl.LazyFrame({"x": [1.0, 2.0, 3.0]})
        with warnings.catch_warnings():
            warnings.simplefilter("error")
            for method in ("equalWidth", "quantile", "breaks"):
                for output in ("number", "label"):
                    await run(tool, lf, cfg(method=method, breaks=[2], output=output))

    @pytest.mark.parametrize(
        "config",
        [
            cfg(count=3, groupBy=["g"]),
            cfg(count=3, groupBy=["g"], output="label", leftClosed=True),
            cfg(method="quantile", count=2, groupBy=["g"]),
            cfg(method="quantile", count=3, output="label"),
            cfg(method="breaks", breaks=[2, 6], output="label"),
        ],
    )
    async def test_streaming_engine_gives_the_same_result(
        self, tool: BinTool, config: dict[str, Any]
    ):
        lf = pl.LazyFrame({"g": ["a", "b", "a", "b", "a"], "x": [1.0, 9.0, None, 4.0, 7.0]})
        result = (await tool.execute(config, {CommonSockets.INPUT: lf}))[CommonSockets.OUTPUT]
        assert_frame_equal(result.collect(engine="streaming"), result.collect())


class TestOutputSchema:
    async def schema(self, tool: BinTool, config: dict[str, Any]) -> DataSchema:
        input_schema = DataSchema(
            columns=[
                ColumnSchema(name="g", dtype=PolarsDataType.STRING, nullable=True),
                ColumnSchema(name="x", dtype=PolarsDataType.FLOAT64, nullable=True),
            ],
            row_count=7,
        )
        result = await tool.get_output_schema(config, {CommonSockets.INPUT: input_schema})
        return result[CommonSockets.OUTPUT]

    @pytest.mark.parametrize(
        "config",
        [
            cfg(groupBy=["g"]),
            cfg(output="label"),
            cfg(method="quantile", output="label"),
            cfg(method="breaks", breaks=[1], output="label", outputColumn="band"),
            cfg(method="breaks", breaks=[1]),
        ],
    )
    async def test_columns_match_execution(self, tool: BinTool, config: dict[str, Any]):
        lf = pl.LazyFrame({"g": ["a", "b"], "x": [1.0, 2.0]})
        schema = await self.schema(tool, config)
        executed = schema_from_polars(
            (await tool.execute(config, {CommonSockets.INPUT: lf}))[CommonSockets.OUTPUT]
        )
        assert [(c.name, c.dtype) for c in schema.columns] == [
            (c.name, c.dtype) for c in executed.columns
        ]

    async def test_row_count_is_unchanged(self, tool: BinTool):
        assert (await self.schema(tool, cfg())).row_count == 7


class TestValidation:
    async def errors(self, tool: BinTool, **config: Any) -> list[str]:
        return await tool.validate_config({"column": "x", **config})

    async def test_valid_configs_pass(self, tool: BinTool):
        assert await self.errors(tool) == []
        assert await self.errors(tool, method="quantile", count=1000, output="label") == []
        assert await self.errors(tool, method="breaks", breaks=[-1, 0, 2.5, 10**6]) == []

    async def test_studio_default_asks_for_a_column(self, tool: BinTool):
        assert await tool.validate_config(STUDIO_DEFAULT) == ["Choose the number column to bin"]
        assert await tool.validate_config({}) == ["Choose the number column to bin"]

    async def test_method(self, tool: BinTool):
        assert await self.errors(tool, method="width") == [
            "Unknown method 'width'. Must be one of: equalWidth, quantile, breaks"
        ]

    @pytest.mark.parametrize("count", [0, -1, 1001, 2.5, True, "4", None])
    async def test_count(self, tool: BinTool, count: Any):
        expected = ["The number of bins must be a whole number from 1 to 1000"]
        assert await self.errors(tool, count=count) == expected
        assert await self.errors(tool, method="quantile", count=count) == expected

    @pytest.mark.parametrize(
        ("breaks", "message"),
        [
            ([], "Enter at least one break point"),
            ("1,2", "'breaks' must be a list of numbers"),
            ([1, "2"], "Break point '2' is not a number. Enter numbers only"),
            ([1, True], "Break point True is not a number. Enter numbers only"),
            ([NAN], "Break point nan is not a number. Enter numbers only"),
            ([1, INF], "Break point inf is not a number. Enter numbers only"),
            ([10**400], "is not a number"),
            (
                [1, 3, 2],
                "Break points must go up from left to right with no repeats, but 3 is "
                "followed by 2",
            ),
            ([1, 1], "but 1 is followed by 1"),
            (list(range(1000)), "Enter at most 999 break points"),
        ],
    )
    async def test_breaks(self, tool: BinTool, breaks: Any, message: str):
        errors = await self.errors(tool, method="breaks", breaks=breaks)
        assert len(errors) == 1
        assert message in errors[0]

    async def test_most_breaks_allowed(self, tool: BinTool):
        assert await self.errors(tool, method="breaks", breaks=list(range(999))) == []

    async def test_breaks_are_not_checked_for_other_methods(self, tool: BinTool):
        assert await self.errors(tool, breaks=[3, 1]) == []

    async def test_group_by_shapes(self, tool: BinTool):
        assert await self.errors(tool, groupBy="g") == ["'groupBy' must be a list of column names"]
        assert await self.errors(tool, groupBy=["g", ""]) == [
            "'groupBy' must be a list of column names"
        ]
        assert await self.errors(tool, groupBy=["g", "g"]) == [
            "Group by column 'g' is listed more than once"
        ]

    async def test_binned_column_in_group_by(self, tool: BinTool):
        assert await self.errors(tool, groupBy=["x"]) == [
            "'x' is both the column to bin and a group by column. Each group would hold one "
            "value, so remove it from the group by list"
        ]
        assert await self.errors(tool, method="breaks", breaks=[1], groupBy=["x"]) == []

    async def test_output(self, tool: BinTool):
        assert await self.errors(tool, output="text") == [
            "Unknown output 'text'. Must be one of: number, label"
        ]

    @pytest.mark.parametrize("name", ["", "  ", None, 3])
    async def test_output_column_name(self, tool: BinTool, name: Any):
        assert await self.errors(tool, outputColumn=name) == ["Enter a name for the new column"]

    async def test_left_closed(self, tool: BinTool):
        assert await self.errors(tool, leftClosed="yes") == ["'leftClosed' must be true or false"]

    async def test_execute_raises_on_invalid_config(self, tool: BinTool):
        lf = pl.LazyFrame({"x": [1]})
        with pytest.raises(ToolError, match="Bin: Choose the number column to bin"):
            await run(tool, lf, {})
        with pytest.raises(ToolError, match="Bin: The number of bins must be"):
            await run(tool, lf, cfg(count=0))
        with pytest.raises(ToolError, match="Bin: Break points must go up"):
            await run(tool, lf, cfg(method="breaks", breaks=[2, 1]))


class TestColumnChecks:
    """Checks that need the input schema, in execute and get_output_schema alike."""

    @pytest.fixture
    def data(self) -> pl.LazyFrame:
        return pl.LazyFrame({"g": ["a"], "x": [1.0], "s": ["t"], "d": [None]}).with_columns(
            pl.col("d").cast(pl.Date)
        )

    async def check_both(self, tool: BinTool, lf: pl.LazyFrame, config: dict, match: str):
        with pytest.raises(ToolError, match=match):
            await run(tool, lf, config)
        with pytest.raises(ToolError, match=match):
            await tool.get_output_schema(config, {CommonSockets.INPUT: schema_from_polars(lf)})

    async def test_missing_column(self, tool: BinTool, data: pl.LazyFrame):
        await self.check_both(
            tool,
            data,
            cfg(column="age"),
            r"Bin: the column 'age' is not in the input. Available columns: g, x, s, d",
        )

    async def test_missing_group_column(self, tool: BinTool, data: pl.LazyFrame):
        await self.check_both(
            tool, data, cfg(groupBy=["nope"]), "Bin: group by column 'nope' is not in the input"
        )

    @pytest.mark.parametrize(("column", "dtype"), [("s", "String"), ("d", "Date")])
    async def test_column_must_hold_numbers(
        self, tool: BinTool, data: pl.LazyFrame, column: str, dtype: str
    ):
        await self.check_both(
            tool,
            data,
            cfg(column=column),
            f"Bin: '{column}' holds {dtype}, not numbers, so it cannot be binned. Choose a "
            "number column",
        )

    async def test_boolean_is_not_a_number(self, tool: BinTool):
        lf = pl.LazyFrame({"x": [True, False]})
        await self.check_both(tool, lf, cfg(), "'x' holds Boolean, not numbers")

    async def test_new_column_clashes_with_an_input_column(self, tool: BinTool, data: pl.LazyFrame):
        await self.check_both(
            tool,
            data,
            cfg(outputColumn="g"),
            "Bin would create 'g', but the input already has a column with that name. Choose "
            "another name for the new column.",
        )

    async def test_default_name_clash(self, tool: BinTool):
        lf = pl.LazyFrame({"x": [1], "Bin": [2]})
        await self.check_both(tool, lf, cfg(), "Bin would create 'Bin'")

    async def test_binned_column_in_group_by_in_another_case(
        self, tool: BinTool, data: pl.LazyFrame
    ):
        await self.check_both(
            tool, data, cfg(groupBy=["X"]), "'x' is both the column to bin and a group by"
        )


class TestCodeExport:
    """The exported lines produce the same frame as execute()."""

    @pytest.fixture
    def data(self) -> pl.LazyFrame:
        return pl.LazyFrame(
            {
                "g": ["a", "b", "a", "b", "a", None, "b", "a", "c"],
                "x": [0.0, 100.0, 10.0, NAN, 5.0, 1.0, None, INF, 3.0],
                "i": [1, 1, 1, 2, 5, 9, 9, 9, 9],
                "d": [Decimal(v) for v in ["1.5", "2", "3", "4", "5", "6", "7", "8", "9"]],
            }
        )

    @pytest.mark.parametrize(
        "config",
        [
            cfg(),
            cfg(count=3, groupBy=["g"]),
            cfg(count=3, groupBy=["g"], output="label", leftClosed=True),
            cfg(column="i", count=1000, output="label"),
            cfg(column="i", count=2, groupBy=["g"]),
            cfg(column="d", count=3),
            cfg(column="d", count=3, output="label"),
            cfg(method="quantile"),
            cfg(column="i", method="quantile", count=4, output="label", leftClosed=True),
            cfg(column="i", method="quantile", count=2, groupBy=["g"]),
            cfg(method="breaks", breaks=[1, 5.5, 50]),
            cfg(column="i", method="breaks", breaks=[0, 2, 9], output="label"),
            cfg(column="d", method="breaks", breaks=[2.5], output="label", leftClosed=True),
            cfg(outputColumn='Odd "name"\n'),
        ],
    )
    async def test_exported_code_matches_engine(
        self, tool: BinTool, data: pl.LazyFrame, config: dict[str, Any]
    ):
        lines, outputs = tool.to_python_code("t1", config, {CommonSockets.INPUT: "df_in"})
        assert outputs == {CommonSockets.OUTPUT: "df_t1"}
        namespace: dict[str, Any] = {"pl": pl, "df_in": data}
        exec("\n".join(lines), namespace)
        exported = namespace["df_t1"].collect()
        assert_frame_equal(exported, await run(tool, data, config))

    def test_breaks_export(self, tool: BinTool):
        config = cfg(method="breaks", breaks=[0, 10], output="label")
        lines, _ = tool.to_python_code("t1", config, {CommonSockets.INPUT: "df_in"})
        assert lines == [
            '_bin_src = pl.col("x")',
            'if df_in.collect_schema()["x"].is_float():',
            "    _bin_src = _bin_src.fill_nan(None)",
            "df_t1 = df_in.with_columns(_bin_src.bin_intervals([0, 10], "
            "labels=['(-inf, 0]', '(0, 10]', '(10, inf]'], right_closed=True)"
            '.cast(pl.String).alias("Bin"))',
        ]

    def test_invalid_config_raises(self, tool: BinTool):
        with pytest.raises(ToolError, match="Bin: Choose the number column to bin"):
            tool.to_python_code("t1", {}, {CommonSockets.INPUT: "df_in"})
        with pytest.raises(ToolError, match="Bin: Enter at least one break point"):
            tool.to_python_code("t1", cfg(method="breaks"), {CommonSockets.INPUT: "df_in"})
