---
sidebar_position: 4
title: Generate Rows
---

# Generate Rows

Make one column of evenly spaced values, from a start to an end: the numbers 1 to 100, every day of a year, every 15 minutes of a working day. It needs no input and no file. Use it for a calendar to join other data onto, a list of IDs or test rows.

| | |
|---|---|
| **Palette name** | Generate Rows (category Connect) |
| **Type name** | `GenerateRows` |

## Sockets

| Socket | Direction | Description |
|--------|-----------|-------------|
| `output` | Output | One column of generated values |

Generate Rows has no input socket.

## How it works

1. Under **Values**, choose **Numbers**, **Dates** or **Dates and times**.
2. Set **Start** and **End**.
3. Set the step: a number for numbers, or **Every** an amount and a unit for dates and times.
4. Name the column under **Column name** (`Value` by default).

The panel shows how many rows the settings make.

The first value is the start. Each next value is one more step from the start, up to the end. The end is included when the steps land on it, and left out otherwise: 1 to 10 by 4 gives 1, 5 and 9. When the start and the end are the same, there is one row.

### Numbers

- The step can be any number but 0. To count down, give an end below the start and a negative step: 10 to 1 by -3 gives 10, 7, 4 and 1. A step whose sign cannot reach the end, such as 1 to 10 by -1, is an error.
- When the start, the end and the step are all whole numbers, the column holds whole numbers (`Int64`). Otherwise it holds decimal numbers (`Float64`).
- Each value is worked out as start + row number × step, not by adding the step again and again, so small rounding errors do not build up over many rows. A single value can still show the usual decimal rounding, such as `0.30000000000000004` for 3 × 0.1.
- A decimal sequence counts as landing on the end when the number of steps from the start to the end is a whole number to within one part in a billion. The last row is then exactly the end: 0 to 0.3 by 0.1 gives 0, 0.1, 0.2 and 0.3.
- Whole numbers must be between -9,007,199,254,740,991 and 9,007,199,254,740,991.

### Dates and dates and times

- **Dates** are written `YYYY-MM-DD`, such as `2026-01-31`, and make a `Date` column.
- **Dates and times** are written `YYYY-MM-DDTHH:MM` or `YYYY-MM-DDTHH:MM:SS`, such as `2026-01-31T09:30`, and make a `Datetime` column (microseconds). They have no time zone: a day is always 24 hours, and there is no daylight saving change.
- The end must be on or after the start; dates and times count up only.
- The step is one whole number from 1 to 99999 and one unit:

| Unit | Config text | Dates | Dates and times |
|------|-------------|-------|-----------------|
| Days | `d` | Yes | Yes |
| Weeks | `w` | Yes | Yes |
| Months | `mo` | Yes | Yes |
| Quarters (3 months) | `q` | Yes | Yes |
| Years | `y` | Yes | Yes |
| Hours | `h` | | Yes |
| Minutes | `m` | | Yes |
| Seconds | `s` | | Yes |

For example `1d` is every day, `2w` every other week, `1mo` every month and `15m` every 15 minutes. Combined steps such as `1w2d` are not accepted.

**Months, quarters and years from the end of a month.** Each value is the start plus a whole number of months. When the month does not have the start's day, the value is that month's last day, and the next month that has the day gets it again. Starting on January 31 with a step of 1 month:

| Value |
|-------|
| 2024-01-31 |
| 2024-02-29 |
| 2024-03-31 |
| 2024-04-30 |
| 2024-05-31 |

A yearly step from February 29 gives February 28 in the years between leap years. With dates and times, the time of day is kept, and the last value is left out when its time is after the end's.

## Row limit

Generate Rows makes at most 10,000,000 rows. The count is worked out from the settings before anything is made, so a mistyped step, such as 0.0000001 for 0 to 1, is an error naming the count ("This would make 10,000,001 rows, more than the limit of 10,000,000") instead of filling the Server's memory.

## Configuration

| Option | Config key | Default | Description |
|--------|-----------|---------|-------------|
| Values | `kind` | `number` | `number`, `date` or `datetime` |
| Start | `start` | `1` | A number, or the date or date and time as text |
| End | `end` | `10` | Written like the start |
| Step | `step` | `1` | A number other than 0 for numbers; for dates and times the interval text, default `1d` |
| Column name | `columnName` | `Value` | The column's name; cannot be blank |

```json
{
  "kind": "date",
  "start": "2026-01-01",
  "end": "2026-12-31",
  "step": "1mo",
  "columnName": "month"
}
```

## Errors

- **The step is 0**, or its sign cannot reach the end. Change the step, or swap the start and the end.
- **The start, end or step has the wrong type**, such as a number typed as text, or a date not written as `YYYY-MM-DD`.
- **The date is not real**, such as `2023-02-29`.
- **The end is before the start** for dates and times.
- **The step is not one amount and one unit** from the table above, or uses hours, minutes or seconds for dates.
- **Too many rows.** Use a larger step or a shorter range.
- **The column name is blank.**

## Examples

### A calendar of every day in 2026

1. Choose **Dates**
2. Set **Start** to `2026-01-01` and **End** to `2026-12-31`
3. Set **Every** to `1` **days**

Join it onto daily sales to see the days with no sales.

### Numbers 100 down to 0 in tens

1. Set **Start** to `100`, **End** to `0` and **Step** to `-10`

### Quarter-hour slots of a working day

1. Choose **Dates and times**
2. Set **Start** to `2026-03-02T09:00` and **End** to `2026-03-02T17:00`
3. Set **Every** to `15` **minutes**

## Notes

- The output schema and row count come from the settings, so the column is known before anything runs
- The values are made only when the workflow runs or a preview is shown, and are not cached
- Exported Python builds the same column with `pl.int_range`, `pl.date_range` or `pl.datetime_range`
- Use [Text Input](./text-input.md) for a few values typed by hand
