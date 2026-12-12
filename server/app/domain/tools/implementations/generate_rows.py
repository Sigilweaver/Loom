"""Generate Rows tool implementation - one column of evenly spaced values."""

import calendar
import math
import re
from dataclasses import dataclass
from datetime import date, datetime, time
from typing import Any

import polars as pl
from pydantic import BaseModel, ConfigDict

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.base import BaseTool
from app.domain.tools.expr_builder import (
    GENERATE_ROWS_KINDS,
    GenerateRowsKind,
    GenerateRowsOperation,
)
from app.domain.tools.registry import register_tool
from app.domain.tools.sockets import CommonSockets
from app.utils.errors import ToolError

DEFAULT_KIND: GenerateRowsKind = "number"
DEFAULT_START = 1
DEFAULT_END = 10
DEFAULT_STEP = 1
DEFAULT_INTERVAL = "1d"  # The step when kind is date or datetime and none is set
DEFAULT_COLUMN_NAME = "Value"

#: The most rows the tool makes. The count is worked out from the config
#: before anything is built, so a tiny step cannot exhaust memory.
MAX_ROWS = 10_000_000

MAX_NAME_CHARS = 200

#: Whole numbers must fit exactly in a JavaScript number (Studio stores the
#: config as JSON), which also keeps ``start + i * step`` inside Int64.
MAX_SAFE_INT = 2**53 - 1

#: A relative tolerance for deciding that a float sequence lands on its end.
_LAND_TOLERANCE = 1e-9

#: Interval units, as in Polars' duration text, by kind. The interval is one
#: whole number from 1 to 99999 and one unit, checked against this list and
#: never handed to Polars otherwise.
DATE_UNITS = ("d", "w", "mo", "q", "y")
DATETIME_UNITS = (*DATE_UNITS, "h", "m", "s")
_INTERVAL_RE = re.compile(r"([1-9][0-9]{0,4})(mo|d|w|q|y|h|m|s)", re.ASCII)

_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}", re.ASCII)
_DATETIME_RE = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?", re.ASCII)

_MICROS = {
    "d": 86_400_000_000,
    "w": 7 * 86_400_000_000,
    "h": 3_600_000_000,
    "m": 60_000_000,
    "s": 1_000_000,
}
_MONTHS = {"mo": 1, "q": 3, "y": 12}

_SCHEMA_TYPES: dict[str, PolarsDataType] = {
    "date": PolarsDataType.DATE,
    "datetime": PolarsDataType.DATETIME,
}


class GenerateRowsToolConfig(BaseModel):
    """Typed config for Generate Rows. Defaults match Studio's defaultConfig."""

    model_config = ConfigDict(extra="allow")

    kind: GenerateRowsKind = DEFAULT_KIND
    start: int | float | str = DEFAULT_START
    end: int | float | str = DEFAULT_END
    step: int | float | str = DEFAULT_STEP
    columnName: str = DEFAULT_COLUMN_NAME


class _ConfigError(Exception):
    """A config problem, with the message to show."""


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _number(value: Any, what: str) -> int | float:
    if not _is_number(value):
        raise _ConfigError(f"{what} must be a number, such as 1 or 0.5")
    if isinstance(value, float) and not math.isfinite(value):
        raise _ConfigError(f"{what} must be a finite number")
    if isinstance(value, int) and abs(value) > MAX_SAFE_INT:
        raise _ConfigError(
            f"{what} must be between -{MAX_SAFE_INT:,} and {MAX_SAFE_INT:,} for whole numbers"
        )
    return int(value) if isinstance(value, int) else float(value)


def _moment(value: Any, kind: str, what: str) -> date | datetime:
    if kind == "date":
        if not isinstance(value, str) or not _DATE_RE.fullmatch(value):
            raise _ConfigError(f"{what} must be a date written as YYYY-MM-DD, such as 2026-01-31")
        try:
            return date.fromisoformat(value)
        except ValueError:
            raise _ConfigError(f"{what} '{value}' is not a real date") from None
    if not isinstance(value, str) or not _DATETIME_RE.fullmatch(value):
        raise _ConfigError(
            f"{what} must be a date and time written as YYYY-MM-DDTHH:MM or "
            "YYYY-MM-DDTHH:MM:SS, such as 2026-01-31T09:30"
        )
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        raise _ConfigError(f"{what} '{value}' is not a real date and time") from None


def _interval(value: Any, kind: str) -> tuple[int, str]:
    units = DATE_UNITS if kind == "date" else DATETIME_UNITS
    match = _INTERVAL_RE.fullmatch(value) if isinstance(value, str) else None
    if match is None or match.group(2) not in units:
        examples = "1d, 1w, 1mo, 1q or 1y" if kind == "date" else "1d, 1w, 1mo, 1h, 15m or 30s"
        raise _ConfigError(
            f"Step must be a whole number from 1 to 99999 followed by one of the units "
            f"{', '.join(units)}, such as {examples}"
        )
    return int(match.group(1)), match.group(2)


def _too_many(count: int | None) -> _ConfigError:
    shown = f"{count:,} rows" if count is not None else "too many rows"
    return _ConfigError(
        f"This would make {shown}, more than the limit of {MAX_ROWS:,}. "
        "Use a larger step or a shorter range"
    )


def _add_months(value: datetime, months: int) -> datetime | None:
    """``value`` moved by whole months, the day clamped to the month's last
    day (as Polars does), or None when that is past year 9999."""
    year, month = divmod(value.month - 1 + months, 12)
    year += value.year
    if year > 9999:
        return None
    day = min(value.day, calendar.monthrange(year, month + 1)[1])
    return value.replace(year=year, month=month + 1, day=day)


def _moment_count(start: date | datetime, end: date | datetime, amount: int, unit: str) -> int:
    """How many of ``start``, ``start + interval``, ... are on or before ``end``.

    Each value is ``start`` plus a whole number of intervals (not the previous
    value plus one), so a month step from the 31st gives the last day of each
    shorter month and the 31st again where there is one. Worked out with
    integer arithmetic only: nothing is built.
    """
    # A date is midnight of that day, so dates and times share one path.
    start = start if isinstance(start, datetime) else datetime.combine(start, time())
    end = end if isinstance(end, datetime) else datetime.combine(end, time())
    if unit in _MONTHS:
        step = amount * _MONTHS[unit]
        months = (end.year - start.year) * 12 + end.month - start.month
        last = months // step
        candidate = _add_months(start, last * step)
        return last + 1 if candidate is not None and candidate <= end else last
    delta = end - start
    micros = (delta.days * 86_400 + delta.seconds) * 1_000_000 + delta.microseconds
    return micros // (amount * _MICROS[unit]) + 1


@dataclass
class _Plan:
    """A checked config: what to build and how many rows it makes."""

    op: GenerateRowsOperation
    dtype: PolarsDataType


def _plan_numbers(config: dict[str, Any], column: str) -> _Plan:
    start = _number(config.get("start", DEFAULT_START), "Start")
    end = _number(config.get("end", DEFAULT_END), "End")
    step = _number(config.get("step", DEFAULT_STEP), "Step")
    if step == 0:
        raise _ConfigError("Step cannot be 0")
    if start != end and (end > start) != (step > 0):
        if step > 0:
            raise _ConfigError(
                "Step is positive but End is less than Start, so the sequence never reaches "
                "End. Use a negative step to count down"
            )
        raise _ConfigError(
            "Step is negative but End is greater than Start, so the sequence never reaches "
            "End. Use a positive step to count up"
        )

    integer = all(isinstance(v, int) for v in (start, end, step))
    last: float | None = None
    if integer:
        assert isinstance(start, int) and isinstance(end, int) and isinstance(step, int)
        count = (end - start) // step + 1
    else:
        steps = (end - start) / step
        if not math.isfinite(steps):
            raise _too_many(None)
        nearest = round(steps)
        if abs(steps - nearest) <= _LAND_TOLERANCE * max(1.0, abs(steps)):
            count = nearest + 1
            last = float(end)
        else:
            count = math.floor(steps) + 1
    if count > MAX_ROWS:
        raise _too_many(count)

    op = GenerateRowsOperation(
        kind="number",
        column=column,
        count=count,
        start=start,
        end=end,
        step=step,
        integer=integer,
        last=last,
    )
    return _Plan(op, PolarsDataType.INT64 if integer else PolarsDataType.FLOAT64)


def _plan_moments(config: dict[str, Any], kind: GenerateRowsKind, column: str) -> _Plan:
    start = _moment(config.get("start"), kind, "Start")
    end = _moment(config.get("end"), kind, "End")
    amount, unit = _interval(config.get("step", DEFAULT_INTERVAL), kind)
    if end < start:
        raise _ConfigError("End is before Start. Dates and times count up only, so swap them")
    count = _moment_count(start, end, amount, unit)
    if count > MAX_ROWS:
        raise _too_many(count)
    op = GenerateRowsOperation(
        kind=kind,
        column=column,
        count=count,
        start=start,
        end=end,
        interval=f"{amount}{unit}",
    )
    return _Plan(op, _SCHEMA_TYPES[kind])


def _plan(config: dict[str, Any]) -> _Plan:
    """Check the config and work out the rows. Raises _ConfigError for the first
    problem."""
    kind = config.get("kind", DEFAULT_KIND)
    if kind not in GENERATE_ROWS_KINDS:
        raise _ConfigError(
            f"Kind '{kind}' is not known. Use one of: {', '.join(GENERATE_ROWS_KINDS)}"
        )

    column = config.get("columnName", DEFAULT_COLUMN_NAME)
    if not isinstance(column, str) or not column.strip():
        raise _ConfigError("Enter a name for the new column")
    if len(column) > MAX_NAME_CHARS:
        raise _ConfigError(f"The column name is longer than {MAX_NAME_CHARS} characters")

    if kind == "number":
        return _plan_numbers(config, column)
    return _plan_moments(config, kind, column)


def plan(config: dict[str, Any]) -> _Plan:
    """Check the config and work out the rows. Raises ToolError naming the
    first problem."""
    try:
        return _plan(config)
    except _ConfigError as exc:
        raise ToolError(f"Generate Rows: {exc}") from None


@register_tool("GenerateRows")
class GenerateRowsTool(BaseTool):
    """
    One column of evenly spaced numbers, dates or date-times, with no input.

    Config:
    - kind: "number" (default), "date" or "datetime"
    - start, end: numbers for "number"; "YYYY-MM-DD" text for "date";
      "YYYY-MM-DDTHH:MM" or "YYYY-MM-DDTHH:MM:SS" text for "datetime" (no
      time zone)
    - step: for numbers a non-zero number, negative to count down (default
      1); for dates and times one whole number from 1 to 99999 and a unit: d,
      w, mo, q or y, and for datetime also h, m or s (default "1d")
    - columnName: the column's name (default "Value")

    The end is included when the sequence lands on it. Numbers are Int64 when
    start, end and step are all whole numbers, otherwise Float64, and each is
    start + i * step (no drift from repeated addition). A month, quarter or
    year step from a day the month lacks gives that month's last day.

    The row count is worked out before anything is built, and more than
    10,000,000 rows is an error.

    Example (start 1, end 10, step 3):
        Value: 1, 4, 7, 10
    """

    def is_blocking(self, config: dict[str, Any] | None = None) -> bool:
        """The rows come from the config; nothing upstream to wait for."""
        return False

    @classmethod
    def config_model(cls) -> type[GenerateRowsToolConfig]:
        return GenerateRowsToolConfig

    def cache_keys(self, config: dict[str, Any]) -> dict[str, Any]:
        return {
            "kind": config.get("kind", DEFAULT_KIND),
            "start": config.get("start", DEFAULT_START),
            "end": config.get("end", DEFAULT_END),
            "step": config.get("step"),
            "columnName": config.get("columnName", DEFAULT_COLUMN_NAME),
        }

    async def execute(
        self, config: dict[str, Any], inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]]
    ) -> dict[str, pl.LazyFrame]:
        """Build the rows as a LazyFrame."""
        return {CommonSockets.OUTPUT: plan(config).op.execute()}

    async def get_output_schema(
        self, config: dict[str, Any], input_schemas: dict[str, DataSchema | list[DataSchema]]
    ) -> dict[str, DataSchema]:
        """The schema and row count come from the config alone."""
        checked = plan(config)
        column = ColumnSchema(name=checked.op.column, dtype=checked.dtype, nullable=False)
        return {
            CommonSockets.OUTPUT: DataSchema(
                columns=[column], row_count=checked.op.count, file_size_bytes=None
            )
        }

    async def validate_config(self, config: dict[str, Any]) -> list[str]:
        """The first problem in the config, if any."""
        try:
            _plan(config)
        except _ConfigError as exc:
            return [str(exc)]
        return []

    def to_python_code(
        self,
        tool_id: str,
        config: dict[str, Any],
        input_vars: dict[str, str | list[str]],
    ) -> tuple[list[str], dict[str, str]]:
        """Generate Python code that builds the same rows."""
        from app.domain.workflow.code_generator import PythonCodeGenerator

        output_var = f"df_{PythonCodeGenerator.sanitize_var_name(tool_id)}"
        return (plan(config).op.to_code(output_var), {CommonSockets.OUTPUT: output_var})
