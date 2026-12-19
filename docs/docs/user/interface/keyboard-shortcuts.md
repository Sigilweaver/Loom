---
sidebar_position: 6
title: Keyboard Shortcuts
---

# Keyboard Shortcuts

Use `Ctrl` on Windows and Linux and `Cmd` on macOS. Press `?` (or the keyboard button at the right of the header) to see this list in Studio.

The Files and Running shortcuts also work while you are typing in a field: Studio finishes the edit first, then saves, previews or runs. The other shortcuts do not fire while you are typing in a text field or an editor.

## Files

| Shortcut         | Action                       |
| ---------------- | ---------------------------- |
| `Ctrl+O`         | Open a workflow              |
| `Ctrl+S`         | Save (a tab opened from the Hub saves its next revision there) |
| `Ctrl+Shift+S`   | Save As                      |

## Running

| Shortcut         | Action                                      |
| ---------------- | ------------------------------------------- |
| `F5`             | Run the workflow                            |
| `Shift+F5`       | Stop the run                                |
| `Ctrl+P`         | Preview All                                 |
| `Ctrl+Alt+X`     | Open the Workflow tab (JSON and Python code) |

## Tabs

| Shortcut          | Action          |
| ----------------- | --------------- |
| `Ctrl+T`          | New tab         |
| `Ctrl+W`          | Close the tab   |
| `Ctrl+Tab`        | Next tab        |
| `Ctrl+Shift+Tab`  | Previous tab    |
| Left and right arrows | Move between tabs when the tab bar has focus |
| `Delete`          | Close the focused tab |

In the browser build, `Ctrl+T`, `Ctrl+W` and `Ctrl+Tab` are taken by the browser.

## Editing

| Shortcut                   | Action                        |
| -------------------------- | ----------------------------- |
| `Ctrl+Z`                   | Undo                          |
| `Ctrl+Shift+Z`, `Ctrl+Y`   | Redo                          |
| `Ctrl+C`                   | Copy selected tools           |
| `Ctrl+X`                   | Cut selected tools            |
| `Ctrl+V`                   | Paste                         |
| `Ctrl+A`                   | Select all tools              |
| `Delete`, `Backspace`      | Delete the selected tools or wire |
| `Escape`                   | Clear the selection           |
| `Enter` on a palette tool  | Add the tool to the canvas    |
| `Ctrl+K`                   | Open the command palette: go to or insert a tool |
| `Ctrl+G`                   | Group the selected tools into a container |
| `Ctrl+Shift+G`             | Remove the selected tools from their container |
| `?`                        | Show the shortcut list        |

## Moving tools

| Shortcut              | Action                           |
| --------------------- | -------------------------------- |
| Arrow keys            | Move the selection one grid step (20 px) |
| `Shift` + arrow keys  | Move five grid steps (100 px)    |

## Command palette

Press `Ctrl+K` on the canvas to open the command palette, and `Ctrl+K` or `Escape` to close it. Type to find a tool, container or comment already on the canvas and jump to it, or a tool to insert. Tools to insert match their names, descriptions and common words for the same job, such as `group by` for Aggregate or `dedupe` for Unique; each result shows the tool's category and what it does.

| Shortcut           | Action                         |
| ------------------ | ------------------------------ |
| Up and down arrows | Move through the results       |
| `Home`, `End`      | Go to the first or last result |
| `Enter`            | Go to or insert the result     |
| `Escape`           | Close the palette              |

Where an inserted tool goes:

- If exactly one tool is selected, it has an output and the new tool has an input, the new tool is placed to the right of the selected one and wired from its main output (`T` for Filter, `J` for Join, `U` for Unique) to the new tool's first input. If that spot is taken by a tool or another container, it moves down until there is room. If the selected tool is in a container, the new tool joins that container, which grows to fit it. The result reads **Insert after** and the selected tool's name. One `Ctrl+Z` removes both the tool and the wire.
- Otherwise the new tool is placed in the middle of the view, and auto-connect applies as for a dropped tool.

The new tool is then selected, so you can press `Ctrl+K` again to add the next step.

## Menus and panels

The add-tool menu (right-click empty canvas, or drop a wire on empty canvas) works from the keyboard:

| Shortcut                 | Action                                  |
| ------------------------ | --------------------------------------- |
| Up and down arrows       | Move between categories or tools        |
| Right arrow, `Enter`     | Open a category                         |
| Left arrow               | Go back to the categories               |
| `Enter`                  | Add the tool                            |
| A letter                 | Jump to the next item that starts with it |
| `Escape`                 | Close the menu                          |

While a menu is open, these keys act only on the menu, not on the tools on the canvas.

The Tools, Workflow, Settings and AI tabs at the top of the left pane are a tab list: when one has focus, the left and right arrows move between them, and `Home` and `End` go to the first and last.

## Canvas

| Gesture                      | Action                       |
| ---------------------------- | ---------------------------- |
| Scroll                       | Pan                          |
| `Ctrl` + scroll, or pinch    | Zoom                         |
| `Ctrl` or `Cmd` + click      | Add or remove from selection |
| Drag on empty canvas         | Select with a box            |

## Data table

These apply in the Data Preview tab.

| Shortcut                 | Action                        |
| ------------------------ | ----------------------------- |
| `Ctrl+C`                 | Copy the selection with headers |
| `Ctrl+Shift+C`           | Copy without headers          |
| `Ctrl+A`                 | Select all                    |
| Arrow keys               | Move the selection            |
| `Shift` + click or arrow | Extend the selection          |
| `Esc`                    | Clear the selection           |
