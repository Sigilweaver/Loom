---
sidebar_position: 3
---

# Nearest Join

Match each row of one dataset to the row of another whose key is nearest to it, when the keys rarely match exactly: the latest exchange rate at or before each payment, the next scheduled bus after each arrival, the closest calibration reading to each measurement. Every left row is kept, once and in its order, with the columns of the right row it matched.

| | |
|---|---|
| **Palette name** | Nearest Join (category Combine) |
| **Type name** | `NearestJoin` |

## Sockets

| Socket | Direction | Description |
|--------|-----------|-------------|
| `input-left` (`L`) | Input | Rows to match. Every one is in the output. |
| `input-right` (`R`) | Input | Rows to match them to |
| `output` | Output | The left rows, each with the matched right row's columns |

## How it works

1. **Key columns** are the ordered columns compared on each side: numbers, dates, date-times or durations. Both keys must be the same kind. Whole and decimal numbers can be mixed, and so can two date-times or two durations with different precision (they are compared at the finer one). Date-times must be in the same time zone.
2. **Match the right key** chooses which right row a left row gets:
   - **At or before** (the default): the right row with the largest key that is at or before the left key.
   - **At or after**: the right row with the smallest key that is at or after the left key.
   - **Nearest either way**: the right row with the closest key, before or after. When a key before and a key after are equally close, the later one wins.
   - Turn off **Equal keys match** to skip right keys that equal the left key, so the match is strictly before, strictly after or the nearest other key.
3. **Tolerance** (optional) is the largest distance allowed between the two keys. A left row whose nearest right key is further away gets no match. For number keys, type a number, such as `5` or `0.5`. For date, date-time and duration keys, type a whole number and a unit, or several: `30m`, `2h`, `1d`, `1h30m`. The units are `w` (weeks), `d` (days), `h` (hours), `m` (minutes), `s` (seconds), `ms` (milliseconds) and `us` (microseconds). A tolerance of `0` keeps only equal keys.
4. **Match columns** (optional) are pairs of columns that must be equal, as in [Join](./join-tool.md): with `ticker` on both sides, a trade only matches quotes for the same ticker. Two whole-number columns of different sizes can be paired; other types must be the same.

The input rows need not be sorted: the tool sorts both sides itself and puts the left rows back in their order.

**Ties.** When several right rows have the matched key, the first of them in the right input is used.

**Empty values.** A left row with an empty (null) key or match value gets no match. A right row with an empty key or match value is never matched.

**Output columns.** The left columns come first, unchanged. Then come the right columns, the right key included, so you can see which key matched. The right match columns are left out, because they equal the left ones. A right column whose name is already on the left gets the **Right Column Suffix** (default `_right`). A left row with no match has empty right columns.

**Before** (left: trades; right: quotes; key `time` on both sides, match column `ticker`, **At or before**):

| ticker | time | qty |
|--------|------|-----|
| ABC | 10:02 | 5 |
| XYZ | 10:01 | 3 |
| ABC | 09:58 | 2 |

| ticker | time | price |
|--------|------|-------|
| ABC | 10:00 | 101.0 |
| XYZ | 10:01 | 55.5 |
| ABC | 10:02 | 101.5 |

**After:**

| ticker | time | qty | time_right | price |
|--------|------|-----|------------|-------|
| ABC | 10:02 | 5 | 10:02 | 101.5 |
| XYZ | 10:01 | 3 | 10:01 | 55.5 |
| ABC | 09:58 | 2 | *null* | *null* |

The ABC trade at 09:58 has no ABC quote at or before it, so its right columns are empty.

## Configuration

| Option | Config key | Default | Description |
|--------|-----------|---------|-------------|
| Key column (left) | `leftOn` | (required) | Ordered key of the left input |
| Key column (right) | `rightOn` | (required) | Ordered key of the right input |
| Match columns (left) | `byLeft` | none | Left columns that must equal `byRight` |
| Match columns (right) | `byRight` | none | Right columns, in the same order and number as `byLeft` |
| Match the right key | `direction` | `backward` | `backward` (at or before), `forward` (at or after) or `nearest` |
| Tolerance | `tolerance` | none | A number for number keys, or a duration such as `"30m"` for date and time keys |
| Equal keys match | `allowExactMatches` | `true` | `false` skips equal keys |
| Right Column Suffix | `rightSuffix` | `_right` | Added to right column names that clash with the left |

```json
{
  "leftOn": "time",
  "rightOn": "time",
  "byLeft": ["ticker"],
  "byRight": ["ticker"],
  "direction": "backward",
  "tolerance": "5m",
  "allowExactMatches": true,
  "rightSuffix": "_right"
}
```

## Errors

- **No key column on one side.** Choose one on each side.
- **A column is not in the input.**
- **A key column is not a number, date, date-time or duration.** Change its type with [Schema](../preparation/select.md) first.
- **The two keys are of different kinds** (for example a number and a date), or date-times in different time zones.
- **The tolerance does not fit the keys.** Number keys need a number of 0 or more; date and time keys need a duration such as `2h`. A duration is only whole numbers and the units listed above, with no spaces, at most 100000 days.
- **Match columns do not come in pairs,** or a pair has different types.
- **A key column is also a match column.** Remove it from the match columns.
- **Two output columns would have the same name** after the suffix is added. Change the suffix or rename a column first.

## Examples

### Exchange rate on each payment's date

1. Connect payments to `L` and daily rates to `R`
2. Choose `paid_on` and `rate_date` as the key columns, and **At or before**
3. Add the match pair `currency` and `currency`

### Next departure after each arrival, within an hour

1. Connect arrivals to `L` and departures to `R`
2. Choose the time columns as keys, and **At or after**
3. Set **Tolerance** to `1h`

### Closest reading to each sample

1. Choose the measurement columns as keys, and **Nearest either way**
2. Set **Tolerance** to `0.5` to leave samples with no reading that close unmatched

## Notes

- Nearest Join is a blocking tool: it reads both inputs before giving results, and its result is cached.
- The output has exactly one row per left row, so it never grows larger than the left input. Sorting both inputs is the main cost.
- To keep only the left rows that found a match, follow it with a [Filter](../preparation/filter.md) on a right column not being empty.
