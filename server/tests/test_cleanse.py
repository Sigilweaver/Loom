"""Tests for the Cleanse tool."""

import datetime as dt
from decimal import Decimal
from typing import Any

import polars as pl
import pytest
from polars.testing import assert_frame_equal

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.expr_builder import CleanseOperation
from app.domain.tools.implementations.cleanse import CleanseTool
from app.domain.tools.sockets import CommonSockets
from app.utils.errors import ToolError
from app.utils.type_mapping import schema_from_polars

# Every option off: Cleanse then leaves the data as it is.
OFF: dict[str, Any] = {
    "trim": "none",
    "collapse_whitespace": False,
    "remove_digits": False,
    "remove_punctuation": False,
    "case": "none",
    "blanks_to_null": False,
    "nulls_to_blank": False,
    "nulls_to_zero": False,
}


@pytest.fixture
def tool() -> CleanseTool:
    return CleanseTool()


@pytest.fixture
def data() -> pl.LazyFrame:
    return pl.LazyFrame(
        {
            "id": [1, 2, 3, 4],
            "name": ["  ada  LEE ", "\tbob\n", None, "   "],
            "code": ["A-1!", " b 2 ", "", None],
            "score": pl.Series([None, 2, None, 4], dtype=pl.Int16),
            "ratio": [0.5, None, float("nan"), None],
            "day": [dt.date(2026, 1, 1), None, dt.date(2026, 1, 3), None],
        }
    )


def only(columns: list[str], **options: Any) -> dict[str, Any]:
    """Config that cleans ``columns`` with the given options and every other one off."""
    return {**OFF, "columns": columns, **options}


async def run(tool: CleanseTool, lf: pl.LazyFrame, config: dict[str, Any]) -> pl.DataFrame:
    result = await tool.execute(config, {CommonSockets.INPUT: lf})
    return result[CommonSockets.OUTPUT].collect()


async def values(tool: CleanseTool, texts: list[str | None], **options: Any) -> list[Any]:
    """Clean one String column ``s`` and return its values."""
    lf = pl.LazyFrame({"s": pl.Series(texts, dtype=pl.String)})
    return (await run(tool, lf, only(["s"], **options)))["s"].to_list()


class TestRegistration:
    def test_registered_and_streaming(self, tool: CleanseTool):
        from app.domain.tools.registry import ToolRegistry

        assert isinstance(ToolRegistry.get("Cleanse"), CleanseTool)
        assert tool.is_blocking({}) is False
        assert tool.should_cache({}) is False

    def test_cache_keys_fill_defaults_and_ignore_editor_state(self, tool: CleanseTool):
        keys = tool.cache_keys({"columns": ["a"], "_emit": {"columns": True}})
        assert keys == {
            "columns": ["a"],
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

    def test_cache_keys_change_with_an_option(self, tool: CleanseTool):
        assert tool.cache_keys({"columns": ["a"]}) != tool.cache_keys(
            {"columns": ["a"], "case": "upper"}
        )

    def test_studio_default_reports_no_unknown_keys(self, tool: CleanseTool):
        assert tool.unknown_config_keys({"columns": [], **OFF, "trim": "both"}) == []
        assert tool.unknown_config_keys({"columns": [], "colums": []}) == ["colums"]


class TestTrim:
    @pytest.mark.parametrize(
        ("trim", "expected"),
        [
            ("both", ["a b", "x", ""]),
            ("start", ["a b  ", "x\t\n", ""]),
            ("end", ["  a b", "  x", ""]),
            ("none", ["  a b  ", "  x\t\n", "   "]),
        ],
    )
    async def test_trim_modes(self, tool: CleanseTool, trim: str, expected: list[str]):
        # Unicode whitespace (tab, newline, no-break space) counts as whitespace.
        assert await values(tool, ["  a b  ", "  x\t\n", "   "], trim=trim) == expected

    async def test_trim_defaults_to_both(self, tool: CleanseTool):
        lf = pl.LazyFrame({"s": [" a "]})
        out = await run(tool, lf, {"columns": ["s"]})
        assert out["s"].to_list() == ["a"]


class TestCollapseWhitespace:
    async def test_each_run_becomes_one_space(self, tool: CleanseTool):
        assert await values(tool, ["a  b\t\tc\n\nd", "a  b"], collapse_whitespace=True) == [
            "a b c d",
            "a b",
        ]

    async def test_without_trim_the_ends_keep_one_space(self, tool: CleanseTool):
        assert await values(tool, ["  a   b  "], collapse_whitespace=True) == [" a b "]

    async def test_with_trim(self, tool: CleanseTool):
        assert await values(tool, ["  a   b  "], collapse_whitespace=True, trim="both") == ["a b"]
        assert await values(tool, ["  a   b  "], collapse_whitespace=True, trim="start") == ["a b "]

    async def test_off_keeps_inner_whitespace(self, tool: CleanseTool):
        assert await values(tool, ["a  b"], trim="both") == ["a  b"]


class TestRemoveCharacters:
    async def test_remove_digits(self, tool: CleanseTool):
        assert await values(tool, ["a1b22c333", "2026", "x-1.5"], remove_digits=True) == [
            "abc",
            "",
            "x-.",
        ]

    async def test_only_ascii_digits_are_removed(self, tool: CleanseTool):
        # Arabic-Indic and full-width digits are kept.
        assert await values(tool, ["١٢x３"], remove_digits=True) == ["١٢x３"]

    async def test_remove_every_ascii_punctuation_character(self, tool: CleanseTool):
        punctuation = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"
        assert len(punctuation) == 32
        assert await values(tool, [f"a{punctuation}b"], remove_punctuation=True) == ["ab"]

    async def test_letters_digits_and_spaces_are_not_punctuation(self, tool: CleanseTool):
        assert await values(tool, ["Ab 1 é"], remove_punctuation=True) == ["Ab 1 é"]

    async def test_other_punctuation_is_kept(self, tool: CleanseTool):
        assert await values(tool, ["¿sí? «a» …"], remove_punctuation=True) == ["¿sí «a» …"]

    async def test_both_removals(self, tool: CleanseTool):
        assert await values(
            tool, ["(555) 123-4567 ext. 9"], remove_digits=True, remove_punctuation=True
        ) == ["  ext "]


class TestCase:
    @pytest.mark.parametrize(
        ("case", "expected"),
        [
            ("upper", ["HELLO WORLD", "ÉCOLE"]),
            ("lower", ["hello world", "école"]),
            ("title", ["Hello World", "École"]),
            ("none", ["hELLO wORLD", "école"]),
        ],
    )
    async def test_cases(self, tool: CleanseTool, case: str, expected: list[str]):
        assert await values(tool, ["hELLO wORLD", "école"], case=case) == expected

    async def test_title_case_starts_a_word_after_any_non_letter(self, tool: CleanseTool):
        assert await values(tool, ["o'neil-smith 3rd"], case="title") == ["O'Neil-Smith 3Rd"]


class TestBlanksAndNulls:
    async def test_blanks_to_null(self, tool: CleanseTool):
        assert await values(tool, ["", "a", None], blanks_to_null=True) == [None, "a", None]

    async def test_whitespace_only_is_blank_after_trim(self, tool: CleanseTool):
        assert await values(tool, ["   ", "\t"], blanks_to_null=True, trim="both") == [None, None]

    async def test_whitespace_only_is_not_blank_without_trim(self, tool: CleanseTool):
        assert await values(tool, ["   "], blanks_to_null=True) == ["   "]

    async def test_nulls_to_blank(self, tool: CleanseTool):
        assert await values(tool, [None, "a", ""], nulls_to_blank=True) == ["", "a", ""]

    async def test_nulls_stay_null_otherwise(self, tool: CleanseTool):
        assert await values(
            tool,
            [None],
            trim="both",
            collapse_whitespace=True,
            remove_digits=True,
            remove_punctuation=True,
            case="upper",
        ) == [None]


class TestOrderOfSteps:
    async def test_removal_comes_before_trim(self, tool: CleanseTool):
        # Removing the digits leaves a trailing space that the trim then strips.
        assert await values(tool, [" ab 12"], remove_digits=True, trim="both") == ["ab"]
        assert await values(tool, ["!! ab !!"], remove_punctuation=True, trim="both") == ["ab"]

    async def test_removal_comes_before_collapse(self, tool: CleanseTool):
        assert await values(tool, ["a 1 b"], remove_digits=True, collapse_whitespace=True) == [
            "a b"
        ]

    async def test_trim_and_removal_come_before_blanks_to_null(self, tool: CleanseTool):
        assert await values(
            tool,
            [" 42 ", "--"],
            remove_digits=True,
            remove_punctuation=True,
            blanks_to_null=True,
            trim="both",
        ) == [None, None]

    async def test_case_with_collapse(self, tool: CleanseTool):
        # Case and whitespace steps touch different characters, so their order
        # cannot be seen; together they give one space and title-cased words.
        assert await values(tool, ["ab\t\tcd"], collapse_whitespace=True, case="title") == ["Ab Cd"]

    async def test_every_text_option_together(self, tool: CleanseTool):
        assert await values(
            tool,
            ["  ada  LEE 1st!! ", "  12 -- ", None],
            trim="both",
            collapse_whitespace=True,
            remove_digits=True,
            remove_punctuation=True,
            case="title",
            blanks_to_null=True,
        ) == ["Ada Lee St", None, None]


class TestNullsToZero:
    async def test_keeps_each_numeric_type(self, tool: CleanseTool):
        lf = pl.LazyFrame(
            {
                "i8": pl.Series([None, 1], dtype=pl.Int8),
                "u64": pl.Series([None, 1], dtype=pl.UInt64),
                "f32": pl.Series([None, 1.5], dtype=pl.Float32),
                "f64": [None, 2.5],
                "dec": pl.Series([None, Decimal("1.25")], dtype=pl.Decimal(10, 2)),
            }
        )
        out = await run(tool, lf, only(lf.collect_schema().names(), nulls_to_zero=True))
        expected = pl.DataFrame(
            {
                "i8": pl.Series([0, 1], dtype=pl.Int8),
                "u64": pl.Series([0, 1], dtype=pl.UInt64),
                "f32": pl.Series([0.0, 1.5], dtype=pl.Float32),
                "f64": [0.0, 2.5],
                "dec": pl.Series([Decimal("0.00"), Decimal("1.25")], dtype=pl.Decimal(10, 2)),
            }
        )
        assert_frame_equal(out, expected)

    async def test_nan_is_not_null(self, tool: CleanseTool, data: pl.LazyFrame):
        out = await run(tool, data, only(["ratio"], nulls_to_zero=True))
        assert out["ratio"].to_list()[:2] == [0.5, 0.0]
        assert out["ratio"].is_nan().to_list() == [False, False, True, False]

    async def test_text_and_other_types_are_not_filled(self, tool: CleanseTool, data: pl.LazyFrame):
        lf = data.with_columns(flag=pl.Series([None, True, False, None], dtype=pl.Boolean))
        out = await run(tool, lf, only(["name", "day", "flag", "score"], nulls_to_zero=True))
        assert out["name"].to_list() == ["  ada  LEE ", "\tbob\n", None, "   "]
        assert out["day"].null_count() == 2
        assert out["flag"].null_count() == 2
        assert out["score"].to_list() == [0, 2, 0, 4]

    async def test_off_keeps_numeric_nulls(self, tool: CleanseTool, data: pl.LazyFrame):
        out = await run(tool, data, only(["score"], trim="both", case="upper"))
        assert out["score"].to_list() == [None, 2, None, 4]


class TestColumnSelection:
    async def test_text_options_skip_non_string_columns(self, tool: CleanseTool):
        lf = pl.LazyFrame(
            {
                "s": [" a1 "],
                "n": [1],
                "cat": pl.Series([" a1 "], dtype=pl.Categorical),
                "lst": [[" a1 "]],
            }
        )
        config = only(
            ["s", "n", "cat", "lst"],
            trim="both",
            remove_digits=True,
            case="upper",
            blanks_to_null=True,
        )
        out = await run(tool, lf, config)
        assert_frame_equal(out, lf.collect().with_columns(s=pl.lit("A")))

    async def test_other_columns_and_order_are_untouched(
        self, tool: CleanseTool, data: pl.LazyFrame
    ):
        config = only(["code"], trim="both", remove_punctuation=True, case="lower")
        out = await run(tool, data, config)
        original = data.collect()
        assert out.columns == original.columns
        assert out.schema == original.schema
        assert_frame_equal(out.drop("code"), original.drop("code"))
        assert out["code"].to_list() == ["a1", "b 2", "", None]

    async def test_chosen_order_does_not_move_columns(self, tool: CleanseTool, data: pl.LazyFrame):
        out = await run(tool, data, only(["score", "name"], trim="both", nulls_to_zero=True))
        assert out.columns == data.collect_schema().names()

    async def test_all_text_columns(self, tool: CleanseTool, data: pl.LazyFrame):
        config = {**OFF, "all_text_columns": True, "trim": "both", "nulls_to_blank": True}
        out = await run(tool, data, config)
        assert out["name"].to_list() == ["ada  LEE", "bob", "", ""]
        assert out["code"].to_list() == ["A-1!", "b 2", "", ""]
        # Number and date columns are not text columns.
        assert out["score"].to_list() == [None, 2, None, 4]
        assert out["day"].null_count() == 2

    async def test_all_text_columns_ignores_the_column_list(
        self, tool: CleanseTool, data: pl.LazyFrame
    ):
        config = {
            **OFF,
            "all_text_columns": True,
            "columns": ["score", "missing"],
            "case": "upper",
            "nulls_to_zero": True,
        }
        out = await run(tool, data, config)
        assert out["name"].to_list()[0] == "  ADA  LEE "
        assert out["code"].to_list()[0] == "A-1!"
        # nulls_to_zero has no number column to work on.
        assert out["score"].to_list() == [None, 2, None, 4]

    async def test_all_text_columns_with_no_text_column(self, tool: CleanseTool):
        lf = pl.LazyFrame({"n": [1, None]})
        out = await run(tool, lf, {"all_text_columns": True, "case": "upper"})
        assert_frame_equal(out, lf.collect())

    async def test_column_names_resolve_case_insensitively(
        self, tool: CleanseTool, data: pl.LazyFrame
    ):
        out = await run(tool, data, only(["NAME", "Name"], trim="both"))
        assert out.columns == data.collect_schema().names()
        assert out["name"].to_list() == ["ada  LEE", "bob", None, ""]

    async def test_every_option_off_passes_through(self, tool: CleanseTool, data: pl.LazyFrame):
        out = await run(tool, data, only(["name", "score"]))
        assert_frame_equal(out, data.collect())

    async def test_empty_input(self, tool: CleanseTool):
        lf = pl.LazyFrame(schema={"s": pl.String, "n": pl.Int32})
        out = await run(tool, lf, only(["s", "n"], trim="both", nulls_to_zero=True))
        assert out.height == 0
        assert out.schema == lf.collect_schema()

    async def test_stays_lazy(self, tool: CleanseTool, data: pl.LazyFrame):
        result = await tool.execute(only(["name"], trim="both"), {CommonSockets.INPUT: data})
        assert isinstance(result[CommonSockets.OUTPUT], pl.LazyFrame)


class TestOutputSchema:
    @pytest.mark.parametrize(
        "config",
        [
            only(["name", "score", "day"], trim="both", case="title", nulls_to_zero=True),
            {**OFF, "all_text_columns": True, "remove_digits": True, "nulls_to_blank": True},
            only(["code"], blanks_to_null=True),
            only(["id"]),
        ],
    )
    async def test_schema_matches_execution(
        self, tool: CleanseTool, data: pl.LazyFrame, config: dict[str, Any]
    ):
        input_schema = schema_from_polars(data)
        result = await tool.get_output_schema(config, {CommonSockets.INPUT: input_schema})
        out = result[CommonSockets.OUTPUT]
        executed = schema_from_polars(await run(tool, data, config))
        assert [(c.name, c.dtype) for c in out.columns] == [
            (c.name, c.dtype) for c in executed.columns
        ]
        assert [(c.name, c.dtype) for c in out.columns] == [
            (c.name, c.dtype) for c in input_schema.columns
        ]

    async def test_row_count_is_kept(self, tool: CleanseTool):
        schema = DataSchema(
            columns=[ColumnSchema(name="s", dtype=PolarsDataType.STRING, nullable=False)],
            row_count=7,
        )
        result = await tool.get_output_schema(only(["s"], trim="both"), {"input": schema})
        assert result["output"] == DataSchema(columns=schema.columns, row_count=7)

    async def test_blanks_to_null_marks_cleaned_text_nullable(self, tool: CleanseTool):
        schema = DataSchema(
            columns=[
                ColumnSchema(name="s", dtype=PolarsDataType.STRING, nullable=False),
                ColumnSchema(name="t", dtype=PolarsDataType.STRING, nullable=False),
                ColumnSchema(name="n", dtype=PolarsDataType.INT64, nullable=False),
            ]
        )
        result = await tool.get_output_schema(
            only(["s", "n"], blanks_to_null=True), {"input": schema}
        )
        nullable = {c.name: c.nullable for c in result["output"].columns}
        assert nullable == {"s": True, "t": False, "n": False}

    async def test_needs_an_input(self, tool: CleanseTool):
        with pytest.raises(ToolError, match="no input schema"):
            await tool.get_output_schema(only(["s"]), {})


class TestValidation:
    async def test_valid_configs_pass(self, tool: CleanseTool):
        assert await tool.validate_config(only(["a"])) == []
        assert await tool.validate_config({"all_text_columns": True}) == []
        assert await tool.validate_config({"columns": ["a"], "blanks_to_null": True}) == []

    async def test_needs_columns_or_all_text(self, tool: CleanseTool):
        errors = await tool.validate_config({"columns": []})
        assert errors == ["Choose the columns to clean, or turn on all text columns"]
        assert await tool.validate_config({}) == errors
        assert await tool.validate_config({"all_text_columns": False, "columns": []}) == errors

    async def test_blanks_to_null_and_nulls_to_blank_exclude_each_other(self, tool: CleanseTool):
        errors = await tool.validate_config(
            {"columns": ["a"], "blanks_to_null": True, "nulls_to_blank": True}
        )
        assert len(errors) == 1
        assert "cannot both be on" in errors[0]
        assert await tool.validate_config({"columns": ["a"], "nulls_to_blank": True}) == []

    async def test_every_option_off_is_valid(self, tool: CleanseTool):
        # Nothing to do is not an error: the data passes through unchanged.
        assert await tool.validate_config(only(["a"])) == []

    async def test_enums(self, tool: CleanseTool):
        errors = await tool.validate_config({"columns": ["a"], "trim": "left", "case": "Upper"})
        assert errors == [
            "Invalid trim option: 'left'. Must be one of: none, both, start, end",
            "Invalid case option: 'Upper'. Must be one of: none, upper, lower, title",
        ]

    @pytest.mark.parametrize(
        "key",
        [
            "all_text_columns",
            "collapse_whitespace",
            "remove_digits",
            "remove_punctuation",
            "blanks_to_null",
            "nulls_to_blank",
            "nulls_to_zero",
        ],
    )
    async def test_booleans(self, tool: CleanseTool, key: str):
        assert await tool.validate_config({"columns": ["a"], key: "true"}) == [
            f"'{key}' must be true or false"
        ]

    @pytest.mark.parametrize("columns", ["a", ["a", ""], ["a", 1], [" "]])
    async def test_column_list_shape(self, tool: CleanseTool, columns: Any):
        assert "'columns' must be a list of column names" in await tool.validate_config(
            {"columns": columns}
        )

    async def test_duplicate_columns(self, tool: CleanseTool):
        assert await tool.validate_config({"columns": ["a", "b", "a"]}) == [
            "Column 'a' is listed more than once"
        ]

    async def test_all_text_columns_skips_the_list_checks(self, tool: CleanseTool):
        assert await tool.validate_config({"all_text_columns": True, "columns": ["a", "a"]}) == []

    async def test_execute_raises_on_invalid_config(self, tool: CleanseTool, data: pl.LazyFrame):
        with pytest.raises(ToolError, match="Cleanse: Choose the columns"):
            await run(tool, data, {"columns": []})
        with pytest.raises(ToolError, match="cannot both be on"):
            await run(tool, data, only(["name"], blanks_to_null=True, nulls_to_blank=True))

    async def test_needs_a_single_input(self, tool: CleanseTool, data: pl.LazyFrame):
        with pytest.raises(ToolError, match="no input connected"):
            await tool.execute(only(["name"]), {})
        with pytest.raises(ToolError, match="single input"):
            await tool.execute(only(["name"]), {CommonSockets.INPUT: [data, data]})


class TestColumnChecks:
    """Checks that need the input schema, in execute and get_output_schema alike."""

    async def check(self, tool: CleanseTool, lf: pl.LazyFrame, config: dict[str, Any], match: str):
        with pytest.raises(ToolError, match=match):
            await run(tool, lf, config)
        with pytest.raises(ToolError, match=match):
            await tool.get_output_schema(config, {CommonSockets.INPUT: schema_from_polars(lf)})

    async def test_missing_column(self, tool: CleanseTool, data: pl.LazyFrame):
        await self.check(
            tool,
            data,
            only(["name", "nmae"], trim="both"),
            r"Cleanse: column 'nmae' is not in the input\. Available columns: id, name",
        )

    async def test_several_missing_columns(self, tool: CleanseTool, data: pl.LazyFrame):
        await self.check(
            tool, data, only(["x", "y"]), "Cleanse: columns 'x', 'y' are not in the input"
        )


class TestCodeExport:
    """The exported lines produce the same frame as execute()."""

    @pytest.mark.parametrize(
        "config",
        [
            only(
                ["name", "code", "score", "ratio", "day", "id"],
                trim="both",
                collapse_whitespace=True,
                remove_digits=True,
                remove_punctuation=True,
                case="title",
                blanks_to_null=True,
                nulls_to_zero=True,
            ),
            only(["name", "code"], trim="start", case="upper", nulls_to_blank=True),
            only(["code"], trim="end", case="lower"),
            only(["score", "ratio"], nulls_to_zero=True),
            {**OFF, "all_text_columns": True, "remove_punctuation": True, "nulls_to_zero": True},
            {"all_text_columns": True},
            {"columns": ["name"]},
            only(["name", "score"]),
        ],
    )
    async def test_exported_code_matches_engine(
        self, tool: CleanseTool, data: pl.LazyFrame, config: dict[str, Any]
    ):
        lines, outputs = tool.to_python_code("c1", config, {CommonSockets.INPUT: "df_in"})
        namespace: dict[str, Any] = {"pl": pl, "df_in": data}
        exec("\n".join(lines), namespace)
        exported = namespace[outputs[CommonSockets.OUTPUT]].collect()
        assert_frame_equal(exported, await run(tool, data, config))

    def test_no_op_exports_a_copy(self, tool: CleanseTool):
        lines, _ = tool.to_python_code("c1", only(["a"]), {CommonSockets.INPUT: "df_in"})
        assert lines == ["df_c1 = df_in"]

    def test_quotes_column_names(self, tool: CleanseTool):
        lines, _ = tool.to_python_code(
            "c1", only(['say "hi"'], case="upper"), {CommonSockets.INPUT: "df_in"}
        )
        assert '_cleanse_cols = ["say \\"hi\\""]' in lines

    def test_invalid_config_raises(self, tool: CleanseTool):
        with pytest.raises(ToolError, match="Choose the columns to clean"):
            tool.to_python_code("c1", {}, {CommonSockets.INPUT: "df_in"})


class TestOperation:
    def test_no_op(self):
        assert CleanseOperation(columns=["a"], trim="none").is_noop()
        assert not CleanseOperation(columns=["a"]).is_noop()  # trims by default
        assert not CleanseOperation(columns=["a"], trim="none", nulls_to_zero=True).is_noop()

    def test_chosen_columns_for_all_text(self):
        schema = pl.Schema({"a": pl.Int64, "b": pl.String, "c": pl.Categorical(), "d": pl.String})
        assert CleanseOperation(columns=None).chosen(schema) == ["b", "d"]
        assert CleanseOperation(columns=["a", "c"]).chosen(schema) == ["a", "c"]
