---
sidebar_position: 2
---

# Tool Registry

Tool types, interfaces, and how they connect.

## Overview

Tools are the core building blocks of Sigilweaver Loom. Each tool:
- Has a **type** (e.g., "Filter", "Join")
- Has **sockets** (input/output connection points)
- Has a **config** (settings specific to that tool)
- Is implemented in both Studio (UI) and Server (execution)

## Architecture

```
Studio                                Server
-------------------------------------------------
TOOL_DEFINITIONS     -------------->  ToolRegistry
(data/tools.ts)                       (domain/tools/registry.py)
                                           |
ToolDefinition       -------------->  BaseTool
(UI/layout/sockets)                   (execute/schema/validate)
                                           |
ConfigPanel          -------------->  Implementation
(component)                           (filter.py, join.py, etc.)
```

---

## Studio: ToolDefinition

Every tool needs a Studio definition in `studio/src/data/tools.ts`:

```typescript
interface ToolDefinition {
  type: string;           // Must match Server tool type
  name: string;           // Display name in palette
  icon: LucideIcon;       // Lucide React icon component
  category: ToolCategory; // "connect" | "compute" | "reshape" | "combine" ("favorites" is palette-only)
  defaultConfig: ToolConfig;
  sockets: Socket[];
  docsUrl?: string;       // Link to documentation page
}
```

### Socket Definition

```typescript
interface Socket {
  id: string;          // Unique within tool (e.g., "input", "output-true")
  direction: "input" | "output";
  type?: string;       // Optional label (e.g., "L", "R", "T", "F")
  multiple?: boolean;  // Allow multiple connections (Union tool)
}
```

### Example: Filter Tool

```typescript
{
  type: 'Filter',
  name: 'Filter',
  icon: Filter,
  category: 'compute',
  defaultConfig: {
    expression: '',
    mode: 'Basic',
    conditions: [],
    combinator: 'and',
  },
  sockets: [
    { id: 'input', direction: 'input' },
    { id: 'output-true', direction: 'output', type: 'T' },
    { id: 'output-false', direction: 'output', type: 'F' }
  ],
  docsUrl: 'https://sigilweaver.app/loom/docs/user/tools/preparation/filter',
}
```

The Filter has:
- One input socket
- Two output sockets: rows that match (T) and rows that don't (F)
- Config for the filter expression and mode

---

## Backend: BaseTool

All tools inherit from `BaseTool`:

```python
from abc import ABC, abstractmethod
import polars as pl

from app.domain.models.workflow import DEFAULT_ENGINE

class BaseTool(ABC):
    engine: str = DEFAULT_ENGINE  # "core/polars"

    @abstractmethod
    async def execute(
        self, 
        config: dict[str, Any], 
        inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]]
    ) -> dict[str, pl.LazyFrame]:
        """Execute tool logic. Keep it lazy!"""
        pass

    @abstractmethod
    async def get_output_schema(
        self, 
        config: dict[str, Any], 
        input_schemas: dict[str, DataSchema | list[DataSchema]]
    ) -> dict[str, DataSchema]:
        """Get output schema without execution."""
        pass

    async def validate_config(self, config: dict[str, Any]) -> list[str]:
        """Return list of validation errors."""
        return []

    def to_python_code(
        self,
        tool_id: str,
        config: dict[str, Any],
        input_vars: dict[str, str],
    ) -> tuple[list[str], dict[str, str]]:
        """Generate Python code for this tool."""
        pass
```

### Key Principles

1. **Lazy Execution**: Use `LazyFrame` throughout. Never call `.collect()` unless absolutely necessary.
2. **Schema Inference**: `get_output_schema` must work without executing upstream tools.
3. **Validation**: Catch config errors before execution.
4. **Code Generation**: Support exporting workflows to standalone Python.

---

## Backend: Registry Pattern

Tools register themselves via decorator:

```python
from app.domain.tools.registry import register_tool
from app.domain.tools.base import BaseTool

@register_tool("Filter")
class FilterTool(BaseTool):
    async def execute(self, config, inputs):
        # Implementation
        pass
```

The registry is populated when `app.domain.tools.register` is imported (which happens at app startup).

### Getting a Tool

```python
from app.domain.tools.registry import ToolRegistry

# Simple lookup (falls back to any engine)
tool = ToolRegistry.get("Filter")

# Engine-qualified lookup
tool = ToolRegistry.get("Filter", engine="core/polars")

result = await tool.execute(config, inputs)
```

---

## Engine System

Tools declare which execution engine they belong to via the `engine` class attribute. The default engine is `"core/polars"`.

### Engine Resolution

When the executor runs a tool, it resolves the engine using this precedence chain:

```
tool.engine  >  meta.defaultEngine  >  DEFAULT_ENGINE ("core/polars")
```

- `tool.engine`: Per-tool override in the workflow JSON (optional)
- `meta.defaultEngine`: Workflow-level default (optional, defaults to `"core/polars"`)
- `DEFAULT_ENGINE`: Hardcoded fallback constant

### Engine IDs

Engine identifiers use a namespaced format:

| Engine | ID |
|--------|----|
| Polars (built-in) | `core/polars` |
| Future engines | `core/pandas`, `contrib/dbt`, etc. |

### Workflow Schema Fields

The `.swwf` workflow format includes these engine-related fields:

```json
{
  "version": "1.0",
  "meta": {
    "name": "My Workflow",
    "defaultEngine": "core/polars"
  },
  "tools": [
    {
      "id": "abc",
      "type": "Filter",
      "engine": "core/polars",
      "config": { ... },
      "sockets": [ ... ]
    }
  ],
  "wires": [ ... ],
  "engines": {
    "core/polars": {},
    "contrib/dbt": { "project": "analytics", "profile": "dev" }
  }
}
```

- `meta.defaultEngine`: Optional. Defaults to `"core/polars"` if omitted.
- `tool.engine`: Optional. Omitted when it matches the workflow default (to reduce noise).
- `engines`: Optional block for engine-specific configuration (connection details, project paths, etc.).

---

## Available Tools

### Connect

| Type       | Description         | Sockets  |
| ---------- | ------------------- | -------- |
| **Input** (Read) | Load data from files or databases | `output` |
| **Output** (Write) | Export data to files | `input`  |
| **TextInput** (Text Input) | A small typed table stored in the workflow | `output` |
| **GenerateRows** (Generate Rows) | One column of evenly spaced numbers, dates or date-times | `output` |

### Compute

| Type        | Description                   | Sockets                                    |
| ----------- | ----------------------------- | ------------------------------------------ |
| **Filter**  | Filter rows by expression     | `input` -> `output-true`, `output-false`    |
| **Select**  | Select/rename/reorder columns | `input` -> `output`                         |
| **Sort**    | Sort rows by columns          | `input` -> `output`                         |
| **Formula** | Add calculated column         | `input` -> `output`                         |
| **Sample**  | Sample subset of rows         | `input` -> `output`                         |
| **TopN** (Top N) | Keep the N highest or lowest rows, per group | `input` -> `output` |
| **Bin** | Add the bin or tile of a number column, per group | `input` -> `output` |
| **Unique**  | Deduplicate rows              | `input` -> `output-unique`, `output-duplicate` |
| **SplitText** (Split Text) | Split a text column into columns or rows | `input` -> `output` |
| **JSONParse** (JSON Parse) | Pull fields out of a column of JSON text | `input` -> `output` |
| **Window**  | Running totals, lag/lead, rank and moving windows per group | `input` -> `output` |
| **Cleanse** | Clean many columns in place (whitespace, characters, case, nulls) | `input` -> `output` |

### Combine

| Type      | Description                        | Sockets                                                                     |
| --------- | ---------------------------------- | --------------------------------------------------------------------------- |
| **Union** | Combine multiple tables vertically | `input` (multiple) -> `output`                                               |
| **Join**  | Join two tables on keys            | `input-left`, `input-right` -> `output-left`, `output-match`, `output-right` |
| **FindReplace** (Find Replace) | Replace values from a lookup table | `input`, `input-lookup` -> `output` |
| **NearestJoin** (Nearest Join) | Match each left row to the nearest right key | `input-left`, `input-right` -> `output` |

### Reshape

| Type          | Description                       | Sockets            |
| ------------- | --------------------------------- | ------------------ |
| **Summarize** | Group by and aggregate            | `input` -> `output` |
| **Pivot**     | Reshape data (rows to columns)    | `input` -> `output` |
| **Unpivot**   | Reshape data (columns to rows)    | `input` -> `output` |

---

## Config Schemas

Each tool has its own config shape. Here are the key ones:

### Input

```json
{
  "category": "file",
  "type": "csv",
  "source": "/path/to/file.csv",
  "csvMode": "scan"
}
```

### Filter

```json
{
  "expression": "pl.col('value') > 100",
  "mode": "Basic",
  "conditions": [],
  "combinator": "and"
}
```

The `mode` can be `"Basic"` (UI-driven conditions) or `"Custom"` (raw Polars expression). In Basic mode, `conditions` and `combinator` drive the filter. In Custom mode, `expression` is raw Polars syntax evaluated on the backend.

### Select

```json
{
  "columnConfigs": [
    { "name": "id", "selected": true },
    { "name": "value", "selected": true, "rename": "amount", "targetType": "Float64" }
  ]
}
```

### Sort

```json
{
  "sortColumns": [
    { "column": "created_at", "direction": "desc", "nullsFirst": false },
    { "column": "id", "direction": "asc" }
  ]
}
```

### Formula

```json
{
  "column_name": "total",
  "expression": "pl.col('price') * pl.col('quantity')"
}
```

### Union

```json
{
  "mode": "ByName"
}
```

Modes: `ByName` (match by column name), `ByPosition` (match by column order).

### Join

```json
{
  "joinType": "inner",
  "leftKeys": ["id"],
  "rightKeys": ["user_id"]
}
```

Join types: `inner`, `left`, `right`, `outer`. A Join with no keys is a cross join, limited by `SAFETY_MAX_CROSS_JOIN_ROWS`.

### FindReplace

```json
{
  "column": "state",
  "findColumn": "code",
  "replaceColumn": "name",
  "outputColumn": "",
  "caseSensitive": true,
  "unmatched": "keep"
}
```

Replaces values of `column` (from `input`) that equal a `findColumn` value (from `input-lookup`) with the `replaceColumn` value on that lookup row. The lookup is cut to its key and value, de-duplicated on the key keeping the first row (first match wins), and left-joined with `maintain_order="left"`, so the data's row count and order never change and no lookup column reaches the output. Nulls never match (`nulls_equal=False`). `caseSensitive: false` casts both keys to String and lowercases them; keys of different types are cast to String. `unmatched` is `keep` (default; the result takes the replace column's type when it equals the data column's type, and String otherwise) or `null` (the result takes the replace column's type). Empty `outputColumn` overwrites `column` in place; a name adds the result at the end and must not already be a data column. `column`, `findColumn` and `replaceColumn` are required, resolve case-insensitively like Join keys, and may not be List or Struct columns. A missing input on either socket is an error. Blocking and cached.

### NearestJoin

```json
{
  "leftOn": "trade_time",
  "rightOn": "quote_time",
  "byLeft": ["ticker"],
  "byRight": ["ticker"],
  "direction": "backward",
  "tolerance": "5m",
  "allowExactMatches": true,
  "rightSuffix": "_right"
}
```

Built on Polars `join_asof`. `leftOn` and `rightOn` (required) are number, Date, Datetime or Duration columns of the same kind; mixed number types are compared as Float64 (Decimal always is), and Datetime or Duration columns of different units at the finer unit. Datetime time zones must match. `direction` is `backward` (default: last right key at or before), `forward` (first at or after) or `nearest` (closest; the later key on an equal distance). `tolerance` (default `null`) is a non-negative number for number keys, or for temporal keys a string matching `([0-9]{1,9}(ms|us|w|d|h|m|s))+` in full, at most 100000 days; nothing else is passed to Polars. `byLeft`/`byRight` (default empty) are equal-length lists of exact-match columns of the same type (whole numbers of different sizes allowed; a right value the left type cannot hold matches nothing). Both sides are sorted inside the operation; the output has one row per left row in the left input's order (a row index helper column, renamed past any clash, is sorted back and dropped). Among right rows with the same key the first in the right input wins. Null keys and null match values never match; a left row with one gets nulls. Output columns: the left columns, then the right columns except `byRight`, with `rightSuffix` (default `_right`) on names the left has; a name that would still repeat is an error. Missing columns, key types that cannot be ordered or compared, a tolerance that does not fit the key kind and a key also used as a match column are errors from `get_output_schema` and `execute`. Blocking and cached; output row count equals the left row count.

### Summarize

```json
{
  "groupByColumns": ["category"],
  "aggregations": [
    { "column": "value", "operation": "Sum", "outputName": "total_value" },
    { "column": "id", "operation": "Count", "outputName": "count" }
  ],
  "includeNulls": false
}
```

Operations: `Sum`, `Mean`, `Median`, `Min`, `Max`, `Std`, `Var`, `Count`, `CountDistinct`, `First`, `Last`, `Concat`.

### Pivot

```json
{
  "on": "category",
  "index": ["date"],
  "values": "amount",
  "aggregateFunction": "first"
}
```

Aggregate functions: `first`, `last`, `sum`, `mean`, `median`, `min`, `max`, `len`.

### Unpivot

```json
{
  "on": ["col_a", "col_b"],
  "index": ["id"],
  "variableName": "variable",
  "valueName": "value"
}
```

Reshapes wide data to long format: selected columns become rows.

### Sample

```json
{
  "mode": "FirstN",
  "n": 100,
  "percent": 10.0,
  "offset": 0,
  "seed": null
}
```

Modes: `FirstN`, `LastN`, `EveryN`, `Random`, `RandomPercent` and `FirstPercent`.

### Unique

```json
{
  "columns": ["id", "name"],
  "mode": "First"
}
```

Modes: `First` (the first occurrence is unique) and `Strict` (only values that appear exactly once are unique). Duplicates go to the `output-duplicate` socket.

### SplitText

```json
{
  "column": "full_name",
  "mode": "columns",
  "delimiter": " ",
  "count": 2,
  "extra": "keep_in_last",
  "keep_original": true,
  "trim": true,
  "skip_empty": false
}
```

Modes: `columns` adds `count` (1 to 100) String columns `<column>_1` to `<column>_N` after the column (in its place when `keep_original` is false); missing pieces are null, and `extra` is `drop` or `keep_in_last` for pieces past N. `rows` makes one row per piece, keeps the column name and repeats the other columns; `skip_empty` drops empty pieces. The delimiter is literal text, never a regex. Defaults are the values shown, except `column` (`""`, required). A generated name that already exists in the input is an error from `get_output_schema` and `execute`. Rows mode is limited by `SAFETY_MAX_SPLIT_ROWS`.

### JSONParse

```json
{
  "column": "data",
  "fields": [
    { "path": "address.city", "name": "city", "type": "string" },
    { "path": "items.0.price", "type": "float" }
  ],
  "keep_original": true
}
```

`column` must be a String column. `fields` holds 1 to 200 entries; unknown keys inside an entry are errors. `path` is split on dots; each part must match `[A-Za-z0-9_-]+`, and a digits-only part (at most 9 digits) is an array index. The Server builds the JSONPath for `str.json_path_match` from these parts (`$['items'][0]['price']`), so user text is never passed through as JSONPath. `name` defaults to the path with dots replaced by `_`. `type` is `string` (default), `integer` (Int64), `float` (Float64), `boolean` or `json`: the matched text is cast with `strict=False`, so a value that does not fit is null; `boolean` is true for the text `true`, false for `false` and null otherwise; `string` and `json` keep the text (objects and arrays as compact JSON, strings without quotes). Invalid JSON, a missing path and a JSON null give null per row; `json_path_match` returns null for them in Polars 2.2 rather than raising. New columns follow the JSON column (in its place when `keep_original` is false). Duplicate output names are errors from `validate_config`; a non-String column and a new name that already exists in the input (including the JSON column itself) are errors from `get_output_schema` and `execute`. Streaming, not cached; `execute` stays lazy and never uses `json_decode`, which would need a schema.

### Window

```json
{
  "group_by": ["store"],
  "order_by": [{ "column": "day", "descending": false }],
  "operations": [
    { "function": "running_sum", "column": "sales", "output_name": "sales_to_date" },
    { "function": "lag", "column": "sales", "output_name": "prev_sales", "offset": 1 },
    { "function": "rank", "column": "sales", "output_name": "sales_rank", "method": "min", "descending": true },
    { "function": "moving_average", "column": "sales", "output_name": "sales_avg_7", "window_size": 7, "min_periods": 1 }
  ]
}
```

Functions: `running_sum`, `running_mean`, `running_count`, `row_number`, `lag`, `lead`, `rank` (`method` `ordinal`, `dense` or `min`, default `min`), `moving_average` and `moving_sum` (`window_size`, default 3, and `min_periods`, default the window size). `offset` (lag/lead) defaults to 1. `group_by` and `order_by` default to empty: the whole table, in input order. Order keys sort nulls last. Output keeps every input row and column in the input order and adds one column per operation. Unknown keys inside `order_by` and `operations` are errors. A new name that already exists in the input, a missing column, or a non-number column for the total and average functions is an error from `get_output_schema` and `execute`.

### TopN

```json
{
  "n": 3,
  "order_by": [{ "column": "sales", "descending": true }],
  "group_by": ["store"],
  "ties": "exact"
}
```

Keeps the first `n` rows (default 5, at least 1) of each `group_by` group (default empty: the whole table) in `order_by` order. `order_by` needs at least one key; `descending` defaults to `false` (lowest first), and nulls sort last in both directions, so a null is never top. `ties` is `exact` (default: exactly `n` rows, tied rows taken in input order by a stable sort) or `include` (also every row tied with the `n`-th row on every order column, so a group can return more than `n`; nulls tie with nulls). Output has the input's columns; rows are sorted by the group columns (ascending, nulls last) and then by `order_by`, so each group's rows are together, best first. Unknown keys inside `order_by` are errors, and so are a column in both `group_by` and `order_by`, a missing column, and ordering by a List or Struct column (from `get_output_schema` and `execute`). Blocking and cached.

### Bin

```json
{
  "column": "sales",
  "method": "quantile",
  "count": 4,
  "breaks": [],
  "groupBy": ["region"],
  "output": "number",
  "outputColumn": "Bin",
  "leftClosed": false
}
```

Adds `outputColumn` (default `Bin`; an existing input name is an error) with the bin of `column`, which must be a number column (integer, float or Decimal). `method` is `equalWidth` (default: `count` equal-width bins from min to max with `Expr.bin_intervals(count)`; the min is bin 1 and the max bin `count`; all values equal is bin 1), `quantile` (`count` tiles with `Expr.bin_quantiles(count)`; equal values share a tile, so tiles can be empty and the numbers in use can skip) or `breaks` (strictly ascending finite numbers, at most 999; N breaks make N + 1 bins with `Expr.bin_intervals(breaks)`). `count` is 1 to 1000 (default 4). `groupBy` computes `equalWidth` and `quantile` within each group with `.over()`, and is ignored for `breaks`; the binned column cannot be a group column. Bins are right-closed `(a, b]` unless `leftClosed` is `true`. `output` is `number` (1-based, UInt32) or `label` (String, such as `(0, 10]`, with `-inf` and `inf` at the open ends). Nulls and NaN get a null bin; for `equalWidth` infinite values do too and are left out of the min and max. Rows, their order and the input columns are unchanged. Blocking and cached except for `breaks`.

### Cleanse

```json
{
  "columns": ["name", "city", "amount"],
  "all_text_columns": false,
  "trim": "both",
  "collapse_whitespace": true,
  "remove_digits": false,
  "remove_punctuation": false,
  "case": "title",
  "blanks_to_null": true,
  "nulls_to_blank": false,
  "nulls_to_zero": true
}
```

Cleans the chosen columns in place: the output has the input's columns, in the same order, with the same types. `all_text_columns: true` cleans every String column and ignores `columns`; otherwise `columns` must name at least one column. The text options change only String columns among those chosen, in this order: `remove_digits` (`[0-9]`) and `remove_punctuation` (`[[:punct:]]`, the 32 ASCII punctuation characters), `trim` (`none`, `both`, `start` or `end`, default `both`), `collapse_whitespace` (each run of whitespace becomes one space), `case` (`none`, `upper`, `lower` or `title`, default `none`), then `blanks_to_null` or `nulls_to_blank`, which cannot both be true. `nulls_to_zero` changes only number columns among those chosen: a null becomes 0 of the column's type. Other columns and types are left as they are. Every other key defaults to `false`. With every option off the data passes through unchanged (Studio's Validate shows a warning). A chosen column that is not in the input is an error from `get_output_schema` and `execute`.

### TextInput

```json
{
  "columns": [
    { "name": "region", "type": "String" },
    { "name": "target", "type": "Float64" },
    { "name": "start", "type": "Date" }
  ],
  "rows": [
    ["North", "1200.5", "2026-01-01"],
    ["South", "980", ""]
  ]
}
```

No input socket. `columns` lists the columns in order; each `type` is `String`, `Int64`, `Float64`, `Boolean` or `Date`. `rows` lists the rows, each a list of cell texts in column order. An empty cell is null; a row shorter than the columns is padded with nulls, and a longer one is an error. `String` cells are kept as typed. The other types ignore surrounding spaces: `Int64` takes ASCII whole numbers in the int64 range, `Float64` decimal or scientific notation (not `nan` or `inf`), `Boolean` `true`/`false`, `yes`/`no` or `1`/`0` in any case, and `Date` a real date as `YYYY-MM-DD`. Numbers and booleans in the JSON are read as their text. Column names must be unique and not empty. Limits: 100 columns, 1000 rows, 20,000 cells, 1000 characters a cell and 200 a name. A cell that does not fit is an error naming its row and column, from `validate_config`, `get_output_schema` and `execute`. Defaults: one `String` column named `Column1` and one empty row. The output schema, row count included, comes from the config alone. Exported code builds a `pl.LazyFrame` with the same schema and parses `Date` columns with `str.to_date("%Y-%m-%d")`.

### GenerateRows

```json
{
  "kind": "date",
  "start": "2024-01-31",
  "end": "2024-12-31",
  "step": "1mo",
  "columnName": "month"
}
```

No input socket. `kind` is `number` (default), `date` or `datetime`. For `number`, `start`, `end` and `step` are JSON numbers (defaults 1, 10 and 1; booleans and numeric text are errors); `step` cannot be 0 and its sign must reach `end` unless `start` equals `end`. The column is `Int64` when all three are whole numbers (each within ±(2^53 - 1)), otherwise `Float64`; value `i` is `start + i * step` over `pl.int_range`, and when a float sequence lands on `end` (the step count is whole to a relative 1e-9) the last value is exactly `end`. For `date`, `start` and `end` are `YYYY-MM-DD`; for `datetime`, `YYYY-MM-DDTHH:MM` or `YYYY-MM-DDTHH:MM:SS`, naive (no time zone), giving `Datetime("us")`. `end` must not be before `start`. `step` (default `1d`) must match `[1-9][0-9]{0,4}` followed by one unit: `d`, `w`, `mo`, `q` or `y`, and for `datetime` also `h`, `m` or `s`; any other text is an error and is never passed to Polars. Values come from `pl.date_range` or `pl.datetime_range` with `closed="both"`; a month step adds whole months to `start` and clamps the day to the month's last day. `columnName` (default `Value`) must not be blank and has at most 200 characters. The row count is worked out from the config with integer arithmetic before anything is built, and more than 10,000,000 rows is an error naming the count, from `validate_config`, `get_output_schema` and `execute`. The output schema, row count included, comes from the config alone. Not blocking, not cached.

---

## Adding a New Tool

See [Adding Tools](../contributing/adding-tools) for a complete guide. The key steps:

1. Add `ToolDefinition` to `studio/src/data/tools.ts` (and its icon to the `lucide-react` mock in `studio/src/test-setup.ts`)
2. Create config panel component in `studio/src/components/config/` and register it in `studio/src/data/toolConfigComponents.tsx`
3. Add the AI schema (`toolConfigSchemas.ts`), prompt example (`ai/prompts/toolReference.ts`), validation rule (`workflowValidation.ts`), the type in `TOOL_TYPES` (`toolTypes.ts`) and its settings summary (`toolSummary.ts`)
4. Create implementation in `server/app/domain/tools/implementations/` with a config model
5. Register with `@register_tool("YourTool")` decorator
6. Export it from `implementations/__init__.py` and import it in `server/app/domain/tools/register.py`
7. Add tests and regenerate `studio/src/ai/__fixtures__/serverToolContract.json`
8. Document it under `docs/docs/user/tools/`

The guide's [file checklist](../contributing/adding-tools#file-checklist) lists every file.

---

## Type Matching

Socket types must match when connecting:
- Standard output -> Standard input: Always allowed
- Typed socket -> Same type: Allowed (e.g., "L" -> "L")
- Typed socket -> Different type: Prevented by UI

The Studio enforces type compatibility during drag-and-drop connections.

---

Next: [Roadmap](/roadmap) for project direction and priorities.
