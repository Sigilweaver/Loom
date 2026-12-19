---
sidebar_position: 2
title: Tool Palette
---

# Tool Palette

The tool palette lists every tool you can add to a workflow. It lives in the **Tools** tab of the left pane.

## Finding a tool

Type in the search box at the top of the palette to find a tool by what it does, not only by its name. The search matches each tool's name, its type name, a short description and common words for the same job from spreadsheets, SQL and other data tools. For example:

| You type                     | You get                 |
| ---------------------------- | ----------------------- |
| `group by`, `totals`, `sum`  | Aggregate               |
| `dedupe`, `distinct`         | Unique                  |
| `vlookup`, `lookup`          | Join and Find Replace   |
| `merge`                      | Join (and Concatenate)  |
| `append`, `stack`            | Concatenate             |
| `rename`, `cast`             | Schema                  |
| `running total`, `lag`       | Window                  |

While you search, the categories give way to one list of matching tools from every category, best match first, each with its description. Every word you type must match. If nothing matches, the palette says so.

From the keyboard:

| Key                  | In the search box                     | On a result               |
| -------------------- | ------------------------------------- | ------------------------- |
| `Enter`              | Add the first result to the canvas    | Add that tool             |
| Down arrow           | Move to the first result              | Move to the next result   |
| Up arrow             |                                       | Move to the previous result, or from the first back to the search box |
| `Escape`             | Clear the search (again to leave the box for the palette) | Go back to the search box |

You can drag, double-click and star a result just like a tool in its category.

Hover over any tool, in a category or in the results, to see what it does.

## Categories

Tools are grouped into collapsible categories. Click a category header to collapse or expand it. The number in parentheses is how many tools it holds.

| Category      | Tools                                          | Purpose                              |
| ------------- | ---------------------------------------------- | ------------------------------------ |
| **Favorites** | Your starred tools                             | Quick access                         |
| **Connect**   | Read, Write, Text Input, Generate Rows         | Load and save data                   |
| **Compute**   | Filter, Schema, Sort, Calculate, Sample, Top N, Bin, Unique, Split Text, JSON Parse, Window, Cleanse | Clean and transform rows and columns |
| **Reshape**   | Aggregate, Pivot, Unpivot                      | Summarize and change table shape     |
| **Combine**   | Concatenate, Join, Nearest Join, Find Replace  | Merge datasets                       |

The palette uses the tool's short name. Each tool's type name (for example `Input` for Read) is on its [reference page](../tools/index.md).

## Favorites

Hover over a tool and click the star to add or remove it from **Favorites**. From the keyboard, press `Tab` to reach the star and `Enter` to toggle it. On touch screens the star is always shown. New installs start with Read, Write, Filter, Schema, Sort, Calculate, Concatenate, Join and Aggregate starred.

## Adding a tool

Drag a tool from the palette and drop it on the canvas. On a touch screen, press, drag past a few pixels and release over the canvas.

To add a tool without dragging, double-click it, or move focus to it with `Tab` and press `Enter`. The tool is placed in the middle of the visible canvas.

You can also add a tool without the palette: press `Ctrl+K` (`Cmd+K` on macOS) on the canvas and type, as in the palette search. If exactly one tool is selected, the new tool is placed to its right and wired from its main output (`T` for Filter, `J` for Join, `U` for Unique). See [Keyboard Shortcuts](./keyboard-shortcuts.md#command-palette).

The tool arrives with default settings. Select it to configure it. See [Configuration Panel](./configuration-panel.md).

## Blocking indicators

A small warning triangle on a tool means it is a **blocking** operation: it has to read all of its input before it can produce output. The Server caches these results. See [Performance and Caching](./caching.md). You can hide the triangles in **Settings > Appearance**.

## Tool colors

Each category has its own border color. The exact colors depend on your theme.
