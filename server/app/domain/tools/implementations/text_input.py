"""Text Input tool implementation - a small table typed into the workflow."""

import math
import re
from datetime import date
from typing import Any

import polars as pl
from pydantic import BaseModel, ConfigDict

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.base import BaseTool
from app.domain.tools.registry import register_tool
from app.domain.tools.sockets import CommonSockets
from app.utils.errors import ToolError

#: Column types a typed table can hold, as Studio names them.
COLUMN_TYPES: dict[str, pl.DataType] = {
    "String": pl.String(),
    "Int64": pl.Int64(),
    "Float64": pl.Float64(),
    "Boolean": pl.Boolean(),
    "Date": pl.Date(),
}

_SCHEMA_TYPES: dict[str, PolarsDataType] = {
    "String": PolarsDataType.STRING,
    "Int64": PolarsDataType.INT64,
    "Float64": PolarsDataType.FLOAT64,
    "Boolean": PolarsDataType.BOOLEAN,
    "Date": PolarsDataType.DATE,
}

_CODE_TYPES: dict[str, str] = {
    "String": "pl.String",
    "Int64": "pl.Int64",
    "Float64": "pl.Float64",
    "Boolean": "pl.Boolean",
    "Date": "pl.String",  # Exported as ISO text, then parsed with str.to_date
}

# The table lives in the workflow file, so it stays small.
MAX_COLUMNS = 100
MAX_ROWS = 1000
MAX_CELLS = 20_000
MAX_CELL_CHARS = 1000
MAX_NAME_CHARS = 200

_INT_RE = re.compile(r"[+-]?\d+", re.ASCII)
_FLOAT_RE = re.compile(r"[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?", re.ASCII)
_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}", re.ASCII)
_TRUE = {"true", "yes", "1"}
_FALSE = {"false", "no", "0"}
_INT64_MIN = -(2**63)
_INT64_MAX = 2**63 - 1


class TextInputColumn(BaseModel):
    """One column of the typed table."""

    model_config = ConfigDict(extra="ignore")

    name: str = ""
    type: str = "String"


class TextInputToolConfig(BaseModel):
    """Typed config for Text Input. Defaults match Studio's defaultConfig."""

    model_config = ConfigDict(extra="allow")

    columns: list[TextInputColumn] = [TextInputColumn(name="Column1", type="String")]
    rows: list[list[Any]] = [[""]]


_DEFAULT_COLUMNS: list[dict[str, str]] = [{"name": "Column1", "type": "String"}]
_DEFAULT_ROWS: list[list[Any]] = [[""]]


def _cell_text(value: Any) -> str | None:
    """A cell as text, or None when it is empty. Numbers and booleans written
    into the config by hand or by the assistant are accepted as their text."""
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return repr(value) if isinstance(value, float) else str(value)
    if isinstance(value, str):
        return None if value == "" else value
    raise ValueError("must be text")


def parse_cell(value: Any, column_type: str) -> Any:
    """Parse one typed cell. Empty cells are null. Raises ValueError with a
    short reason when the text does not fit the column type."""
    text = _cell_text(value)
    if text is None:
        return None
    if column_type == "String":
        return text
    stripped = text.strip()
    if stripped == "":
        return None
    if column_type == "Int64":
        if not _INT_RE.fullmatch(stripped):
            raise ValueError("is not a whole number")
        number = int(stripped)
        if not _INT64_MIN <= number <= _INT64_MAX:
            raise ValueError("is too large for a whole number column")
        return number
    if column_type == "Float64":
        if not _FLOAT_RE.fullmatch(stripped):
            raise ValueError("is not a number")
        result = float(stripped)
        if math.isinf(result):
            raise ValueError("is too large for a number column")
        return result
    if column_type == "Boolean":
        lowered = stripped.lower()
        if lowered in _TRUE:
            return True
        if lowered in _FALSE:
            return False
        raise ValueError("is not true or false")
    if column_type == "Date":
        if not _DATE_RE.fullmatch(stripped):
            raise ValueError("is not a date written as YYYY-MM-DD")
        try:
            return date.fromisoformat(stripped)
        except ValueError:
            raise ValueError("is not a real date") from None
    raise ValueError(f"has an unknown column type '{column_type}'")


class _Table:
    """The parsed table: column names, types and values by column."""

    def __init__(self, names: list[str], types: list[str], values: list[list[Any]]):
        self.names = names
        self.types = types
        self.values = values  # One list per column

    @property
    def row_count(self) -> int:
        return len(self.values[0]) if self.values else 0


def _config_columns(config: dict[str, Any]) -> list[Any]:
    columns = config.get("columns", _DEFAULT_COLUMNS)
    return columns if isinstance(columns, list) else []


def _config_rows(config: dict[str, Any]) -> list[Any]:
    rows = config.get("rows", _DEFAULT_ROWS)
    return rows if isinstance(rows, list) else []


def _check_structure(config: dict[str, Any]) -> list[str]:
    """Errors in the table's shape, names and types (not in cell values)."""
    errors: list[str] = []
    columns = config.get("columns", _DEFAULT_COLUMNS)
    rows = config.get("rows", _DEFAULT_ROWS)
    if not isinstance(columns, list):
        return ["'columns' must be a list of columns"]
    if not isinstance(rows, list) or not all(isinstance(r, list) for r in rows):
        return ["'rows' must be a list of rows, each a list of cells"]

    if not columns:
        errors.append("Add at least one column")
    if len(columns) > MAX_COLUMNS:
        errors.append(f"A Text Input table can have at most {MAX_COLUMNS} columns")
    if len(rows) > MAX_ROWS:
        errors.append(f"A Text Input table can have at most {MAX_ROWS} rows")
    if len(columns) * len(rows) > MAX_CELLS:
        errors.append(f"A Text Input table can have at most {MAX_CELLS} cells")

    seen: set[str] = set()
    for index, column in enumerate(columns, start=1):
        if not isinstance(column, dict):
            errors.append(f"Column {index} must have a name and a type")
            continue
        name = column.get("name", "")
        if not isinstance(name, str) or not name.strip():
            errors.append(f"Column {index} has no name")
        elif len(name) > MAX_NAME_CHARS:
            errors.append(f"Column {index}'s name is longer than {MAX_NAME_CHARS} characters")
        elif name in seen:
            errors.append(f"Two columns are named '{name}'. Column names must be unique")
        else:
            seen.add(name)
        column_type = column.get("type", "String")
        if column_type not in COLUMN_TYPES:
            allowed = ", ".join(COLUMN_TYPES)
            errors.append(f"Column {index} has type '{column_type}'. Use one of: {allowed}")

    for row_number, row in enumerate(rows, start=1):
        if len(row) > len(columns):
            errors.append(
                f"Row {row_number} has {len(row)} cells but the table has {len(columns)} columns"
            )
            break
    return errors


def build_table(config: dict[str, Any]) -> _Table:
    """Validate and parse the table. Raises ToolError naming the first problem."""
    errors = _check_structure(config)
    if errors:
        raise ToolError(f"Text Input: {errors[0]}")

    columns = _config_columns(config)
    rows = _config_rows(config)
    names = [str(c["name"]) for c in columns]
    types = [str(c.get("type", "String")) for c in columns]
    values: list[list[Any]] = [[] for _ in columns]
    for row_number, row in enumerate(rows, start=1):
        for index, column_type in enumerate(types):
            raw = row[index] if index < len(row) else None
            if isinstance(raw, str) and len(raw) > MAX_CELL_CHARS:
                raise ToolError(
                    f"Text Input: row {row_number}, column '{names[index]}' is longer than "
                    f"{MAX_CELL_CHARS} characters"
                )
            try:
                values[index].append(parse_cell(raw, column_type))
            except ValueError as exc:
                shown = _cell_text(raw) if not isinstance(raw, (dict, list)) else "(a list)"
                raise ToolError(
                    f"Text Input: row {row_number}, column '{names[index]}': '{shown}' {exc}"
                ) from None
    return _Table(names, types, values)


@register_tool("TextInput")
class TextInputTool(BaseTool):
    """
    A small table typed into the workflow: named, typed columns and rows of
    cells. Empty cells are null. Numbers, true or false (also yes or no, 1 or
    0) and dates (YYYY-MM-DD) are parsed by their column's type, and a cell
    that does not fit is an error naming its row and column.

    It has no input and needs no file, so a workflow that starts with it runs
    the same on any Server.
    """

    def is_blocking(self, config: dict[str, Any] | None = None) -> bool:
        """The table is already in memory; nothing upstream to wait for."""
        return False

    @classmethod
    def config_model(cls) -> type[TextInputToolConfig]:
        return TextInputToolConfig

    def cache_keys(self, config: dict[str, Any]) -> dict[str, Any]:
        return {"columns": _config_columns(config), "rows": _config_rows(config)}

    async def execute(
        self, config: dict[str, Any], inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]]
    ) -> dict[str, pl.LazyFrame]:
        """Build the table as a LazyFrame."""
        table = build_table(config)
        schema = {
            name: COLUMN_TYPES[column_type]
            for name, column_type in zip(table.names, table.types, strict=True)
        }
        frame = pl.DataFrame(
            dict(zip(table.names, table.values, strict=True)), schema=schema, strict=False
        )
        return {CommonSockets.OUTPUT: frame.lazy()}

    async def get_output_schema(
        self, config: dict[str, Any], input_schemas: dict[str, DataSchema | list[DataSchema]]
    ) -> dict[str, DataSchema]:
        """The schema comes from the config alone."""
        table = build_table(config)
        columns = [
            ColumnSchema(
                name=name,
                dtype=_SCHEMA_TYPES[column_type],
                nullable=any(v is None for v in values),
            )
            for name, column_type, values in zip(
                table.names, table.types, table.values, strict=True
            )
        ]
        return {
            CommonSockets.OUTPUT: DataSchema(
                columns=columns, row_count=table.row_count, file_size_bytes=None
            )
        }

    async def validate_config(self, config: dict[str, Any]) -> list[str]:
        """Shape, names and types; then the first cell that does not fit."""
        errors = _check_structure(config)
        if errors:
            return errors
        try:
            build_table(config)
        except ToolError as exc:
            return [str(exc).removeprefix("Text Input: ")]
        return []

    def to_python_code(
        self,
        tool_id: str,
        config: dict[str, Any],
        input_vars: dict[str, str | list[str]],
    ) -> tuple[list[str], dict[str, str]]:
        """Generate Python code that builds the same table."""
        from app.domain.workflow.code_generator import PythonCodeGenerator

        output_var = f"df_{PythonCodeGenerator.sanitize_var_name(tool_id)}"
        table = build_table(config)

        def literal(value: Any) -> str:
            if isinstance(value, date):
                return repr(value.isoformat())
            return repr(value)

        lines = [f"{output_var} = pl.LazyFrame("]
        lines.append("    {")
        for name, values in zip(table.names, table.values, strict=True):
            cells = ", ".join(literal(v) for v in values)
            lines.append(f"        {name!r}: [{cells}],")
        lines.append("    },")
        lines.append("    schema={")
        for name, column_type in zip(table.names, table.types, strict=True):
            lines.append(f"        {name!r}: {_CODE_TYPES[column_type]},")
        lines.append("    },")
        lines.append(")")
        dates = [n for n, t in zip(table.names, table.types, strict=True) if t == "Date"]
        if dates:
            parsed = ", ".join(f'pl.col({n!r}).str.to_date("%Y-%m-%d")' for n in dates)
            lines.append(f"{output_var} = {output_var}.with_columns({parsed})")
        return (lines, {CommonSockets.OUTPUT: output_var})
