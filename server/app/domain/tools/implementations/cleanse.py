"""Cleanse tool implementation - Clean many columns at once, in place."""

from typing import Any

import polars as pl
from pydantic import BaseModel, ConfigDict, Field

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.base import BaseTool
from app.domain.tools.expr_builder import (
    CLEANSE_CASES,
    CLEANSE_TRIM_MODES,
    CleanseCase,
    CleanseOperation,
    CleanseTrim,
)
from app.domain.tools.registry import register_tool
from app.domain.tools.sockets import CommonSockets
from app.utils.columns import resolve_column_name
from app.utils.errors import ToolError

_BOOLEAN_KEYS = (
    "all_text_columns",
    "collapse_whitespace",
    "remove_digits",
    "remove_punctuation",
    "blanks_to_null",
    "nulls_to_blank",
    "nulls_to_zero",
)

_DEFAULTS: dict[str, Any] = {
    "columns": [],
    "all_text_columns": False,
    "trim": "both",
    "collapse_whitespace": False,
    "remove_digits": False,
    "remove_punctuation": False,
    "case": "none",
    "blanks_to_null": False,
    "nulls_to_blank": False,
    "nulls_to_zero": False,
}

_TEXT_DTYPES = {PolarsDataType.STRING, PolarsDataType.UTF8}


class CleanseToolConfig(BaseModel):
    """Typed config for Cleanse. Defaults match Studio's defaultConfig."""

    model_config = ConfigDict(extra="allow")

    columns: list[str] = Field(default_factory=list)
    all_text_columns: bool = False
    trim: CleanseTrim = "both"
    collapse_whitespace: bool = False
    remove_digits: bool = False
    remove_punctuation: bool = False
    case: CleanseCase = "none"
    blanks_to_null: bool = False
    nulls_to_blank: bool = False
    nulls_to_zero: bool = False


@register_tool("Cleanse")
class CleanseTool(BaseTool):
    """
    Clean many columns at once. Every column keeps its name, place and type.

    Config:
    - columns: list[str] - the columns to clean (required unless all_text_columns)
    - all_text_columns: bool - clean every String column instead (columns is ignored)
    - Text options, for the String columns among the chosen ones, applied in this
      order:
        1. remove_digits (0-9) and remove_punctuation (ASCII punctuation)
        2. trim: "none", "both" (default), "start" or "end" - strip whitespace
        3. collapse_whitespace - each run of whitespace becomes one space
        4. case: "none" (default), "upper", "lower" or "title"
        5. blanks_to_null (an empty string becomes null) or nulls_to_blank (a null
           becomes an empty string); not both
    - nulls_to_zero: bool - for the number columns among the chosen ones, a null
      becomes 0 of the column's type

    Chosen columns of other types are left as they are. With every option off the
    data passes through unchanged.

    Example (columns name and score, trim both, case title, nulls_to_zero):
        Input:  name        | score
                "  ada LEE" | null
        Output: name        | score
                "Ada Lee"   | 0
    """

    def is_blocking(self, config: dict[str, Any] | None = None) -> bool:
        """Cleanse works row by row, so it streams."""
        return False

    @classmethod
    def config_model(cls) -> type[CleanseToolConfig]:
        return CleanseToolConfig

    def cache_keys(self, config: dict[str, Any]) -> dict[str, Any]:
        return {key: config.get(key, default) for key, default in _DEFAULTS.items()}

    @staticmethod
    def _build_operation(
        config: dict[str, Any], columns: list[str] | None = None
    ) -> CleanseOperation:
        """Build the operation from a validated config (columns optionally resolved)."""
        values = {key: config.get(key, default) for key, default in _DEFAULTS.items()}
        chosen: list[str] | None
        if values["all_text_columns"]:
            chosen = None
        elif columns is not None:
            chosen = columns
        else:
            chosen = [str(c) for c in values["columns"]]
        return CleanseOperation(
            columns=chosen,
            trim=values["trim"],
            collapse_whitespace=bool(values["collapse_whitespace"]),
            remove_digits=bool(values["remove_digits"]),
            remove_punctuation=bool(values["remove_punctuation"]),
            case=values["case"],
            blanks_to_null=bool(values["blanks_to_null"]),
            nulls_to_blank=bool(values["nulls_to_blank"]),
            nulls_to_zero=bool(values["nulls_to_zero"]),
        )

    @staticmethod
    def _single_input(inputs: dict[str, Any], what: str) -> Any:
        if CommonSockets.INPUT not in inputs:
            raise ToolError(
                f"Cleanse tool has no {what} on socket 'input'. Connect an upstream tool to "
                "its 'input' socket."
            )
        data = inputs[CommonSockets.INPUT]
        if isinstance(data, list):
            raise ToolError(
                "Cleanse tool accepts a single input, but several are connected. Combine them "
                "first, for example with a Union tool."
            )
        return data

    async def _raise_if_invalid(self, config: dict[str, Any]) -> None:
        errors = await self.validate_config(config)
        if errors:
            raise ToolError(f"Cleanse: {errors[0]}")

    @staticmethod
    def _resolve_columns(config: dict[str, Any], available: list[str]) -> list[str] | None:
        """The chosen columns in the input's casing, or None for all text columns.

        Raises ToolError naming every chosen column that is not in the input.
        """
        if config.get("all_text_columns", False):
            return None
        resolved: list[str] = []
        missing: list[str] = []
        for name in config.get("columns", []):
            column = resolve_column_name(name, available, context="Cleanse columns")
            if column not in available:
                missing.append(name)
            elif column not in resolved:  # "Name" and "name" can both resolve to one
                resolved.append(column)
        if missing:
            names = ", ".join(f"'{n}'" for n in missing)
            what = "columns" if len(missing) > 1 else "column"
            verb = "are" if len(missing) > 1 else "is"
            raise ToolError(
                f"Cleanse: {what} {names} {verb} not in the input. Available columns: "
                f"{', '.join(available) or '(none)'}"
            )
        return resolved

    async def execute(
        self, config: dict[str, Any], inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]]
    ) -> dict[str, pl.LazyFrame]:
        """Clean the chosen columns."""
        lf: pl.LazyFrame = self._single_input(inputs, "input connected")
        await self._raise_if_invalid(config)

        columns = self._resolve_columns(config, lf.collect_schema().names())
        op = self._build_operation(config, columns)
        return {CommonSockets.OUTPUT: op.execute(lf)}

    async def get_output_schema(
        self, config: dict[str, Any], input_schemas: dict[str, DataSchema | list[DataSchema]]
    ) -> dict[str, DataSchema]:
        """The input schema: the same columns, in the same order, with the same types.

        A String column that blanks_to_null cleans can hold nulls afterwards, so
        it is marked nullable.
        """
        input_schema: DataSchema = self._single_input(input_schemas, "input schema")
        await self._raise_if_invalid(config)

        available = [c.name for c in input_schema.columns]
        resolved = self._resolve_columns(config, available)
        chosen = set(available if resolved is None else resolved)

        columns: list[ColumnSchema] = []
        for col in input_schema.columns:
            if (
                config.get("blanks_to_null", False)
                and col.name in chosen
                and col.dtype in _TEXT_DTYPES
                and not col.nullable
            ):
                col = col.model_copy(update={"nullable": True})
            columns.append(col)

        return {
            CommonSockets.OUTPUT: DataSchema(
                columns=columns,
                row_count=input_schema.row_count,  # Same rows
                file_size_bytes=None,
            )
        }

    async def validate_config(self, config: dict[str, Any]) -> list[str]:
        """Validate the config. Whether the columns exist needs the input schema
        and is checked by get_output_schema and execute."""
        return self._config_errors(config)

    @staticmethod
    def _config_errors(config: dict[str, Any]) -> list[str]:
        errors: list[str] = []

        for key in _BOOLEAN_KEYS:
            if key in config and not isinstance(config[key], bool):
                errors.append(f"'{key}' must be true or false")
        all_text = config.get("all_text_columns", False) is True

        columns = config.get("columns", [])
        if not isinstance(columns, list) or not all(
            isinstance(c, str) and c.strip() for c in columns
        ):
            errors.append("'columns' must be a list of column names")
        elif not all_text:
            if not columns:
                errors.append("Choose the columns to clean, or turn on all text columns")
            for name in sorted({c for c in columns if columns.count(c) > 1}):
                errors.append(f"Column '{name}' is listed more than once")

        trim = config.get("trim", _DEFAULTS["trim"])
        if trim not in CLEANSE_TRIM_MODES:
            errors.append(
                f"Invalid trim option: '{trim}'. Must be one of: {', '.join(CLEANSE_TRIM_MODES)}"
            )

        case = config.get("case", _DEFAULTS["case"])
        if case not in CLEANSE_CASES:
            errors.append(
                f"Invalid case option: '{case}'. Must be one of: {', '.join(CLEANSE_CASES)}"
            )

        if config.get("blanks_to_null") is True and config.get("nulls_to_blank") is True:
            errors.append(
                "Blanks to null and nulls to blank cannot both be on: one undoes the other. "
                "Turn one of them off"
            )

        return errors

    def to_python_code(
        self,
        tool_id: str,
        config: dict[str, Any],
        input_vars: dict[str, str | list[str]],
    ) -> tuple[list[str], dict[str, str]]:
        """Generate Python code for the Cleanse tool."""
        from app.domain.workflow.code_generator import PythonCodeGenerator

        input_var = self._get_input_var(input_vars.get(CommonSockets.INPUT))
        output_var = f"df_{PythonCodeGenerator.sanitize_var_name(tool_id)}"

        errors = self._config_errors(config)
        if errors:
            raise ToolError(f"Cleanse: {errors[0]}")
        op = self._build_operation(config)
        lines = op.to_code(input_var, output_var)

        return (lines, {CommonSockets.OUTPUT: output_var})
