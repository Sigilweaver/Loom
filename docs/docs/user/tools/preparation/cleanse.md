---
sidebar_position: 9
---

# Cleanse

Clean many columns at once: trim spaces, collapse runs of whitespace, remove digits or punctuation, change the case, and turn blanks into nulls or nulls into blanks or zeros. Each column keeps its name, its place and its type, and the columns you do not choose are not changed.

| | |
|---|---|
| **Palette name** | Cleanse (category Compute) |
| **Type name** | `Cleanse` |

## Sockets

| Socket | Direction | Description |
|--------|-----------|-------------|
| `input` | Input | Data to clean |
| `output` | Output | The same rows and columns, cleaned |

## How it works

1. Choose the columns to clean, or turn on **All text columns** to clean every text (String) column. With **All text columns** on, the column list is kept but not used, and text columns that a change upstream adds later are cleaned too.
2. The **Text** options change only the text columns among the ones you chose.
3. **Nulls to zero** changes only the number columns among the ones you chose.

A chosen column of any other type, such as a date or a true/false column, is left as it is. So is a categorical column: change it to text with [Schema](./select.md) first if you want to clean it.

**Before** (columns `name`, `city` and `score`; trim both ends, collapse whitespace, title case, blanks to null and nulls to zero):

| id | name | city | score |
|----|------|------|-------|
| 1 | `  ada   LEE ` | `new york` | *null* |
| 2 | `bob` | `   ` | 7 |
| 3 | *null* | `PARIS ` | 4 |

**After**:

| id | name | city | score |
|----|------|------|-------|
| 1 | `Ada Lee` | `New York` | 0 |
| 2 | `Bob` | *null* | 7 |
| 3 | *null* | `Paris` | 4 |

## Order of the steps

The text options always run in this order, whatever order you set them in:

1. **Remove digits** and **Remove punctuation**
2. **Trim whitespace**
3. **Collapse whitespace**
4. **Change case**
5. **Blanks to null** or **Nulls to blank**

Removing characters comes first, so the spaces they leave behind are trimmed and collapsed. Blanks to null comes last, so a value that only held spaces, digits or punctuation becomes empty and then null. For example, with digits removed, both ends trimmed and blanks to null, ` ab 12` becomes `ab` and ` 42 ` becomes null.

## Options

### Text

| Option | Config key | Default | What it does |
|--------|-----------|---------|--------------|
| Remove digits | `remove_digits` | off | Removes the digits 0 to 9. Digits of other scripts, such as `١٢`, are kept. |
| Remove punctuation | `remove_punctuation` | off | Removes the 32 ASCII punctuation characters: `` ! " # $ % & ' ( ) * + , - . / : ; < = > ? @ [ \ ] ^ _ ` { \| } ~ ``. Other punctuation, such as `¿`, `«` or `…`, is kept. |
| Trim whitespace | `trim` | `both` | Removes whitespace at both ends (`both`), at the start (`start`), at the end (`end`), or not at all (`none`) |
| Collapse whitespace | `collapse_whitespace` | off | Replaces each run of whitespace inside the text with one space |
| Change case | `case` | `none` | `upper`, `lower`, `title` (the first letter of each word upper case, the rest lower case), or `none` to keep it |
| Blanks to null | `blanks_to_null` | off | Empty text becomes null |
| Nulls to blank | `nulls_to_blank` | off | Null becomes empty text |

Whitespace is spaces, tabs, line breaks and the other Unicode space characters, such as the no-break space.

In title case any character that is not a letter starts a new word, so `o'neil-smith` becomes `O'Neil-Smith`, and `it's` becomes `It'S`.

Blanks to null and Nulls to blank undo each other, so only one of them can be on.

### Numbers

| Option | Config key | Default | What it does |
|--------|-----------|---------|--------------|
| Nulls to zero | `nulls_to_zero` | off | Null becomes 0 in number columns. The column keeps its type: an Int16 column gets an Int16 0, a Decimal column a Decimal 0. NaN is a value, not a null, and is kept. |

### Columns

| Option | Config key | Default | Description |
|--------|-----------|---------|-------------|
| Columns | `columns` | none | The columns to clean. Required unless **All text columns** is on. |
| All text columns | `all_text_columns` | off | Clean every text (String) column of the input instead. Nulls to zero then has no number column to change. |

## Errors and warnings

- **No columns are chosen** and All text columns is off.
- **A chosen column is not in the input.** The panel names it before you run, and the run stops with an error that names it.
- **Blanks to null and Nulls to blank are both on.**
- **No option is on.** Validate shows a warning, and the data passes through unchanged.

## Examples

### Tidy names typed by hand

1. Choose `first_name` and `last_name`
2. Leave **Trim whitespace** on **Both ends** and turn on **Collapse whitespace**
3. Set **Change case** to **Title Case**

### Clear out empty text before a join

1. Turn on **All text columns**
2. Turn on **Blanks to null**, so values that are empty or only spaces become null

### Product codes without punctuation

1. Choose `product_code`
2. Turn on **Remove punctuation** and set **Change case** to **UPPER CASE**, so `ab-12/x` becomes `AB12X`

### Fill missing amounts

1. Choose `amount` and `discount`
2. Set **Trim whitespace** to **Do not trim** and turn on **Nulls to zero**

## Notes

- Cleanse works row by row, so it streams its input and its result is not cached
- The output schema is the input schema: the same columns, in the same order, with the same types
- Exported Python does the same steps with Polars string functions
- Use [Calculate](./formula.md) for a change to one column that Cleanse does not offer, such as replacing one word with another
