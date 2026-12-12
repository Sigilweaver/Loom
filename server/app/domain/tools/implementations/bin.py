"""Bin tool implementation - Say which bin or tile each row's number falls in."""

import math
from itertools import pairwise
from typing import Any

import polars as pl
from pydantic import BaseModel, ConfigDict, Field

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.base import BaseTool
from app.domain.tools.expr_builder import (
    BIN_MAX_BINS,
    BIN_METHODS,
    BIN_OUTPUTS,
    BinMethod,
    BinOperation,
    BinOutput,
)
from app.domain.tools.registry import register_tool
from app.domain.tools.sockets import CommonSockets
from app.utils.columns import resolve_column_name
from app.utils.errors import ToolError
from app.utils.type_mapping import polars_dtype_to_model

DEFAULT_METHOD: BinMethod = "equalWidth"
DEFAULT_COUNT = 4
DEFAULT_OUTPUT: BinOutput = "number"
DEFAULT_OUTPUT_COLUMN = "Bin"

_NUMERIC_DTYPES = {
    PolarsDataType.INT8,
    PolarsDataType.INT16,
    PolarsDataType.INT32,
    PolarsDataType.INT64,
    PolarsDataType.UINT8,
    PolarsDataType.UINT16,
    PolarsDataType.UINT32,
    PolarsDataType.UINT64,
    PolarsDataType.FLOAT32,
    PolarsDataType.FLOAT64,
    PolarsDataType.DECIMAL,
}


class BinToolConfig(BaseModel):
    """Typed config for Bin. Defaults match Studio's defaultConfig."""

    model_config = ConfigDict(extra="allow")

    column: str = ""
    method: BinMethod = DEFAULT_METHOD
    count: int = DEFAULT_COUNT
    breaks: list[float] = Field(default_factory=list)
    groupBy: list[str] = Field(default_factory=list)
    output: BinOutput = DEFAULT_OUTPUT
    outputColumn: str = DEFAULT_OUTPUT_COLUMN
    leftClosed: bool = False


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_finite_number(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return False
    try:
        return math.isfinite(float(value))
    except OverflowError:  # an int too large for a float
        return False


@register_tool("Bin")
class BinTool(BaseTool):
    """
    Add a column with the bin or tile each row's number falls in.

    Config:
    - column: str - the number column to bin (required)
    - method: "equalWidth" (default) - ``count`` bins of equal width from the
      smallest to the largest value; "quantile" - ``count`` tiles with about the
      same number of rows (equal values share a tile, so some tiles can be
      empty when values repeat); "breaks" - bins between the given break points
    - count: int - bins or tiles for equalWidth and quantile (default 4, 1 to 1000)
    - breaks: list[number] - strictly ascending break points for "breaks". N
      breaks make N + 1 bins: values up to the first break are bin 1, values
      past the last are bin N + 1.
    - groupBy: list[str] - equalWidth and quantile bins are computed within
      each group (empty: the whole table). Not used by "breaks".
    - output: "number" (default) - the 1-based bin number; "label" - the bin's
      interval as text, such as ``(0, 10]``
    - outputColumn: str - name of the new column (default "Bin")
    - leftClosed: bool - bins include their left edge, ``[a, b)``, instead of
      their right edge, ``(a, b]`` (default false)

    Nulls stay null. NaN gets a null bin, and so do infinite values for
    equalWidth. Every input row and column is kept, in the input order, and the
    new column is added at the end.

    Example (method breaks, breaks [0, 10]):
        Input:  x          Output: x  | Bin
                -5                 -5 | 1
                10                 10 | 2
                12                 12 | 3
    """

    def is_blocking(self, config: dict[str, Any] | None = None) -> bool:
        """Equal width and quantile bins need every value first; breaks do not."""
        method = (config or {}).get("method", DEFAULT_METHOD)
        return bool(method != "breaks")

    @classmethod
    def config_model(cls) -> type[BinToolConfig]:
        return BinToolConfig

    def cache_keys(self, config: dict[str, Any]) -> dict[str, Any]:
        return {
            "column": config.get("column", ""),
            "method": config.get("method", DEFAULT_METHOD),
            "count": config.get("count", DEFAULT_COUNT),
            "breaks": config.get("breaks", []),
            "groupBy": config.get("groupBy", []),
            "output": config.get("output", DEFAULT_OUTPUT),
            "outputColumn": config.get("outputColumn", DEFAULT_OUTPUT_COLUMN),
            "leftClosed": config.get("leftClosed", False),
        }

    @staticmethod
    def _build_operation(config: dict[str, Any]) -> BinOperation:
        """Build the operation from a validated config."""
        method = config.get("method", DEFAULT_METHOD)
        return BinOperation(
            column=str(config.get("column", "")),
            method=method,
            count=int(config.get("count", DEFAULT_COUNT)),
            breaks=list(config.get("breaks", [])) if method == "breaks" else [],
            group_by=[str(c) for c in config.get("groupBy", [])] if method != "breaks" else [],
            output=config.get("output", DEFAULT_OUTPUT),
            output_column=str(config.get("outputColumn", DEFAULT_OUTPUT_COLUMN)),
            left_closed=bool(config.get("leftClosed", False)),
        )

    @staticmethod
    def _single_input(inputs: dict[str, Any], what: str) -> Any:
        if CommonSockets.INPUT not in inputs:
            raise ToolError(
                f"Bin tool has no {what} on socket 'input'. Connect an upstream tool to "
                "its 'input' socket."
            )
        data = inputs[CommonSockets.INPUT]
        if isinstance(data, list):
            raise ToolError(
                "Bin tool accepts a single input, but several are connected. Combine them "
                "first, for example with a Union tool."
            )
        return data

    async def _raise_if_invalid(self, config: dict[str, Any]) -> None:
        errors = await self.validate_config(config)
        if errors:
            raise ToolError(f"Bin: {errors[0]}")

    @staticmethod
    def _resolve_columns(
        config: dict[str, Any], dtypes: dict[str, PolarsDataType]
    ) -> dict[str, Any]:
        """Resolve column names against the input and check them.

        Returns a copy of the config with names in the input's casing. Raises
        ToolError for a missing column, a column that is not a number, a group
        column that is the binned column, or a new column name the input has.
        """
        available = list(dtypes)

        def resolve(name: str, what: str) -> str:
            column = resolve_column_name(name, available, context=f"Bin {what}")
            if column not in dtypes:
                raise ToolError(
                    f"Bin: {what} column '{name}' is not in the input. Available columns: "
                    f"{', '.join(available) or '(none)'}"
                )
            return column

        resolved = dict(config)
        column = resolve(str(config.get("column", "")), "the")
        if dtypes[column] not in _NUMERIC_DTYPES:
            raise ToolError(
                f"Bin: '{column}' holds {dtypes[column].value}, not numbers, so it cannot be "
                "binned. Choose a number column, or change its type with a Schema tool first."
            )
        resolved["column"] = column

        if config.get("method", DEFAULT_METHOD) != "breaks":
            group_by = [resolve(c, "group by") for c in config.get("groupBy", [])]
            if column in group_by:
                raise ToolError(
                    f"Bin: '{column}' is both the column to bin and a group by column. Each "
                    "group would hold one value, so remove it from the group by list."
                )
            resolved["groupBy"] = group_by

        name = config.get("outputColumn", DEFAULT_OUTPUT_COLUMN)
        if name in dtypes:
            raise ToolError(
                f"Bin would create '{name}', but the input already has a column with that "
                "name. Choose another name for the new column."
            )
        return resolved

    async def execute(
        self, config: dict[str, Any], inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]]
    ) -> dict[str, pl.LazyFrame]:
        """Add the bin column."""
        lf: pl.LazyFrame = self._single_input(inputs, "input connected")
        await self._raise_if_invalid(config)

        schema = lf.collect_schema()
        dtypes = {name: polars_dtype_to_model(dtype) for name, dtype in schema.items()}
        op = self._build_operation(self._resolve_columns(config, dtypes))
        return {CommonSockets.OUTPUT: op.execute(lf)}

    async def get_output_schema(
        self, config: dict[str, Any], input_schemas: dict[str, DataSchema | list[DataSchema]]
    ) -> dict[str, DataSchema]:
        """The input's columns plus the bin column; the same rows."""
        input_schema: DataSchema = self._single_input(input_schemas, "input schema")
        await self._raise_if_invalid(config)

        dtypes = {c.name: c.dtype for c in input_schema.columns}
        op = self._build_operation(self._resolve_columns(config, dtypes))
        dtype = PolarsDataType.STRING if op.output == "label" else PolarsDataType.UINT32
        return {
            CommonSockets.OUTPUT: DataSchema(
                columns=[
                    *input_schema.columns,
                    ColumnSchema(name=op.output_column, dtype=dtype, nullable=True),
                ],
                row_count=input_schema.row_count,  # Same rows, one more column
                file_size_bytes=None,
            )
        }

    async def validate_config(self, config: dict[str, Any]) -> list[str]:
        """Validate the config. Column names and types need the input schema and
        are checked by get_output_schema and execute."""
        return self._config_errors(config)

    def _config_errors(self, config: dict[str, Any]) -> list[str]:
        errors: list[str] = []

        column = config.get("column", "")
        if not isinstance(column, str) or not column.strip():
            errors.append("Choose the number column to bin")

        method = config.get("method", DEFAULT_METHOD)
        if method not in BIN_METHODS:
            errors.append(f"Unknown method '{method}'. Must be one of: {', '.join(BIN_METHODS)}")

        if method == "breaks":
            errors.extend(self._breaks_errors(config.get("breaks", [])))
        else:
            count = config.get("count", DEFAULT_COUNT)
            if not _is_int(count) or not 1 <= count <= BIN_MAX_BINS:
                errors.append(f"The number of bins must be a whole number from 1 to {BIN_MAX_BINS}")

        group_by = config.get("groupBy", [])
        if not isinstance(group_by, list) or not all(
            isinstance(c, str) and c.strip() for c in group_by
        ):
            errors.append("'groupBy' must be a list of column names")
        else:
            for name in sorted({c for c in group_by if group_by.count(c) > 1}):
                errors.append(f"Group by column '{name}' is listed more than once")
            if method != "breaks" and isinstance(column, str) and column in group_by:
                errors.append(
                    f"'{column}' is both the column to bin and a group by column. Each group "
                    "would hold one value, so remove it from the group by list"
                )

        output = config.get("output", DEFAULT_OUTPUT)
        if output not in BIN_OUTPUTS:
            errors.append(f"Unknown output '{output}'. Must be one of: {', '.join(BIN_OUTPUTS)}")

        name = config.get("outputColumn", DEFAULT_OUTPUT_COLUMN)
        if not isinstance(name, str) or not name.strip():
            errors.append("Enter a name for the new column")

        if not isinstance(config.get("leftClosed", False), bool):
            errors.append("'leftClosed' must be true or false")

        return errors

    @staticmethod
    def _breaks_errors(breaks: Any) -> list[str]:
        if not isinstance(breaks, list):
            return ["'breaks' must be a list of numbers"]
        if not breaks:
            return ["Enter at least one break point"]
        if len(breaks) >= BIN_MAX_BINS:
            return [
                f"Enter at most {BIN_MAX_BINS - 1} break points (they make one more bin "
                "than there are breaks)"
            ]
        bad = [b for b in breaks if not _is_finite_number(b)]
        if bad:
            return [f"Break point {bad[0]!r} is not a number. Enter numbers only"]
        for lo, hi in pairwise(breaks):
            if not lo < hi:
                return [
                    f"Break points must go up from left to right with no repeats, but "
                    f"{lo!r} is followed by {hi!r}"
                ]
        return []

    def to_python_code(
        self,
        tool_id: str,
        config: dict[str, Any],
        input_vars: dict[str, str | list[str]],
    ) -> tuple[list[str], dict[str, str]]:
        """Generate Python code for the Bin tool."""
        from app.domain.workflow.code_generator import PythonCodeGenerator

        input_var = self._get_input_var(input_vars.get(CommonSockets.INPUT))
        output_var = f"df_{PythonCodeGenerator.sanitize_var_name(tool_id)}"

        errors = self._config_errors(config)
        if errors:
            raise ToolError(f"Bin: {errors[0]}")
        op = self._build_operation(config)
        lines = op.to_code(input_var, output_var)

        return (lines, {CommonSockets.OUTPUT: output_var})
