"""Tests for the JSON Parse tool."""

from typing import Any

import polars as pl
import pytest
from polars.testing import assert_frame_equal

from app.domain.models.common import ColumnSchema, DataSchema, PolarsDataType
from app.domain.tools.expr_builder import json_path_query
from app.domain.tools.implementations.json_parse import MAX_FIELDS, JSONParseTool
from app.domain.tools.sockets import CommonSockets
from app.utils.errors import ToolError
from app.utils.type_mapping import schema_from_polars

ROWS = [
    '{"name": "Ada", "age": 36, "score": 9.5, "admin": true, '
    '"address": {"city": "London", "zip": "N1"}, '
    '"items": [{"price": 2.5, "sku": "a-1"}, {"price": 4, "sku": "b-2"}], "note": null}',
    '{"name": "Bo", "age": "41", "score": "7", "admin": false, "address": {"city": "Oslo"}, '
    '"items": []}',
    "this is not json",
    None,
    "{}",
    '{"name": "Zoë ✓ 東京", "age": 2.5, "score": "high", "admin": "yes", "address": "none"}',
]


@pytest.fixture
def tool() -> JSONParseTool:
    return JSONParseTool()


@pytest.fixture
def data() -> pl.LazyFrame:
    return pl.LazyFrame({"id": list(range(len(ROWS))), "data": ROWS, "after": ["x"] * len(ROWS)})


def parse(*fields: dict[str, Any] | str, **options: Any) -> dict[str, Any]:
    """A config for the ``data`` column; a bare string is a string field at that path."""
    return {
        "column": "data",
        "fields": [{"path": f} if isinstance(f, str) else f for f in fields],
        **options,
    }


async def run(tool: JSONParseTool, lf: pl.LazyFrame, config: dict[str, Any]) -> pl.DataFrame:
    result = await tool.execute(config, {CommonSockets.INPUT: lf})
    return result[CommonSockets.OUTPUT].collect()


async def values(tool: JSONParseTool, lf: pl.LazyFrame, field: dict[str, Any] | str) -> list[Any]:
    """The values of the one new column made by ``field``."""
    out = await run(tool, lf, parse(field))
    return out.get_column(out.columns[2]).to_list()


def schema_of(**columns: PolarsDataType) -> DataSchema:
    return DataSchema(
        columns=[ColumnSchema(name=n, dtype=d, nullable=True) for n, d in columns.items()],
        row_count=6,
    )


class TestRegistration:
    def test_registered_and_streaming(self, tool: JSONParseTool):
        from app.domain.tools.registry import ToolRegistry

        assert isinstance(ToolRegistry.get("JSONParse"), JSONParseTool)
        assert tool.is_blocking({}) is False

    def test_cache_keys_ignore_editor_state_and_fill_defaults(self, tool: JSONParseTool):
        config = {"column": "data", "fields": [{"path": "a"}], "_emit": {"fields": True}}
        assert tool.cache_keys(config) == {
            "column": "data",
            "fields": [{"path": "a"}],
            "keep_original": True,
        }

    def test_studio_default_reports_no_unknown_keys(self, tool: JSONParseTool):
        default = {"column": "", "fields": [], "keep_original": True}
        assert tool.unknown_config_keys(default) == []


class TestFields:
    async def test_flat_field(self, tool: JSONParseTool, data: pl.LazyFrame):
        assert await values(tool, data, "name") == ["Ada", "Bo", None, None, None, "Zoë ✓ 東京"]

    async def test_nested_field(self, tool: JSONParseTool, data: pl.LazyFrame):
        assert await values(tool, data, "address.city") == [
            "London",
            "Oslo",
            None,
            None,
            None,
            None,  # "address" is a string there, so it has no "city"
        ]

    async def test_array_index(self, tool: JSONParseTool, data: pl.LazyFrame):
        assert await values(tool, data, "items.0.sku") == ["a-1", None, None, None, None, None]
        assert await values(tool, data, {"path": "items.1.price", "type": "float"}) == [
            4.0,
            None,
            None,
            None,
            None,
            None,
        ]
        assert await values(tool, data, "items.9.sku") == [None] * 6

    async def test_top_level_array_index(self, tool: JSONParseTool):
        lf = pl.LazyFrame({"data": ['[{"a": 1}, {"a": 2}]', '{"a": 3}']})
        out = await run(tool, lf, parse({"path": "1.a", "type": "integer"}))
        assert out["1_a"].to_list() == [2, None]

    async def test_hyphen_and_underscore_keys(self, tool: JSONParseTool):
        lf = pl.LazyFrame({"data": ['{"first-name": "Ann", "_id": "7", "-": "dash"}']})
        out = await run(tool, lf, parse("first-name", "_id", "-"))
        assert out.row(0) == ('{"first-name": "Ann", "_id": "7", "-": "dash"}', "Ann", "7", "dash")

    async def test_digit_segment_is_always_an_index(self, tool: JSONParseTool):
        lf = pl.LazyFrame({"data": ['{"m": {"0": "key zero"}}', '{"m": ["index zero"]}']})
        assert (await run(tool, lf, parse("m.0")))["m_0"].to_list() == [None, "index zero"]

    async def test_leading_zeros_in_an_index(self, tool: JSONParseTool):
        lf = pl.LazyFrame({"data": ['{"a": [10, 20]}']})
        out = await run(tool, lf, parse({"path": "a.01", "type": "integer"}))
        assert out["a_01"].to_list() == [20]

    async def test_keys_are_case_sensitive(self, tool: JSONParseTool, data: pl.LazyFrame):
        assert await values(tool, data, "Name") == [None] * 6

    async def test_unicode_values(self, tool: JSONParseTool):
        lf = pl.LazyFrame({"data": ['{"s": "caf\\u00e9 \\ud83d\\ude00"}', '{"s": "naïve ✓"}']})
        assert (await run(tool, lf, parse("s")))["s"].to_list() == ["café 😀", "naïve ✓"]

    async def test_escaped_quotes_in_values(self, tool: JSONParseTool):
        lf = pl.LazyFrame({"data": ['{"q": "say \\"hi\\""}']})
        assert (await run(tool, lf, parse("q")))["q"].to_list() == ['say "hi"']


class TestTypes:
    async def test_string_keeps_numbers_and_booleans_as_text(
        self, tool: JSONParseTool, data: pl.LazyFrame
    ):
        assert await values(tool, data, "age") == ["36", "41", None, None, None, "2.5"]
        assert await values(tool, data, "admin") == ["true", "false", None, None, None, "yes"]

    async def test_integer(self, tool: JSONParseTool, data: pl.LazyFrame):
        # "41" is a string holding a whole number; 2.5 is not a whole number.
        assert await values(tool, data, {"path": "age", "type": "integer"}) == [
            36,
            41,
            None,
            None,
            None,
            None,
        ]

    async def test_float(self, tool: JSONParseTool, data: pl.LazyFrame):
        assert await values(tool, data, {"path": "score", "type": "float"}) == [
            9.5,
            7.0,
            None,
            None,
            None,
            None,  # "high"
        ]

    async def test_boolean(self, tool: JSONParseTool, data: pl.LazyFrame):
        assert await values(tool, data, {"path": "admin", "type": "boolean"}) == [
            True,
            False,
            None,
            None,
            None,
            None,  # "yes"
        ]

    async def test_json_keeps_objects_and_arrays_as_text(
        self, tool: JSONParseTool, data: pl.LazyFrame
    ):
        out = await values(tool, data, {"path": "address", "type": "json"})
        assert out[:2] == ['{"city":"London","zip":"N1"}', '{"city":"Oslo"}']
        assert out[2:] == [None, None, None, "none"]
        assert (await values(tool, data, {"path": "items", "type": "json"}))[1] == "[]"

    async def test_output_dtypes(self, tool: JSONParseTool, data: pl.LazyFrame):
        config = parse(
            {"path": "name", "type": "string"},
            {"path": "age", "type": "integer"},
            {"path": "score", "type": "float"},
            {"path": "admin", "type": "boolean"},
            {"path": "address", "type": "json"},
        )
        out = await run(tool, data, config)
        assert out.schema["name"] == pl.String
        assert out.schema["age"] == pl.Int64
        assert out.schema["score"] == pl.Float64
        assert out.schema["admin"] == pl.Boolean
        assert out.schema["address"] == pl.String

    @pytest.mark.parametrize(
        ("text", "expected"),
        [
            ('{"v": 1.5}', None),
            ('{"v": "abc"}', None),
            ('{"v": " 7 "}', None),
            ('{"v": 99999999999999999999}', None),
            ('{"v": true}', None),
            ('{"v": {"x": 1}}', None),
            ('{"v": [1]}', None),
            ('{"v": -12}', -12),
            ('{"v": 9007199254740993}', 9007199254740993),
        ],
    )
    async def test_bad_integers_become_null(
        self, tool: JSONParseTool, text: str, expected: int | None
    ):
        lf = pl.LazyFrame({"data": [text]})
        out = await run(tool, lf, parse({"path": "v", "type": "integer"}))
        assert out["v"].to_list() == [expected]

    @pytest.mark.parametrize(
        ("text", "expected"),
        [
            ('{"v": "1e3"}', 1000.0),
            ('{"v": "x"}', None),
            ('{"v": false}', None),
            ('{"v": ""}', None),
        ],
    )
    async def test_bad_floats_become_null(
        self, tool: JSONParseTool, text: str, expected: float | None
    ):
        lf = pl.LazyFrame({"data": [text]})
        out = await run(tool, lf, parse({"path": "v", "type": "float"}))
        assert out["v"].to_list() == [expected]

    @pytest.mark.parametrize(
        ("text", "expected"),
        [
            ('{"v": true}', True),
            ('{"v": "false"}', False),
            ('{"v": "TRUE"}', None),
            ('{"v": 1}', None),
            ('{"v": 0}', None),
        ],
    )
    async def test_booleans(self, tool: JSONParseTool, text: str, expected: bool | None):
        lf = pl.LazyFrame({"data": [text]})
        out = await run(tool, lf, parse({"path": "v", "type": "boolean"}))
        assert out["v"].to_list() == [expected]


class TestMissingAndInvalid:
    @pytest.mark.parametrize(
        "text",
        [
            "this is not json",
            '{"a": 1',
            "",
            "{'a': 1}",
            '{"a": 1}}',
            "null",
            "42",
            '"a string"',
            "[1, 2]",
        ],
    )
    async def test_invalid_or_non_object_json_gives_null_and_no_error(
        self, tool: JSONParseTool, text: str
    ):
        lf = pl.LazyFrame({"id": [0, 1], "data": [text, '{"a": 5}']})
        config = parse(
            {"path": "a", "type": "integer"},
            {"path": "a", "type": "string", "name": "s"},
            {"path": "a", "type": "boolean", "name": "b"},
        )
        out = await run(tool, lf, config)
        assert out["a"].to_list() == [None, 5]
        assert out["s"].to_list() == [None, "5"]
        assert out["b"].to_list() == [None, None]

    async def test_missing_key_is_null(self, tool: JSONParseTool, data: pl.LazyFrame):
        assert await values(tool, data, "address.zip") == ["N1", None, None, None, None, None]

    async def test_json_null_is_null(self, tool: JSONParseTool, data: pl.LazyFrame):
        assert await values(tool, data, "note") == [None] * 6
        assert await values(tool, data, {"path": "note", "type": "json"}) == [None] * 6

    async def test_null_row_is_null(self, tool: JSONParseTool, data: pl.LazyFrame):
        out = await run(tool, data, parse("name"))
        assert out.filter(pl.col("id") == 3)["name"].to_list() == [None]

    async def test_empty_string_value_stays_empty(self, tool: JSONParseTool):
        lf = pl.LazyFrame({"data": ['{"e": ""}']})
        assert (await run(tool, lf, parse("e")))["e"].to_list() == [""]

    async def test_all_null_column(self, tool: JSONParseTool):
        lf = pl.LazyFrame({"data": pl.Series([None, None], dtype=pl.String)})
        out = await run(tool, lf, parse({"path": "a", "type": "float"}))
        assert out["a"].to_list() == [None, None]

    async def test_empty_input(self, tool: JSONParseTool):
        lf = pl.LazyFrame({"data": pl.Series([], dtype=pl.String)})
        out = await run(tool, lf, parse({"path": "a", "type": "integer"}))
        assert out.height == 0
        assert out.schema == pl.Schema({"data": pl.String, "a": pl.Int64})


class TestLayout:
    async def test_new_columns_follow_the_json_column(
        self, tool: JSONParseTool, data: pl.LazyFrame
    ):
        out = await run(tool, data, parse("name", "address.city"))
        assert out.columns == ["id", "data", "name", "address_city", "after"]

    async def test_drop_original(self, tool: JSONParseTool, data: pl.LazyFrame):
        out = await run(tool, data, parse("name", keep_original=False))
        assert out.columns == ["id", "name", "after"]

    async def test_order_and_row_count_kept(self, tool: JSONParseTool, data: pl.LazyFrame):
        out = await run(tool, data, parse("name"))
        assert out["id"].to_list() == list(range(len(ROWS)))
        assert out["after"].to_list() == ["x"] * len(ROWS)
        assert_frame_equal(out.select("id", "data", "after"), data.collect())

    async def test_default_name_replaces_dots(self, tool: JSONParseTool, data: pl.LazyFrame):
        out = await run(tool, data, parse("items.0.price", {"path": "address.city", "name": ""}))
        assert out.columns[2:4] == ["items_0_price", "address_city"]

    async def test_custom_name(self, tool: JSONParseTool, data: pl.LazyFrame):
        out = await run(tool, data, parse({"path": "address.city", "name": "City (home)"}))
        assert out["City (home)"].to_list()[:2] == ["London", "Oslo"]

    async def test_same_path_twice_with_different_names(
        self, tool: JSONParseTool, data: pl.LazyFrame
    ):
        out = await run(
            tool,
            data,
            parse({"path": "age"}, {"path": "age", "name": "age_n", "type": "integer"}),
        )
        assert out["age"].to_list()[:2] == ["36", "41"]
        assert out["age_n"].to_list()[:2] == [36, 41]

    async def test_name_with_quotes_and_backslashes(self, tool: JSONParseTool):
        lf = pl.LazyFrame({"data": ['{"a": "v"}']})
        name = 'say "x" \\ y'
        out = await run(tool, lf, parse({"path": "a", "name": name}))
        assert out[name].to_list() == ["v"]

    async def test_column_name_casing_is_resolved(self, tool: JSONParseTool, data: pl.LazyFrame):
        out = await run(tool, data, {"column": "DATA", "fields": [{"path": "name"}]})
        assert out.columns == ["id", "data", "name", "after"]

    async def test_max_fields(self, tool: JSONParseTool):
        lf = pl.LazyFrame({"data": ['{"a": 1}']})
        fields = [{"path": "a", "name": f"f{i}", "type": "integer"} for i in range(MAX_FIELDS)]
        out = await run(tool, lf, {"column": "data", "fields": fields})
        assert out.width == MAX_FIELDS + 1
        assert out.row(0)[1:] == (1,) * MAX_FIELDS


class TestLaziness:
    async def test_stays_lazy_and_collects_nothing(
        self, tool: JSONParseTool, data: pl.LazyFrame, monkeypatch: pytest.MonkeyPatch
    ):
        def no_collect(*_args: Any, **_kwargs: Any) -> None:
            raise AssertionError("execute must not collect")

        monkeypatch.setattr(pl.LazyFrame, "collect", no_collect)
        result = await tool.execute(
            parse("name", {"path": "age", "type": "integer"}), {"input": data}
        )
        assert isinstance(result[CommonSockets.OUTPUT], pl.LazyFrame)

    async def test_plan_uses_json_path_match_not_json_decode(
        self, tool: JSONParseTool, data: pl.LazyFrame
    ):
        result = await tool.execute(parse("address.city"), {CommonSockets.INPUT: data})
        plan = result[CommonSockets.OUTPUT].explain()
        assert "json_path_match" in plan
        assert "json_decode" not in plan


class TestPathQuery:
    @pytest.mark.parametrize(
        ("path", "query"),
        [
            ("a", "$['a']"),
            ("address.city", "$['address']['city']"),
            ("items.0.price", "$['items'][0]['price']"),
            ("0", "$[0]"),
            ("a-b._c.007", "$['a-b']['_c'][7]"),
        ],
    )
    def test_query_is_built_from_segments(self, path: str, query: str):
        assert json_path_query(path) == query

    def test_bad_path_is_refused(self):
        with pytest.raises(ToolError, match="letters, digits"):
            json_path_query("a['b']")


BAD_PATHS = [
    "a'b",
    'a"b',
    "a[0]",
    "a]",
    "$",
    "$.a",
    "a.*",
    "*",
    "a b",
    " a",
    "a ",
    "a\tb",
    "a\nb",
    "a..b",
    ".a",
    "a.",
    ".",
    "a@b",
    "a?(@.x)",
    "a,b",
    "a/b",
    "a\\b",
    "café",
    "a" * 501,
    "a.1234567890",
]


class TestValidation:
    async def test_valid_config(self, tool: JSONParseTool):
        assert await tool.validate_config(parse("a", {"path": "b.0", "type": "json"})) == []

    async def test_studio_default_asks_for_column_and_field(self, tool: JSONParseTool):
        errors = await tool.validate_config({"column": "", "fields": [], "keep_original": True})
        assert errors == [
            "Choose the column that holds the JSON text",
            "Add at least one field to pull out",
        ]

    async def test_missing_keys_use_defaults(self, tool: JSONParseTool):
        assert await tool.validate_config({}) == [
            "Choose the column that holds the JSON text",
            "Add at least one field to pull out",
        ]

    @pytest.mark.parametrize("path", BAD_PATHS)
    async def test_bad_paths_are_refused(self, tool: JSONParseTool, path: str):
        errors = await tool.validate_config(parse(path))
        assert len(errors) == 1
        assert errors[0].startswith("Field 1: ")

    @pytest.mark.parametrize("path", [None, "", 5, ["a"]])
    async def test_path_is_required(self, tool: JSONParseTool, path: Any):
        errors = await tool.validate_config({"column": "data", "fields": [{"path": path}]})
        assert errors == ["Field 1: enter a field path, such as address.city"]

    async def test_path_error_messages_say_what_to_fix(self, tool: JSONParseTool):
        [empty] = await tool.validate_config(parse("a..b"))
        assert "empty part" in empty
        [chars] = await tool.validate_config(parse("a[0]"))
        assert "only use letters, digits, underscores, hyphens and dots" in chars
        [long_index] = await tool.validate_config(parse("a.1234567890"))
        assert "array index longer than 9 digits" in long_index

    async def test_unknown_type(self, tool: JSONParseTool):
        errors = await tool.validate_config(parse({"path": "a", "type": "date"}))
        assert errors == [
            "Field 1: unknown type 'date'. Must be one of: string, integer, float, boolean, json"
        ]

    async def test_unknown_field_key(self, tool: JSONParseTool):
        errors = await tool.validate_config(parse({"path": "a", "expr": "pl.lit(1)"}))
        assert errors == ["Field 1 has unknown key: 'expr'"]

    async def test_field_must_be_an_object(self, tool: JSONParseTool):
        errors = await tool.validate_config({"column": "data", "fields": ["a"]})
        assert errors == ["Field 1 must be an object"]

    async def test_fields_must_be_a_list(self, tool: JSONParseTool):
        errors = await tool.validate_config({"column": "data", "fields": {"path": "a"}})
        assert errors == ["'fields' must be a list"]

    async def test_name_must_be_text(self, tool: JSONParseTool):
        errors = await tool.validate_config(parse({"path": "a", "name": 3}))
        assert errors == ["Field 1: the name must be text"]

    async def test_name_cannot_be_only_spaces(self, tool: JSONParseTool):
        errors = await tool.validate_config(parse({"path": "a", "name": "  "}))
        assert errors == ["Field 1: the name cannot be only spaces"]

    async def test_duplicate_names(self, tool: JSONParseTool):
        errors = await tool.validate_config(parse("a", {"path": "b", "name": "a"}))
        assert errors == ["More than one field would be named 'a'. Give each field its own name"]

    async def test_duplicate_default_names(self, tool: JSONParseTool):
        # a.b and a_b both default to a_b.
        errors = await tool.validate_config(parse("a.b", "a_b"))
        assert errors == ["More than one field would be named 'a_b'. Give each field its own name"]

    async def test_too_many_fields(self, tool: JSONParseTool):
        fields = [{"path": "a", "name": f"f{i}"} for i in range(MAX_FIELDS + 1)]
        errors = await tool.validate_config({"column": "data", "fields": fields})
        assert errors == [
            f"A JSON Parse tool can pull out at most {MAX_FIELDS} fields, got {MAX_FIELDS + 1}. "
            "Split them over several JSON Parse tools"
        ]

    async def test_keep_original_must_be_a_boolean(self, tool: JSONParseTool):
        errors = await tool.validate_config(parse("a", keep_original="no"))
        assert errors == ["'keep_original' must be true or false"]

    async def test_execute_rejects_invalid_config(self, tool: JSONParseTool, data: pl.LazyFrame):
        with pytest.raises(ToolError, match="JSON Parse: Field 1: "):
            await tool.execute(parse("$.name"), {CommonSockets.INPUT: data})

    async def test_requires_input(self, tool: JSONParseTool):
        with pytest.raises(ToolError, match="no input connected on socket 'input'"):
            await tool.execute(parse("a"), {})

    async def test_refuses_several_inputs(self, tool: JSONParseTool, data: pl.LazyFrame):
        with pytest.raises(ToolError, match="single input"):
            await tool.execute(parse("a"), {CommonSockets.INPUT: [data, data]})


class TestColumnChecks:
    @pytest.mark.parametrize(
        "lf",
        [
            pl.LazyFrame({"data": [1, 2]}),
            pl.LazyFrame({"data": [["a"]]}),
            pl.LazyFrame({"data": [{"a": 1}]}),
            pl.LazyFrame({"data": pl.Series(["{}"], dtype=pl.Categorical)}),
        ],
    )
    async def test_non_string_column_is_an_error(self, tool: JSONParseTool, lf: pl.LazyFrame):
        with pytest.raises(ToolError, match="column 'data' holds .*, not text. Choose a String"):
            await tool.execute(parse("a"), {CommonSockets.INPUT: lf})

    async def test_non_string_column_in_schema(self, tool: JSONParseTool):
        schema = schema_of(data=PolarsDataType.INT64)
        with pytest.raises(ToolError, match="holds Int64, not text"):
            await tool.get_output_schema(parse("a"), {CommonSockets.INPUT: schema})

    async def test_missing_column(self, tool: JSONParseTool, data: pl.LazyFrame):
        with pytest.raises(ToolError, match="column 'payload' is not in the input"):
            await tool.execute({"column": "payload", "fields": [{"path": "a"}]}, {"input": data})

    async def test_clash_with_an_input_column(self, tool: JSONParseTool, data: pl.LazyFrame):
        with pytest.raises(ToolError, match="would create 'after', but the input already has"):
            await tool.execute(parse("after"), {CommonSockets.INPUT: data})

    async def test_clash_lists_every_clashing_name(self, tool: JSONParseTool, data: pl.LazyFrame):
        with pytest.raises(ToolError, match="'id', 'after'"):
            await tool.execute(parse("id", "name", "after"), {CommonSockets.INPUT: data})

    async def test_clash_with_the_json_column_even_when_dropped(
        self, tool: JSONParseTool, data: pl.LazyFrame
    ):
        config = parse({"path": "x", "name": "data"}, keep_original=False)
        with pytest.raises(ToolError, match="would create 'data'"):
            await tool.execute(config, {CommonSockets.INPUT: data})

    async def test_clash_in_schema(self, tool: JSONParseTool):
        schema = schema_of(data=PolarsDataType.STRING, city=PolarsDataType.STRING)
        with pytest.raises(ToolError, match="would create 'city'"):
            await tool.get_output_schema(
                parse({"path": "a.city", "name": "city"}), {CommonSockets.INPUT: schema}
            )


class TestOutputSchema:
    @pytest.mark.parametrize(
        "config",
        [
            parse("name", "address.city"),
            parse(
                {"path": "age", "type": "integer"},
                {"path": "score", "type": "float"},
                {"path": "admin", "type": "boolean"},
                {"path": "items", "type": "json", "name": "raw items"},
                keep_original=False,
            ),
        ],
    )
    async def test_schema_matches_execution(
        self, tool: JSONParseTool, data: pl.LazyFrame, config: dict[str, Any]
    ):
        schema = schema_from_polars(data)
        predicted = (await tool.get_output_schema(config, {CommonSockets.INPUT: schema}))[
            CommonSockets.OUTPUT
        ]
        actual = (await tool.execute(config, {CommonSockets.INPUT: data}))[
            CommonSockets.OUTPUT
        ].collect_schema()
        assert [c.name for c in predicted.columns] == actual.names()
        assert [c.dtype.value for c in predicted.columns] == [str(d) for d in actual.dtypes()]

    async def test_row_count_kept(self, tool: JSONParseTool):
        schema = schema_of(data=PolarsDataType.STRING)
        out = await tool.get_output_schema(parse("a"), {CommonSockets.INPUT: schema})
        result = out[CommonSockets.OUTPUT]
        assert result.row_count == 6
        assert [c.name for c in result.columns] == ["data", "a"]
        assert result.columns[1].nullable is True

    async def test_invalid_config_is_an_error(self, tool: JSONParseTool):
        schema = schema_of(data=PolarsDataType.STRING)
        with pytest.raises(ToolError, match="Add at least one field"):
            await tool.get_output_schema({"column": "data"}, {CommonSockets.INPUT: schema})

    async def test_requires_input(self, tool: JSONParseTool):
        with pytest.raises(ToolError, match="no input schema"):
            await tool.get_output_schema(parse("a"), {})


class TestCodeGeneration:
    @pytest.mark.parametrize(
        "config",
        [
            parse("name", "address.city", "items.0.sku"),
            parse(
                {"path": "age", "type": "integer"},
                {"path": "score", "type": "float", "name": 'Score "x"'},
                {"path": "admin", "type": "boolean"},
                {"path": "address", "type": "json"},
                {"path": "items.1.price", "type": "float", "name": ""},
                keep_original=False,
            ),
        ],
    )
    async def test_generated_code_matches_execute(
        self, tool: JSONParseTool, data: pl.LazyFrame, config: dict[str, Any]
    ):
        lines, outputs = tool.to_python_code("json 1", config, {CommonSockets.INPUT: "df_in"})
        assert outputs == {CommonSockets.OUTPUT: "df_json_1"}
        namespace: dict[str, Any] = {"pl": pl, "df_in": data}
        exec("\n".join(lines), namespace)
        expected = await run(tool, data, config)
        assert_frame_equal(namespace["df_json_1"].collect(), expected)

    def test_code_uses_the_built_json_path(self, tool: JSONParseTool):
        lines, _ = tool.to_python_code("t", parse("items.0.price"), {"input": "df"})
        assert "json_path_match(\"$['items'][0]['price']\")" in "\n".join(lines)

    def test_code_refuses_an_invalid_config(self, tool: JSONParseTool):
        with pytest.raises(ToolError, match="JSON Parse: Field 1: "):
            tool.to_python_code("t", parse("a'); import os; ('"), {"input": "df"})
