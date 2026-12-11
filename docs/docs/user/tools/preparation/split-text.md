---
sidebar_position: 7
---

# Split Text

Split one text column on a delimiter, either into new columns (text to columns) or into one row per piece (split to rows).

| | |
|---|---|
| **Palette name** | Split Text (category Compute) |
| **Type name** | `SplitText` |

## Sockets

| Socket | Direction | Description |
|--------|-----------|-------------|
| `input` | Input | Data with the column to split |
| `output` | Output | Data with the column split |

## Modes

### Split to columns

Each value is cut at the delimiter and the pieces go into new columns named after the column: `<column>_1`, `<column>_2` and so on, up to the number of columns you choose (1 to 100). The new columns come right after the original column, or take its place when **Keep original column** is off.

**Before** (column `name`, delimiter `,`, 2 columns):

| id | name |
|----|------|
| 1 | Smith, Jane |
| 2 | Lee, Sam, Jr |
| 3 | Prince |

**After**, with **Extra pieces** set to **Drop extra pieces**:

| id | name | name_1 | name_2 |
|----|------|--------|--------|
| 1 | Smith, Jane | Smith | Jane |
| 2 | Lee, Sam, Jr | Lee | Sam |
| 3 | Prince | Prince | *null* |

- A value with fewer pieces than columns gets null in the columns it cannot fill.
- **Extra pieces** decides what happens to pieces past the last column. **Drop extra pieces** discards them. **Keep rest in last column** leaves the rest of the text, unsplit, in the last column, so row 2 above would get `Sam, Jr` in `name_2`.
- A null value gives null in every new column.

### Split to rows

Each piece becomes its own row. The column keeps its name and holds one piece per row; every other column is repeated on each row.

**Before** (column `tags`, delimiter `,`):

| id | tags |
|----|------|
| 1 | red, green |
| 2 | *null* |
| 3 | blue |

**After:**

| id | tags |
|----|------|
| 1 | red |
| 1 | green |
| 2 | *null* |
| 3 | blue |

- A null value stays as one row with null.
- **Skip empty pieces** drops empty pieces, such as the one between the two commas in `a,,b`. A value with no pieces left stays as one row with null, so no input row disappears.

## Configuration

| Option | Config key | Default | Description |
|--------|-----------|---------|-------------|
| Column to split | `column` | (required) | The column to split. A column that is not text (a number or a date) is split as text, and the result is text. |
| Split into | `mode` | `columns` | `columns` (split to columns) or `rows` (split to rows) |
| Delimiter | `delimiter` | `,` | The exact text to split on. It can be longer than one character, such as ` - `. It is not a pattern, so `.` or `\|` mean those characters, and `\t` means a backslash and a `t`. Required. |
| Number of columns | `count` | `2` | Columns mode: how many new columns to make, 1 to 100 |
| Extra pieces | `extra` | `drop` | Columns mode: `drop` or `keep_in_last` |
| Keep original column | `keep_original` | on | Columns mode: keep the column next to the new ones |
| Trim whitespace | `trim` | on | Remove spaces at the start and end of each piece |
| Skip empty pieces | `skip_empty` | off | Rows mode: drop empty pieces. Pieces are trimmed first, so with Trim on a piece that is only spaces counts as empty. |

## Errors

- **The new column names already exist.** If the input already has a column named, say, `name_2`, splitting `name` into 2 or more columns would create a second `name_2`. Studio shows the clashing names in the panel and the run stops with an error that names them. Rename the existing column first (with [Schema](./select.md)), or lower the number of columns.
- **The column is not in the input**, or it holds lists or structs, which cannot be split as text.

## Safety Checks

In rows mode, Sigilweaver Loom counts the rows the split would produce before running it, to prevent accidental row explosion. The limit is configurable with `SAFETY_MAX_SPLIT_ROWS` (default: 100,000,000). Counting reads the column once.

## Examples

### Separate first and last names

1. Choose the `full_name` column
2. Set **Split into** to **Split to columns**
3. Set **Delimiter** to a space and **Number of columns** to `2`
4. Set **Extra pieces** to **Keep rest in last column**, so a middle name stays with the last name

### One row per tag

1. Choose the `tags` column, which holds values such as `sale, new, ,clearance`
2. Set **Split into** to **Split to rows** and **Delimiter** to `,`
3. Turn on **Skip empty pieces** to drop the blank tag

## Notes

- Split Text streams its input; it does not need to read every row before producing output, and its result is not cached
- The new columns, and the split column in rows mode, are always text (String)
- Use [Aggregate](../aggregate/summarize.md) with **Concat** to join pieces back together
