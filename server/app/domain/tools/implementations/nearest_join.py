"""Nearest Join tool - match each left row to the nearest right row by an ordered key."""

import math
from typing import Any

import polars as pl
from pydantic import BaseModel, ConfigDict, Field

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.base import BaseTool
from app.domain.tools.expr_builder import (
    NEAREST_JOIN_DIRECTIONS,
    NEAREST_JOIN_MAX_TOLERANCE_DAYS,
    NearestJoinDirection,
    NearestJoinOperation,
    nearest_duration_microseconds,
)
from app.domain.tools.registry import register_tool
from app.domain.tools.sockets import CommonSockets, JoinSockets
from app.utils.columns import resolve_column_name
from app.utils.errors import ToolError
from app.utils.type_mapping import polars_dtype_to_model

DEFAULT_DIRECTION: NearestJoinDirection = "backward"
DEFAULT_SUFFIX = "_right"

_INTEGER_DTYPES = {
    PolarsDataType.INT8,
    PolarsDataType.INT16,
    PolarsDataType.INT32,
    PolarsDataType.INT64,
    PolarsDataType.UINT8,
    PolarsDataType.UINT16,
    PolarsDataType.UINT32,
    PolarsDataType.UINT64,
}
_NUMBER_DTYPES = _INTEGER_DTYPES | {
    PolarsDataType.FLOAT32,
    PolarsDataType.FLOAT64,
    PolarsDataType.DECIMAL,
}

# What a key column can hold, and how each kind is named in messages.
_KEY_KINDS: dict[PolarsDataType, str] = {
    **dict.fromkeys(_NUMBER_DTYPES, "numbers"),
    PolarsDataType.DATE: "dates",
    PolarsDataType.DATETIME: "date-times",
    PolarsDataType.DURATION: "durations",
}

_MAX_TOLERANCE_MICROSECONDS = NEAREST_JOIN_MAX_TOLERANCE_DAYS * 86_400_000_000
_DURATION_HELP = (
    "a whole number and a unit, such as 30m, 2h, 1d or 1h30m (units: w, d, h, m, s, ms, us)"
)


class NearestJoinToolConfig(BaseModel):
    """Typed config for Nearest Join. Defaults match Studio's defaultConfig."""

    model_config = ConfigDict(extra="allow")

    leftOn: str = ""
    rightOn: str = ""
    byLeft: list[str] = Field(default_factory=list)
    byRight: list[str] = Field(default_factory=list)
    direction: NearestJoinDirection = DEFAULT_DIRECTION
    tolerance: float | str | None = None
    allowExactMatches: bool = True
    rightSuffix: str = DEFAULT_SUFFIX


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def _model_dtype(dtype: pl.DataType) -> PolarsDataType:
    return polars_dtype_to_model(dtype)


@register_tool("NearestJoin")
class NearestJoinTool(BaseTool):
    """
    Match each left row to the right row whose key is nearest to it.

    Inputs:
        input-left: rows to match (every one is kept, in order)
        input-right: rows to match them to

    Outputs:
        output: the left rows with the matched right row's columns

    Config:
        leftOn, rightOn: the ordered key on each side (number, date, date-time
            or duration; both sides must be the same kind)
        byLeft, byRight: optional pairs of columns that must be equal, like
            Join's keys
        direction: 'backward' (default: the last right key at or before the
            left key), 'forward' (the first at or after) or 'nearest' (the
            closest either way; on a tie between an earlier and a later key,
            the later)
        tolerance: optional largest distance between the keys: a number for
            number keys, a duration such as '30m', '2h' or '1d' for date,
            date-time and duration keys
        allowExactMatches: whether equal keys match (default true)
        rightSuffix: added to right columns whose names clash with the left
            (default '_right')

    Every left row appears exactly once, in its input order; a left row with
    no match (or a null key) gets nulls in the right columns. When several
    right rows have the matched key, the first of them in the right input is
    used. Right rows with a null key or match value never match. The right
    key column is kept; the right match columns are not (they equal the left
    ones).

    Example (direction backward):
        Left:  time | price        Right: time | rate
               10   | 5                   8    | 1.1
               15   | 6                   12   | 1.2
        Output: time | price | time_right | rate
                10   | 5     | 8          | 1.1
                15   | 6     | 12         | 1.2
    """

    def is_blocking(self, config: dict[str, Any] | None = None) -> bool:
        """Every right row has to be read before any left row can be matched."""
        return True

    @classmethod
    def config_model(cls) -> type[NearestJoinToolConfig]:
        return NearestJoinToolConfig

    def cache_keys(self, config: dict[str, Any]) -> dict[str, Any]:
        return {
            "leftOn": config.get("leftOn", ""),
            "rightOn": config.get("rightOn", ""),
            "byLeft": config.get("byLeft", []),
            "byRight": config.get("byRight", []),
            "direction": config.get("direction", DEFAULT_DIRECTION),
            "tolerance": config.get("tolerance"),
            "allowExactMatches": config.get("allowExactMatches", True),
            "rightSuffix": config.get("rightSuffix", DEFAULT_SUFFIX),
        }

    @staticmethod
    def _build_operation(config: dict[str, Any]) -> NearestJoinOperation:
        """Build the operation from a validated config."""
        return NearestJoinOperation(
            left_on=str(config.get("leftOn", "")),
            right_on=str(config.get("rightOn", "")),
            by_left=[str(c) for c in config.get("byLeft", [])],
            by_right=[str(c) for c in config.get("byRight", [])],
            direction=config.get("direction", DEFAULT_DIRECTION),
            tolerance=config.get("tolerance"),
            allow_exact_matches=bool(config.get("allowExactMatches", True)),
            right_suffix=str(config.get("rightSuffix", DEFAULT_SUFFIX)),
        )

    @staticmethod
    def _side(inputs: dict[str, Any], socket: str, what: str) -> Any:
        side = "left" if socket == JoinSockets.INPUT_LEFT else "right"
        letter = "L" if side == "left" else "R"
        data = inputs.get(socket)
        if data is None or (isinstance(data, list) and not data):
            raise ToolError(
                f"Nearest Join has no {what} on socket '{socket}'. Connect the {side} data to "
                f"its {letter} socket."
            )
        if isinstance(data, list):
            if len(data) != 1:
                raise ToolError(
                    f"Nearest Join accepts one {side} input, but {len(data)} are connected. "
                    "Combine them first, for example with a Concatenate tool."
                )
            data = data[0]
        return data

    async def _raise_if_invalid(self, config: dict[str, Any]) -> None:
        errors = self._config_errors(config)
        if errors:
            raise ToolError(f"Nearest Join: {errors[0]}")

    @staticmethod
    def _resolve_columns(
        config: dict[str, Any],
        left: dict[str, PolarsDataType],
        right: dict[str, PolarsDataType],
    ) -> dict[str, Any]:
        """Resolve column names against the inputs (case-insensitively, as Join
        does) and check that they exist and that the types fit.

        Returns a copy of the config with names in the inputs' casing.
        """

        def resolve(name: str, dtypes: dict[str, PolarsDataType], what: str, side: str) -> str:
            available = list(dtypes)
            column = resolve_column_name(name, available, context=f"Nearest Join {what}")
            if column not in dtypes:
                raise ToolError(
                    f"Nearest Join: {what} column '{name}' is not in the {side} input. "
                    f"Available columns: {', '.join(available) or '(none)'}"
                )
            return column

        left_on = resolve(config["leftOn"], left, "left key", "left")
        right_on = resolve(config["rightOn"], right, "right key", "right")
        for column, dtypes in ((left_on, left), (right_on, right)):
            if dtypes[column] not in _KEY_KINDS:
                raise ToolError(
                    f"Nearest Join: key column '{column}' holds {dtypes[column].value}. A key "
                    "must be a number, date, date-time or duration column. Change its type "
                    "with a Schema tool first."
                )
        left_kind, right_kind = _KEY_KINDS[left[left_on]], _KEY_KINDS[right[right_on]]
        if left_kind != right_kind:
            raise ToolError(
                f"Nearest Join: key columns '{left_on}' ({left[left_on].value}) and "
                f"'{right_on}' ({right[right_on].value}) cannot be compared. Both must be "
                "numbers, dates, date-times or durations. Change one with a Schema tool first."
            )

        tolerance = config.get("tolerance")
        if tolerance is not None:
            if left_kind == "numbers" and not _is_number(tolerance):
                raise ToolError(
                    f"Nearest Join: the keys are numbers, so the tolerance must be a number "
                    f"such as 5 or 0.5, not '{tolerance}'."
                )
            if left_kind != "numbers" and not isinstance(tolerance, str):
                raise ToolError(
                    f"Nearest Join: the keys are {left_kind}, so the tolerance must be a "
                    f"duration such as 30m, 2h or 1d, not {tolerance}."
                )

        by_left = [resolve(c, left, "left match", "left") for c in config.get("byLeft", [])]
        by_right = [resolve(c, right, "right match", "right") for c in config.get("byRight", [])]
        if left_on in by_left or right_on in by_right:
            column = left_on if left_on in by_left else right_on
            raise ToolError(
                f"Nearest Join: '{column}' is both a key and a match column. Remove it from "
                "the match columns."
            )
        for lc, rc in zip(by_left, by_right, strict=True):
            a, b = left[lc], right[rc]
            if a != b and not (a in _INTEGER_DTYPES and b in _INTEGER_DTYPES):
                raise ToolError(
                    f"Nearest Join: match columns '{lc}' ({a.value}) and '{rc}' ({b.value}) "
                    "have different types. Change one with a Schema tool first."
                )

        return {
            **config,
            "leftOn": left_on,
            "rightOn": right_on,
            "byLeft": by_left,
            "byRight": by_right,
        }

    @staticmethod
    def _output_columns(
        config: dict[str, Any], left: DataSchema, right: DataSchema
    ) -> list[ColumnSchema]:
        """The left columns, then the right ones except the match columns, with
        the suffix on clashing names. Raises ToolError on a duplicate name."""
        suffix = config.get("rightSuffix", DEFAULT_SUFFIX)
        left_names = {c.name for c in left.columns}
        by_right = set(config.get("byRight", []))
        columns = list(left.columns)
        for col in right.columns:
            if col.name in by_right:
                continue
            name = col.name + suffix if col.name in left_names else col.name
            columns.append(ColumnSchema(name=name, dtype=col.dtype, nullable=True))

        seen: set[str] = set()
        for col in columns:
            if col.name in seen:
                raise ToolError(
                    f"Nearest Join: the output would have two columns named '{col.name}'. "
                    "Change the right suffix, or rename one of the columns first."
                )
            seen.add(col.name)
        return columns

    @staticmethod
    def _check_polars_types(config: dict[str, Any], left: pl.Schema, right: pl.Schema) -> None:
        """Checks that need the full Polars types (time zones and units)."""
        a, b = left[config["leftOn"]], right[config["rightOn"]]
        if isinstance(a, pl.Datetime) and isinstance(b, pl.Datetime) and a.time_zone != b.time_zone:
            raise ToolError(
                f"Nearest Join: key columns '{config['leftOn']}' and '{config['rightOn']}' are "
                f"in different time zones ({a.time_zone or 'none'} and {b.time_zone or 'none'}). "
                "Put them in the same time zone first."
            )
        for lc, rc in zip(config["byLeft"], config["byRight"], strict=True):
            a, b = left[lc], right[rc]
            if a != b and not (a.is_integer() and b.is_integer()):
                raise ToolError(
                    f"Nearest Join: match columns '{lc}' ({a}) and '{rc}' ({b}) have different "
                    "types. Change one with a Schema tool first."
                )

    async def execute(
        self,
        config: dict[str, Any],
        inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]],
    ) -> dict[str, pl.LazyFrame]:
        """Match the rows."""
        left_lf: pl.LazyFrame = self._side(inputs, JoinSockets.INPUT_LEFT, "input connected")
        right_lf: pl.LazyFrame = self._side(inputs, JoinSockets.INPUT_RIGHT, "input connected")
        await self._raise_if_invalid(config)

        left_schema = left_lf.collect_schema()
        right_schema = right_lf.collect_schema()
        left_dtypes = {n: _model_dtype(t) for n, t in left_schema.items()}
        right_dtypes = {n: _model_dtype(t) for n, t in right_schema.items()}
        resolved = self._resolve_columns(config, left_dtypes, right_dtypes)
        self._check_polars_types(resolved, left_schema, right_schema)
        self._output_columns(
            resolved,
            DataSchema(columns=_columns(left_dtypes)),
            DataSchema(columns=_columns(right_dtypes)),
        )

        op = self._build_operation(resolved)
        return {CommonSockets.OUTPUT: op.execute(left_lf, right_lf)}

    async def get_output_schema(
        self,
        config: dict[str, Any],
        input_schemas: dict[str, DataSchema | list[DataSchema]],
    ) -> dict[str, DataSchema]:
        """The left columns, then the right ones; one row per left row."""
        left: DataSchema = self._side(input_schemas, JoinSockets.INPUT_LEFT, "input schema")
        right: DataSchema = self._side(input_schemas, JoinSockets.INPUT_RIGHT, "input schema")
        await self._raise_if_invalid(config)

        resolved = self._resolve_columns(
            config,
            {c.name: c.dtype for c in left.columns},
            {c.name: c.dtype for c in right.columns},
        )
        return {
            CommonSockets.OUTPUT: DataSchema(
                columns=self._output_columns(resolved, left, right),
                row_count=left.row_count,
                file_size_bytes=None,
            )
        }

    async def validate_config(self, config: dict[str, Any]) -> list[str]:
        """Validate the config. Column names and types need the input schemas
        and are checked by get_output_schema and execute."""
        return self._config_errors(config)

    def _config_errors(self, config: dict[str, Any]) -> list[str]:
        errors: list[str] = []

        for key, side in (("leftOn", "left"), ("rightOn", "right")):
            value = config.get(key, "")
            if not isinstance(value, str) or not value.strip():
                errors.append(f"Choose the {side} key column")

        pairs_ok = True
        for key, side in (("byLeft", "left"), ("byRight", "right")):
            value = config.get(key, [])
            if not isinstance(value, list) or not all(
                isinstance(c, str) and c.strip() for c in value
            ):
                errors.append(f"'{key}' must be a list of column names")
                pairs_ok = False
                continue
            for name in sorted({c for c in value if value.count(c) > 1}):
                errors.append(f"{side.capitalize()} match column '{name}' is listed more than once")
            on = config.get("leftOn" if side == "left" else "rightOn")
            if isinstance(on, str) and on in value:
                errors.append(
                    f"'{on}' is both the {side} key and a {side} match column. Remove it from "
                    "the match columns"
                )
        if pairs_ok:
            n_left, n_right = len(config.get("byLeft", [])), len(config.get("byRight", []))
            if n_left != n_right:
                errors.append(
                    f"Match columns come in pairs, but there are {n_left} on the left and "
                    f"{n_right} on the right"
                )

        direction = config.get("direction", DEFAULT_DIRECTION)
        if direction not in NEAREST_JOIN_DIRECTIONS:
            errors.append(
                f"Unknown direction '{direction}'. Must be one of: "
                f"{', '.join(NEAREST_JOIN_DIRECTIONS)}"
            )

        tolerance = config.get("tolerance")
        if tolerance is None:
            pass
        elif _is_number(tolerance):
            if not math.isfinite(tolerance) or tolerance < 0:
                errors.append("Tolerance must be a number of 0 or more")
        elif isinstance(tolerance, str):
            length = nearest_duration_microseconds(tolerance)
            if length is None:
                errors.append(f"Tolerance '{tolerance}' is not a duration. Write {_DURATION_HELP}")
            elif length > _MAX_TOLERANCE_MICROSECONDS:
                errors.append(
                    f"Tolerance '{tolerance}' is too long. It can be at most "
                    f"{NEAREST_JOIN_MAX_TOLERANCE_DAYS} days"
                )
        else:
            errors.append(
                "Tolerance must be empty, a number (for number keys) or a duration such as "
                "30m, 2h or 1d (for date, date-time and duration keys)"
            )

        if not isinstance(config.get("allowExactMatches", True), bool):
            errors.append("'allowExactMatches' must be true or false")
        if not isinstance(config.get("rightSuffix", DEFAULT_SUFFIX), str):
            errors.append("'rightSuffix' must be text")

        return errors

    def to_python_code(
        self,
        tool_id: str,
        config: dict[str, Any],
        input_vars: dict[str, str | list[str]],
    ) -> tuple[list[str], dict[str, str]]:
        """Generate Python code for the Nearest Join tool."""
        from app.domain.workflow.code_generator import PythonCodeGenerator

        left_var = self._get_input_var(input_vars.get(JoinSockets.INPUT_LEFT), "df_left")
        right_var = self._get_input_var(input_vars.get(JoinSockets.INPUT_RIGHT), "df_right")
        output_var = f"df_{PythonCodeGenerator.sanitize_var_name(tool_id)}"

        errors = self._config_errors(config)
        if errors:
            raise ToolError(f"Nearest Join: {errors[0]}")
        op = self._build_operation(config)
        lines = op.to_code(left_var, right_var, output_var)

        return (lines, {CommonSockets.OUTPUT: output_var})


def _columns(dtypes: dict[str, PolarsDataType]) -> list[ColumnSchema]:
    return [ColumnSchema(name=n, dtype=t, nullable=True) for n, t in dtypes.items()]
