"""Find Replace tool implementation - Replace values using a lookup table."""

from typing import Any

import polars as pl
from pydantic import BaseModel, ConfigDict

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.base import BaseTool
from app.domain.tools.expr_builder import (
    FIND_REPLACE_UNMATCHED,
    FindReplaceOperation,
    FindReplaceUnmatched,
)
from app.domain.tools.registry import register_tool
from app.domain.tools.sockets import FindReplaceSockets
from app.utils.columns import resolve_column_name
from app.utils.errors import ToolError
from app.utils.type_mapping import polars_dtype_to_model

DEFAULT_CASE_SENSITIVE = True
DEFAULT_UNMATCHED: FindReplaceUnmatched = "keep"

# Types that cannot be compared as text or cast to text.
_UNUSABLE_DTYPES = {PolarsDataType.LIST, PolarsDataType.STRUCT}

# Socket, what it carries, and its letter in Studio, for "not connected" errors.
_SOCKET_TEXT = {
    FindReplaceSockets.INPUT: ("data", "the data to change", "D"),
    FindReplaceSockets.INPUT_LOOKUP: (
        "lookup table",
        "a table with the find and replace columns",
        "L",
    ),
}


class FindReplaceToolConfig(BaseModel):
    """Typed config for Find Replace. Defaults match Studio's defaultConfig."""

    model_config = ConfigDict(extra="allow")

    column: str = ""
    findColumn: str = ""
    replaceColumn: str = ""
    outputColumn: str = ""
    caseSensitive: bool = DEFAULT_CASE_SENSITIVE
    unmatched: FindReplaceUnmatched = DEFAULT_UNMATCHED


def _same_type(a: PolarsDataType, b: PolarsDataType) -> bool:
    """Utf8 and String are one type."""
    text = {PolarsDataType.UTF8, PolarsDataType.STRING}
    return a == b or (a in text and b in text)


@register_tool("FindReplace")
class FindReplaceTool(BaseTool):
    """
    Replace values in one column with values from a lookup table.

    Inputs:
        input: the data (D)
        input-lookup: the lookup table (L), with a find column and a replace column

    Outputs:
        output: the data with the column changed; same rows, same order

    Config:
    - column: str - the data column to change (required)
    - findColumn: str - the lookup column holding the values to find (required)
    - replaceColumn: str - the lookup column holding the replacements (required)
    - outputColumn: str - empty (default) overwrites ``column`` in place;
      otherwise the result is a new column added at the end
    - caseSensitive: bool - default true; false compares lowercase forms
    - unmatched: "keep" (default) keeps values with no match; "null" sets them
      to null

    Each value equal to a find value is replaced with that row's replace
    value. If a find value appears more than once, the first row wins, so a
    data row never matches more than one lookup row. Nulls never match.
    When the data and find columns have different types, both are compared as
    text. With unmatched "keep", the result is String unless the replace
    column has the data column's type; with "null" it has the replace
    column's type.

    Example (column state, findColumn code, replaceColumn name):
        Data:   state     Lookup: code | name
                NY                NY   | New York
                ZZ                CA   | California
        Output: state
                New York
                ZZ
    """

    def is_blocking(self, config: dict[str, Any] | None = None) -> bool:
        """Like Join: the whole lookup table is read before any row is matched."""
        return True

    @classmethod
    def config_model(cls) -> type[FindReplaceToolConfig]:
        return FindReplaceToolConfig

    def cache_keys(self, config: dict[str, Any]) -> dict[str, Any]:
        return {
            "column": config.get("column", ""),
            "findColumn": config.get("findColumn", ""),
            "replaceColumn": config.get("replaceColumn", ""),
            "outputColumn": config.get("outputColumn", ""),
            "caseSensitive": config.get("caseSensitive", DEFAULT_CASE_SENSITIVE),
            "unmatched": config.get("unmatched", DEFAULT_UNMATCHED),
        }

    @staticmethod
    def _build_operation(config: dict[str, Any]) -> FindReplaceOperation:
        """Build the operation from a validated config."""
        return FindReplaceOperation(
            column=str(config["column"]),
            find_column=str(config["findColumn"]),
            replace_column=str(config["replaceColumn"]),
            output_column=str(config.get("outputColumn", "")),
            case_sensitive=bool(config.get("caseSensitive", DEFAULT_CASE_SENSITIVE)),
            unmatched=config.get("unmatched", DEFAULT_UNMATCHED),
        )

    @staticmethod
    def _socket(inputs: dict[str, Any], socket: str, what: str) -> Any:
        """The single frame or schema on ``socket``."""
        noun, carries, letter = _SOCKET_TEXT[socket]
        if socket not in inputs:
            raise ToolError(
                f"Find Replace tool has no {noun} {what} on socket '{socket}'. Connect "
                f"{carries} to its '{socket}' socket ({letter})."
            )
        data = inputs[socket]
        if isinstance(data, list):
            raise ToolError(
                f"Find Replace tool accepts one {noun} on socket '{socket}', but several are "
                "connected. Combine them first, for example with a Union tool."
            )
        return data

    async def _raise_if_invalid(self, config: dict[str, Any]) -> None:
        errors = await self.validate_config(config)
        if errors:
            raise ToolError(f"Find Replace: {errors[0]}")

    @staticmethod
    def _resolve_columns(
        config: dict[str, Any],
        data: dict[str, PolarsDataType],
        lookup: dict[str, PolarsDataType],
    ) -> dict[str, Any]:
        """Resolve column names against the inputs and check them.

        Returns a copy of the config with names in the inputs' casing. Raises
        ToolError for a missing column, a column of a type that cannot be
        matched, or a new column name that the data already has.
        """

        def resolve(key: str, what: str, dtypes: dict[str, PolarsDataType], side: str) -> str:
            available = list(dtypes)
            name = str(config[key])
            column = resolve_column_name(name, available, context=f"Find Replace {key}")
            if column not in dtypes:
                raise ToolError(
                    f"Find Replace: {what} '{name}' is not in the {side} input. Available "
                    f"columns: {', '.join(available) or '(none)'}"
                )
            if dtypes[column] in _UNUSABLE_DTYPES:
                raise ToolError(
                    f"Find Replace: {what} '{column}' holds {dtypes[column].value}, which "
                    "cannot be matched or replaced. Change its type with a Schema tool first."
                )
            return column

        resolved = dict(config)
        resolved["column"] = resolve("column", "column", data, "data")
        resolved["findColumn"] = resolve("findColumn", "find column", lookup, "lookup")
        resolved["replaceColumn"] = resolve("replaceColumn", "replace column", lookup, "lookup")

        output = config.get("outputColumn", "")
        if output and output in data:
            raise ToolError(
                f"Find Replace: the data input already has a column named '{output}'. Choose "
                f"another name for the new column, or leave it empty to change "
                f"'{resolved['column']}' in place."
            )
        return resolved

    async def execute(
        self, config: dict[str, Any], inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]]
    ) -> dict[str, pl.LazyFrame]:
        """Replace the matched values."""
        data: pl.LazyFrame = self._socket(inputs, FindReplaceSockets.INPUT, "connected")
        lookup: pl.LazyFrame = self._socket(inputs, FindReplaceSockets.INPUT_LOOKUP, "connected")
        await self._raise_if_invalid(config)

        def dtypes(lf: pl.LazyFrame) -> dict[str, PolarsDataType]:
            return {n: polars_dtype_to_model(d) for n, d in lf.collect_schema().items()}

        op = self._build_operation(self._resolve_columns(config, dtypes(data), dtypes(lookup)))
        return {FindReplaceSockets.OUTPUT: op.execute(data, lookup)}

    async def get_output_schema(
        self, config: dict[str, Any], input_schemas: dict[str, DataSchema | list[DataSchema]]
    ) -> dict[str, DataSchema]:
        """The data's columns, with the result column's type; same row count."""
        data: DataSchema = self._socket(input_schemas, FindReplaceSockets.INPUT, "schema")
        lookup: DataSchema = self._socket(input_schemas, FindReplaceSockets.INPUT_LOOKUP, "schema")
        await self._raise_if_invalid(config)

        data_cols = {c.name: c for c in data.columns}
        lookup_cols = {c.name: c for c in lookup.columns}
        resolved = self._resolve_columns(
            config,
            {n: c.dtype for n, c in data_cols.items()},
            {n: c.dtype for n, c in lookup_cols.items()},
        )
        source = data_cols[resolved["column"]]
        replace = lookup_cols[resolved["replaceColumn"]]
        if resolved.get("unmatched", DEFAULT_UNMATCHED) == "null":
            dtype, nullable = replace.dtype, True
        else:
            dtype = (
                replace.dtype if _same_type(replace.dtype, source.dtype) else PolarsDataType.STRING
            )
            nullable = source.nullable or replace.nullable

        output = resolved.get("outputColumn", "")
        if output:
            columns = [*data.columns, ColumnSchema(name=output, dtype=dtype, nullable=nullable)]
        else:
            columns = [
                ColumnSchema(name=c.name, dtype=dtype, nullable=nullable) if c is source else c
                for c in data.columns
            ]
        return {
            FindReplaceSockets.OUTPUT: DataSchema(
                columns=columns, row_count=data.row_count, file_size_bytes=None
            )
        }

    async def validate_config(self, config: dict[str, Any]) -> list[str]:
        """Validate the config. Column names and types need the input schemas and
        are checked by get_output_schema and execute."""
        return self._config_errors(config)

    @staticmethod
    def _config_errors(config: dict[str, Any]) -> list[str]:
        errors: list[str] = []

        for key, message in (
            ("column", "Choose the data column to change"),
            ("findColumn", "Choose the lookup column that holds the values to find"),
            ("replaceColumn", "Choose the lookup column that holds the replacement values"),
        ):
            value = config.get(key, "")
            if not isinstance(value, str) or not value.strip():
                errors.append(message)

        output = config.get("outputColumn", "")
        if not isinstance(output, str):
            errors.append("'outputColumn' must be text: a new column name, or empty")
        elif output and not output.strip():
            errors.append(
                "The new column name is only spaces. Type a name, or leave it empty to change "
                "the column in place"
            )

        if not isinstance(config.get("caseSensitive", DEFAULT_CASE_SENSITIVE), bool):
            errors.append("'caseSensitive' must be true or false")

        unmatched = config.get("unmatched", DEFAULT_UNMATCHED)
        if unmatched not in FIND_REPLACE_UNMATCHED:
            errors.append(
                f"Unknown unmatched option '{unmatched}'. Must be one of: "
                f"{', '.join(FIND_REPLACE_UNMATCHED)}"
            )
        return errors

    def to_python_code(
        self,
        tool_id: str,
        config: dict[str, Any],
        input_vars: dict[str, str | list[str]],
    ) -> tuple[list[str], dict[str, str]]:
        """Generate Python code for the Find Replace tool."""
        from app.domain.workflow.code_generator import PythonCodeGenerator

        data_var = self._get_input_var(
            self._socket(input_vars, FindReplaceSockets.INPUT, "connected")
        )
        lookup_var = self._get_input_var(
            self._socket(input_vars, FindReplaceSockets.INPUT_LOOKUP, "connected")
        )
        output_var = f"df_{PythonCodeGenerator.sanitize_var_name(tool_id)}"

        errors = self._config_errors(config)
        if errors:
            raise ToolError(f"Find Replace: {errors[0]}")
        lines = self._build_operation(config).to_code(data_var, lookup_var, output_var)
        return (lines, {FindReplaceSockets.OUTPUT: output_var})
