"""Tests for the Nearest Join tool."""

import datetime as dt
from typing import Any

import polars as pl
import pytest
from polars.testing import assert_frame_equal

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.expr_builder import nearest_duration_microseconds, nearest_key_type
from app.domain.tools.implementations.nearest_join import NearestJoinTool
from app.domain.tools.sockets import CommonSockets, JoinSockets
from app.utils.errors import ToolError
from app.utils.type_mapping import schema_from_polars

LEFT = JoinSockets.INPUT_LEFT
RIGHT = JoinSockets.INPUT_RIGHT
OUT = CommonSockets.OUTPUT


@pytest.fixture
def tool() -> NearestJoinTool:
    return NearestJoinTool()


# Left keys out of order; right keys out of order, with 4 twice (rows "b" and
# "c": "b" comes first in the right input).
@pytest.fixture
def left() -> pl.LazyFrame:
    return pl.LazyFrame({"id": [0, 1, 2, 3, 4, 5], "t": [5, 1, 4, 9, 0, 3]})


@pytest.fixture
def right() -> pl.LazyFrame:
    return pl.LazyFrame({"t": [4, 2, 8, 4], "v": ["b", "a", "d", "c"]})


def cfg(**kwargs: Any) -> dict[str, Any]:
    config: dict[str, Any] = {"leftOn": "t", "rightOn": "t"}
    config.update(kwargs)
    return config


async def run(
    tool: NearestJoinTool, left: pl.LazyFrame, right: pl.LazyFrame, config: dict[str, Any]
) -> pl.DataFrame:
    result = await tool.execute(config, {LEFT: left, RIGHT: right})
    return result[OUT].collect()


async def matched(
    tool: NearestJoinTool, left: pl.LazyFrame, right: pl.LazyFrame, config: dict[str, Any]
) -> list[Any]:
    """The matched right value ``v`` for each left row, in output order."""
    out = await run(tool, left, right, config)
    assert out["id"].to_list() == left.collect()["id"].to_list()
    return out["v"].to_list()


class TestRegistration:
    def test_registered_and_blocking(self, tool: NearestJoinTool):
        from app.domain.tools.registry import ToolRegistry

        assert isinstance(ToolRegistry.get("NearestJoin"), NearestJoinTool)
        assert tool.is_blocking({}) is True
        assert tool.should_cache({}) is True

    def test_cache_keys_ignore_editor_state_and_fill_defaults(self, tool: NearestJoinTool):
        config = {"leftOn": "t", "rightOn": "t", "_emit": {"leftOn": True}}
        assert tool.cache_keys(config) == {
            "leftOn": "t",
            "rightOn": "t",
            "byLeft": [],
            "byRight": [],
            "direction": "backward",
            "tolerance": None,
            "allowExactMatches": True,
            "rightSuffix": "_right",
        }

    def test_studio_default_reports_no_unknown_keys(self, tool: NearestJoinTool):
        default = {
            "leftOn": "",
            "rightOn": "",
            "byLeft": [],
            "byRight": [],
            "direction": "backward",
            "tolerance": None,
            "allowExactMatches": True,
            "rightSuffix": "_right",
        }
        assert tool.unknown_config_keys(default) == []


class TestDirections:
    async def test_backward(self, tool, left, right):
        # 5 -> 4 (b), 1 -> none, 4 -> 4 (b), 9 -> 8, 0 -> none, 3 -> 2.
        assert await matched(tool, left, right, cfg()) == ["b", None, "b", "d", None, "a"]

    async def test_forward(self, tool, left, right):
        # 5 -> 8, 1 -> 2, 4 -> 4 (b), 9 -> none, 0 -> 2, 3 -> 4 (b).
        assert await matched(tool, left, right, cfg(direction="forward")) == [
            "d",
            "a",
            "b",
            None,
            "a",
            "b",
        ]

    async def test_nearest(self, tool, left, right):
        # 5 -> 4, 1 -> 2, 4 -> 4, 9 -> 8, 0 -> 2, 3 -> 2 and 4 are as near: 4.
        assert await matched(tool, left, right, cfg(direction="nearest")) == [
            "b",
            "a",
            "b",
            "d",
            "a",
            "b",
        ]

    async def test_default_direction_is_backward(self, tool, left, right):
        assert await matched(tool, left, right, cfg()) == await matched(
            tool, left, right, cfg(direction="backward")
        )


class TestExactMatches:
    @pytest.mark.parametrize(
        ("direction", "expected"),
        [
            # Left 4 skips the right 4s; the others are unchanged.
            ("backward", ["b", None, "a", "d", None, "a"]),
            ("forward", ["d", "a", "d", None, "a", "b"]),
            # 4 -> 2 or 8 are not as near as 4; without 4: 2 is nearer.
            ("nearest", ["b", "a", "a", "d", "a", "b"]),
        ],
    )
    async def test_exact_matches_off(self, tool, left, right, direction, expected):
        config = cfg(direction=direction, allowExactMatches=False)
        assert await matched(tool, left, right, config) == expected

    async def test_exact_match_on_is_at_or_before(self, tool):
        lf = pl.LazyFrame({"id": [0], "t": [2]})
        rf = pl.LazyFrame({"t": [1, 2], "v": ["before", "same"]})
        assert await matched(tool, lf, rf, cfg()) == ["same"]
        assert await matched(tool, lf, rf, cfg(allowExactMatches=False)) == ["before"]


class TestTiesInTheRightKey:
    """Right rows "b" and "c" both have key 4: the first in the right input wins."""

    @pytest.mark.parametrize("direction", ["backward", "forward", "nearest"])
    async def test_first_right_row_wins(self, tool, direction):
        lf = pl.LazyFrame({"id": [0, 1, 2], "t": [4, 5, 3]})
        rf = pl.LazyFrame({"t": [4, 9, 4, 4, 1], "v": ["first", "x", "second", "third", "y"]})
        out = await matched(tool, lf, rf, cfg(direction=direction))
        expected = {
            "backward": ["first", "first", "y"],
            "forward": ["first", "x", "first"],
            "nearest": ["first", "first", "first"],
        }[direction]
        assert out == expected

    async def test_first_right_row_wins_within_groups(self, tool):
        lf = pl.LazyFrame({"id": [0, 1], "g": ["a", "b"], "t": [5, 5]})
        rf = pl.LazyFrame(
            {"g": ["b", "a", "b", "a"], "t": [4, 4, 4, 4], "v": ["b1", "a1", "b2", "a2"]}
        )
        config = cfg(byLeft=["g"], byRight=["g"])
        assert await matched(tool, lf, rf, config) == ["a1", "b1"]


class TestTolerance:
    async def test_number_tolerance(self, tool, left, right):
        # Only matches at most 1 apart: 5 -> 4, 4 -> 4, 9 -> 8, 3 -> 2.
        assert await matched(tool, left, right, cfg(tolerance=1)) == [
            "b",
            None,
            "b",
            "d",
            None,
            "a",
        ]
        # 0 keeps only the exact match.
        assert await matched(tool, left, right, cfg(tolerance=0)) == [
            None,
            None,
            "b",
            None,
            None,
            None,
        ]

    async def test_fractional_tolerance_on_whole_numbers(self, tool):
        lf = pl.LazyFrame({"id": [0, 1], "t": [3, 4]})
        rf = pl.LazyFrame({"t": [2], "v": ["x"]})
        assert await matched(tool, lf, rf, cfg(tolerance=1.5)) == ["x", None]

    async def test_tolerance_with_forward_and_nearest(self, tool, left, right):
        assert await matched(tool, left, right, cfg(direction="forward", tolerance=1)) == [
            None,
            "a",
            "b",
            None,
            None,
            "b",
        ]
        assert await matched(tool, left, right, cfg(direction="nearest", tolerance=1)) == [
            "b",
            "a",
            "b",
            "d",
            None,
            "b",
        ]

    async def test_duration_tolerance_on_datetimes(self, tool):
        base = dt.datetime(2024, 3, 1, 12, 0)
        lf = pl.LazyFrame(
            {
                "id": [0, 1, 2],
                "t": [base, base + dt.timedelta(hours=2), base + dt.timedelta(days=3)],
            }
        )
        rf = pl.LazyFrame({"t": [base - dt.timedelta(minutes=30)], "v": ["x"]})
        assert await matched(tool, lf, rf, cfg(tolerance="1h")) == ["x", None, None]
        assert await matched(tool, lf, rf, cfg(tolerance="2h30m")) == ["x", "x", None]
        assert await matched(tool, lf, rf, cfg(tolerance="1w")) == ["x", "x", "x"]
        assert await matched(tool, lf, rf, cfg(tolerance="29m59s")) == [None, None, None]
        assert await matched(tool, lf, rf, cfg(tolerance="1800000ms")) == ["x", None, None]

    async def test_duration_tolerance_on_dates(self, tool):
        lf = pl.LazyFrame({"id": [0, 1], "t": [dt.date(2024, 1, 2), dt.date(2024, 1, 5)]})
        rf = pl.LazyFrame({"t": [dt.date(2024, 1, 1)], "v": ["x"]})
        assert await matched(tool, lf, rf, cfg(tolerance="1d")) == ["x", None]
        assert await matched(tool, lf, rf, cfg(tolerance="23h")) == [None, None]
        assert await matched(tool, lf, rf, cfg(tolerance="4d")) == ["x", "x"]

    async def test_duration_tolerance_on_durations(self, tool):
        lf = pl.LazyFrame({"id": [0, 1], "t": [dt.timedelta(hours=1), dt.timedelta(hours=5)]})
        rf = pl.LazyFrame({"t": [dt.timedelta(minutes=30)], "v": ["x"]})
        assert await matched(tool, lf, rf, cfg(tolerance="30m")) == ["x", None]

    @pytest.mark.parametrize(
        "text",
        [
            "1 h",
            " 1h",
            "1h ",
            "1h\n",
            "1H",
            "1.5h",
            "-1h",
            "1mo",
            "1y",
            "1q",
            "1ns",
            "h",
            "1",
            "",
            "1h;drop",
            "pl.col('x')",
            "1d1",
            "٣d",
            "1234567890s",
        ],
    )
    async def test_bad_duration_text_is_refused(self, tool, text):
        assert nearest_duration_microseconds(text) is None
        errors = await tool.validate_config(cfg(tolerance=text))
        assert errors == [
            f"Tolerance '{text}' is not a duration. Write a whole number and a unit, such as "
            "30m, 2h, 1d or 1h30m (units: w, d, h, m, s, ms, us)"
        ]

    @pytest.mark.parametrize(
        ("text", "microseconds"),
        [
            ("1us", 1),
            ("2ms", 2_000),
            ("3s", 3_000_000),
            ("1m", 60_000_000),
            ("1h30m", 5_400_000_000),
            ("2d", 172_800_000_000),
            ("1w", 604_800_000_000),
            ("0s", 0),
            ("1h1h", 7_200_000_000),
        ],
    )
    def test_duration_lengths(self, text, microseconds):
        assert nearest_duration_microseconds(text) == microseconds

    async def test_too_long_duration_is_refused(self, tool):
        assert await tool.validate_config(cfg(tolerance="100000d")) == []
        assert await tool.validate_config(cfg(tolerance="100000d1us")) == [
            "Tolerance '100000d1us' is too long. It can be at most 100000 days"
        ]
        assert await tool.validate_config(cfg(tolerance="999999999w")) == [
            "Tolerance '999999999w' is too long. It can be at most 100000 days"
        ]

    @pytest.mark.parametrize("value", [-1, -0.5, float("nan"), float("inf")])
    async def test_bad_number_is_refused(self, tool, value):
        assert await tool.validate_config(cfg(tolerance=value)) == [
            "Tolerance must be a number of 0 or more"
        ]

    @pytest.mark.parametrize("value", [True, [1], {"h": 1}])
    async def test_other_values_are_refused(self, tool, value):
        errors = await tool.validate_config(cfg(tolerance=value))
        assert len(errors) == 1
        assert errors[0].startswith("Tolerance must be empty, a number")

    async def test_duration_for_number_keys_is_refused(self, tool, left, right):
        with pytest.raises(ToolError, match="the keys are numbers, so the tolerance must be a"):
            await run(tool, left, right, cfg(tolerance="1h"))

    async def test_number_for_date_keys_is_refused(self, tool):
        lf = pl.LazyFrame({"id": [0], "t": [dt.date(2024, 1, 2)]})
        rf = pl.LazyFrame({"t": [dt.date(2024, 1, 1)], "v": ["x"]})
        with pytest.raises(ToolError, match="the keys are dates, so the tolerance must be a dur"):
            await run(tool, lf, rf, cfg(tolerance=1))


class TestMatchColumns:
    async def test_matches_within_groups(self, tool):
        lf = pl.LazyFrame({"id": [0, 1, 2, 3], "g": ["a", "b", "a", "c"], "t": [5, 5, 1, 5]})
        rf = pl.LazyFrame({"g": ["b", "a", "a"], "t": [4, 2, 3], "v": ["b4", "a2", "a3"]})
        config = cfg(byLeft=["g"], byRight=["g"])
        assert await matched(tool, lf, rf, config) == ["a3", "b4", None, None]

    async def test_two_match_columns_with_other_names(self, tool):
        lf = pl.LazyFrame({"id": [0, 1, 2], "g": ["a", "a", "b"], "h": [1, 2, 1], "t": [5, 5, 5]})
        rf = pl.LazyFrame(
            {"G": ["a", "a", "b"], "H": [2, 1, 1], "t": [1, 2, 3], "v": ["a2", "a1", "b1"]}
        )
        config = cfg(byLeft=["g", "h"], byRight=["G", "H"])
        out = await run(tool, lf, rf, config)
        assert out["v"].to_list() == ["a1", "a2", "b1"]
        # The right match columns are not in the output.
        assert out.columns == ["id", "g", "h", "t", "t_right", "v"]

    async def test_null_match_values_never_match(self, tool):
        lf = pl.LazyFrame({"id": [0, 1], "g": [None, "a"], "t": [5, 5]})
        rf = pl.LazyFrame({"g": [None, "a"], "t": [4, 1], "v": ["null", "a"]})
        config = cfg(byLeft=["g"], byRight=["g"])
        assert await matched(tool, lf, rf, config) == [None, "a"]

    async def test_whole_number_types_of_different_sizes(self, tool):
        lf = pl.LazyFrame({"id": [0, 1], "g": pl.Series([1, 2], dtype=pl.Int8), "t": [5, 5]})
        rf = pl.LazyFrame({"g": [1, 300, 2], "t": [1, 2, 3], "v": ["one", "big", "two"]})
        config = cfg(byLeft=["g"], byRight=["g"])
        out = await run(tool, lf, rf, config)
        assert out["v"].to_list() == ["one", "two"]
        assert out.schema["g"] == pl.Int8

    async def test_a_right_value_the_left_type_cannot_hold_matches_nothing(self, tool):
        lf = pl.LazyFrame({"id": [0], "g": pl.Series([44], dtype=pl.Int8), "t": [5]})
        # 300 is 44 in the lowest eight bits: it must not match 44.
        rf = pl.LazyFrame({"g": [300], "t": [1], "v": ["wrapped"]})
        assert await matched(tool, lf, rf, cfg(byLeft=["g"], byRight=["g"])) == [None]

    async def test_different_types_are_refused(self, tool):
        lf = pl.LazyFrame({"id": [0], "g": ["1"], "t": [5]})
        rf = pl.LazyFrame({"g": [1], "t": [1], "v": ["x"]})
        with pytest.raises(ToolError, match="match columns 'g' \\(String\\) and 'g' \\(Int64\\)"):
            await run(tool, lf, rf, cfg(byLeft=["g"], byRight=["g"]))

    async def test_whole_number_and_decimal_number_are_refused(self, tool):
        lf = pl.LazyFrame({"id": [0], "g": [1], "t": [5]})
        rf = pl.LazyFrame({"g": [1.0], "t": [1], "v": ["x"]})
        with pytest.raises(ToolError, match="have different types"):
            await run(tool, lf, rf, cfg(byLeft=["g"], byRight=["g"]))

    async def test_datetime_units_are_refused_at_run_time(self, tool):
        lf = pl.LazyFrame({"id": [0], "g": [dt.datetime(2024, 1, 1)], "t": [5]})
        rf = pl.LazyFrame({"g": [dt.datetime(2024, 1, 1)], "t": [1], "v": ["x"]}).with_columns(
            pl.col("g").dt.cast_time_unit("ms")
        )
        with pytest.raises(ToolError, match="have different types"):
            await run(tool, lf, rf, cfg(byLeft=["g"], byRight=["g"]))


class TestNulls:
    async def test_null_left_key_is_kept_without_a_match(self, tool):
        lf = pl.LazyFrame({"id": [0, 1, 2], "t": [None, 3, None]})
        rf = pl.LazyFrame({"t": [1, 5], "v": ["x", "y"]})
        for direction in ["backward", "forward", "nearest"]:
            out = await matched(tool, lf, rf, cfg(direction=direction))
            assert out[0] is None and out[2] is None
            assert out[1] is not None

    @pytest.mark.parametrize("direction", ["backward", "forward", "nearest"])
    async def test_null_right_key_never_matches(self, tool, direction):
        lf = pl.LazyFrame({"id": [0, 1], "t": [None, 3]})
        rf = pl.LazyFrame({"t": pl.Series([None, None], dtype=pl.Int64), "v": ["n1", "n2"]})
        assert await matched(tool, lf, rf, cfg(direction=direction)) == [None, None]

    async def test_null_keys_with_groups(self, tool):
        lf = pl.LazyFrame({"id": [0, 1, 2], "g": ["a", "a", "a"], "t": [None, 3, 1]})
        rf = pl.LazyFrame({"g": ["a", "a"], "t": [None, 2], "v": ["null", "two"]})
        config = cfg(byLeft=["g"], byRight=["g"])
        assert await matched(tool, lf, rf, config) == [None, "two", None]


class TestOrderAndRowCount:
    async def test_every_left_row_once_in_order(self, tool):
        lf = pl.LazyFrame({"id": list(range(50)), "t": [(i * 37) % 23 for i in range(50)]})
        rf = pl.LazyFrame({"t": [(i * 7) % 19 for i in range(40)], "v": list(range(40))})
        for direction in ["backward", "forward", "nearest"]:
            out = await run(tool, lf, rf, cfg(direction=direction))
            assert out.height == 50
            assert out["id"].to_list() == list(range(50))

    async def test_duplicate_left_keys_stay_separate_rows(self, tool):
        lf = pl.LazyFrame({"id": [0, 1, 2], "t": [3, 3, 3]})
        rf = pl.LazyFrame({"t": [2, 2], "v": ["first", "second"]})
        assert await matched(tool, lf, rf, cfg()) == ["first", "first", "first"]

    async def test_left_columns_and_types_are_unchanged(self, tool):
        lf = pl.LazyFrame({"id": [0, 1], "t": pl.Series([2, 1], dtype=pl.Int16), "x": [1.5, 2.5]})
        rf = pl.LazyFrame({"t": [1.0], "v": ["a"]})
        out = await run(tool, lf, rf, cfg())
        assert out.schema == pl.Schema(
            {"id": pl.Int64, "t": pl.Int16, "x": pl.Float64, "t_right": pl.Float64, "v": pl.String}
        )
        assert out["t"].to_list() == [2, 1]

    async def test_streaming_engine_gives_the_same_rows(self, tool, left, right):
        for config in [cfg(), cfg(direction="nearest", tolerance=2)]:
            result = (await tool.execute(config, {LEFT: left, RIGHT: right}))[OUT]
            assert_frame_equal(result.collect(engine="streaming"), result.collect())


class TestKeyTypes:
    async def test_whole_and_decimal_numbers(self, tool):
        lf = pl.LazyFrame({"id": [0, 1], "t": [2, 3]})
        rf = pl.LazyFrame({"t": [1.5, 2.9], "v": ["x", "y"]})
        assert await matched(tool, lf, rf, cfg(direction="nearest")) == ["x", "y"]
        assert await matched(tool, lf, rf, cfg(tolerance=0.2)) == [None, "y"]

    async def test_whole_numbers_of_different_sizes(self, tool):
        lf = pl.LazyFrame({"id": [0], "t": pl.Series([3], dtype=pl.UInt8)})
        rf = pl.LazyFrame({"t": [2], "v": ["x"]})
        assert await matched(tool, lf, rf, cfg()) == ["x"]

    async def test_decimal_keys_with_tolerance(self, tool):
        lf = pl.LazyFrame({"id": [0, 1], "t": [2.0, 3.0]}).with_columns(
            pl.col("t").cast(pl.Decimal(10, 2))
        )
        rf = pl.LazyFrame({"t": [1.5], "v": ["x"]}).with_columns(
            pl.col("t").cast(pl.Decimal(10, 2))
        )
        assert await matched(tool, lf, rf, cfg(tolerance=1)) == ["x", None]

    async def test_datetimes_with_different_units(self, tool):
        base = dt.datetime(2024, 1, 1, 12)
        lf = pl.LazyFrame({"id": [0], "t": [base]}).with_columns(
            pl.col("t").dt.cast_time_unit("ms")
        )
        rf = pl.LazyFrame({"t": [base - dt.timedelta(microseconds=1)], "v": ["x"]})
        out = await run(tool, lf, rf, cfg(tolerance="1ms"))
        assert out["v"].to_list() == ["x"]
        assert out.schema["t"] == pl.Datetime("ms")
        assert out.schema["t_right"] == pl.Datetime("us")
        # Compared at the finer unit: 1 microsecond apart is not an exact match.
        assert (await run(tool, lf, rf, cfg(tolerance="0s")))["v"].to_list() == [None]

    async def test_durations_with_different_units(self, tool):
        lf = pl.LazyFrame({"id": [0], "t": [dt.timedelta(seconds=2)]})
        rf = pl.LazyFrame({"t": [dt.timedelta(seconds=1)], "v": ["x"]}).with_columns(
            pl.col("t").dt.cast_time_unit("ms")
        )
        assert await matched(tool, lf, rf, cfg()) == ["x"]

    async def test_time_zones_must_match(self, tool):
        base = dt.datetime(2024, 1, 1)
        lf = pl.LazyFrame({"id": [0], "t": [base]}).with_columns(
            pl.col("t").dt.replace_time_zone("UTC")
        )
        rf = pl.LazyFrame({"t": [base], "v": ["x"]})
        with pytest.raises(ToolError, match=r"different time zones \(UTC and none\)"):
            await run(tool, lf, rf, cfg())
        same = rf.with_columns(pl.col("t").dt.replace_time_zone("UTC"))
        assert await matched(tool, lf, same, cfg()) == ["x"]

    @pytest.mark.parametrize(
        ("left_value", "right_value", "left_type", "right_type"),
        [
            (1, dt.date(2024, 1, 1), "Int64", "Date"),
            (dt.date(2024, 1, 1), dt.datetime(2024, 1, 1), "Date", "Datetime"),
            (dt.timedelta(1), dt.datetime(2024, 1, 1), "Duration", "Datetime"),
        ],
    )
    async def test_kinds_that_cannot_be_compared(
        self, tool, left_value, right_value, left_type, right_type
    ):
        lf = pl.LazyFrame({"id": [0], "t": [left_value]})
        rf = pl.LazyFrame({"t": [right_value], "v": ["x"]})
        with pytest.raises(ToolError) as info:
            await run(tool, lf, rf, cfg())
        assert str(info.value) == (
            f"Nearest Join: key columns 't' ({left_type}) and 't' ({right_type}) cannot be "
            "compared. Both must be numbers, dates, date-times or durations. Change one with a "
            "Schema tool first."
        )

    @pytest.mark.parametrize(
        "value", ["text", True, dt.time(1, 2), [1, 2]], ids=["str", "bool", "time", "list"]
    )
    async def test_key_types_that_cannot_be_ordered_by(self, tool, value):
        lf = pl.LazyFrame({"id": [0], "t": [value]})
        rf = pl.LazyFrame({"t": [value], "v": ["x"]})
        with pytest.raises(ToolError, match="A key must be a number, date, date-time or durat"):
            await run(tool, lf, rf, cfg())

    def test_key_type_rule(self):
        assert nearest_key_type(pl.Int64(), pl.Int64()) is None
        assert nearest_key_type(pl.Int8(), pl.UInt64()) is None
        assert nearest_key_type(pl.Int64(), pl.Float32()) == pl.Float64()
        assert nearest_key_type(pl.Decimal(10, 2), pl.Decimal(10, 2)) == pl.Float64()
        assert nearest_key_type(pl.Datetime("ms"), pl.Datetime("ns")) == pl.Datetime("ns")
        assert nearest_key_type(pl.Datetime("ms", "UTC"), pl.Datetime("us", "UTC")) == pl.Datetime(
            "us", "UTC"
        )
        assert nearest_key_type(pl.Duration("us"), pl.Duration("ms")) == pl.Duration("us")
        assert nearest_key_type(pl.Date(), pl.Date()) is None


class TestNamesAndSuffix:
    async def test_clashing_right_names_get_the_suffix(self, tool):
        lf = pl.LazyFrame({"id": [0], "t": [5], "v": ["left"]})
        rf = pl.LazyFrame({"t": [4], "v": ["right"], "w": [1]})
        out = await run(tool, lf, rf, cfg(rightSuffix="_r"))
        assert out.columns == ["id", "t", "v", "t_r", "v_r", "w"]
        assert out.row(0) == (0, 5, "left", 4, "right", 1)

    async def test_different_key_names_keep_both_key_columns(self, tool):
        lf = pl.LazyFrame({"id": [0], "when": [5]})
        rf = pl.LazyFrame({"at": [4], "v": ["x"]})
        out = await run(tool, lf, rf, {"leftOn": "when", "rightOn": "at"})
        assert out.columns == ["id", "when", "at", "v"]

    async def test_a_suffixed_name_that_exists_is_refused(self, tool):
        lf = pl.LazyFrame({"id": [0], "t": [5], "v": [1], "v_right": [2]})
        rf = pl.LazyFrame({"t": [4], "v": ["x"]})
        with pytest.raises(ToolError) as info:
            await run(tool, lf, rf, cfg())
        assert str(info.value) == (
            "Nearest Join: the output would have two columns named 'v_right'. Change the right "
            "suffix, or rename one of the columns first."
        )

    async def test_an_empty_suffix_with_a_clash_is_refused(self, tool, left, right):
        with pytest.raises(ToolError, match="two columns named 't'"):
            await run(tool, left, right, cfg(rightSuffix=""))

    async def test_input_columns_with_the_helper_names_are_kept(self, tool):
        lf = pl.LazyFrame(
            {"id": [1, 0], "__nearest_row": [7, 8], "__nearest_key": [9, 9], "t": [5, 1]}
        )
        rf = pl.LazyFrame(
            {"t": [4, 0], "__nearest_right_row": ["a", "b"], "__nearest_row_right": [1, 2]}
        )
        out = await run(tool, lf, rf, cfg())
        assert out.columns == [
            "id",
            "__nearest_row",
            "__nearest_key",
            "t",
            "t_right",
            "__nearest_right_row",
            "__nearest_row_right",
        ]
        assert out["id"].to_list() == [1, 0]
        assert out["__nearest_right_row"].to_list() == ["a", "b"]

    async def test_column_names_resolve_case_insensitively(self, tool):
        lf = pl.LazyFrame({"id": [0], "Grp": ["a"], "Time": [5]})
        rf = pl.LazyFrame({"GRP": ["a"], "TIME": [4], "v": ["x"]})
        config = {"leftOn": "time", "rightOn": "time", "byLeft": ["grp"], "byRight": ["grp"]}
        assert await matched(tool, lf, rf, config) == ["x"]

    async def test_missing_column_names_the_available_ones(self, tool, left, right):
        with pytest.raises(ToolError) as info:
            await run(tool, left, right, {"leftOn": "t", "rightOn": "nope"})
        assert str(info.value) == (
            "Nearest Join: right key column 'nope' is not in the right input. "
            "Available columns: t, v"
        )
        with pytest.raises(ToolError, match="left match column 'g' is not in the left input"):
            await run(tool, left, right, cfg(byLeft=["g"], byRight=["v"]))


class TestEmptyAndMissingInputs:
    async def test_empty_right_gives_nulls(self, tool, left):
        rf = pl.LazyFrame(schema={"t": pl.Int64, "v": pl.String})
        assert await matched(tool, left, rf, cfg()) == [None] * 6

    async def test_empty_left_gives_no_rows(self, tool, right):
        lf = pl.LazyFrame(schema={"id": pl.Int64, "t": pl.Int64})
        out = await run(tool, lf, right, cfg(direction="nearest"))
        assert out.height == 0
        assert out.columns == ["id", "t", "t_right", "v"]

    @pytest.mark.parametrize(
        ("missing", "message"),
        [
            (
                LEFT,
                "Nearest Join has no input connected on socket 'input-left'. Connect the left "
                "data to its L socket.",
            ),
            (
                RIGHT,
                "Nearest Join has no input connected on socket 'input-right'. Connect the right "
                "data to its R socket.",
            ),
        ],
    )
    async def test_missing_connection(self, tool, left, right, missing, message):
        inputs = {LEFT: left, RIGHT: right}
        del inputs[missing]
        with pytest.raises(ToolError) as info:
            await tool.execute(cfg(), inputs)
        assert str(info.value) == message

        schemas = {LEFT: schema_from_polars(left), RIGHT: schema_from_polars(right)}
        del schemas[missing]
        with pytest.raises(ToolError, match="no input schema on socket"):
            await tool.get_output_schema(cfg(), schemas)

    async def test_an_empty_list_counts_as_missing(self, tool, left):
        with pytest.raises(ToolError, match="no input connected on socket 'input-right'"):
            await tool.execute(cfg(), {LEFT: left, RIGHT: []})

    async def test_several_inputs_on_one_socket_are_refused(self, tool, left, right):
        with pytest.raises(ToolError, match="accepts one right input, but 2 are connected"):
            await tool.execute(cfg(), {LEFT: left, RIGHT: [right, right]})

    async def test_a_one_item_list_is_used(self, tool, left, right):
        result = await tool.execute(cfg(), {LEFT: [left], RIGHT: [right]})
        assert result[OUT].collect()["v"].to_list() == ["b", None, "b", "d", None, "a"]


class TestOutputSchema:
    def _schema(self, *columns: tuple[str, PolarsDataType], rows: int | None = None) -> DataSchema:
        return DataSchema(
            columns=[ColumnSchema(name=n, dtype=t, nullable=False) for n, t in columns],
            row_count=rows,
        )

    async def test_columns_and_row_count(self, tool):
        left = self._schema(
            ("id", PolarsDataType.INT64),
            ("g", PolarsDataType.STRING),
            ("t", PolarsDataType.DATETIME),
            rows=12,
        )
        right = self._schema(
            ("G", PolarsDataType.STRING),
            ("t", PolarsDataType.DATETIME),
            ("id", PolarsDataType.FLOAT64),
            rows=3,
        )
        out = await tool.get_output_schema(
            cfg(byLeft=["g"], byRight=["G"], tolerance="5m"), {LEFT: left, RIGHT: right}
        )
        schema = out[OUT]
        assert [(c.name, c.dtype, c.nullable) for c in schema.columns] == [
            ("id", PolarsDataType.INT64, False),
            ("g", PolarsDataType.STRING, False),
            ("t", PolarsDataType.DATETIME, False),
            ("t_right", PolarsDataType.DATETIME, True),
            ("id_right", PolarsDataType.FLOAT64, True),
        ]
        assert schema.row_count == 12

    async def test_columns_match_execution(self, tool, left, right):
        lf = left.with_columns(g=pl.lit("a"), v=pl.lit(1))
        rf = right.with_columns(h=pl.lit("a"))
        config = cfg(byLeft=["g"], byRight=["h"], rightSuffix="_x")
        out = await tool.get_output_schema(
            config, {LEFT: schema_from_polars(lf), RIGHT: schema_from_polars(rf)}
        )
        executed = await run(tool, lf, rf, config)
        assert [c.name for c in out[OUT].columns] == executed.columns
        assert out[OUT].columns == schema_from_polars(executed).columns

    async def test_schema_checks_match_execution(self, tool):
        left = self._schema(("t", PolarsDataType.INT64))
        right = self._schema(("t", PolarsDataType.DATE))
        with pytest.raises(ToolError, match="cannot be compared"):
            await tool.get_output_schema(cfg(), {LEFT: left, RIGHT: right})
        with pytest.raises(ToolError, match="Choose the left key column"):
            await tool.get_output_schema({"rightOn": "t"}, {LEFT: left, RIGHT: left})
        with pytest.raises(ToolError, match="the keys are numbers"):
            await tool.get_output_schema(cfg(tolerance="1d"), {LEFT: left, RIGHT: left})
        clash = self._schema(("t", PolarsDataType.INT64), ("t_right", PolarsDataType.INT64))
        with pytest.raises(ToolError, match="two columns named 't_right'"):
            await tool.get_output_schema(cfg(), {LEFT: clash, RIGHT: left})


class TestValidation:
    async def test_valid_config_passes(self, tool):
        config = cfg(
            byLeft=["a", "b"],
            byRight=["c", "d"],
            direction="nearest",
            tolerance=2.5,
            allowExactMatches=False,
            rightSuffix="_r",
        )
        assert await tool.validate_config(config) == []
        assert await tool.validate_config(cfg(tolerance="1h")) == []

    async def test_studio_default_asks_for_the_keys(self, tool):
        assert await tool.validate_config({"leftOn": "", "rightOn": "", "byLeft": []}) == [
            "Choose the left key column",
            "Choose the right key column",
        ]
        assert await tool.validate_config({}) == [
            "Choose the left key column",
            "Choose the right key column",
        ]

    async def test_match_columns_come_in_pairs(self, tool):
        assert await tool.validate_config(cfg(byLeft=["a", "b"], byRight=["c"])) == [
            "Match columns come in pairs, but there are 2 on the left and 1 on the right"
        ]

    async def test_match_column_shapes(self, tool):
        assert await tool.validate_config(cfg(byLeft="a", byRight=["a"])) == [
            "'byLeft' must be a list of column names"
        ]
        assert await tool.validate_config(cfg(byLeft=["a"], byRight=[""])) == [
            "'byRight' must be a list of column names"
        ]
        assert await tool.validate_config(cfg(byLeft=["a", "a"], byRight=["b", "c"])) == [
            "Left match column 'a' is listed more than once"
        ]

    async def test_key_cannot_be_a_match_column(self, tool):
        assert await tool.validate_config(cfg(byLeft=["t"], byRight=["g"])) == [
            "'t' is both the left key and a left match column. Remove it from the match columns"
        ]

    async def test_key_cannot_be_a_match_column_in_another_case(self, tool, left, right):
        lf = left.with_columns(g=pl.lit("a"))
        with pytest.raises(ToolError, match="'t' is both a key and a match column"):
            await run(tool, lf, right, cfg(byLeft=["g"], byRight=["T"]))

    async def test_direction(self, tool):
        assert await tool.validate_config(cfg(direction="closest")) == [
            "Unknown direction 'closest'. Must be one of: backward, forward, nearest"
        ]

    async def test_flags_and_suffix(self, tool):
        assert await tool.validate_config(cfg(allowExactMatches="yes", rightSuffix=1)) == [
            "'allowExactMatches' must be true or false",
            "'rightSuffix' must be text",
        ]

    async def test_execute_raises_on_invalid_config(self, tool, left, right):
        with pytest.raises(ToolError, match="Nearest Join: Unknown direction 'up'"):
            await run(tool, left, right, cfg(direction="up"))
        with pytest.raises(ToolError, match="Nearest Join: Tolerance '1 day' is not a duration"):
            await run(tool, left, right, cfg(tolerance="1 day"))


class TestCodeExport:
    """The exported lines produce the same frame as execute()."""

    @pytest.mark.parametrize(
        ("left_data", "right_data", "config"),
        [
            # Int key on the left, float on the right; ties; every direction.
            (
                {"id": [0, 1, 2, 3], "t": [5, 1, None, 3], "g": ["a", "b", "a", "a"]},
                {"t": [4.0, 1.0, 4.0, None], "g": ["a", "b", "a", "a"], "v": ["x", "y", "z", "n"]},
                cfg(direction="forward", byLeft=["g"], byRight=["g"]),
            ),
            (
                {"id": [0, 1, 2, 3], "t": [5, 1, None, 3]},
                {"t": [4.0, 1.0, 4.0, None], "v": ["x", "y", "z", "n"]},
                cfg(direction="nearest", tolerance=1.5, allowExactMatches=False),
            ),
            (
                {"id": [0, 1, 2], "t": [5, 1, 3], "v": [1, 2, 3], "v_r": [0, 0, 0]},
                {"t": [4, 2], "v": [10, 20]},
                cfg(rightSuffix="_x"),
            ),
            # Helper-name clashes on both sides.
            (
                {"id": [0, 1], "__nearest_row": [1, 2], "__nearest_key": [3, 4], "t": [2, 1]},
                {"t": [1, 2], "__nearest_right_row": ["a", "b"]},
                cfg(),
            ),
        ],
    )
    async def test_exported_code_matches_engine(self, tool, left_data, right_data, config):
        lf, rf = pl.LazyFrame(left_data), pl.LazyFrame(right_data)
        await self._check(tool, lf, rf, config)

    async def test_datetimes_with_units_and_groups(self, tool):
        base = dt.datetime(2024, 1, 1)
        lf = pl.LazyFrame(
            {
                "id": [0, 1, 2],
                "g": pl.Series([1, 2, 1], dtype=pl.Int16),
                "t": [base, base + dt.timedelta(hours=3), base + dt.timedelta(minutes=10)],
            }
        ).with_columns(pl.col("t").dt.cast_time_unit("ms"))
        rf = pl.LazyFrame(
            {
                "g": [1, 2, 1],
                "t": [base - dt.timedelta(minutes=5), base, base + dt.timedelta(minutes=9)],
                "v": ["a", "b", "c"],
            }
        )
        for direction in ["backward", "forward", "nearest"]:
            config = cfg(direction=direction, tolerance="2h", byLeft=["g"], byRight=["g"])
            await self._check(tool, lf, rf, config)

    async def test_decimal_keys(self, tool):
        lf = pl.LazyFrame({"id": [0, 1], "t": [2.0, 3.0]}).with_columns(
            pl.col("t").cast(pl.Decimal(10, 2))
        )
        rf = pl.LazyFrame({"t": [1.5], "v": ["x"]})
        await self._check(tool, lf, rf, cfg(tolerance=1))

    async def _check(self, tool, lf, rf, config):
        lines, outputs = tool.to_python_code(
            "nj1", config, {LEFT: "df_left_in", RIGHT: "df_right_in"}
        )
        assert outputs == {OUT: "df_nj1"}
        namespace: dict[str, Any] = {"pl": pl, "df_left_in": lf, "df_right_in": rf}
        exec("\n".join(lines), namespace)
        exported = namespace["df_nj1"].collect()
        assert_frame_equal(exported, await run(tool, lf, rf, config))

    def test_tolerance_text_is_quoted(self, tool):
        lines, _ = tool.to_python_code("nj1", cfg(tolerance="1h30m"), {LEFT: "a", RIGHT: "b"})
        assert '        tolerance="1h30m",' in lines

    def test_invalid_config_raises(self, tool):
        with pytest.raises(ToolError, match="Choose the left key column"):
            tool.to_python_code("nj1", {}, {LEFT: "a", RIGHT: "b"})
        with pytest.raises(ToolError, match="is not a duration"):
            tool.to_python_code("nj1", cfg(tolerance='1h"); import os; ("'), {LEFT: "a"})
