---
sidebar_position: 11
---

# JSON Parse

Pull values out of a text column that holds a JSON object on each row, into new columns: the city from an address, the first item's price, a flag. Every other column is kept.

| | |
|---|---|
| **Palette name** | JSON Parse (category Compute) |
| **Type name** | `JSONParse` |

## Sockets

| Socket | Direction | Description |
|--------|-----------|-------------|
| `input` | Input | Data with a column of JSON text |
| `output` | Output | The same rows, with one new column per field |

## How it works

1. **JSON column** is the text (String) column that holds the JSON. A column of another type is an error; change its type to String with [Schema](./select.md) first.
2. Under **Fields**, add one row for each value to pull out:
   - **Path** names the value: keys separated by dots, such as `address.city`. A number is a position in a list, counted from 0, so `items.0.price` is the price of the first item. A path can use only letters (A to Z), digits, underscores (`_`), hyphens (`-`) and dots.
   - **Name** is the new column's name. Leave it empty to use the path with its dots turned into underscores: `address.city` becomes `address_city`.
   - **Type** is what the value becomes (see below).
3. **Keep JSON column** keeps the JSON column. The new columns come right after it, or take its place when it is not kept.

Each row is read on its own. A row whose text is not valid JSON, a path that is not in the row, and a JSON `null` all give an empty (null) value for that row. They are never an error, and the row is kept.

**Before** (column `data`):

| id | data |
|----|------|
| 1 | `{"name": "Ada", "address": {"city": "London"}, "items": [{"price": 2.5}]}` |
| 2 | `{"name": "Bo", "items": []}` |
| 3 | `not json` |

**After**, with the fields `address.city` (Text) and `items.0.price` (Decimal number):

| id | data | address_city | items_0_price |
|----|------|--------------|---------------|
| 1 | `{"name": "Ada", ...}` | London | 2.5 |
| 2 | `{"name": "Bo", ...}` | *null* | *null* |
| 3 | `not json` | *null* | *null* |

## Types

| Type | Config value | Column type | Result |
|------|--------------|-------------|--------|
| Text | `string` | String | The value as text. A JSON string comes without its quotes; a number, `true` or `false` as written; an object or list as compact JSON text |
| Whole number | `integer` | Int64 | Whole numbers such as `42` or `"42"`. Anything else is null: `2.5`, `1e3`, `"abc"`, `true`, or a number too large for Int64 |
| Decimal number | `float` | Float64 | Numbers such as `2.5`, `1e3` or `"7"`. Anything else is null |
| True or false | `boolean` | Boolean | `true` and `false`, and the strings `"true"` and `"false"`. Anything else is null, including `1`, `0` and `"TRUE"` |
| JSON text | `json` | String | The same text as Text. Use it for an object or a list you want to keep as JSON, for example to parse it again with another JSON Parse tool |

A value that does not fit its type becomes null instead of failing the run.

## Configuration

| Option | Config key | Default | Description |
|--------|-----------|---------|-------------|
| JSON column | `column` | (required) | The String column holding the JSON text |
| Fields | `fields` | (at least one) | List of `{"path": ..., "name": ..., "type": ...}`, 1 to 200 entries. `name` defaults to the path with dots as underscores; `type` defaults to `string` |
| Keep JSON column | `keep_original` | `true` | Keep the JSON column |

```json
{
  "column": "data",
  "fields": [
    { "path": "address.city", "name": "city", "type": "string" },
    { "path": "items.0.price", "type": "float" },
    { "path": "active", "type": "boolean" }
  ],
  "keep_original": true
}
```

## Errors

- **No JSON column, or the column is not text.** Choose a String column.
- **No fields, or more than 200.** Split a long list over several JSON Parse tools.
- **A path is empty, has an empty part (`a..b`, `.a`, `a.`), or uses another character**, such as a space, a quote, a bracket, `$` or `*`. Write it with keys and dots only: `items.0.price`, not `items[0].price` or `$.items[0].price`.
- **An array position is longer than 9 digits.**
- **Two fields would make columns with the same name.** Give each its own name.
- **A new column has the name of a column already in the input.** Give the field another name, or rename the existing column first.

## Notes

- A part of the path that is only digits is always a position in a list. A key that is made of digits, such as `"2024"` in `{"2024": 10}`, cannot be read.
- Keys are case-sensitive: `Name` does not find `name`.
- JSON Parse reads each row on its own, so it streams and is not cached
- Use [Split Text](./split-text.md) for text with a simple delimiter, such as comma-separated values
