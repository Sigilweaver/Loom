---
sidebar_position: 3
---

# Find Replace

Replace values in one column with values from a lookup table: state codes with state names, product codes with product names, old spellings with new ones. Each value that equals a value in the lookup's find column becomes the value next to it in the replace column. Every row of the data is kept, in its order, and no column of the lookup table is added.

| | |
|---|---|
| **Palette name** | Find Replace (category Combine) |
| **Type name** | `FindReplace` |

## Sockets

| Socket | Direction | Description |
|--------|-----------|-------------|
| `D` (input) | Input | The data whose column you want to change |
| `L` (input-lookup) | Input | The lookup table, with a find column and a replace column |
| `output` | Output | The data with the column changed: same rows, same order |

The lookup table can come from any tool. A [Text Input](../input-output/text-input.md) tool is handy for a short list typed into the workflow.

## How it works

1. **Column to change** is the column of the data to look up.
2. **Find column** and **Replace column** are columns of the lookup table. A value of the column to change that equals a value in the find column is replaced with the replace column's value on that row.
3. If the same find value is listed more than once, **the first row wins**: the later rows for that value are ignored. A data row is never matched more than once, so the tool never adds rows.
4. Empty (null) values never match, not even an empty find value. An empty value in the data stays empty (or follows **Values with no match**).
5. **Match case** is on by default. Turn it off to match `ny`, `NY` and `Ny` alike: both sides are compared in their lowercase forms. Only lowercasing is done, so letters such as `ß` and `SS` do not match each other.
6. **Values with no match**:
   - **Keep the original value** (the default) leaves them as they are.
   - **Set to empty (null)** makes them empty, so only values found in the lookup table remain, replaced.
7. **New column** is optional. Left empty, the result replaces the column in place, in the same position. With a name, the original column is kept and the result is added as a new column at the end.

**Data**:

| id | state |
|----|-------|
| 1 | NY |
| 2 | ca |
| 3 | *null* |
| 4 | TX |
| 5 | NY |

**Lookup table**:

| code | name |
|------|------|
| NY | New York |
| CA | California |
| NY | Old York |

**After** (column to change `state`, find `code`, replace `name`, **Match case** off):

| id | state |
|----|-------|
| 1 | New York |
| 2 | California |
| 3 | *null* |
| 4 | TX |
| 5 | New York |

`NY` is listed twice in the lookup table; the first row, `New York`, wins. `TX` has no match and is kept. With **Match case** on, `ca` would not match `CA` and would be kept too.

### Types

The lookup columns do not need the same type as the data column:

- When the column to change and the find column have different types, both are compared as text. A whole number `7` then matches the text `7`, but a decimal `7.0` is the text `7.0` and does not match `7`.
- With **Keep the original value**, kept values and replacements end up in one column. When the replace column has the same type as the column to change, the result keeps that type. Otherwise the result is text (String), with the kept values written as text.
- With **Set to empty (null)**, the result has the replace column's type.

## Configuration

| Option | Config key | Default | Description |
|--------|-----------|---------|-------------|
| Column to change | `column` | (required) | Data column to look up and change |
| Find column | `findColumn` | (required) | Lookup column holding the values to find |
| Replace column | `replaceColumn` | (required) | Lookup column holding the replacement values |
| New column | `outputColumn` | empty | Empty changes `column` in place; a name adds the result as a new column at the end |
| Match case | `caseSensitive` | `true` | `false` compares lowercase forms |
| Values with no match | `unmatched` | `keep` | `keep` or `null` |

```json
{
  "column": "state",
  "findColumn": "code",
  "replaceColumn": "name",
  "outputColumn": "",
  "caseSensitive": false,
  "unmatched": "keep"
}
```

## Errors

- **No column to change, find column or replace column chosen.**
- **A column is not in its input.** The column to change must be in the data; the find and replace columns must be in the lookup table.
- **The new column name is already a column of the data.** Choose another name, or leave it empty to change the column in place.
- **The new column name is only spaces.**
- **A list or struct column.** Change its type with [Schema](../preparation/select.md) first.
- **The data or the lookup table is not connected.**

## Examples

### Codes to names

1. Connect the orders to **D** and a table of `code` and `name` to **L**
2. Choose `country` as **Column to change**, `code` as **Find column** and `name` as **Replace column**

### Clean up spellings, keeping the original

1. Connect a lookup table of `wrong` and `right` spellings to **L**
2. Choose `city`, `wrong` and `right`, turn off **Match case**, and type `city_clean` as **New column**

### Keep only known values

Choose **Set to empty (null)** so that values not in the lookup table become empty, then use [Filter](../preparation/filter.md) to drop the empty rows if needed.

## Notes

- Find Replace is a blocking tool: it reads the whole lookup table before matching, and its result is cached
- Each value is matched whole, as Join does. To replace text inside values, use [Calculate](../preparation/formula.md) or [Cleanse](../preparation/cleanse.md)
- To bring in several lookup columns at once, use [Join](./join-tool.md) with a left join
