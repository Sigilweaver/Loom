"""Tests for the Find Replace tool."""

from typing import Any

import polars as pl
import pytest
from polars.testing import assert_frame_equal

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.implementations.find_replace import FindReplaceTool
from app.domain.tools.sockets import FindReplaceSockets
from app.utils.errors import ToolError
from app.utils.type_mapping import schema_from_polars

DATA = FindReplaceSockets.INPUT
LOOKUP = FindReplaceSockets.INPUT_LOOKUP
OUT = FindReplaceSockets.OUTPUT


@pytest.fixture
def tool() -> FindReplaceTool:
    return FindReplaceTool()


@pytest.fixture
def data() -> pl.LazyFrame:
    return pl.LazyFrame(
        {"id": [0, 1, 2, 3, 4, 5], "state": ["NY", "CA", "ny", None, "TX", "NY"], "n": range(6)}
    )


@pytest.fixture
def lookup() -> pl.LazyFrame:
    return pl.LazyFrame(
        {"code": ["NY", "CA", "WA"], "name": ["New York", "California", "Washington"]}
    )


def fr(**config: Any) -> dict[str, Any]:
    return {"column": "state", "findColumn": "code", "replaceColumn": "name", **config}


async def run(
    tool: FindReplaceTool, data: pl.LazyFrame, lookup: pl.LazyFrame, config: dict[str, Any]
) -> pl.DataFrame:
    result = await tool.execute(config, {DATA: data, LOOKUP: lookup})
    return result[OUT].collect()


async def values(
    tool: FindReplaceTool,
    data: pl.LazyFrame,
    lookup: pl.LazyFrame,
    config: dict[str, Any],
    column: str = "state",
) -> list[Any]:
    return (await run(tool, data, lookup, config))[column].to_list()


class TestRegistration:
    def test_registered_and_blocking(self, tool: FindReplaceTool):
        from app.domain.tools.registry import ToolRegistry

        assert isinstance(ToolRegistry.get("FindReplace"), FindReplaceTool)
        assert tool.is_blocking({}) is True
        assert tool.should_cache({}) is True

    def test_cache_keys_ignore_editor_state_and_fill_defaults(self, tool: FindReplaceTool):
        config = {**fr(), "_emit": {"column": True}}
        assert tool.cache_keys(config) == {
            "column": "state",
            "findColumn": "code",
            "replaceColumn": "name",
            "outputColumn": "",
            "caseSensitive": True,
            "unmatched": "keep",
        }
        assert tool.cache_keys(config) == tool.cache_keys(
            {**config, "caseSensitive": True, "unmatched": "keep", "outputColumn": ""}
        )

    def test_studio_default_reports_no_unknown_keys(self, tool: FindReplaceTool):
        default = {
            "column": "",
            "findColumn": "",
            "replaceColumn": "",
            "outputColumn": "",
            "caseSensitive": True,
            "unmatched": "keep",
        }
        assert tool.unknown_config_keys(default) == []


class TestReplace:
    async def test_replaces_matches_in_place(self, tool, data, lookup):
        out = await run(tool, data, lookup, fr())
        expected = data.collect().with_columns(
            state=pl.Series(["New York", "California", "ny", None, "TX", "New York"])
        )
        assert_frame_equal(out, expected)

    async def test_overwrite_keeps_the_column_position(self, tool, data, lookup):
        out = await run(tool, data, lookup, fr())
        assert out.columns == ["id", "state", "n"]

    async def test_case_sensitive_by_default(self, tool, data, lookup):
        assert (await values(tool, data, lookup, fr()))[2] == "ny"

    async def test_case_insensitive(self, tool, data, lookup):
        out = await values(tool, data, lookup, fr(caseSensitive=False))
        assert out == ["New York", "California", "New York", None, "TX", "New York"]

    async def test_case_insensitive_first_of_differently_cased_finds_wins(self, tool, data):
        lookup = pl.LazyFrame({"code": ["ny", "NY"], "name": ["first", "second"]})
        out = await values(tool, data, lookup, fr(caseSensitive=False))
        assert out[0] == out[2] == out[5] == "first"
        # Case-sensitive, each spelling has its own row.
        out = await values(tool, data, lookup, fr())
        assert out[0] == "second"
        assert out[2] == "first"

    async def test_case_insensitive_compares_lowercase_text(self, tool):
        data = pl.LazyFrame({"state": ["STRASSE"]})
        lookup = pl.LazyFrame({"code": ["straße"], "name": ["hit"]})
        # Lowercase forms differ, so no match (no other case folding).
        assert await values(tool, data, lookup, fr(caseSensitive=False)) == ["STRASSE"]

    async def test_unmatched_null(self, tool, data, lookup):
        out = await values(tool, data, lookup, fr(unmatched="null"))
        assert out == ["New York", "California", None, None, None, "New York"]

    async def test_new_column_at_the_end(self, tool, data, lookup):
        out = await run(tool, data, lookup, fr(outputColumn="state_name"))
        assert out.columns == ["id", "state", "n", "state_name"]
        assert out["state"].to_list() == data.collect()["state"].to_list()
        assert out["state_name"].to_list() == [
            "New York",
            "California",
            "ny",
            None,
            "TX",
            "New York",
        ]

    async def test_new_column_unmatched_null(self, tool, data, lookup):
        out = await values(tool, data, lookup, fr(outputColumn="x", unmatched="null"), "x")
        assert out == ["New York", "California", None, None, None, "New York"]

    async def test_no_lookup_column_reaches_the_output(self, tool, data):
        lookup = pl.LazyFrame({"code": ["NY"], "name": ["New York"], "extra": [1], "id": [9]})
        out = await run(tool, data, lookup, fr())
        assert out.columns == ["id", "state", "n"]
        assert out["id"].to_list() == list(range(6))

    async def test_find_and_replace_can_be_the_same_column(self, tool, data):
        lookup = pl.LazyFrame({"code": ["NY"]})
        config = fr(replaceColumn="code", caseSensitive=False)
        assert (await values(tool, data, lookup, config))[:3] == ["NY", "CA", "NY"]

    async def test_column_names_resolve_case_insensitively(self, tool, data, lookup):
        config = {"column": "STATE", "findColumn": "Code", "replaceColumn": "NAME"}
        assert await values(tool, data, lookup, config) == await values(tool, data, lookup, fr())


class TestRowsAndOrder:
    async def test_duplicate_finds_add_no_rows_and_the_first_wins(self, tool, data):
        lookup = pl.LazyFrame(
            {"code": ["NY", "NY", "CA", "NY", "CA"], "name": ["one", "two", "cal", "three", "x"]}
        )
        out = await run(tool, data, lookup, fr())
        assert out.height == 6
        assert out["id"].to_list() == list(range(6))
        assert out["state"].to_list() == ["one", "cal", "ny", None, "TX", "one"]

    async def test_many_duplicates_with_many_rows(self, tool):
        data = pl.LazyFrame({"id": range(1000), "state": ["a", "b", "c", "d"] * 250})
        lookup = pl.LazyFrame({"code": ["a", "b"] * 50, "name": [str(i) for i in range(100)]})
        out = await run(tool, data, lookup, fr())
        assert out.height == 1000
        assert out["id"].to_list() == list(range(1000))
        assert out["state"].to_list()[:4] == ["0", "1", "c", "d"]

    async def test_row_order_is_kept(self, tool):
        # Matches spread through a shuffled column must come back in input order.
        keys = [f"k{(i * 7919) % 500}" for i in range(2000)]
        data = pl.LazyFrame({"id": range(2000), "state": keys})
        lookup = pl.LazyFrame(
            {"code": [f"k{i}" for i in range(0, 500, 3)], "name": range(0, 500, 3)}
        ).with_columns(pl.col("name").cast(pl.String))
        out = await run(tool, data, lookup, fr())
        assert out["id"].to_list() == list(range(2000))
        expected = [k[1:] if int(k[1:]) % 3 == 0 else k for k in keys]
        assert out["state"].to_list() == expected

    @pytest.mark.parametrize(
        "config", [fr(), fr(caseSensitive=False), fr(unmatched="null", outputColumn="x")]
    )
    async def test_streaming_engine_gives_the_same_rows(self, tool, data, lookup, config):
        result = (await tool.execute(config, {DATA: data, LOOKUP: lookup}))[OUT]
        assert_frame_equal(result.collect(engine="streaming"), result.collect())

    async def test_empty_lookup(self, tool, data):
        lookup = pl.LazyFrame(schema={"code": pl.String, "name": pl.String})
        assert_frame_equal(await run(tool, data, lookup, fr()), data.collect())
        assert await values(tool, data, lookup, fr(unmatched="null")) == [None] * 6

    async def test_empty_data(self, tool, data, lookup):
        out = await run(tool, data.head(0), lookup, fr())
        assert out.height == 0
        assert out.schema == data.collect_schema()
        out = await run(tool, data.head(0), lookup, fr(outputColumn="x"))
        assert out.columns == ["id", "state", "n", "x"]


class TestNulls:
    async def test_null_data_never_matches_a_null_find(self, tool, data):
        lookup = pl.LazyFrame({"code": [None, "NY"], "name": ["was null", "New York"]})
        out = await values(tool, data, lookup, fr())
        assert out[3] is None
        assert out[0] == "New York"
        out = await values(tool, data, lookup, fr(caseSensitive=False))
        assert out[3] is None

    async def test_a_null_replace_value_replaces(self, tool, data):
        lookup = pl.LazyFrame(
            {"code": ["NY"], "name": [None]}, schema_overrides={"name": pl.String}
        )
        out = await values(tool, data, lookup, fr())
        assert out == [None, "CA", "ny", None, "TX", None]


class TestTypes:
    async def test_matching_types_keep_the_type(self, tool):
        data = pl.LazyFrame({"state": [1, 2, 3]}, schema={"state": pl.Int32})
        lookup = pl.LazyFrame(
            {"code": [1, 3], "name": [10, 30]}, schema={"code": pl.Int32, "name": pl.Int32}
        )
        out = await run(tool, data, lookup, fr())
        assert out.schema["state"] == pl.Int32
        assert out["state"].to_list() == [10, 2, 30]

    async def test_different_key_types_are_compared_as_text(self, tool):
        data = pl.LazyFrame({"state": [1, 2, 3]})
        lookup = pl.LazyFrame({"code": ["1", "3", "x"], "name": [100, 300, 0]})
        out = await run(tool, data, lookup, fr())
        assert out.schema["state"] == pl.Int64
        assert out["state"].to_list() == [100, 2, 300]

    async def test_text_is_not_a_number(self, tool):
        # 1.0 is "1.0" as text, so it does not match "1".
        data = pl.LazyFrame({"state": [1.0, 2.5]})
        lookup = pl.LazyFrame({"code": [1, 2], "name": [-1.0, -2.0]})
        assert await values(tool, data, lookup, fr()) == [1.0, 2.5]
        lookup = pl.LazyFrame({"code": ["1.0", "2.5"], "name": [-1.0, -2.0]})
        assert await values(tool, data, lookup, fr()) == [-1.0, -2.0]

    async def test_keep_with_a_different_replace_type_gives_text(self, tool):
        data = pl.LazyFrame({"state": [1, 2, None]})
        lookup = pl.LazyFrame({"code": [1], "name": ["one"]})
        out = await run(tool, data, lookup, fr())
        assert out.schema["state"] == pl.String
        assert out["state"].to_list() == ["one", "2", None]

    async def test_keep_with_a_text_column_and_number_replacements_gives_text(self, tool, data):
        lookup = pl.LazyFrame({"code": ["NY"], "name": [1]})
        out = await run(tool, data, lookup, fr(outputColumn="x"))
        assert out.schema["x"] == pl.String
        assert out.schema["state"] == pl.String
        assert out["x"].to_list() == ["1", "CA", "ny", None, "TX", "1"]

    async def test_keep_with_another_number_type_gives_text_not_a_wider_number(self, tool):
        data = pl.LazyFrame({"state": [1, 2]}, schema={"state": pl.Int32})
        lookup = pl.LazyFrame(
            {"code": [1], "name": [10]}, schema={"code": pl.Int32, "name": pl.Int64}
        )
        out = await run(tool, data, lookup, fr())
        assert out.schema["state"] == pl.String
        assert out["state"].to_list() == ["10", "2"]

    async def test_null_takes_the_replace_type(self, tool):
        data = pl.LazyFrame({"state": ["a", "b"]})
        lookup = pl.LazyFrame({"code": ["a"], "name": [1.5]})
        out = await run(tool, data, lookup, fr(unmatched="null"))
        assert out.schema["state"] == pl.Float64
        assert out["state"].to_list() == [1.5, None]

    async def test_case_insensitive_on_numbers(self, tool):
        data = pl.LazyFrame({"state": [1, 2]})
        lookup = pl.LazyFrame({"code": [2], "name": [20]})
        out = await run(tool, data, lookup, fr(caseSensitive=False))
        assert out.schema["state"] == pl.Int64
        assert out["state"].to_list() == [1, 20]

    async def test_categorical_data_with_text_finds(self, tool):
        data = pl.LazyFrame({"state": ["NY", "CA"]}, schema={"state": pl.Categorical})
        lookup = pl.LazyFrame({"code": ["NY"], "name": ["New York"]})
        out = await run(tool, data, lookup, fr())
        assert out.schema["state"] == pl.String
        assert out["state"].to_list() == ["New York", "CA"]


class TestHelperNames:
    async def test_input_columns_with_the_helper_names_are_kept(self, tool):
        data = pl.LazyFrame(
            {
                "__find_replace_key": [7, 8],
                "__find_replace_value": ["a", "b"],
                "__find_replace_hit": [False, False],
                "state": ["NY", "CA"],
            }
        )
        lookup = pl.LazyFrame({"code": ["NY"], "name": ["New York"]})
        out = await run(tool, data, lookup, fr())
        assert out.columns == data.collect_schema().names()
        assert out["__find_replace_key"].to_list() == [7, 8]
        assert out["__find_replace_hit"].to_list() == [False, False]
        assert out["state"].to_list() == ["New York", "CA"]

    async def test_new_column_may_take_a_helper_name(self, tool, data, lookup):
        out = await run(tool, data, lookup, fr(outputColumn="__find_replace_value"))
        assert out.columns == ["id", "state", "n", "__find_replace_value"]
        assert out["__find_replace_value"].to_list()[:2] == ["New York", "California"]


class TestOutputSchema:
    async def schema(
        self, tool: FindReplaceTool, data: pl.LazyFrame, lookup: pl.LazyFrame, config: dict
    ) -> DataSchema:
        result = await tool.get_output_schema(
            config, {DATA: schema_from_polars(data), LOOKUP: schema_from_polars(lookup)}
        )
        return result[OUT]

    @pytest.mark.parametrize(
        ("lookup", "config"),
        [
            (pl.LazyFrame({"code": ["NY"], "name": ["x"]}), fr()),
            (pl.LazyFrame({"code": ["NY"], "name": ["x"]}), fr(outputColumn="new")),
            (pl.LazyFrame({"code": ["NY"], "name": [1]}), fr()),
            (pl.LazyFrame({"code": ["NY"], "name": [1]}), fr(unmatched="null")),
            (pl.LazyFrame({"code": [1], "name": [1.5]}), fr(outputColumn="new", unmatched="null")),
            (pl.LazyFrame({"code": ["NY"], "name": [True]}), fr(caseSensitive=False)),
        ],
    )
    async def test_columns_match_execution(self, tool, data, lookup, config):
        schema = await self.schema(tool, data, lookup, config)
        executed = schema_from_polars(
            (await tool.execute(config, {DATA: data, LOOKUP: lookup}))[OUT]
        )
        assert [(c.name, c.dtype) for c in schema.columns] == [
            (c.name, c.dtype) for c in executed.columns
        ]

    async def test_row_count_is_the_data_row_count(self, tool):
        columns = [ColumnSchema(name="state", dtype=PolarsDataType.STRING, nullable=True)]
        lookup = DataSchema(
            columns=[
                ColumnSchema(name="code", dtype=PolarsDataType.STRING, nullable=True),
                ColumnSchema(name="name", dtype=PolarsDataType.STRING, nullable=True),
            ],
            row_count=50,
        )
        for rows in (12, None):
            result = await tool.get_output_schema(
                fr(), {DATA: DataSchema(columns=columns, row_count=rows), LOOKUP: lookup}
            )
            assert result[OUT].row_count == rows

    async def test_utf8_and_string_are_one_type(self, tool):
        data = DataSchema(
            columns=[ColumnSchema(name="state", dtype=PolarsDataType.UTF8, nullable=True)]
        )
        lookup = DataSchema(
            columns=[
                ColumnSchema(name="code", dtype=PolarsDataType.STRING, nullable=True),
                ColumnSchema(name="name", dtype=PolarsDataType.STRING, nullable=False),
            ]
        )
        result = await tool.get_output_schema(fr(), {DATA: data, LOOKUP: lookup})
        assert result[OUT].columns[0].dtype == PolarsDataType.STRING


class TestValidation:
    async def test_valid_config_passes(self, tool):
        assert await tool.validate_config(fr()) == []
        assert (
            await tool.validate_config(fr(outputColumn="x", caseSensitive=False, unmatched="null"))
            == []
        )

    async def test_studio_default_asks_for_the_columns(self, tool):
        assert await tool.validate_config({}) == [
            "Choose the data column to change",
            "Choose the lookup column that holds the values to find",
            "Choose the lookup column that holds the replacement values",
        ]

    @pytest.mark.parametrize(
        ("key", "message"),
        [
            ("column", "Choose the data column to change"),
            ("findColumn", "Choose the lookup column that holds the values to find"),
            ("replaceColumn", "Choose the lookup column that holds the replacement values"),
        ],
    )
    @pytest.mark.parametrize("value", ["", "  ", None, 3])
    async def test_each_column_is_required(self, tool, key, message, value):
        assert await tool.validate_config({**fr(), key: value}) == [message]

    async def test_options(self, tool):
        assert await tool.validate_config(fr(unmatched="drop")) == [
            "Unknown unmatched option 'drop'. Must be one of: keep, null"
        ]
        assert await tool.validate_config(fr(caseSensitive="no")) == [
            "'caseSensitive' must be true or false"
        ]
        assert await tool.validate_config(fr(outputColumn=5)) == [
            "'outputColumn' must be text: a new column name, or empty"
        ]
        assert await tool.validate_config(fr(outputColumn="  ")) == [
            "The new column name is only spaces. Type a name, or leave it empty to change the "
            "column in place"
        ]

    async def test_execute_raises_on_invalid_config(self, tool, data, lookup):
        with pytest.raises(ToolError, match="Find Replace: Choose the data column to change"):
            await run(tool, data, lookup, {})
        with pytest.raises(ToolError, match="Unknown unmatched option"):
            await run(tool, data, lookup, fr(unmatched="drop"))


class TestErrors:
    """Checks that need the inputs, in execute and get_output_schema alike."""

    async def check_both(self, tool, data, lookup, config, match):
        with pytest.raises(ToolError, match=match):
            await run(tool, data, lookup, config)
        schemas = {DATA: schema_from_polars(data), LOOKUP: schema_from_polars(lookup)}
        with pytest.raises(ToolError, match=match):
            await tool.get_output_schema(config, schemas)

    @pytest.mark.parametrize(
        ("config", "match"),
        [
            (fr(column="nope"), r"column 'nope' is not in the data input\. Available columns: id"),
            (fr(findColumn="nope"), "find column 'nope' is not in the lookup input"),
            (fr(replaceColumn="nope"), "replace column 'nope' is not in the lookup input"),
            # A lookup column is not a data column, and the other way round.
            (fr(column="code"), "column 'code' is not in the data input"),
            (fr(findColumn="state"), "find column 'state' is not in the lookup input"),
        ],
    )
    async def test_missing_columns(self, tool, data, lookup, config, match):
        await self.check_both(tool, data, lookup, config, match)

    @pytest.mark.parametrize("name", ["n", "id", "state"])
    async def test_new_column_cannot_clash(self, tool, data, lookup, name):
        await self.check_both(
            tool,
            data,
            lookup,
            fr(outputColumn=name),
            f"the data input already has a column named '{name}'.*leave it empty",
        )

    async def test_list_columns_are_refused(self, tool, lookup):
        data = pl.LazyFrame({"state": [["NY"], ["CA"]]})
        await self.check_both(tool, data, lookup, fr(), "column 'state' holds List")
        lookup = pl.LazyFrame({"code": ["NY"], "name": [["x"]]})
        data = pl.LazyFrame({"state": ["NY"]})
        await self.check_both(tool, data, lookup, fr(), "replace column 'name' holds List")

    async def test_missing_lookup_input(self, tool, data):
        with pytest.raises(ToolError, match="no lookup table connected on socket 'input-lookup'"):
            await tool.execute(fr(), {DATA: data})
        with pytest.raises(ToolError, match="no lookup table schema on socket 'input-lookup'"):
            await tool.get_output_schema(fr(), {DATA: schema_from_polars(data)})
        with pytest.raises(ToolError, match="no lookup table connected on socket 'input-lookup'"):
            tool.to_python_code("t1", fr(), {DATA: "df_in"})

    async def test_missing_data_input(self, tool, lookup):
        with pytest.raises(ToolError, match="no data connected on socket 'input'"):
            await tool.execute(fr(), {LOOKUP: lookup})

    async def test_several_lookups(self, tool, data, lookup):
        with pytest.raises(ToolError, match="accepts one lookup table.*Union"):
            await tool.execute(fr(), {DATA: data, LOOKUP: [lookup, lookup]})


class TestCodeExport:
    """The exported lines produce the same frame as execute()."""

    @pytest.mark.parametrize(
        ("lookup", "config"),
        [
            (None, fr()),
            (None, fr(caseSensitive=False)),
            (None, fr(unmatched="null")),
            (None, fr(outputColumn="new", caseSensitive=False, unmatched="null")),
            (None, fr(outputColumn="__find_replace_key")),
            (pl.LazyFrame({"code": ["NY", "ny", None], "name": [1, 2, 3]}), fr()),
            (
                pl.LazyFrame({"code": ["NY", "ny", None], "name": [1, 2, 3]}),
                fr(caseSensitive=False),
            ),
            (pl.LazyFrame({"code": [0, 2, 2], "name": ["a", "b", "c"]}), fr(column="n")),
            (pl.LazyFrame({"code": ["0", "2"], "name": [7, 8]}), fr(column="n")),
            (
                pl.LazyFrame({"code": ["0", "2"], "name": [7, 8]}),
                fr(column="n", unmatched="null", outputColumn="m"),
            ),
            (pl.LazyFrame(schema={"code": pl.String, "name": pl.Int8}), fr()),
        ],
    )
    async def test_exported_code_matches_engine(self, tool, data, lookup, config):
        if lookup is None:
            lookup = pl.LazyFrame(
                {"code": ["NY", "CA", "NY", "ny"], "name": ["New York", "Cal", "dup", "low"]}
            )
        data = data.with_columns(pl.col("id").alias("__find_replace_hit"))
        lines, outputs = tool.to_python_code("t1", config, {DATA: "df_in", LOOKUP: "df_lookup"})
        namespace: dict[str, Any] = {"pl": pl, "df_in": data, "df_lookup": lookup}
        exec("\n".join(lines), namespace)
        exported = namespace[outputs[OUT]].collect()
        assert_frame_equal(exported, await run(tool, data, lookup, config))

    def test_invalid_config_is_refused(self, tool):
        with pytest.raises(ToolError, match="Find Replace: Choose the data column"):
            tool.to_python_code("t1", {}, {DATA: "df_in", LOOKUP: "df_lookup"})
