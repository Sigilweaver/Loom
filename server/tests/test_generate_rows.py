"""Generate Rows: one column of evenly spaced numbers, dates or date-times."""

from datetime import date, datetime
from typing import Any

import polars as pl
import pytest

from app.domain.models.common import PolarsDataType
from app.domain.tools.implementations.generate_rows import (
    MAX_ROWS,
    MAX_SAFE_INT,
    GenerateRowsTool,
    plan,
)
from app.utils.errors import ToolError


async def _frame(config: dict[str, Any]) -> pl.DataFrame:
    out = await GenerateRowsTool().execute(config, {})
    return out["output"].collect()


async def _values(config: dict[str, Any]) -> list[Any]:
    return (await _frame(config)).to_series().to_list()


async def _errors(config: dict[str, Any]) -> list[str]:
    return await GenerateRowsTool().validate_config(config)


def _dates(start: str, end: str, step: str) -> dict[str, Any]:
    return {"kind": "date", "start": start, "end": end, "step": step}


def _times(start: str, end: str, step: str) -> dict[str, Any]:
    return {"kind": "datetime", "start": start, "end": end, "step": step}


class TestNumbers:
    async def test_defaults_are_one_to_ten_named_value(self):
        df = await _frame({})
        assert df.schema == {"Value": pl.Int64}
        assert df["Value"].to_list() == list(range(1, 11))

    async def test_integers_count_up_by_a_step(self):
        assert await _values({"start": 0, "end": 10, "step": 5}) == [0, 5, 10]

    async def test_integers_count_down_with_a_negative_step(self):
        assert await _values({"start": 10, "end": 1, "step": -3}) == [10, 7, 4, 1]

    async def test_negative_integers(self):
        assert await _values({"start": -3, "end": 3, "step": 2}) == [-3, -1, 1, 3]

    async def test_end_not_on_a_step_is_left_out(self):
        assert await _values({"start": 1, "end": 10, "step": 4}) == [1, 5, 9]
        assert await _values({"start": 10, "end": 2, "step": -3}) == [10, 7, 4]

    async def test_start_equal_to_end_gives_one_row(self):
        assert await _values({"start": 5, "end": 5, "step": 1}) == [5]
        assert await _values({"start": 5, "end": 5, "step": -2}) == [5]
        assert await _values({"start": 0.5, "end": 0.5, "step": 0.1}) == [0.5]

    async def test_step_larger_than_the_range_gives_the_start(self):
        assert await _values({"start": 1, "end": 3, "step": 100}) == [1]

    async def test_any_float_makes_a_float_column(self):
        for config in (
            {"start": 1.0, "end": 3, "step": 1},
            {"start": 1, "end": 3.0, "step": 1},
            {"start": 1, "end": 3, "step": 1.0},
        ):
            df = await _frame(config)
            assert df.schema == {"Value": pl.Float64}
            assert df["Value"].to_list() == [1.0, 2.0, 3.0]

    async def test_floats_are_start_plus_i_times_step_without_drift(self):
        values = await _values({"start": 0, "end": 1000, "step": 0.1})
        assert len(values) == 10001
        assert values == [0.0 + i * 0.1 for i in range(10000)] + [1000.0]
        # Repeated addition would have drifted by now.
        drifted = 0.0
        for _ in range(9999):
            drifted += 0.1
        assert values[9999] == 9999 * 0.1
        assert values[9999] != drifted

    async def test_float_sequence_that_lands_on_end_includes_end_exactly(self):
        # 0.3 / 0.1 is 2.9999999999999996, but the sequence lands on 0.3.
        assert await _values({"start": 0, "end": 0.3, "step": 0.1}) == [0.0, 0.1, 0.2, 0.3]
        assert await _values({"start": 1, "end": 0.7, "step": -0.1}) == [
            1.0,
            0.9,
            1 + 2 * -0.1,
            0.7,
        ]

    async def test_float_sequence_that_misses_end_stops_before_it(self):
        assert await _values({"start": 0, "end": 1, "step": 0.3}) == [
            0.0,
            0.3,
            0.6,
            3 * 0.3,
        ]

    async def test_column_name(self):
        df = await _frame({"columnName": "n", "start": 1, "end": 2})
        assert df.columns == ["n"]

    async def test_output_is_lazy(self):
        out = await GenerateRowsTool().execute({}, {})
        assert isinstance(out["output"], pl.LazyFrame)

    @pytest.mark.parametrize(
        "config",
        [
            {"start": 20, "end": -7, "step": -3},
            {"start": 0, "end": 2.5, "step": 0.1},
            {"start": 0, "end": 1, "step": 0.3},
            _dates("2024-01-31", "2025-03-31", "1mo"),
        ],
    )
    async def test_streams_into_a_file_sink(self, config: dict[str, Any], tmp_path):
        """The Write tool sinks lazily on a background query; that must work too."""
        lf = (await GenerateRowsTool().execute(config, {}))["output"]
        target = tmp_path / "out.csv"
        lf.sink_csv(target, lazy=True).collect(background=True).fetch_blocking()
        expected = await _frame(config)
        assert pl.read_csv(target, schema=expected.schema).equals(expected)

    async def test_largest_whole_numbers_are_exact(self):
        top = MAX_SAFE_INT
        assert await _values({"start": top - 2, "end": top, "step": 1}) == [top - 2, top - 1, top]
        assert await _values({"start": -top, "end": top, "step": top}) == [-top, 0, top]


class TestDates:
    async def test_days(self):
        df = await _frame(_dates("2024-02-27", "2024-03-02", "1d"))
        assert df.schema == {"Value": pl.Date}
        assert df["Value"].to_list() == [
            date(2024, 2, 27),
            date(2024, 2, 28),
            date(2024, 2, 29),
            date(2024, 3, 1),
            date(2024, 3, 2),
        ]

    async def test_several_days(self):
        assert await _values(_dates("2024-01-01", "2024-01-10", "3d")) == [
            date(2024, 1, 1),
            date(2024, 1, 4),
            date(2024, 1, 7),
            date(2024, 1, 10),
        ]

    async def test_weeks_end_not_on_a_step(self):
        assert await _values(_dates("2024-01-01", "2024-01-20", "1w")) == [
            date(2024, 1, 1),
            date(2024, 1, 8),
            date(2024, 1, 15),
        ]

    async def test_month_from_the_31st_uses_each_months_last_day(self):
        # Polars adds whole months to the start, clamping to the month's last
        # day, so the 31st comes back where the month has one.
        assert await _values(_dates("2024-01-31", "2024-05-31", "1mo")) == [
            date(2024, 1, 31),
            date(2024, 2, 29),
            date(2024, 3, 31),
            date(2024, 4, 30),
            date(2024, 5, 31),
        ]
        assert await _values(_dates("2023-01-31", "2023-03-01", "1mo")) == [
            date(2023, 1, 31),
            date(2023, 2, 28),
        ]

    async def test_month_end_falls_after_end(self):
        # Jan 31 + 1mo would be Feb 29, after the end of Feb 28.
        assert await _values(_dates("2024-01-31", "2024-02-28", "1mo")) == [date(2024, 1, 31)]

    async def test_quarters(self):
        assert await _values(_dates("2024-01-31", "2024-12-31", "1q")) == [
            date(2024, 1, 31),
            date(2024, 4, 30),
            date(2024, 7, 31),
            date(2024, 10, 31),
        ]

    async def test_years_from_a_leap_day(self):
        assert await _values(_dates("2024-02-29", "2028-02-29", "2y")) == [
            date(2024, 2, 29),
            date(2026, 2, 28),
            date(2028, 2, 29),
        ]

    async def test_one_row_when_start_is_end(self):
        assert await _values(_dates("2024-05-05", "2024-05-05", "1mo")) == [date(2024, 5, 5)]

    async def test_up_to_year_9999(self):
        assert await _values(_dates("9999-12-30", "9999-12-31", "99999y")) == [date(9999, 12, 30)]
        assert len(await _values(_dates("9999-01-01", "9999-12-31", "1d"))) == 365


class TestDatetimes:
    async def test_minutes(self):
        df = await _frame(_times("2024-01-01T09:00", "2024-01-01T10:00", "15m"))
        assert df.schema == {"Value": pl.Datetime("us")}
        assert df.schema["Value"].time_zone is None  # type: ignore[attr-defined]
        assert df["Value"].to_list() == [
            datetime(2024, 1, 1, 9, 0),
            datetime(2024, 1, 1, 9, 15),
            datetime(2024, 1, 1, 9, 30),
            datetime(2024, 1, 1, 9, 45),
            datetime(2024, 1, 1, 10, 0),
        ]

    async def test_hours_across_midnight(self):
        assert await _values(_times("2024-12-31T22:00", "2025-01-01T03:00", "2h")) == [
            datetime(2024, 12, 31, 22),
            datetime(2025, 1, 1, 0),
            datetime(2025, 1, 1, 2),
        ]

    async def test_seconds(self):
        assert await _values(_times("2024-01-01T00:00:58", "2024-01-01T00:01:01", "1s")) == [
            datetime(2024, 1, 1, 0, 0, 58),
            datetime(2024, 1, 1, 0, 0, 59),
            datetime(2024, 1, 1, 0, 1, 0),
            datetime(2024, 1, 1, 0, 1, 1),
        ]

    async def test_days_keep_the_time_of_day(self):
        assert await _values(_times("2024-03-30T12:30", "2024-04-01T12:30", "1d")) == [
            datetime(2024, 3, 30, 12, 30),
            datetime(2024, 3, 31, 12, 30),
            datetime(2024, 4, 1, 12, 30),
        ]

    async def test_month_step_compares_the_time_on_the_last_day(self):
        # Apr 30 10:30 is after the end at 10:00, so it is left out.
        assert await _values(_times("2024-01-31T10:30", "2024-04-30T10:00", "1mo")) == [
            datetime(2024, 1, 31, 10, 30),
            datetime(2024, 2, 29, 10, 30),
            datetime(2024, 3, 31, 10, 30),
        ]


@pytest.mark.parametrize(
    "config",
    [
        _dates("2024-01-31", "2025-01-30", "1mo"),
        _dates("2024-01-31", "2025-01-31", "1mo"),
        _dates("2023-03-31", "2023-06-29", "1mo"),
        _dates("2023-03-31", "2023-06-30", "1mo"),
        _dates("2020-02-29", "2032-02-28", "1y"),
        _dates("2020-02-29", "2032-02-29", "4y"),
        _dates("2021-11-30", "2024-08-30", "1q"),
        _dates("2021-11-30", "2024-08-29", "5mo"),
        _dates("2024-01-01", "2024-12-31", "7d"),
        _dates("2024-01-01", "2024-12-30", "2w"),
        _dates("0001-01-01", "0001-03-01", "1d"),
        _times("2024-01-31T00:00", "2024-03-31T00:00", "1mo"),
        _times("2024-01-31T00:00:01", "2024-03-31T00:00", "1mo"),
        _times("2024-01-01T00:00", "2024-01-02T00:00", "7m"),
        _times("2024-01-01T00:00", "2024-01-01T00:59:59", "1m"),
        _times("2024-01-01T00:00:00", "2024-01-01T01:00:00", "37s"),
        _times("2024-01-01T05:00", "2024-03-01T04:59", "1d"),
        _times("2024-01-01T05:00", "2025-01-01T05:00", "1w"),
        _times("2024-01-01T23:59:59", "2024-01-03T00:00:00", "1h"),
        _times("2024-05-31T12:00", "2026-05-31T12:00", "1y"),
    ],
)
async def test_row_count_worked_out_beforehand_matches_polars(config: dict[str, Any]):
    schema = (await GenerateRowsTool().get_output_schema(config, {}))["output"]
    assert schema.row_count == len(await _values(config))


class TestOutputSchema:
    @pytest.mark.parametrize(
        ("config", "dtype", "rows"),
        [
            ({}, PolarsDataType.INT64, 10),
            ({"start": 0, "end": 1, "step": 0.25}, PolarsDataType.FLOAT64, 5),
            (_dates("2024-01-01", "2024-01-31", "1d"), PolarsDataType.DATE, 31),
            (_times("2024-01-01T00:00", "2024-01-01T12:00", "1h"), PolarsDataType.DATETIME, 13),
        ],
    )
    async def test_schema_and_row_count_come_from_the_config(self, config, dtype, rows):
        schema = (await GenerateRowsTool().get_output_schema(config, {}))["output"]
        assert [(c.name, c.dtype, c.nullable) for c in schema.columns] == [("Value", dtype, False)]
        assert schema.row_count == rows

    async def test_schema_matches_the_frame(self):
        for config in ({}, {"step": 0.5}, _dates("2024-01-01", "2024-01-02", "1d")):
            df = await _frame(config)
            schema = (await GenerateRowsTool().get_output_schema(config, {}))["output"]
            assert schema.row_count == df.height

    async def test_schema_refuses_a_bad_config(self):
        with pytest.raises(ToolError, match="Step cannot be 0"):
            await GenerateRowsTool().get_output_schema({"step": 0}, {})


class TestRowCap:
    async def test_numbers_at_the_cap_are_allowed(self):
        assert (await _frame({"start": 1, "end": MAX_ROWS})).height == MAX_ROWS

    async def test_numbers_over_the_cap_name_the_count_and_the_cap(self):
        errors = await _errors({"start": 1, "end": MAX_ROWS + 1})
        assert errors == [
            "This would make 10,000,001 rows, more than the limit of 10,000,000. "
            "Use a larger step or a shorter range"
        ]

    async def test_a_tiny_float_step_is_refused(self):
        errors = await _errors({"start": 0, "end": 1, "step": 0.0001 / 1000})
        assert len(errors) == 1
        assert "10,000,001 rows" in errors[0]
        assert "limit of 10,000,000" in errors[0]

    async def test_a_float_step_too_small_to_count_is_refused(self):
        errors = await _errors({"start": -1e308, "end": 1e308, "step": 1e-300})
        assert errors == [
            "This would make too many rows, more than the limit of 10,000,000. "
            "Use a larger step or a shorter range"
        ]

    async def test_huge_whole_number_range_is_refused(self):
        errors = await _errors({"start": -MAX_SAFE_INT, "end": MAX_SAFE_INT, "step": 1})
        assert f"{2 * MAX_SAFE_INT + 1:,} rows" in errors[0]

    async def test_dates_over_the_cap(self):
        errors = await _errors(_times("2000-01-01T00:00", "2001-01-01T00:00", "1s"))
        assert errors == [
            "This would make 31,622,401 rows, more than the limit of 10,000,000. "
            "Use a larger step or a shorter range"
        ]

    async def test_dates_of_whole_calendar_over_the_cap(self):
        errors = await _errors(_times("0001-01-01T00:00", "9999-12-31T23:59", "1m"))
        assert "more than the limit of 10,000,000" in errors[0]

    async def test_long_daily_range_is_under_the_cap(self):
        assert await _errors(_dates("0001-01-01", "9999-12-31", "1d")) == []

    async def test_cap_is_checked_without_building_anything(self, monkeypatch):
        """The count comes from arithmetic on the config: no range is built."""

        def refuse(*args: Any, **kwargs: Any) -> Any:
            raise AssertionError("a range was built")

        monkeypatch.setattr(pl, "int_range", refuse)
        monkeypatch.setattr(pl, "date_range", refuse)
        monkeypatch.setattr(pl, "datetime_range", refuse)
        too_big = [
            {"start": 0, "end": 1, "step": 1e-9},
            {"start": 1, "end": MAX_SAFE_INT},
            _times("2000-01-01T00:00", "2100-01-01T00:00", "1m"),
            _times("0001-01-01T00:00", "9999-12-31T00:00", "1s"),
        ]
        for config in too_big:
            with pytest.raises(ToolError, match="more than the limit of 10,000,000"):
                await GenerateRowsTool().execute(config, {})
            with pytest.raises(ToolError, match="more than the limit"):
                await GenerateRowsTool().get_output_schema(config, {})
            assert len(await _errors(config)) == 1
        # Working out a count that fits builds nothing either.
        assert plan(_dates("2024-01-01", "2024-12-31", "1d")).op.count == 366


class TestErrors:
    async def test_defaults_are_valid(self):
        assert await _errors({}) == []
        assert await _errors({"kind": "number", "start": 1, "end": 10, "step": 1}) == []

    async def test_zero_step(self):
        assert await _errors({"step": 0}) == ["Step cannot be 0"]
        assert await _errors({"step": 0.0}) == ["Step cannot be 0"]

    async def test_zero_step_even_when_start_is_end(self):
        assert await _errors({"start": 3, "end": 3, "step": 0}) == ["Step cannot be 0"]

    async def test_positive_step_that_cannot_reach_end(self):
        assert await _errors({"start": 10, "end": 1, "step": 1}) == [
            "Step is positive but End is less than Start, so the sequence never reaches End. "
            "Use a negative step to count down"
        ]

    async def test_negative_step_that_cannot_reach_end(self):
        assert await _errors({"start": 1, "end": 10, "step": -0.5}) == [
            "Step is negative but End is greater than Start, so the sequence never reaches "
            "End. Use a positive step to count up"
        ]

    @pytest.mark.parametrize("value", ["1", None, True, [1], {"n": 1}, "2024-01-01"])
    @pytest.mark.parametrize("key", ["start", "end", "step"])
    async def test_numbers_must_be_numbers(self, key: str, value: Any):
        errors = await _errors({key: value})
        assert errors == [f"{key.capitalize()} must be a number, such as 1 or 0.5"]

    @pytest.mark.parametrize("value", [float("inf"), float("-inf"), float("nan")])
    async def test_numbers_must_be_finite(self, value: float):
        assert await _errors({"end": value}) == ["End must be a finite number"]

    async def test_whole_numbers_beyond_the_safe_range(self):
        errors = await _errors({"end": MAX_SAFE_INT + 1})
        assert errors == [
            "End must be between -9,007,199,254,740,991 and 9,007,199,254,740,991 for whole numbers"
        ]

    @pytest.mark.parametrize("name", ["", "   ", None, 3])
    async def test_blank_column_name(self, name: Any):
        assert await _errors({"columnName": name}) == ["Enter a name for the new column"]

    async def test_long_column_name(self):
        assert await _errors({"columnName": "x" * 201}) == [
            "The column name is longer than 200 characters"
        ]

    async def test_unknown_kind(self):
        assert await _errors({"kind": "time"}) == [
            "Kind 'time' is not known. Use one of: number, date, datetime"
        ]

    @pytest.mark.parametrize(
        "value", [20240101, "2024-1-1", "2024/01/01", "2024-01-01T00:00", " 2024-01-01", None]
    )
    async def test_dates_must_be_written_as_iso_dates(self, value: Any):
        errors = await _errors({"kind": "date", "start": value, "end": "2024-02-01"})
        assert errors == ["Start must be a date written as YYYY-MM-DD, such as 2026-01-31"]

    async def test_dates_must_be_real(self):
        assert await _errors(_dates("2024-01-01", "2023-02-29", "1d")) == [
            "End '2023-02-29' is not a real date"
        ]

    @pytest.mark.parametrize(
        "value",
        [
            "2024-01-01",
            "2024-01-01 09:00",
            "2024-01-01T9:00",
            "2024-01-01T09:00:00.5",
            "2024-01-01T09:00Z",
            "2024-01-01T09:00+01:00",
            10,
        ],
    )
    async def test_datetimes_must_be_written_as_iso_without_zone(self, value: Any):
        errors = await _errors(
            _times("2024-01-01T00:00", "2024-01-02T00:00", "1h") | {"end": value}
        )
        assert errors == [
            "End must be a date and time written as YYYY-MM-DDTHH:MM or YYYY-MM-DDTHH:MM:SS, "
            "such as 2026-01-31T09:30"
        ]

    async def test_datetimes_must_be_real(self):
        assert await _errors(_times("2024-01-01T24:00", "2024-01-02T00:00", "1h")) == [
            "Start '2024-01-01T24:00' is not a real date and time"
        ]

    async def test_dates_count_up_only(self):
        assert await _errors(_dates("2024-02-01", "2024-01-01", "1d")) == [
            "End is before Start. Dates and times count up only, so swap them"
        ]
        assert await _errors(_times("2024-01-01T10:00", "2024-01-01T09:59", "1m")) == [
            "End is before Start. Dates and times count up only, so swap them"
        ]

    @pytest.mark.parametrize(
        "step",
        [
            "0d",
            "-1d",
            "1",
            "d",
            "1 d",
            "1D",
            "01d",
            "1.5d",
            "1w2d",
            "100000d",
            "1ns",
            "1us",
            "1ms",
            "1d_saturating",
            "1h",
            "1m",
            "1s",
            "1d;import os",
            1,
            None,
        ],
    )
    async def test_date_interval_is_allowlisted(self, step: Any):
        errors = await _errors(_dates("2024-01-01", "2024-02-01", "1d") | {"step": step})
        assert errors == [
            "Step must be a whole number from 1 to 99999 followed by one of the units "
            "d, w, mo, q, y, such as 1d, 1w, 1mo, 1q or 1y"
        ]

    @pytest.mark.parametrize("step", ["0s", "1ms", "1us", "1ns", "2h30m", "1H", "1mos", 60])
    async def test_datetime_interval_is_allowlisted(self, step: Any):
        errors = await _errors(
            _times("2024-01-01T00:00", "2024-01-02T00:00", "1h") | {"step": step}
        )
        assert errors == [
            "Step must be a whole number from 1 to 99999 followed by one of the units "
            "d, w, mo, q, y, h, m, s, such as 1d, 1w, 1mo, 1h, 15m or 30s"
        ]

    @pytest.mark.parametrize("step", ["1d", "99999d", "2w", "1mo", "12mo", "1q", "10y"])
    async def test_date_intervals_accepted(self, step: str):
        assert await _errors(_dates("2024-01-01", "2024-02-01", "1d") | {"step": step}) == []

    @pytest.mark.parametrize("step", ["1d", "1w", "1mo", "1q", "1y", "6h", "15m", "30s"])
    async def test_datetime_intervals_accepted(self, step: str):
        errors = await _errors(
            _times("2024-01-01T00:00", "2024-01-02T00:00", "1h") | {"step": step}
        )
        assert errors == []

    async def test_date_step_defaults_to_one_day(self):
        config = {"kind": "date", "start": "2024-01-01", "end": "2024-01-03"}
        assert await _values(config) == [date(2024, 1, 1), date(2024, 1, 2), date(2024, 1, 3)]

    async def test_execute_raises_the_first_problem(self):
        with pytest.raises(ToolError, match="^Generate Rows: Step cannot be 0$"):
            await GenerateRowsTool().execute({"step": 0}, {})


class TestCodeExport:
    def _code(self, config: dict[str, Any]) -> str:
        lines, outputs = GenerateRowsTool().to_python_code("gen 1", config, {})
        assert outputs == {"output": "df_gen_1"}
        return "\n".join(lines)

    @pytest.mark.parametrize(
        "config",
        [
            {},
            {"start": 10, "end": -5, "step": -3, "columnName": 'a "quoted"\nname'},
            {"start": 0, "end": 1, "step": 0.1},
            {"start": 0, "end": 1, "step": 0.3},
            {"start": 1e-7, "end": 2.5e-7, "step": 5e-8},
            _dates("2024-01-31", "2024-12-31", "1mo"),
            _dates("2024-02-29", "2032-02-29", "1y"),
            _times("2024-01-31T10:30:15", "2024-06-30T00:00", "1mo"),
            _times("2024-01-01T00:00", "2024-01-02T00:00", "15m"),
        ],
    )
    async def test_exported_code_builds_the_same_frame(self, config: dict[str, Any]):
        namespace: dict[str, Any] = {"pl": pl}
        exec(self._code(config), namespace)
        exported = namespace["df_gen_1"]
        assert isinstance(exported, pl.LazyFrame)
        engine = await _frame(config)
        assert exported.collect().equals(engine)
        assert exported.collect_schema() == engine.schema

    def test_export_refuses_a_bad_config(self):
        with pytest.raises(ToolError, match="Step cannot be 0"):
            GenerateRowsTool().to_python_code("g", {"step": 0}, {})


class TestRegistry:
    def test_is_registered_as_a_non_blocking_source(self):
        from app.domain.tools.registry import ToolRegistry

        tool = ToolRegistry.get("GenerateRows")
        assert isinstance(tool, GenerateRowsTool)
        assert tool.is_blocking({}) is False

    def test_cache_keys_cover_every_setting(self):
        config = {"kind": "date", "start": "2024-01-01", "end": "2024-02-01", "step": "1w"}
        keys = GenerateRowsTool().cache_keys({**config, "columnName": "d", "_emit": {}})
        assert keys == {**config, "columnName": "d"}
