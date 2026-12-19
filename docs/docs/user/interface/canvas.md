---
sidebar_position: 1
title: Canvas
---

# Canvas

The canvas is the workspace where you place tools and wire them together.

## Workflow tabs

Each workflow opens in its own tab above the canvas. Tabs keep separate undo history, selection and viewport.

| Action      | How                                  |
| ----------- | ------------------------------------ |
| New tab     | `+` button or `Ctrl+T`               |
| Close tab   | `x` on the tab or `Ctrl+W`           |
| Next tab    | `Ctrl+Tab`                           |
| Previous tab | `Ctrl+Shift+Tab`                    |

A dot on a tab means the workflow has unsaved changes. Closing a tab, or the Studio window, with unsaved changes asks first; in a browser you get the browser's own "leave this page?" prompt. On macOS, **Quit** in the app menu (`Cmd+Q`) does not ask yet. See [Keyboard Shortcuts](./keyboard-shortcuts.md).

### Unsaved work after a crash

While Studio is open it keeps a copy of every workflow with unsaved changes, updated about a second after you stop editing. If Studio closes before you save (a crash, a power cut, or closing without saving), the next start asks **Restore unsaved work?** and lists those workflows:

- **Restore** reopens each one in its own tab, still marked unsaved, with its file path if it had one. Save it to keep it.
- **Discard** deletes the copy.

The copy holds what **Save** would write: tools, wires, settings and the workflow details, but not undo history, the canvas position or AI chats. It is kept in the browser's local storage for the page (in the desktop app, the app's own web storage), next to Studio's other preferences, and it is removed once every tab is saved or closed. On a shared computer, save or discard before you leave. If two Studio windows are open in the same browser, the copy reflects whichever changed last.

## Navigating

- **Pan**: scroll with the mouse wheel or drag two fingers on a trackpad.
- **Zoom**: hold `Ctrl` while scrolling, or pinch on a trackpad.
- **Controls**: the buttons in a corner of the canvas (bottom-right by default) hold zoom in, zoom out and fit view, plus toggles for the minimap, snap-to-grid and [settings summaries](#settings-summaries) and an Actions menu.
- **Minimap**: shows the whole workflow. Toggle it from the controls. Right-click the minimap button to move it to another corner.

## Adding tools

An empty canvas offers sample workflows to start from. See [Getting Started](../getting-started.md#start-from-a-sample).

You can add a tool in four ways.

1. Drag it from the **Tools** tab in the left pane onto the canvas. Search the palette to find a tool by what it does. See [Tool Palette](./tool-palette.md).
2. Right-click empty canvas and choose a tool from the menu. The tool appears where you clicked.
3. Drag a wire from a socket and release it on empty canvas. The menu lists tools that can accept that wire.
4. Press `Ctrl+K` and type the tool's name or what it does. With one tool selected, the new tool is placed after it and wired to it. See [Command palette](./keyboard-shortcuts.md#command-palette).

With **auto-connect** on (the default), a tool you drop is wired to the nearest compatible tool. A preview line shows the connection before you release. Turn it off in **Settings > Behavior**.

## Selecting

- Click a tool to select it. Its configuration opens in the left pane.
- Drag on empty canvas to draw a selection box.
- `Ctrl` or `Cmd` plus click adds or removes a tool from the selection.
- `Ctrl+A` selects all tools.
- `Escape` or a click on empty canvas clears the selection.

## Moving tools

Drag a tool to move it. Selected tools move together.

Arrow keys move the selection by one grid step (20 px). `Shift` plus an arrow key moves five steps.

Tools snap to a 20 px grid while **snap to grid** is on. Toggle it from the canvas controls or in **Settings > Appearance**.

### Auto layout

Select a tool, open the Actions menu (right-click the tool, or use the Actions button in the controls) and choose **Auto Layout**. Loom rearranges the whole workflow in layers that follow the data flow. Alignment and spacing are set in **Settings > Auto Layout**. You can undo the result.

## Copy, cut and paste

`Ctrl+C`, `Ctrl+X` and `Ctrl+V` copy, cut and paste the selected tools with the wires between them. Paste places the copy at the mouse pointer. You can paste into another tab.

## Deleting

Press `Delete` or `Backspace` to remove the selected tools. Wires attached to a deleted tool are removed too. To remove a single wire, select it and press `Delete` or `Backspace`, or right-click it and choose **Delete**.

## Context menus

| Right-click on | Menu                                                                      |
| -------------- | ------------------------------------------------------------------------- |
| Empty canvas   | Add a tool at that point.                                                 |
| A tool         | Copy, Cut, Paste, Delete, Auto Layout.                                    |
| A wire         | Delete, and Change input or output to move the wire to another socket.    |
| A socket       | Preview Data or Profile Data. See [Data Preview](./data-preview.md).      |

## Settings summaries

Under each tool's name the canvas shows a one-line summary of what the tool is set to do, so you can read a workflow without opening every tool. For example:

| Tool      | Summary                          |
| --------- | -------------------------------- |
| Read      | `sales.csv`                      |
| Filter    | `[Amount] > 100`                 |
| Schema    | `6 of 12 columns, 2 renamed`     |
| Sort      | `Region ↑, Amount ↓`             |
| Join      | `Inner join on CustomerID`       |
| Aggregate | `Group by Region · Sum(Amount)`  |
| Calculate | `Total = [Qty] * [Price]`        |
| Write     | `out.parquet`                    |

A tool that is not set up yet shows **Not set up**. A long summary ends with an ellipsis; hover the tool to see it in full. Screen readers read the full text with the tool.

Turn summaries on or off with the summaries button in the canvas controls, or with **Show settings summaries** in **Settings > Appearance**. They are on by default. Summaries are drawn below the tool, so they never change a tool's size, its sockets or its wires.

## Comments

Every tool can carry a short comment of your own that appears under its name, above the settings summary. Edit the comment at the top of the configuration pane. Until you write one, the pane shows the generated summary; you can replace it, clear it or reset it to the generated text. Clearing it hides both the comment and the summary for that tool. Show, hide and size comments in **Settings > Comments**.

The AI assistant saves a comment only when it writes one; otherwise the tool shows its summary like any other. Workflows from earlier versions may hold generated text saved as a comment (such as `by Region ASC` or `First 100 rows`). Loom treats text that matches what it would have generated for the tool's settings as generated, so it is not shown twice; anything else is shown as your comment.

## Undo and redo

`Ctrl+Z` undoes and `Ctrl+Shift+Z` (or `Ctrl+Y`) redoes. History is kept per tab.
