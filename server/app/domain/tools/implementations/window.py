"""Window tool implementation - Running totals, lag/lead, rank and moving windows."""

from typing import Any

import polars as pl
from pydantic import BaseModel, ConfigDict, Field

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.base import BaseTool
from app.domain.tools.expr_builder import (
    COLUMNLESS_WINDOW_FUNCTIONS,
    NUMERIC_WINDOW_FUNCTIONS,
    WINDOW_FUNCTIONS,
    WINDOW_RANK_METHODS,
    WindowCalculation,
    WindowFunction,
    WindowOperation,
    WindowOrder,
    WindowRankMethod,
)
from app.domain.tools.registry import register_tool
from app.domain.tools.sockets import CommonSockets
from app.utils.columns import resolve_column_name
from app.utils.errors import ToolError
from app.utils.type_mapping import MODEL_TO_POLARS, polars_dtype_to_model

DEFAULT_OFFSET = 1
DEFAULT_METHOD: WindowRankMethod = "min"
DEFAULT_WINDOW_SIZE = 3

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
# Types that cannot be put in order, so cannot be ranked or ordered by.
_UNORDERABLE_DTYPES = {PolarsDataType.LIST, PolarsDataType.STRUCT}
# Categorical columns are also refused for rank: change them to text first.
_UNRANKABLE_DTYPES = _UNORDERABLE_DTYPES | {PolarsDataType.CATEGORICAL}

_FUNCTION_LABELS: dict[str, str] = {
    "running_sum": "Running total",
    "running_mean": "Running average",
    "running_count": "Running count",
    "row_number": "Row number",
    "lag": "Previous value",
    "lead": "Next value",
    "rank": "Rank",
    "moving_average": "Moving average",
    "moving_sum": "Moving total",
}


class WindowOrderConfig(BaseModel):
    """One order-by key. Unknown keys are rejected."""

    model_config = ConfigDict(extra="forbid")

    column: str = Field(..., min_length=1)
    descending: bool = False


class WindowCalculationConfig(BaseModel):
    """One calculation. Unknown keys are rejected, so a drifted key such as
    ``window`` for ``window_size`` is an error rather than silently ignored."""

    model_config = ConfigDict(extra="forbid")

    function: WindowFunction
    output_name: str = Field(..., min_length=1)
    column: str = ""
    offset: int = DEFAULT_OFFSET
    method: WindowRankMethod = DEFAULT_METHOD
    descending: bool = False
    window_size: int = DEFAULT_WINDOW_SIZE
    min_periods: int | None = None


class WindowToolConfig(BaseModel):
    """Typed config for Window. Defaults match Studio's defaultConfig."""

    model_config = ConfigDict(extra="allow")

    group_by: list[str] = Field(default_factory=list)
    order_by: list[WindowOrderConfig] = Field(default_factory=list)
    operations: list[WindowCalculationConfig] = Field(default_factory=list)


_CALC_KEYS = set(WindowCalculationConfig.model_fields)
_ORDER_KEYS = set(WindowOrderConfig.model_fields)


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


@register_tool("Window")
class WindowTool(BaseTool):
    """
    Add columns computed over ordered rows, optionally per group.

    Config:
    - group_by: list[str] - columns that form the groups (empty: the whole table)
    - order_by: list[{column, descending}] - row order inside each group
      (empty: the input order). Nulls sort last.
    - operations: list of calculations, each with ``function``, ``column``
      (not for row_number) and ``output_name``, plus:
        - lag / lead: ``offset`` (default 1)
        - rank: ``method`` ordinal, dense or min (default min), ``descending``
        - moving_average / moving_sum: ``window_size`` (default 3) and
          ``min_periods`` (default: the window size)

    Every input row and column is kept, in the input order, and the new columns
    are added at the end.

    Example (group_by store, order_by day, running_sum of sales):
        Input:  store | day | sales
                A     | 2   | 5
                A     | 1   | 3
                B     | 1   | 4
        Output: store | day | sales | total
                A     | 2   | 5     | 8
                A     | 1   | 3     | 3
                B     | 1   | 4     | 4
    """

    def is_blocking(self, config: dict[str, Any] | None = None) -> bool:
        """A window needs every row of a group (and a sort for order_by)."""
        return True

    @classmethod
    def config_model(cls) -> type[WindowToolConfig]:
        return WindowToolConfig

    def cache_keys(self, config: dict[str, Any]) -> dict[str, Any]:
        return {
            "group_by": config.get("group_by", []),
            "order_by": config.get("order_by", []),
            "operations": config.get("operations", []),
        }

    @staticmethod
    def _build_operation(config: dict[str, Any]) -> WindowOperation:
        """Build the window operation from a validated config."""
        order_by = [
            WindowOrder(column=str(o["column"]), descending=bool(o.get("descending", False)))
            for o in config.get("order_by", [])
        ]
        calculations: list[WindowCalculation] = []
        for op in config.get("operations", []):
            min_periods = op.get("min_periods")
            calculations.append(
                WindowCalculation(
                    function=op["function"],
                    output_name=str(op["output_name"]),
                    column=str(op.get("column", "") or ""),
                    offset=int(op.get("offset", DEFAULT_OFFSET)),
                    method=op.get("method", DEFAULT_METHOD),
                    descending=bool(op.get("descending", False)),
                    window_size=int(op.get("window_size", DEFAULT_WINDOW_SIZE)),
                    min_periods=None if min_periods is None else int(min_periods),
                )
            )
        return WindowOperation(
            group_by=[str(c) for c in config.get("group_by", [])],
            order_by=order_by,
            calculations=calculations,
        )

    @staticmethod
    def _single_input(inputs: dict[str, Any], what: str) -> Any:
        if CommonSockets.INPUT not in inputs:
            raise ToolError(
                f"Window tool has no {what} on socket 'input'. Connect an upstream tool to "
                "its 'input' socket."
            )
        data = inputs[CommonSockets.INPUT]
        if isinstance(data, list):
            raise ToolError(
                "Window tool accepts a single input, but several are connected. Combine them "
                "first, for example with a Union tool."
            )
        return data

    async def _raise_if_invalid(self, config: dict[str, Any]) -> None:
        errors = await self.validate_config(config)
        if errors:
            raise ToolError(f"Window: {errors[0]}")

    @staticmethod
    def _resolve_columns(
        config: dict[str, Any], dtypes: dict[str, PolarsDataType]
    ) -> dict[str, Any]:
        """Resolve column names against the input and check them.

        Returns a copy of the config with names in the input's casing. Raises
        ToolError for a missing column, a column of the wrong type, or a new
        column name that the input already has.
        """
        available = list(dtypes)

        def resolve(name: str, what: str) -> str:
            column = resolve_column_name(name, available, context=f"Window {what}")
            if column not in dtypes:
                raise ToolError(
                    f"Window: {what} column '{name}' is not in the input. Available columns: "
                    f"{', '.join(available) or '(none)'}"
                )
            return column

        resolved = dict(config)
        resolved["group_by"] = [resolve(c, "group by") for c in config.get("group_by", [])]

        order_by: list[dict[str, Any]] = []
        for order in config.get("order_by", []):
            column = resolve(order["column"], "order by")
            if dtypes[column] in _UNORDERABLE_DTYPES:
                raise ToolError(
                    f"Window: cannot order by '{column}', which holds {dtypes[column].value}."
                )
            order_by.append({**order, "column": column})
        resolved["order_by"] = order_by

        operations: list[dict[str, Any]] = []
        for op in config.get("operations", []):
            function = op["function"]
            label = _FUNCTION_LABELS.get(function, function)
            if function in COLUMNLESS_WINDOW_FUNCTIONS:
                operations.append(dict(op))
                continue
            column = resolve(op.get("column", ""), label)
            dtype = dtypes[column]
            if function in NUMERIC_WINDOW_FUNCTIONS and dtype not in _NUMERIC_DTYPES:
                raise ToolError(
                    f"Window: {label} needs a number column, but '{column}' holds "
                    f"{dtype.value}. Change its type with a Schema tool first."
                )
            if function == "rank" and dtype in _UNRANKABLE_DTYPES:
                raise ToolError(
                    f"Window: cannot rank '{column}', which holds {dtype.value}. Change its "
                    "type with a Schema tool first."
                )
            operations.append({**op, "column": column})
        resolved["operations"] = operations

        clashes = [op["output_name"] for op in operations if op["output_name"] in dtypes]
        if clashes:
            names = ", ".join(f"'{n}'" for n in clashes)
            plural = "columns" if len(clashes) > 1 else "a column"
            raise ToolError(
                f"Window would create {names}, but the input already has {plural} with that "
                "name. Choose another name for the new column."
            )
        return resolved

    async def execute(
        self, config: dict[str, Any], inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]]
    ) -> dict[str, pl.LazyFrame]:
        """Execute the window calculations."""
        lf: pl.LazyFrame = self._single_input(inputs, "input connected")
        await self._raise_if_invalid(config)

        schema = lf.collect_schema()
        dtypes = {name: polars_dtype_to_model(dtype) for name, dtype in schema.items()}
        resolved = self._resolve_columns(config, dtypes)
        op = self._build_operation(resolved)
        return {CommonSockets.OUTPUT: op.execute(lf)}

    async def get_output_schema(
        self, config: dict[str, Any], input_schemas: dict[str, DataSchema | list[DataSchema]]
    ) -> dict[str, DataSchema]:
        """Input columns plus one column per calculation, without executing."""
        input_schema: DataSchema = self._single_input(input_schemas, "input schema")
        await self._raise_if_invalid(config)

        by_name = {c.name: c for c in input_schema.columns}
        dtypes = {c.name: c.dtype for c in input_schema.columns}
        resolved = self._resolve_columns(config, dtypes)
        op = self._build_operation(resolved)

        # Read the result types back from Polars on an empty frame of the
        # columns read, so the schema follows what execute() produces.
        sources = {
            calc.column
            for calc in op.calculations
            if calc.function not in COLUMNLESS_WINDOW_FUNCTIONS | {"lag", "lead"}
        }
        empty = pl.LazyFrame(schema={c: MODEL_TO_POLARS[dtypes[c]] for c in sources})
        empty_schema = empty.collect_schema()

        new_columns: list[ColumnSchema] = []
        for calc in op.calculations:
            if calc.function in ("lag", "lead"):
                dtype = by_name[calc.column].dtype  # same type, any type
            else:
                result = empty.select(calc.base_expr(empty_schema).alias("v")).collect_schema()
                dtype = polars_dtype_to_model(result["v"])
            new_columns.append(ColumnSchema(name=calc.output_name, dtype=dtype, nullable=True))

        return {
            CommonSockets.OUTPUT: DataSchema(
                columns=[*input_schema.columns, *new_columns],
                row_count=input_schema.row_count,  # Same rows, more columns
                file_size_bytes=None,
            )
        }

    async def validate_config(self, config: dict[str, Any]) -> list[str]:
        """Validate the config. Column names and types need the input schema and
        are checked by get_output_schema and execute."""
        return self._config_errors(config)

    def _config_errors(self, config: dict[str, Any]) -> list[str]:
        errors: list[str] = []

        group_by = config.get("group_by", [])
        if not isinstance(group_by, list) or not all(
            isinstance(c, str) and c.strip() for c in group_by
        ):
            errors.append("'group_by' must be a list of column names")
        else:
            for name in sorted({c for c in group_by if group_by.count(c) > 1}):
                errors.append(f"Group by column '{name}' is listed more than once")

        order_by = config.get("order_by", [])
        if not isinstance(order_by, list):
            errors.append("'order_by' must be a list")
            order_by = []
        seen_order: set[str] = set()
        for i, order in enumerate(order_by):
            where = f"Order by entry {i + 1}"
            if not isinstance(order, dict):
                errors.append(f"{where} must be an object")
                continue
            for key in sorted(set(order) - _ORDER_KEYS):
                errors.append(f"{where} has unknown key: '{key}'")
            column = order.get("column")
            if not isinstance(column, str) or not column.strip():
                errors.append(f"{where}: choose a column")
            elif column in seen_order:
                errors.append(f"Order by column '{column}' is listed more than once")
            else:
                seen_order.add(column)
            if "descending" in order and not isinstance(order["descending"], bool):
                errors.append(f"{where}: 'descending' must be true or false")

        operations = config.get("operations", [])
        if not isinstance(operations, list):
            errors.append("'operations' must be a list")
            return errors
        if not operations:
            errors.append("Add at least one calculation")

        seen_names: set[str] = set()
        for i, op in enumerate(operations):
            errors.extend(self._validate_calculation(i, op, seen_names))

        return errors

    @staticmethod
    def _validate_calculation(i: int, op: Any, seen_names: set[str]) -> list[str]:
        where = f"Calculation {i + 1}"
        if not isinstance(op, dict):
            return [f"{where} must be an object"]

        errors = [f"{where} has unknown key: '{key}'" for key in sorted(set(op) - _CALC_KEYS)]

        function = op.get("function")
        if function not in WINDOW_FUNCTIONS:
            errors.append(
                f"{where}: unknown function '{function}'. Must be one of: "
                f"{', '.join(WINDOW_FUNCTIONS)}"
            )
            return errors

        if function not in COLUMNLESS_WINDOW_FUNCTIONS:
            column = op.get("column", "")
            if not isinstance(column, str) or not column.strip():
                errors.append(f"{where}: choose the column for {_FUNCTION_LABELS[function]}")

        name = op.get("output_name", "")
        if not isinstance(name, str) or not name.strip():
            errors.append(f"{where}: enter a name for the new column")
        elif name in seen_names:
            errors.append(f"New column name '{name}' is used more than once")
        else:
            seen_names.add(name)

        if function in ("lag", "lead"):
            offset = op.get("offset", DEFAULT_OFFSET)
            if not _is_int(offset) or offset < 1:
                errors.append(f"{where}: offset must be a whole number of 1 or more")

        if function == "rank":
            method = op.get("method", DEFAULT_METHOD)
            if method not in WINDOW_RANK_METHODS:
                errors.append(
                    f"{where}: unknown rank method '{method}'. Must be one of: "
                    f"{', '.join(WINDOW_RANK_METHODS)}"
                )

        if "descending" in op and not isinstance(op["descending"], bool):
            errors.append(f"{where}: 'descending' must be true or false")

        if function in ("moving_average", "moving_sum"):
            size = op.get("window_size", DEFAULT_WINDOW_SIZE)
            if not _is_int(size) or size < 1:
                errors.append(f"{where}: window size must be a whole number of 1 or more")
            min_periods = op.get("min_periods")
            if min_periods is not None:
                if not _is_int(min_periods) or min_periods < 1:
                    errors.append(
                        f"{where}: minimum values must be a whole number of 1 or more"
                    )
                elif _is_int(size) and min_periods > size:
                    errors.append(
                        f"{where}: minimum values ({min_periods}) cannot be more than the "
                        f"window size ({size})"
                    )

        return errors

    def to_python_code(
        self,
        tool_id: str,
        config: dict[str, Any],
        input_vars: dict[str, str | list[str]],
    ) -> tuple[list[str], dict[str, str]]:
        """Generate Python code for the Window tool."""
        from app.domain.workflow.code_generator import PythonCodeGenerator

        input_var = self._get_input_var(input_vars.get(CommonSockets.INPUT))
        output_var = f"df_{PythonCodeGenerator.sanitize_var_name(tool_id)}"

        errors = self._config_errors(config)
        if errors:
            raise ToolError(f"Window: {errors[0]}")
        op = self._build_operation(config)
        lines = op.to_code(input_var, output_var)

        return (lines, {CommonSockets.OUTPUT: output_var})
