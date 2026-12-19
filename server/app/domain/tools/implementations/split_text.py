"""Split Text tool implementation - Split a text column into columns or rows."""

from typing import Any, Literal

import polars as pl
from pydantic import BaseModel, ConfigDict

from app.domain.execution.safety import check_split_rows_safety, raise_if_unsafe
from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.base import BaseTool
from app.domain.tools.expr_builder import SplitExtra, SplitMode, SplitTextOperation
from app.domain.tools.registry import register_tool
from app.domain.tools.sockets import CommonSockets
from app.utils.columns import resolve_column_name
from app.utils.errors import ToolError

SPLIT_MODES = ("columns", "rows")
SPLIT_EXTRA = ("drop", "keep_in_last")
MIN_COUNT = 1
MAX_COUNT = 100

# Column types that cannot be cast to text and split.
_UNSPLITTABLE_DTYPES = {PolarsDataType.LIST, PolarsDataType.STRUCT}

_DEFAULTS: dict[str, Any] = {
    "column": "",
    "mode": "columns",
    "delimiter": ",",
    "count": 2,
    "extra": "drop",
    "keep_original": True,
    "trim": True,
    "skip_empty": False,
}


class SplitTextToolConfig(BaseModel):
    """Typed config for Split Text. Defaults match Studio's defaultConfig."""

    model_config = ConfigDict(extra="allow")

    column: str = ""
    mode: Literal["columns", "rows"] = "columns"
    delimiter: str = ","
    count: int = 2
    extra: Literal["drop", "keep_in_last"] = "drop"
    keep_original: bool = True
    trim: bool = True
    skip_empty: bool = False


@register_tool("SplitText")
class SplitTextTool(BaseTool):
    """
    Split one text column by a delimiter.

    Modes:
    - columns (Text to Columns): ``count`` new columns ``<column>_1 .. <column>_N``.
      Missing pieces are null. ``extra`` decides what happens to pieces past N:
      "drop" discards them, "keep_in_last" leaves the rest of the text in the
      last column. ``keep_original`` keeps or drops the source column.
    - rows (Split to Rows): each piece becomes its own row, the other columns
      are repeated, and the column keeps its name. ``skip_empty`` drops empty
      pieces. A null value stays one row with null.

    Common options: ``delimiter`` (literal text, not a regular expression) and
    ``trim`` (strip whitespace from each piece).

    Example (columns, delimiter ",", count 2):
        Input:  id | name
                1  | Smith, Jane
        Output: id | name        | name_1 | name_2
                1  | Smith, Jane | Smith  | Jane
    """

    def is_blocking(self, config: dict[str, Any] | None = None) -> bool:
        """Split Text is a row-by-row expression (and explode), so it streams."""
        return False

    @classmethod
    def config_model(cls) -> type[SplitTextToolConfig]:
        return SplitTextToolConfig

    def cache_keys(self, config: dict[str, Any]) -> dict[str, Any]:
        return {key: config.get(key, default) for key, default in _DEFAULTS.items()}

    def _build_operation(
        self, config: dict[str, Any], column: str | None = None
    ) -> SplitTextOperation:
        """Build the split operation from config (column optionally resolved)."""
        values = {key: config.get(key, default) for key, default in _DEFAULTS.items()}
        mode: SplitMode = "rows" if values["mode"] == "rows" else "columns"
        extra: SplitExtra = "keep_in_last" if values["extra"] == "keep_in_last" else "drop"
        return SplitTextOperation(
            column=column if column is not None else str(values["column"]),
            delimiter=str(values["delimiter"]),
            mode=mode,
            count=int(values["count"]),
            extra=extra,
            keep_original=bool(values["keep_original"]),
            trim=bool(values["trim"]),
            skip_empty=bool(values["skip_empty"]),
        )

    @staticmethod
    def _single_input(inputs: dict[str, Any], what: str) -> Any:
        if CommonSockets.INPUT not in inputs:
            raise ToolError(
                f"Split Text tool has no {what} on socket 'input'. Connect an upstream tool to "
                "its 'input' socket."
            )
        data = inputs[CommonSockets.INPUT]
        if isinstance(data, list):
            raise ToolError(
                "Split Text tool accepts a single input, but several are connected. Combine "
                "them first, for example with a Union tool."
            )
        return data

    async def _raise_if_invalid(self, config: dict[str, Any]) -> None:
        errors = await self.validate_config(config)
        if errors:
            raise ToolError(f"Split Text: {errors[0]}")

    @staticmethod
    def _resolve_column(requested: str, available: list[str]) -> str:
        column = resolve_column_name(requested, available, context="SplitText column")
        if column not in available:
            raise ToolError(
                f"Split Text: column '{requested}' is not in the input. Available columns: "
                f"{', '.join(available) or '(none)'}"
            )
        return column

    @staticmethod
    def _check_name_clash(op: SplitTextOperation, available: list[str]) -> None:
        """New columns must not take the name of an existing input column."""
        if op.mode != "columns":
            return
        existing = set(available)
        clashes = [name for name in op.output_names() if name in existing]
        if clashes:
            names = ", ".join(f"'{n}'" for n in clashes)
            plural = "columns" if len(clashes) > 1 else "a column"
            raise ToolError(
                f"Split Text would create {names}, but the input already has {plural} with "
                "that name. Rename the existing column first, or lower the number of columns."
            )

    async def execute(
        self, config: dict[str, Any], inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]]
    ) -> dict[str, pl.LazyFrame]:
        """Execute the split."""
        lf: pl.LazyFrame = self._single_input(inputs, "input connected")
        await self._raise_if_invalid(config)

        schema = lf.collect_schema()
        available = schema.names()
        column = self._resolve_column(str(config.get("column", "")), available)
        dtype = schema[column]
        if isinstance(dtype, (pl.List, pl.Array, pl.Struct)):
            raise ToolError(
                f"Split Text: column '{column}' holds {dtype}, which cannot be split as text."
            )

        op = self._build_operation(config, column)
        self._check_name_clash(op, available)

        if op.mode == "rows":
            raise_if_unsafe(await check_split_rows_safety(lf, column, op.pieces_expr()))

        return {CommonSockets.OUTPUT: op.execute(lf)}

    async def get_output_schema(
        self, config: dict[str, Any], input_schemas: dict[str, DataSchema | list[DataSchema]]
    ) -> dict[str, DataSchema]:
        """Output schema for both modes, without executing."""
        input_schema: DataSchema = self._single_input(input_schemas, "input schema")
        await self._raise_if_invalid(config)

        available = [c.name for c in input_schema.columns]
        column = self._resolve_column(str(config.get("column", "")), available)
        source = next(c for c in input_schema.columns if c.name == column)
        if source.dtype in _UNSPLITTABLE_DTYPES:
            raise ToolError(
                f"Split Text: column '{column}' holds {source.dtype.value}, which cannot be "
                "split as text."
            )

        op = self._build_operation(config, column)
        self._check_name_clash(op, available)

        if op.mode == "rows":
            columns = [
                ColumnSchema(name=c.name, dtype=PolarsDataType.STRING, nullable=True)
                if c.name == column
                else c
                for c in input_schema.columns
            ]
            return {
                CommonSockets.OUTPUT: DataSchema(
                    columns=columns,
                    row_count=None,  # One row per piece
                    file_size_bytes=None,
                )
            }

        new_columns = [
            ColumnSchema(name=name, dtype=PolarsDataType.STRING, nullable=True)
            for name in op.output_names()
        ]
        output: list[ColumnSchema] = []
        for col in input_schema.columns:
            if col.name != column:
                output.append(col)
                continue
            if op.keep_original:
                output.append(col)
            output.extend(new_columns)

        return {
            CommonSockets.OUTPUT: DataSchema(
                columns=output,
                row_count=input_schema.row_count,  # Same rows, more columns
                file_size_bytes=None,
            )
        }

    async def validate_config(self, config: dict[str, Any]) -> list[str]:
        """Validate the config. Name clashes need the input schema and are checked
        by get_output_schema and execute."""
        errors: list[str] = []

        column = config.get("column", "")
        if not isinstance(column, str) or not column.strip():
            errors.append("Choose the column to split")

        delimiter = config.get("delimiter", _DEFAULTS["delimiter"])
        if not isinstance(delimiter, str) or delimiter == "":
            errors.append("Enter a delimiter to split on")

        mode = config.get("mode", _DEFAULTS["mode"])
        if mode not in SPLIT_MODES:
            errors.append(f"Invalid split mode: '{mode}'. Must be one of: {', '.join(SPLIT_MODES)}")

        if mode == "columns":
            count = config.get("count", _DEFAULTS["count"])
            if isinstance(count, bool) or not isinstance(count, int):
                errors.append("Number of columns must be a whole number")
            elif not MIN_COUNT <= count <= MAX_COUNT:
                errors.append(
                    f"Number of columns must be from {MIN_COUNT} to {MAX_COUNT}, got {count}"
                )

            extra = config.get("extra", _DEFAULTS["extra"])
            if extra not in SPLIT_EXTRA:
                errors.append(
                    f"Invalid extra option: '{extra}'. Must be one of: {', '.join(SPLIT_EXTRA)}"
                )

        for key in ("keep_original", "trim", "skip_empty"):
            if key in config and not isinstance(config[key], bool):
                errors.append(f"'{key}' must be true or false")

        return errors

    def to_python_code(
        self,
        tool_id: str,
        config: dict[str, Any],
        input_vars: dict[str, str | list[str]],
    ) -> tuple[list[str], dict[str, str]]:
        """Generate Python code for the Split Text tool."""
        from app.domain.workflow.code_generator import PythonCodeGenerator

        input_var = self._get_input_var(input_vars.get(CommonSockets.INPUT))
        output_var = f"df_{PythonCodeGenerator.sanitize_var_name(tool_id)}"

        op = self._build_operation(config)
        lines = op.to_code(input_var, output_var)

        return (lines, {CommonSockets.OUTPUT: output_var})
