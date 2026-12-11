---
sidebar_position: 8
---

# Window

Add columns that are calculated over ordered rows of each group: running totals, row numbers, the previous or next value, ranks and moving averages. Every input row is kept, in its original order, and the new columns are added at the end.

| | |
|---|---|
| **Palette name** | Window (category Compute) |
| **Type name** | `Window` |

## Sockets

| Socket | Direction | Description |
|--------|-----------|-------------|
| `input` | Input | Data to calculate over |
| `output` | Output | The same rows with the new columns |

## How it works

1. **Group by** splits the rows into groups, such as one group per store. Each group is calculated on its own, so a running total starts again for every store. With no group, the whole table is one group. Rows with an empty (null) group value form a group of their own.
2. **Order rows by** puts the rows of each group in order, such as by date. You can order by several columns, each ascending or descending; rows that tie keep their input order. Empty (null) values always come last. With no order, rows are taken in the order they arrive.
3. Each **calculation** makes one new column.

The order is only used for the calculation: the output rows stay in the order they came in.

**Before** (group by `store`, order by `day`):

| store | day | sales |
|-------|-----|-------|
| A | 2 | 5 |
| B | 1 | 4 |
| A | 1 | 3 |
| A | 3 | *null* |
| B | 2 | 6 |

**After**, with a running total of `sales`, the previous value of `sales`, and a rank of `sales` with the largest value first:

| store | day | sales | sales_running_total | sales_previous | sales_rank |
|-------|-----|-------|---------------------|----------------|------------|
| A | 2 | 5 | 8 | 3 | 1 |
| B | 1 | 4 | 4 | *null* | 2 |
| A | 1 | 3 | 3 | *null* | 2 |
| A | 3 | *null* | 8 | 5 | *null* |
| B | 2 | 6 | 10 | 4 | 1 |

## Calculations

| Calculation | Function key | Column | What it gives |
|-------------|--------------|--------|---------------|
| Running total | `running_sum` | Number | The sum of the values from the first row of the group to this one |
| Running average | `running_mean` | Number | The average of the values from the first row of the group to this one |
| Running count | `running_count` | Any | How many values (not counting nulls) from the first row of the group to this one |
| Row number | `row_number` | None | 1, 2, 3 and so on within the group |
| Previous value | `lag` | Any | The value a set number of rows before (**Rows back**, default 1) |
| Next value | `lead` | Any | The value a set number of rows after (**Rows ahead**, default 1) |
| Rank | `rank` | Any but lists, structs and categorical | The rank of the value within the group |
| Moving average | `moving_average` | Number | The average over this row and the rows just before it |
| Moving total | `moving_sum` | Number | The sum over this row and the rows just before it |

### Empty values

- Running total and running average skip empty values. On a row with an empty value they repeat the result of the row before. Before the group's first value they are empty.
- Previous and next value are empty past the start or end of the group, for example the previous value on a group's first row.
- Rank gives an empty rank to an empty value.
- Moving average and moving total count only the values in the window, not the empty ones.

### Rank ties

| Option | Method key | Ranks for 10, 20, 20, 30 |
|--------|------------|--------------------------|
| Ties share the lowest rank (default) | `min` | 1, 2, 2, 4 |
| Ties share a rank, no gaps | `dense` | 1, 2, 2, 3 |
| No ties | `ordinal` | 1, 2, 3, 4 |

With **No ties**, tied values are ranked in the window order (the **Order rows by** order). **Largest value is rank 1** ranks from the largest value down.

### Moving windows

**Window size** is how many rows the window covers: this row and the `window size - 1` rows before it in the group. **Minimum values** is how many values the window must hold before it gives a result; until then the result is empty. Leave it empty to use the window size, so the first rows of each group are empty until the window is full. Set it to 1 to get a result from the first row.

## Configuration

| Option | Config key | Default | Description |
|--------|-----------|---------|-------------|
| Group by | `group_by` | none | List of columns that form the groups |
| Order rows by | `order_by` | none | List of `{"column": ..., "descending": false}` |
| Calculations | `operations` | (at least one) | List of calculations, below |

Each calculation:

| Key | Default | Description |
|-----|---------|-------------|
| `function` | (required) | One of the function keys above |
| `column` | (required, except for `row_number`) | The input column |
| `output_name` | (required) | Name of the new column. It must not already be in the input or be used by another calculation. Studio suggests one, such as `sales_running_total`. |
| `offset` | `1` | Previous and next value: how many rows back or ahead, 1 or more |
| `method` | `min` | Rank: `min`, `dense` or `ordinal` |
| `descending` | `false` | Rank: rank the largest value first |
| `window_size` | `3` | Moving average and moving total: rows in the window, 1 or more |
| `min_periods` | the window size | Moving average and moving total: values needed for a result, 1 up to the window size |

## Errors

- **A new column name already exists.** Studio shows the name in the panel and the run stops with an error that names it. Choose another name, or rename the existing column first with [Schema](./select.md).
- **A column is not in the input.**
- **A total or average of a column that is not a number.** Change the column's type with [Schema](./select.md) first.
- **A rank of a list, struct or categorical column**, or an order by a list or struct column.

## Examples

### Running total per customer

1. Under **Group by**, add `customer_id`
2. Under **Order rows by**, add `order_date`
3. Add a calculation: **Running total** of `amount`

### Days since the previous order

1. Group by `customer_id` and order by `order_date`
2. Add a calculation: **Previous value** of `order_date`, named `previous_order`
3. Follow with [Calculate](./formula.md) to subtract `previous_order` from `order_date`

### Seven-day moving average

1. Order by `date`
2. Add a calculation: **Moving average** of `visits`, **Window size** `7`
3. Set **Minimum values** to `1` if the first six days should have a result too

## Notes

- Window is a blocking tool: it reads every row of a group before giving results, and its result is cached
- Totals of whole-number columns are 64-bit whole numbers (Int64), so a long running total does not overflow a 32-bit column. Averages of whole numbers are Float64. Row number, running count and rank are whole numbers (UInt32). Previous and next value keep the column's type.
- The moving window counts rows, not time: with one row per day, a window of 7 is seven days only if no day is missing
- Use [Aggregate](../aggregate/summarize.md) for one result per group instead of one per row
