---
sidebar_position: 12
title: External Agents (MCP)
---

# External Agents (MCP)

An agent you already run, such as Claude Code or Codex, can inspect, edit, validate and run Loom workflows through the Loom MCP server. Studio needs no API key for this, and it makes no model requests of its own.

## The two AI switches

Open **Settings**, then **AI**. Two switches work independently:

| Switch | When on | When off |
| --- | --- | --- |
| **Built-in Studio AI** | The **AI** tab, the **AI Assist** buttons and the error and workflow helpers appear, and use the provider and API key you set. See [AI Assistant](./ai-assistant.md). | No AI chat or assist controls are shown, and Studio sends no request to any model provider. |
| **External agent access (MCP)** | The local Server shares the workflow in the active tab with agents that hold its access token. | No agent can reach your workflows, and the token file is removed. |

That gives four modes, shown under the switches as **Current mode**:

- **Manual**: both off. Loom is a plain ETL tool.
- **External agent only**: your own agent works on the canvas, and Studio needs no API key.
- **Built-in AI only**: the in-app assistant, with no outside access.
- **Built-in AI and external agent**: both work on the same canvas, and every change from either lands in Undo history.

## Connecting an agent

The MCP server ships with the Server's source and runs over stdio. You need a checkout of Loom and [uv](https://docs.astral.sh/uv/). The `mcp` extra installs the Python MCP SDK the first time it runs.

Claude Code:

```bash
claude mcp add loom -- uv run --directory /path/to/loom/server --extra mcp loom-mcp
```

Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.loom]
command = "uv"
args = ["run", "--directory", "/path/to/loom/server", "--extra", "mcp", "loom-mcp"]
```

Other agents take the same command: `uv` with those arguments. The settings panel shows both snippets with a copy button. Check your agent's own documentation if its config format has changed.

### Live mode (the default)

With no options, `loom-mcp` works on the workflow open in Studio.

1. Turn on **External agent access (MCP)**.
2. Start your agent. It reads the connection file the Server wrote (shown in the settings panel) to find the Server and its token.
3. Ask the agent to look at or change the workflow. Its edits appear on the canvas within a second or so, and the panel shows the last agent contact and edit.

Only the active tab is shared. Switching tabs shares the new tab instead, and the agent sees the change.

If you edit a tool while the agent is editing, your edit wins: the agent's write is refused as out of date, and the MCP server reads the workflow again and reapplies the agent's change on top once. Use Undo (`Ctrl+Z`) to reverse any agent edit.

**Let agents run workflows** is a separate checkbox under the switch, off by default. Without it, agents can still validate and preview tools that do not write files, but `run_workflow` is refused.

### File mode

To let an agent work on saved `.swwf` files without Studio open, give it one or more folders:

```bash
uv run --directory /path/to/loom/server --extra mcp loom-mcp --workflow-root ~/workflows
```

| Option | Meaning |
| --- | --- |
| `--workflow-root DIR` | A folder the agent may read and write workflows in. Repeat it for more folders. Paths outside these folders are refused. |
| `--allow-run` | Lets the agent run whole workflows, including tools that write files. Needs `--workflow-root`. |
| `--read-only` | Registers only the inspection, validation and preview tools, in either mode. |
| `--connection-file FILE` | Use a connection file other than the default, in live mode. |

File mode also offers `create_workflow`. A file that changed on disk since the agent read it is not overwritten.

## What the agent can do

| Tool | Does |
| --- | --- |
| `loom_status` | Says which mode is active and whether running is allowed. |
| `list_workflows`, `get_workflow` | Lists workflows and returns one, with its tools, configs, wires and comments. |
| `list_tool_types`, `get_tool_type` | The tool catalog, with each tool's sockets, settings and defaults. |
| `validate_workflow` | The same checks as the **Validate** button. |
| `preview_tool_output` | Runs the workflow up to one tool and returns its columns and a few rows. Tools that write files are skipped. |
| `add_tool`, `update_tool_config`, `set_tool_comment`, `remove_tool` | Edit one tool. |
| `connect_tools`, `disconnect_tools` | Add or remove a wire. |
| `apply_edits` | Several edits at once. They all apply or none do. |
| `run_workflow` | Runs the whole workflow, when running is allowed. |

Every edit returns the result of validation, so the agent sees problems straight away. Filter conditions, Summarize aggregations, Formula columns and Join keys are normalized the same way the built-in assistant's edits are.

## Safety and limits

- The token is stored in a file only your user account can read, and it changes each time you turn the switch on. Turning the switch off ends access at once.
- Saved connection credentials never leave Studio. An agent sees `loom-connection://` references, not passwords, so it cannot preview tools that read from a connection stored in Studio. Running them from Studio works as usual.
- External agent access is not available when Studio is connected to a Hub. It works with the desktop app's bundled Server and with a local Server.
- If the Server runs with authentication turned off for development, anything on your machine that can reach it can also reach its other routes. The agent routes still need the token.
- The agent's model provider sees what the agent reads: tools, settings, column names and any rows it previews. Choose an agent you are allowed to share that data with.
