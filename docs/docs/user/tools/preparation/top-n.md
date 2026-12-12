---
sidebar_position: 10
---

# Top N

Keep the N rows with the highest (or lowest) values, for the whole table or for each group: the three best-selling products in each store, the ten most recent orders, the cheapest offer per supplier. The other rows are dropped. Every column is kept.

| | |
|---|---|
| **Palette name** | Top N (category Compute) |
| **Type name** | `TopN` |

## Sockets

| Socket | Direction | Description |
|--------|-----------|-------------|
| `input` | Input | Data to pick the top rows from |
| `output` | Output | The top rows of each group, with the same columns |

## How it works

1. **Top by** says what "top" means. Add a column and choose **Highest first** or **Lowest first**. Add more columns to break ties: the second column decides between rows that have the same value in the first. Empty (null) values always come last, in both directions, so an empty value is never top.
2. **Group by** splits the rows into groups, such as one group per store, and keeps the top rows of each group. With no group, the whole table is one group. Rows with an empty (null) group value form a group of their own.
3. **Rows to keep (N)** is how many rows each group keeps. A group with fewer rows keeps all of them.
4. **Ties at the last place** decides what happens when rows tie with the last row kept, on every Top by column:
   - **Exactly N rows** (the default) keeps N rows. The rows that tie are taken in the order they came in.
   - **Keep every row tied with the last one** also keeps those rows, so a group can return more than N rows.

The output rows are sorted by the group columns (A to Z, empty last) and then by the Top by columns, so each group's rows are together, best first.

**Before** (group by `store`, top by `sales` highest first, N = 2):

| store | day | sales |
|-------|-----|-------|
| A | 1 | 5 |
| B | 2 | 4 |
| A | 3 | 8 |
| B | 4 | *null* |
| A | 5 | 5 |
| B | 6 | 9 |
| A | 7 | 2 |

**After**, with **Exactly N rows**:

| store | day | sales |
|-------|-----|-------|
| A | 3 | 8 |
| A | 1 | 5 |
| B | 6 | 9 |
| B | 2 | 4 |

Days 1 and 5 of store A tie on 5. Day 1 came first, so it is kept.

**After**, with **Keep every row tied with the last one**:

| store | day | sales |
|-------|-----|-------|
| A | 3 | 8 |
| A | 1 | 5 |
| A | 5 | 5 |
| B | 6 | 9 |
| B | 2 | 4 |

Store B's empty sales value on day 4 is never top, so it is not kept.

## Configuration

| Option | Config key | Default | Description |
|--------|-----------|---------|-------------|
| Rows to keep (N) | `n` | `5` | Rows to keep per group, a whole number of 1 or more |
| Top by | `order_by` | (at least one) | List of `{"column": ..., "descending": true}`. `descending: true` is highest first; it defaults to `false`, lowest first |
| Group by | `group_by` | none | List of columns that form the groups |
| Ties at the last place | `ties` | `exact` | `exact` or `include` |

```json
{
  "n": 3,
  "order_by": [{ "column": "sales", "descending": true }],
  "group_by": ["store"],
  "ties": "exact"
}
```

## Errors

- **No Top by column.** Add at least one.
- **N is not a whole number of 1 or more.**
- **A column is not in the input.**
- **A column is both a group column and a Top by column.** Each group has only one value of it, so it cannot pick the top rows. Remove it from one of the lists.
- **Top by a list or struct column.** Choose another column, or change its type with [Schema](./select.md).

## Examples

### Three best-selling products per store

1. Under **Top by**, add `units_sold` (**Highest first**)
2. Under **Group by**, add `store`
3. Set **Rows to keep** to `3`

### Ten most recent orders

1. Under **Top by**, add `order_date` (**Highest first**)
2. Set **Rows to keep** to `10`

### Cheapest offer per supplier, keeping every offer at the lowest price

1. Under **Top by**, add `price` and choose **Lowest first**
2. Under **Group by**, add `supplier`
3. Set **Rows to keep** to `1` and choose **Keep every row tied with the last one**

## Notes

- Top N is a blocking tool: it reads every row before giving results, and its result is cached
- Not a number (NaN) values count as larger than every number, so they come first with **Highest first** and last (but before empty values) with **Lowest first**. If they should never be top, turn them into empty values first with [Calculate](./formula.md), for example the expression `pl.col("sales").fill_nan(None)`.
- Use [Sort](./sort.md) followed by [Sample](./sample.md) with **First N Rows** for the top rows of the whole table in another sort order, and [Window](./window.md) to number or rank the rows of each group without dropping any
