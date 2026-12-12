"""Top N tool implementation - Keep the N highest or lowest rows, per group."""

from typing import Any

import polars as pl
from pydantic import BaseModel, ConfigDict, Field

from app.domain.models.common import DataSchema, PolarsDataType
from app.domain.tools.base import BaseTool
from app.domain.tools.expr_builder import TOP_N_TIES, TopNOperation, TopNTies, WindowOrder
from app.domain.tools.registry import register_tool
from app.domain.tools.sockets import CommonSockets
from app.utils.columns import resolve_column_name
from app.utils.errors import ToolError
from app.utils.type_mapping import polars_dtype_to_model

DEFAULT_N = 5
DEFAULT_TIES: TopNTies = "exact"

# Types that cannot be put in order, so cannot be ordered by (as in Window).
_UNORDERABLE_DTYPES = {PolarsDataType.LIST, PolarsDataType.STRUCT}


class TopNOrderConfig(BaseModel):
    """One order-by key, the same shape as Window's. Unknown keys are rejected."""

    model_config = ConfigDict(extra="forbid")

    column: str = Field(..., min_length=1)
    descending: bool = False


class TopNToolConfig(BaseModel):
    """Typed config for Top N. Defaults match Studio's defaultConfig."""

    model_config = ConfigDict(extra="allow")

    n: int = DEFAULT_N
    order_by: list[TopNOrderConfig] = Field(default_factory=list)
    group_by: list[str] = Field(default_factory=list)
    ties: TopNTies = DEFAULT_TIES


_ORDER_KEYS = set(TopNOrderConfig.model_fields)


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


@register_tool("TopN")
class TopNTool(BaseTool):
    """
    Keep the N rows with the highest or lowest values, for the whole table or
    per group.

    Config:
    - n: int - rows to keep per group (default 5, at least 1)
    - order_by: list[{column, descending}] - what "top" means; at least one.
      ``descending: true`` keeps the highest values. Nulls always sort last,
      so a null is never top.
    - group_by: list[str] - columns that form the groups (empty: the whole table)
    - ties: "exact" (default) keeps exactly N rows per group, taking tied rows
      in input order; "include" also keeps every row tied with the Nth row on
      every order column, so a group can return more than N rows.

    The output has the input's columns. Rows are sorted by the group columns
    (ascending, nulls last) and then by the order columns, so each group's rows
    are together, best first.

    Example (n 1, group_by store, order_by sales descending):
        Input:  store | sales
                A     | 5
                B     | 4
                A     | 8
        Output: store | sales
                A     | 8
                B     | 4
    """

    def is_blocking(self, config: dict[str, Any] | None = None) -> bool:
        """The top rows are only known once every row has been read."""
        return True

    @classmethod
    def config_model(cls) -> type[TopNToolConfig]:
        return TopNToolConfig

    def cache_keys(self, config: dict[str, Any]) -> dict[str, Any]:
        return {
            "n": config.get("n", DEFAULT_N),
            "order_by": config.get("order_by", []),
            "group_by": config.get("group_by", []),
            "ties": config.get("ties", DEFAULT_TIES),
        }

    @staticmethod
    def _build_operation(config: dict[str, Any]) -> TopNOperation:
        """Build the operation from a validated config."""
        return TopNOperation(
            n=int(config.get("n", DEFAULT_N)),
            order_by=[
                WindowOrder(column=str(o["column"]), descending=bool(o.get("descending", False)))
                for o in config.get("order_by", [])
            ],
            group_by=[str(c) for c in config.get("group_by", [])],
            ties=config.get("ties", DEFAULT_TIES),
        )

    @staticmethod
    def _single_input(inputs: dict[str, Any], what: str) -> Any:
        if CommonSockets.INPUT not in inputs:
            raise ToolError(
                f"Top N tool has no {what} on socket 'input'. Connect an upstream tool to "
                "its 'input' socket."
            )
        data = inputs[CommonSockets.INPUT]
        if isinstance(data, list):
            raise ToolError(
                "Top N tool accepts a single input, but several are connected. Combine them "
                "first, for example with a Union tool."
            )
        return data

    async def _raise_if_invalid(self, config: dict[str, Any]) -> None:
        errors = await self.validate_config(config)
        if errors:
            raise ToolError(f"Top N: {errors[0]}")

    @staticmethod
    def _resolve_columns(
        config: dict[str, Any], dtypes: dict[str, PolarsDataType]
    ) -> dict[str, Any]:
        """Resolve column names against the input and check them.

        Returns a copy of the config with names in the input's casing. Raises
        ToolError for a missing column or an order column that cannot be sorted.
        """
        available = list(dtypes)

        def resolve(name: str, what: str) -> str:
            column = resolve_column_name(name, available, context=f"Top N {what}")
            if column not in dtypes:
                raise ToolError(
                    f"Top N: {what} column '{name}' is not in the input. Available columns: "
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
                    f"Top N: cannot order by '{column}', which holds {dtypes[column].value}. "
                    "Change its type with a Schema tool first."
                )
            if column in resolved["group_by"]:
                raise ToolError(
                    f"Top N: '{column}' is both a group by and an order by column. Each group "
                    "has one value of it, so remove it from one of the lists."
                )
            order_by.append({**order, "column": column})
        resolved["order_by"] = order_by
        return resolved

    async def execute(
        self, config: dict[str, Any], inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]]
    ) -> dict[str, pl.LazyFrame]:
        """Keep the top rows."""
        lf: pl.LazyFrame = self._single_input(inputs, "input connected")
        await self._raise_if_invalid(config)

        schema = lf.collect_schema()
        dtypes = {name: polars_dtype_to_model(dtype) for name, dtype in schema.items()}
        op = self._build_operation(self._resolve_columns(config, dtypes))
        return {CommonSockets.OUTPUT: op.execute(lf)}

    async def get_output_schema(
        self, config: dict[str, Any], input_schemas: dict[str, DataSchema | list[DataSchema]]
    ) -> dict[str, DataSchema]:
        """The input's columns; fewer rows."""
        input_schema: DataSchema = self._single_input(input_schemas, "input schema")
        await self._raise_if_invalid(config)

        dtypes = {c.name: c.dtype for c in input_schema.columns}
        op = self._build_operation(self._resolve_columns(config, dtypes))

        # Only the whole table with exact ties has a row count known in advance.
        row_count = None
        if input_schema.row_count is not None and not op.group_by and op.ties == "exact":
            row_count = min(op.n, input_schema.row_count)

        return {
            CommonSockets.OUTPUT: DataSchema(
                columns=list(input_schema.columns),
                row_count=row_count,
                file_size_bytes=None,
            )
        }

    async def validate_config(self, config: dict[str, Any]) -> list[str]:
        """Validate the config. Column names and types need the input schema and
        are checked by get_output_schema and execute."""
        return self._config_errors(config)

    def _config_errors(self, config: dict[str, Any]) -> list[str]:
        errors: list[str] = []

        n = config.get("n", DEFAULT_N)
        if not _is_int(n) or n < 1:
            errors.append("N must be a whole number of 1 or more")

        order_by = config.get("order_by", [])
        if not isinstance(order_by, list):
            errors.append("'order_by' must be a list")
            order_by = []
        elif not order_by:
            errors.append("Choose at least one column to order by")
        order_columns: list[str] = []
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
            elif column in order_columns:
                errors.append(f"Order by column '{column}' is listed more than once")
            else:
                order_columns.append(column)
            if "descending" in order and not isinstance(order["descending"], bool):
                errors.append(f"{where}: 'descending' must be true or false")

        group_by = config.get("group_by", [])
        if not isinstance(group_by, list) or not all(
            isinstance(c, str) and c.strip() for c in group_by
        ):
            errors.append("'group_by' must be a list of column names")
        else:
            for name in sorted({c for c in group_by if group_by.count(c) > 1}):
                errors.append(f"Group by column '{name}' is listed more than once")
            for name in order_columns:
                if name in group_by:
                    errors.append(
                        f"'{name}' is both a group by and an order by column. Each group has "
                        "one value of it, so remove it from one of the lists"
                    )

        ties = config.get("ties", DEFAULT_TIES)
        if ties not in TOP_N_TIES:
            errors.append(f"Unknown ties option '{ties}'. Must be one of: {', '.join(TOP_N_TIES)}")

        return errors

    def to_python_code(
        self,
        tool_id: str,
        config: dict[str, Any],
        input_vars: dict[str, str | list[str]],
    ) -> tuple[list[str], dict[str, str]]:
        """Generate Python code for the Top N tool."""
        from app.domain.workflow.code_generator import PythonCodeGenerator

        input_var = self._get_input_var(input_vars.get(CommonSockets.INPUT))
        output_var = f"df_{PythonCodeGenerator.sanitize_var_name(tool_id)}"

        errors = self._config_errors(config)
        if errors:
            raise ToolError(f"Top N: {errors[0]}")
        op = self._build_operation(config)
        lines = op.to_code(input_var, output_var)

        return (lines, {CommonSockets.OUTPUT: output_var})
