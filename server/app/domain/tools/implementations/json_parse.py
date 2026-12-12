"""JSON Parse tool implementation - Pull fields out of a column of JSON text."""

from typing import Any

import polars as pl
from pydantic import BaseModel, ConfigDict, Field

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.base import BaseTool
from app.domain.tools.expr_builder import (
    JSON_FIELD_TYPES,
    JsonField,
    JsonFieldType,
    JsonParseOperation,
    json_default_name,
    json_path_error,
)
from app.domain.tools.registry import register_tool
from app.domain.tools.sockets import CommonSockets
from app.utils.columns import resolve_column_name
from app.utils.errors import ToolError
from app.utils.type_mapping import polars_dtype_to_model

MIN_FIELDS = 1
MAX_FIELDS = 200
DEFAULT_TYPE: JsonFieldType = "string"

_TEXT_DTYPES = {PolarsDataType.STRING, PolarsDataType.UTF8}

_OUTPUT_DTYPES: dict[str, PolarsDataType] = {
    "string": PolarsDataType.STRING,
    "json": PolarsDataType.STRING,
    "integer": PolarsDataType.INT64,
    "float": PolarsDataType.FLOAT64,
    "boolean": PolarsDataType.BOOLEAN,
}


class JsonParseFieldConfig(BaseModel):
    """One field to pull out. Unknown keys are rejected."""

    model_config = ConfigDict(extra="forbid")

    path: str = Field(..., min_length=1)
    name: str = ""
    type: JsonFieldType = DEFAULT_TYPE


class JsonParseToolConfig(BaseModel):
    """Typed config for JSON Parse. Defaults match Studio's defaultConfig."""

    model_config = ConfigDict(extra="allow")

    column: str = ""
    fields: list[JsonParseFieldConfig] = Field(default_factory=list)
    keep_original: bool = True


_FIELD_KEYS = set(JsonParseFieldConfig.model_fields)


def _field_name(entry: dict[str, Any]) -> str:
    """The output name of a field entry: its name, or the path with dots as underscores."""
    name = entry.get("name")
    if isinstance(name, str) and name != "":
        return name
    path = entry.get("path")
    return json_default_name(path) if isinstance(path, str) else ""


@register_tool("JSONParse")
class JSONParseTool(BaseTool):
    """
    Pull fields out of a String column that holds one JSON object per row.

    Config:
    - column: str - the String column holding JSON text
    - fields: list[{path, name, type}] - 1 to 200 fields. ``path`` is a dotted
      path such as ``address.city`` or ``items.0.price`` (letters, digits,
      underscores, hyphens; digit-only parts are array indexes). ``name`` is
      the new column (default: the path with dots as underscores). ``type``
      is string (default), integer, float, boolean or json.
    - keep_original: bool - keep the JSON column (default true)

    Invalid JSON, a missing key and a JSON null give null for that row, as
    does a value that does not fit the type. New columns go right after the
    JSON column (in its place when keep_original is false).

    Example (path address.city):
        Input:  id | data
                1  | {"address": {"city": "Oslo"}}
        Output: id | data                          | address_city
                1  | {"address": {"city": "Oslo"}} | Oslo
    """

    def is_blocking(self, config: dict[str, Any] | None = None) -> bool:
        """Each row is parsed on its own, so JSON Parse streams."""
        return False

    @classmethod
    def config_model(cls) -> type[JsonParseToolConfig]:
        return JsonParseToolConfig

    def cache_keys(self, config: dict[str, Any]) -> dict[str, Any]:
        return {
            "column": config.get("column", ""),
            "fields": config.get("fields", []),
            "keep_original": config.get("keep_original", True),
        }

    @staticmethod
    def _build_operation(config: dict[str, Any], column: str | None = None) -> JsonParseOperation:
        """Build the operation from a validated config (column optionally resolved)."""
        return JsonParseOperation(
            column=column if column is not None else str(config.get("column", "")),
            fields=[
                JsonField(
                    path=str(f["path"]),
                    name=_field_name(f),
                    type=f.get("type", DEFAULT_TYPE),
                )
                for f in config.get("fields", [])
            ],
            keep_original=bool(config.get("keep_original", True)),
        )

    @staticmethod
    def _single_input(inputs: dict[str, Any], what: str) -> Any:
        if CommonSockets.INPUT not in inputs:
            raise ToolError(
                f"JSON Parse tool has no {what} on socket 'input'. Connect an upstream tool to "
                "its 'input' socket."
            )
        data = inputs[CommonSockets.INPUT]
        if isinstance(data, list):
            raise ToolError(
                "JSON Parse tool accepts a single input, but several are connected. Combine "
                "them first, for example with a Union tool."
            )
        return data

    async def _raise_if_invalid(self, config: dict[str, Any]) -> None:
        errors = self._config_errors(config)
        if errors:
            raise ToolError(f"JSON Parse: {errors[0]}")

    @staticmethod
    def _resolve_column(config: dict[str, Any], dtypes: dict[str, PolarsDataType]) -> str:
        """The JSON column in the input's casing. It must exist and hold text."""
        requested = str(config.get("column", ""))
        available = list(dtypes)
        column = resolve_column_name(requested, available, context="JSONParse column")
        if column not in dtypes:
            raise ToolError(
                f"JSON Parse: column '{requested}' is not in the input. Available columns: "
                f"{', '.join(available) or '(none)'}"
            )
        if dtypes[column] not in _TEXT_DTYPES:
            raise ToolError(
                f"JSON Parse: column '{column}' holds {dtypes[column].value}, not text. Choose "
                "a String column, or change its type to String with a Schema tool first."
            )
        return column

    @staticmethod
    def _check_name_clash(op: JsonParseOperation, available: list[str]) -> None:
        """New columns must not take the name of an existing input column."""
        existing = set(available)
        clashes = [name for name in op.output_names() if name in existing]
        if clashes:
            names = ", ".join(f"'{n}'" for n in clashes)
            plural = "columns" if len(clashes) > 1 else "a column"
            raise ToolError(
                f"JSON Parse would create {names}, but the input already has {plural} with "
                "that name. Give the field another name, or rename the existing column first."
            )

    async def execute(
        self, config: dict[str, Any], inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]]
    ) -> dict[str, pl.LazyFrame]:
        """Add one column per field."""
        lf: pl.LazyFrame = self._single_input(inputs, "input connected")
        await self._raise_if_invalid(config)

        schema = lf.collect_schema()
        dtypes = {name: polars_dtype_to_model(dtype) for name, dtype in schema.items()}
        column = self._resolve_column(config, dtypes)
        op = self._build_operation(config, column)
        self._check_name_clash(op, list(dtypes))
        return {CommonSockets.OUTPUT: op.execute(lf)}

    async def get_output_schema(
        self, config: dict[str, Any], input_schemas: dict[str, DataSchema | list[DataSchema]]
    ) -> dict[str, DataSchema]:
        """The input's columns with the new ones after the JSON column."""
        input_schema: DataSchema = self._single_input(input_schemas, "input schema")
        await self._raise_if_invalid(config)

        dtypes = {c.name: c.dtype for c in input_schema.columns}
        column = self._resolve_column(config, dtypes)
        op = self._build_operation(config, column)
        self._check_name_clash(op, list(dtypes))

        new_columns = [
            ColumnSchema(name=f.name, dtype=_OUTPUT_DTYPES[f.type], nullable=True)
            for f in op.fields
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
        """Validate the config. The column's type and name clashes need the input
        schema and are checked by get_output_schema and execute."""
        return self._config_errors(config)

    def _config_errors(self, config: dict[str, Any]) -> list[str]:
        errors: list[str] = []

        column = config.get("column", "")
        if not isinstance(column, str) or not column.strip():
            errors.append("Choose the column that holds the JSON text")

        fields = config.get("fields", [])
        if not isinstance(fields, list):
            errors.append("'fields' must be a list")
            fields = []
        elif len(fields) < MIN_FIELDS:
            errors.append("Add at least one field to pull out")
        elif len(fields) > MAX_FIELDS:
            errors.append(
                f"A JSON Parse tool can pull out at most {MAX_FIELDS} fields, got {len(fields)}. "
                "Split them over several JSON Parse tools"
            )
            fields = []

        names: list[str] = []
        for i, entry in enumerate(fields):
            where = f"Field {i + 1}"
            if not isinstance(entry, dict):
                errors.append(f"{where} must be an object")
                continue
            for key in sorted(set(entry) - _FIELD_KEYS):
                errors.append(f"{where} has unknown key: '{key}'")
            path_error = json_path_error(entry.get("path"))
            if path_error is not None:
                errors.append(f"{where}: {path_error}")
            name = entry.get("name", "")
            if not isinstance(name, str):
                errors.append(f"{where}: the name must be text")
            elif name != "" and not name.strip():
                errors.append(f"{where}: the name cannot be only spaces")
            field_type = entry.get("type", DEFAULT_TYPE)
            if field_type not in JSON_FIELD_TYPES:
                errors.append(
                    f"{where}: unknown type '{field_type}'. Must be one of: "
                    f"{', '.join(JSON_FIELD_TYPES)}"
                )
            names.append(_field_name(entry))

        for name in sorted({n for n in names if n and names.count(n) > 1}):
            errors.append(
                f"More than one field would be named '{name}'. Give each field its own name"
            )

        if "keep_original" in config and not isinstance(config["keep_original"], bool):
            errors.append("'keep_original' must be true or false")

        return errors

    def to_python_code(
        self,
        tool_id: str,
        config: dict[str, Any],
        input_vars: dict[str, str | list[str]],
    ) -> tuple[list[str], dict[str, str]]:
        """Generate Python code for the JSON Parse tool."""
        from app.domain.workflow.code_generator import PythonCodeGenerator

        input_var = self._get_input_var(input_vars.get(CommonSockets.INPUT))
        output_var = f"df_{PythonCodeGenerator.sanitize_var_name(tool_id)}"

        errors = self._config_errors(config)
        if errors:
            raise ToolError(f"JSON Parse: {errors[0]}")
        op = self._build_operation(config)
        lines = op.to_code(input_var, output_var)

        return (lines, {CommonSockets.OUTPUT: output_var})
