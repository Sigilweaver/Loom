---
sidebar_position: 3
title: Text Input
---

# Text Input

Type a small table straight into the workflow: a lookup list, a few test rows or a handful of parameters. It needs no file, so a workflow that starts with Text Input runs the same on any Server.

| | |
|---|---|
| **Palette name** | Text Input (category Connect) |
| **Type name** | `TextInput` |

## Sockets

| Socket | Direction | Description |
|--------|-----------|-------------|
| `output` | Output | The typed table |

Text Input has no input socket.

## How it works

1. Name each column and choose its type.
2. Type the cells. An empty cell is null.
3. Use **Add row** and **Add column** to grow the table, and the bin buttons to remove a row or column.

You can also paste cells copied from a spreadsheet. Paste a block of cells into any cell and the table fills from there, adding rows and columns as needed. Paste a row of names into a column name to name several columns at once.

The table is saved inside the workflow file, so it is meant to stay small: at most 100 columns, 1000 rows and 20,000 cells, and at most 1000 characters in a cell.

## Column types

| Type in Studio | Type name | What a cell can hold |
|---|---|---|
| Text | `String` | Any text, kept exactly as typed, spaces included |
| Whole number | `Int64` | A whole number such as `42` or `-7` |
| Decimal number | `Float64` | A number such as `1.5`, `.5` or `1e3` |
| True or false | `Boolean` | `true` or `false`, `yes` or `no`, `1` or `0`, in any case |
| Date (YYYY-MM-DD) | `Date` | A real date written as `2024-02-29` |

Spaces around a number, a true or false value or a date are ignored. A cell that does not fit its column's type is marked in red, and the problem is listed under the table, naming its row and column. The workflow does not run until it is fixed.

## Example

A lookup of sales targets by region:

| region (Text) | target (Decimal number) | start (Date) |
|---|---|---|
| North | 1200.5 | 2026-01-01 |
| South | 980 | |

The output has three columns typed `String`, `Float64` and `Date`. The empty `start` cell is null.

## Notes

- The output schema comes from the table itself, so the columns are known before anything runs
- Exported Python builds the same table with `pl.LazyFrame`, and parses date columns with `str.to_date`
- Use [Read](./input.md) for data that lives in a file or a database
