"""Tests for the Top N tool."""

import datetime as dt
from typing import Any

import polars as pl
import pytest
from polars.testing import assert_frame_equal

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.implementations.top_n import TopNTool
from app.domain.tools.sockets import CommonSockets
from app.utils.errors import ToolError
from app.utils.type_mapping import schema_from_polars

# Groups, with v descending (nulls last):
#   A: rows 0 (10), 4 (10), 2 (7), 8 (2), 6 (null)
#   B: rows 1 (5), 7 (5), 3 (null)
#   null group: row 5 (3)
G = ["A", "B", "A", "B", "A", None, "A", "B", "A"]
V = [10, 5, 7, None, 10, 3, None, 5, 2]


@pytest.fixture
def tool() -> TopNTool:
    return TopNTool()


@pytest.fixture
def data() -> pl.LazyFrame:
    return pl.LazyFrame({"id": list(range(9)), "g": G, "v": V})


def top(
    n: int = 1,
    *,
    descending: bool = True,
    group_by: list[str] | None = None,
    ties: str | None = None,
    column: str = "v",
) -> dict[str, Any]:
    config: dict[str, Any] = {
        "n": n,
        "order_by": [{"column": column, "descending": descending}],
        "group_by": ["g"] if group_by is None else group_by,
    }
    if ties is not None:
        config["ties"] = ties
    return config


async def run(tool: TopNTool, lf: pl.LazyFrame, config: dict[str, Any]) -> pl.DataFrame:
    result = await tool.execute(config, {CommonSockets.INPUT: lf})
    return result[CommonSockets.OUTPUT].collect()


async def ids(tool: TopNTool, lf: pl.LazyFrame, config: dict[str, Any]) -> list[int]:
    """The ids of the rows kept, in output order."""
    return (await run(tool, lf, config))["id"].to_list()


class TestRegistration:
    def test_registered_and_blocking(self, tool: TopNTool):
        from app.domain.tools.registry import ToolRegistry

        assert isinstance(ToolRegistry.get("TopN"), TopNTool)
        assert tool.is_blocking({}) is True
        assert tool.should_cache({}) is True

    def test_cache_keys_ignore_editor_state_and_fill_defaults(self, tool: TopNTool):
        config = {"order_by": [{"column": "v"}], "_emit": {"order_by": True}}
        assert tool.cache_keys(config) == {
            "n": 5,
            "order_by": [{"column": "v"}],
            "group_by": [],
            "ties": "exact",
        }
        assert tool.cache_keys(config) == tool.cache_keys({**config, "n": 5, "ties": "exact"})

    def test_studio_default_reports_no_unknown_keys(self, tool: TopNTool):
        default = {"n": 5, "order_by": [], "group_by": [], "ties": "exact"}
        assert tool.unknown_config_keys(default) == []


class TestExactTies:
    async def test_top_two_per_group(self, tool: TopNTool, data: pl.LazyFrame):
        out = await run(tool, data, top(2))
        expected = pl.DataFrame({"id": [0, 4, 1, 7, 5], "g": ["A", "A", "B", "B", None]})
        expected = expected.with_columns(v=pl.Series([10, 10, 5, 5, 3]))
        assert_frame_equal(out, expected)

    async def test_ties_are_broken_by_input_order(self, tool: TopNTool, data: pl.LazyFrame):
        # Rows 0 and 4 tie in A, rows 1 and 7 tie in B: the earlier row wins.
        assert await ids(tool, data, top(1)) == [0, 1, 5]

    async def test_lowest_values(self, tool: TopNTool, data: pl.LazyFrame):
        assert await ids(tool, data, top(1, descending=False)) == [8, 1, 5]

    async def test_whole_table(self, tool: TopNTool, data: pl.LazyFrame):
        assert await ids(tool, data, top(3, group_by=[])) == [0, 4, 2]
        assert await ids(tool, data, top(3, group_by=[], descending=False)) == [8, 5, 1]

    async def test_n_larger_than_the_group_keeps_the_group(
        self, tool: TopNTool, data: pl.LazyFrame
    ):
        assert await ids(tool, data, top(10)) == [0, 4, 2, 8, 6, 1, 7, 3, 5]
        assert await ids(tool, data, top(100, group_by=[])) == [0, 4, 2, 1, 7, 5, 8, 3, 6]

    async def test_huge_n_keeps_every_row(self, tool: TopNTool, data: pl.LazyFrame):
        assert len(await ids(tool, data, top(10**20, group_by=[]))) == 9
        assert len(await ids(tool, data, top(10**20))) == 9

    async def test_default_n_is_five(self, tool: TopNTool):
        lf = pl.LazyFrame({"id": list(range(8)), "v": list(range(8))})
        config = {"order_by": [{"column": "v", "descending": True}]}
        assert await ids(tool, lf, config) == [7, 6, 5, 4, 3]


class TestIncludeTies:
    async def test_keeps_rows_tied_with_the_last_one(self, tool: TopNTool, data: pl.LazyFrame):
        assert await ids(tool, data, top(1, ties="include")) == [0, 4, 1, 7, 5]

    async def test_lowest_values(self, tool: TopNTool, data: pl.LazyFrame):
        # A: 2 then 7. B: 5 and 5 tie at the cut; the null is never tied in.
        assert await ids(tool, data, top(2, descending=False, ties="include")) == [8, 2, 1, 7, 5]

    async def test_whole_table(self, tool: TopNTool, data: pl.LazyFrame):
        assert await ids(tool, data, top(1, group_by=[], ties="include")) == [0, 4]
        assert await ids(tool, data, top(2, group_by=[], ties="include")) == [0, 4]
        assert await ids(tool, data, top(3, group_by=[], ties="include")) == [0, 4, 2]

    async def test_no_tie_at_the_cut_is_exactly_n(self, tool: TopNTool, data: pl.LazyFrame):
        assert await ids(tool, data, top(3, ties="include")) == await ids(tool, data, top(3))

    async def test_a_tie_needs_every_order_column_equal(self, tool: TopNTool):
        lf = pl.LazyFrame({"id": [0, 1, 2, 3], "a": [1, 1, 1, 0], "b": [5, 4, 5, 9]})
        config = {
            "n": 1,
            "order_by": [{"column": "a", "descending": True}, {"column": "b", "descending": True}],
            "ties": "include",
        }
        assert await ids(tool, lf, config) == [0, 2]

    async def test_ties_do_not_cross_groups(self, tool: TopNTool):
        # The last row of group A ties with the first row of group B on v.
        lf = pl.LazyFrame({"id": [0, 1, 2, 3], "g": ["A", "A", "B", "B"], "v": [9, 5, 5, 1]})
        assert await ids(tool, lf, top(1, ties="include")) == [0, 2]

    async def test_nulls_tie_with_nulls(self, tool: TopNTool):
        lf = pl.LazyFrame({"id": [0, 1, 2], "v": [None, 1, None]})
        assert await ids(tool, lf, top(2, group_by=[], ties="include")) == [1, 0, 2]
        assert await ids(tool, lf, top(2, group_by=[])) == [1, 0]

    async def test_huge_n(self, tool: TopNTool, data: pl.LazyFrame):
        assert len(await ids(tool, data, top(10**20, ties="include"))) == 9


class TestNulls:
    async def test_null_is_never_top(self, tool: TopNTool):
        lf = pl.LazyFrame({"id": [0, 1, 2], "v": [None, 1, 2]})
        assert await ids(tool, lf, top(1, group_by=[])) == [2]
        assert await ids(tool, lf, top(1, group_by=[], descending=False)) == [1]

    async def test_nulls_last_in_both_directions(self, tool: TopNTool, data: pl.LazyFrame):
        # A has five rows, one of them null: the null is the fifth either way.
        out = await ids(tool, data, top(5, descending=False))
        assert out[:5] == [8, 2, 0, 4, 6]

    async def test_null_group_is_its_own_group_and_comes_last(
        self, tool: TopNTool, data: pl.LazyFrame
    ):
        out = await run(tool, data, top(1))
        assert out["g"].to_list() == ["A", "B", None]

    async def test_not_a_number_counts_as_the_largest_value(self, tool: TopNTool):
        lf = pl.LazyFrame({"id": [0, 1, 2], "v": [1.0, float("nan"), None]})
        assert await ids(tool, lf, top(1, group_by=[])) == [1]
        assert await ids(tool, lf, top(2, group_by=[], descending=False)) == [0, 1]


class TestOrderAndGroups:
    async def test_mixed_directions_on_two_keys(self, tool: TopNTool):
        lf = pl.LazyFrame({"id": [0, 1, 2, 3], "a": [1, 2, 2, 1], "b": [1, 2, 1, 2]})
        config = {
            "n": 3,
            "order_by": [{"column": "a", "descending": True}, {"column": "b"}],
        }
        assert await ids(tool, lf, config) == [2, 1, 0]

    async def test_two_group_columns(self, tool: TopNTool):
        lf = pl.LazyFrame(
            {
                "id": [0, 1, 2, 3, 4],
                "g": ["x", "x", "x", "y", "x"],
                "h": [2, 1, 2, 1, 1],
                "v": [1, 2, 3, 4, 5],
            }
        )
        config = {"n": 1, "order_by": [{"column": "v", "descending": True}], "group_by": ["g", "h"]}
        # Groups in order (x, 1), (x, 2), (y, 1).
        assert await ids(tool, lf, config) == [4, 2, 3]

    async def test_orders_text_and_dates(self, tool: TopNTool):
        lf = pl.LazyFrame(
            {
                "id": [0, 1, 2],
                "s": ["b", "c", "a"],
                "d": [dt.date(2024, 1, 2), dt.date(2024, 1, 1), dt.date(2024, 1, 3)],
            }
        )
        assert await ids(tool, lf, top(1, group_by=[], column="s")) == [1]
        assert await ids(tool, lf, top(1, group_by=[], column="d")) == [2]

    async def test_columns_and_types_are_unchanged(self, tool: TopNTool, data: pl.LazyFrame):
        lf = data.with_columns(pl.col("v").cast(pl.Int16))
        for ties in ("exact", "include"):
            out = await run(tool, lf, top(2, ties=ties))
            assert out.schema == lf.collect_schema()

    async def test_input_columns_with_the_helper_names_are_kept(self, tool: TopNTool):
        lf = pl.LazyFrame(
            {"__top_n_pos": [7, 8, 9], "__top_n_block": ["a", "b", "c"], "v": [1, 2, 2]}
        )
        out = await run(tool, lf, top(1, group_by=[], ties="include"))
        assert out.columns == ["__top_n_pos", "__top_n_block", "v"]
        assert out["__top_n_pos"].to_list() == [8, 9]

    async def test_column_names_resolve_case_insensitively(
        self, tool: TopNTool, data: pl.LazyFrame
    ):
        assert await ids(tool, data, top(1, group_by=["G"], column="V")) == [0, 1, 5]

    async def test_empty_input(self, tool: TopNTool, data: pl.LazyFrame):
        empty = data.head(0)
        for config in (top(2), top(2, ties="include"), top(2, group_by=[])):
            out = await run(tool, empty, config)
            assert out.height == 0
            assert out.schema == data.collect_schema()

    @pytest.mark.parametrize(
        "config",
        [
            top(2),
            top(1, ties="include"),
            top(3, group_by=[]),
            top(1, group_by=[], ties="include", descending=False),
        ],
    )
    async def test_streaming_engine_gives_the_same_rows(
        self, tool: TopNTool, data: pl.LazyFrame, config: dict[str, Any]
    ):
        result = (await tool.execute(config, {CommonSockets.INPUT: data}))[CommonSockets.OUTPUT]
        assert_frame_equal(result.collect(engine="streaming"), result.collect())


class TestOutputSchema:
    async def schema(
        self, tool: TopNTool, config: dict[str, Any], row_count: int | None = 9
    ) -> DataSchema:
        input_schema = DataSchema(
            columns=[
                ColumnSchema(name="id", dtype=PolarsDataType.INT64, nullable=True),
                ColumnSchema(name="g", dtype=PolarsDataType.STRING, nullable=True),
                ColumnSchema(name="v", dtype=PolarsDataType.INT64, nullable=True),
            ],
            row_count=row_count,
        )
        result = await tool.get_output_schema(config, {CommonSockets.INPUT: input_schema})
        return result[CommonSockets.OUTPUT]

    async def test_columns_match_execution(self, tool: TopNTool, data: pl.LazyFrame):
        config = top(2, ties="include")
        schema = await self.schema(tool, config)
        executed = schema_from_polars(
            (await tool.execute(config, {CommonSockets.INPUT: data}))[CommonSockets.OUTPUT]
        )
        assert [(c.name, c.dtype) for c in schema.columns] == [
            (c.name, c.dtype) for c in executed.columns
        ]

    async def test_row_count(self, tool: TopNTool):
        assert (await self.schema(tool, top(3, group_by=[]))).row_count == 3
        assert (await self.schema(tool, top(30, group_by=[]))).row_count == 9
        assert (await self.schema(tool, top(3, group_by=[]), row_count=None)).row_count is None
        # Unknown before a run: groups, or ties that can add rows.
        assert (await self.schema(tool, top(3))).row_count is None
        assert (await self.schema(tool, top(3, group_by=[], ties="include"))).row_count is None


class TestValidation:
    async def errors(self, tool: TopNTool, **config: Any) -> list[str]:
        return await tool.validate_config({"order_by": [{"column": "v"}], **config})

    async def test_valid_config_passes(self, tool: TopNTool):
        assert await tool.validate_config(top(3, ties="include")) == []
        assert await self.errors(tool) == []

    async def test_studio_default_asks_for_an_order_column(self, tool: TopNTool):
        default = {"n": 5, "order_by": [], "group_by": [], "ties": "exact"}
        assert await tool.validate_config(default) == ["Choose at least one column to order by"]
        assert await tool.validate_config({}) == ["Choose at least one column to order by"]

    @pytest.mark.parametrize("n", [0, -1, 1.5, True, "2", None])
    async def test_n_must_be_one_or_more(self, tool: TopNTool, n: Any):
        assert await self.errors(tool, n=n) == ["N must be a whole number of 1 or more"]

    async def test_ties_option(self, tool: TopNTool):
        assert await self.errors(tool, ties="all") == [
            "Unknown ties option 'all'. Must be one of: exact, include"
        ]

    async def test_order_shapes(self, tool: TopNTool):
        assert await tool.validate_config({"order_by": "v"}) == ["'order_by' must be a list"]
        assert await self.errors(tool, order_by=[{"column": "v"}, {"column": "v"}]) == [
            "Order by column 'v' is listed more than once"
        ]
        assert await self.errors(tool, order_by=[{"column": "v", "direction": "desc"}]) == [
            "Order by entry 1 has unknown key: 'direction'"
        ]
        assert await self.errors(tool, order_by=[{"column": "v", "descending": "yes"}]) == [
            "Order by entry 1: 'descending' must be true or false"
        ]
        assert await self.errors(tool, order_by=[{"column": " "}]) == [
            "Order by entry 1: choose a column"
        ]
        assert await self.errors(tool, order_by=["v"]) == ["Order by entry 1 must be an object"]

    async def test_group_shapes(self, tool: TopNTool):
        assert await self.errors(tool, group_by="g") == [
            "'group_by' must be a list of column names"
        ]
        assert await self.errors(tool, group_by=["g", ""]) == [
            "'group_by' must be a list of column names"
        ]
        assert await self.errors(tool, group_by=["g", "g"]) == [
            "Group by column 'g' is listed more than once"
        ]

    async def test_column_in_both_lists(self, tool: TopNTool):
        assert await self.errors(tool, group_by=["v"]) == [
            "'v' is both a group by and an order by column. Each group has one value of it, "
            "so remove it from one of the lists"
        ]

    async def test_execute_raises_on_invalid_config(self, tool: TopNTool, data: pl.LazyFrame):
        with pytest.raises(ToolError, match="Top N: Choose at least one column to order by"):
            await run(tool, data, {})
        with pytest.raises(ToolError, match="N must be a whole number"):
            await run(tool, data, top(0))


class TestColumnChecks:
    """Checks that need the input schema, in execute and get_output_schema alike."""

    async def check_both(self, tool: TopNTool, lf: pl.LazyFrame, config: dict, match: str):
        with pytest.raises(ToolError, match=match):
            await run(tool, lf, config)
        with pytest.raises(ToolError, match=match):
            await tool.get_output_schema(config, {CommonSockets.INPUT: schema_from_polars(lf)})

    @pytest.mark.parametrize(
        ("config", "match"),
        [
            (top(group_by=["nope"]), "Top N: group by column 'nope' is not in the input"),
            (top(column="nope"), "Top N: order by column 'nope' is not in the input"),
        ],
    )
    async def test_unknown_columns(
        self, tool: TopNTool, data: pl.LazyFrame, config: dict, match: str
    ):
        await self.check_both(tool, data, config, match)

    async def test_missing_column_names_the_available_ones(
        self, tool: TopNTool, data: pl.LazyFrame
    ):
        await self.check_both(tool, data, top(column="nope"), "Available columns: id, g, v")

    async def test_refuses_to_order_by_a_list(self, tool: TopNTool):
        lf = pl.LazyFrame({"l": [[1], [2]], "v": [1, 2]})
        await self.check_both(tool, lf, top(group_by=[], column="l"), "cannot order by 'l'")

    async def test_column_in_both_lists_in_another_case(
        self, tool: TopNTool, data: pl.LazyFrame
    ):
        await self.check_both(
            tool, data, top(group_by=["V"]), "'v' is both a group by and an order by column"
        )


class TestCodeExport:
    """The exported lines produce the same frame as execute()."""

    @pytest.mark.parametrize(
        "config",
        [
            top(2),
            top(1, ties="include"),
            top(2, descending=False, ties="include"),
            top(3, group_by=[]),
            top(1, group_by=[], ties="include"),
            top(10**20, group_by=[]),
            {
                "n": 2,
                "order_by": [{"column": "g"}, {"column": "v", "descending": True}],
                "ties": "include",
            },
            {"order_by": [{"column": "__top_n_pos", "descending": True}], "ties": "include"},
        ],
    )
    async def test_exported_code_matches_engine(
        self, tool: TopNTool, data: pl.LazyFrame, config: dict[str, Any]
    ):
        lf = data.with_columns(pl.col("v").alias("__top_n_pos"))
        lines, outputs = tool.to_python_code("t1", config, {CommonSockets.INPUT: "df_in"})
        namespace: dict[str, Any] = {"pl": pl, "df_in": lf}
        exec("\n".join(lines), namespace)
        exported = namespace[outputs[CommonSockets.OUTPUT]].collect()
        assert_frame_equal(exported, await run(tool, lf, config))

    def test_whole_table_exact_is_a_sort_and_head(self, tool: TopNTool):
        lines, outputs = tool.to_python_code("t1", top(3, group_by=[]), {"input": "df_in"})
        assert outputs == {CommonSockets.OUTPUT: "df_t1"}
        assert lines == [
            'df_t1 = df_in.sort(["v"], descending=[True], nulls_last=True, '
            "maintain_order=True).head(3)"
        ]

    def test_invalid_config_raises(self, tool: TopNTool):
        with pytest.raises(ToolError, match="Choose at least one column to order by"):
            tool.to_python_code("t1", {}, {CommonSockets.INPUT: "df_in"})
