---
sidebar_position: 11
---

# Bin

Add a column that says which bin or tile each row's number falls in: age bands, price ranges, sales quartiles, deciles of a score. Every row and column is kept, in the same order, and the new column is added at the end.

| | |
|---|---|
| **Palette name** | Bin (category Compute) |
| **Type name** | `Bin` |

## Sockets

| Socket | Direction | Description |
|--------|-----------|-------------|
| `input` | Input | Data with the number column to bin |
| `output` | Output | The same rows with one new column |

## How it works

1. **Column to bin** is the number column (whole numbers, decimal numbers or Decimal).
2. **Method** decides where the bins are:
   - **Equal width** (the default) splits the range from the smallest value to the largest into bins of the same width. The smallest value is always in bin 1 and the largest in the last bin. When every value is the same there is nothing to split, so every row is in bin 1.
   - **Quantile (equal counts)** makes tiles with about the same number of rows: 4 for quartiles, 10 for deciles. Equal values always share a tile. When many values repeat, some tiles are empty, so the tiles in use can be fewer than asked for and their numbers can skip (only tiles 1 and 4, say).
   - **Break points** uses the numbers you enter, in ascending order. N break points make N + 1 bins: values up to the first break are bin 1, and values above the last break are bin N + 1.
3. **Number of bins** (or **Number of tiles**) is how many, from 1 to 1000. Break points do not use it.
4. **Group by** bins each group on its own values: each group has its own smallest and largest value, or its own quartiles. With no group, the whole table is one group. Break points are the same for every row, so they do not use groups.
5. **Include the left edge** decides which bin a value exactly on an edge goes in. Off (the default), bins are `(a, b]`: they include their right edge, so the value goes in the lower bin. On, bins are `[a, b)`: the value goes in the upper bin.
6. **New column holds** is the **Bin number** (1, 2, 3 ..., the default) or the **Interval label**, the bin's edges as text such as `(0, 10]`. The first and last bins are open-ended, so their labels start with `-inf` or end with `inf`.
7. **New column name** is `Bin` unless you change it.

Empty (null) values get an empty bin. Not a number (NaN) values do too. With **Equal width**, infinite values also get an empty bin and do not stretch the range; with the other methods they go in the first or last bin.

**Before** (break points `0, 10`):

| item | price |
|------|-------|
| A | -2 |
| B | 0 |
| C | 4.5 |
| D | 10 |
| E | 12 |
| F | *null* |

**After**, with **Bin number** and with **Interval label**:

| item | price | Bin | Bin (label) |
|------|-------|-----|-------------|
| A | -2 | 1 | `(-inf, 0]` |
| B | 0 | 1 | `(-inf, 0]` |
| C | 4.5 | 2 | `(0, 10]` |
| D | 10 | 2 | `(0, 10]` |
| E | 12 | 3 | `(10, inf]` |
| F | *null* | *null* | *null* |

With **Include the left edge**, B (0) would be in bin 2 and D (10) in bin 3.

## Configuration

| Option | Config key | Default | Description |
|--------|-----------|---------|-------------|
| Column to bin | `column` | (required) | The number column |
| Method | `method` | `equalWidth` | `equalWidth`, `quantile` or `breaks` |
| Number of bins | `count` | `4` | Bins or tiles for `equalWidth` and `quantile`, 1 to 1000 |
| Break points | `breaks` | none | For `breaks`: strictly ascending numbers, at most 999 |
| Group by | `groupBy` | none | Columns that form the groups, for `equalWidth` and `quantile` |
| Include the left edge | `leftClosed` | `false` | `true` for `[a, b)` bins |
| New column holds | `output` | `number` | `number` or `label` |
| New column name | `outputColumn` | `Bin` | Must not already be a column of the input |

```json
{
  "column": "price",
  "method": "breaks",
  "breaks": [0, 10],
  "output": "label",
  "outputColumn": "price_band"
}
```

The bin number is a whole number (UInt32). The label is text, so it sorts as text: sort by the number to keep the bins in order.

## Errors

- **No column chosen**, or **the column is not in the input**.
- **The column does not hold numbers.** Choose a number column, or change its type with [Schema](./select.md) first.
- **The number of bins is not a whole number from 1 to 1000.**
- **No break points, a break point that is not a number, or break points that do not go up** (each must be larger than the one before it).
- **The column to bin is also a group column.** Each group would hold one value, so remove it from the groups.
- **The new column name is empty or already a column of the input.** Choose another name.

## Examples

### Age bands

1. Choose the `age` column and **Break points**
2. Enter `18, 35, 65`
3. Choose **Interval label** and name the column `age_band`

Ages up to 18 are `(-inf, 18]`, 19 to 35 are `(18, 35]`, and so on.

### Sales quartiles per region

1. Choose the `sales` column and **Quantile (equal counts)**
2. Set **Number of tiles** to `4`
3. Under **Group by**, add `region`

Tile 4 holds each region's top quarter.

### Ten price ranges

1. Choose the `price` column and **Equal width**
2. Set **Number of bins** to `10`

## Notes

- **Equal width** and **Quantile** read every value first, so they are blocking and their result is cached. **Break points** work row by row and stream their input.
- Equal width bins of a whole number column have whole number edges in the label, chosen so that every value is in the same bin as it would be with the exact edge. For 0 to 10 in three bins the labels are `(-inf, 3]`, `(3, 6]` and `(6, inf]`.
- A quantile's break is a value of the column: for quartiles, the sorted values a quarter, a half and three quarters of the way along.
- Use [Window](./window.md) to rank or number rows instead, and [Aggregate](../aggregate/summarize.md) after Bin to count the rows in each bin.
