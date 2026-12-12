# Handoff: `duet/ai-modes-and-mcp` (track L3)

Branch off `main` at `43b3d6d` (still current when pushed). Not merged, no PR.

## What is on the branch

| Commit | Contents |
| --- | --- |
| `45d7ed9` feat(server) | stdio MCP server (`python -m app.mcp`, script `loom-mcp`), live bridge routes under `/agent-bridge`, file mode, 16 MCP tools, tests |
| `429f077` feat(studio) | Separate **Built-in Studio AI** and **External agent access** switches, the four modes explained in `AISettingsPanel`, Studio side of the live bridge |
| `a7f8c90` docs | New `docs/user/interface/external-agents.md`, settings and AI assistant pages updated |
| `dec1756` feat(studio) | Diagnose with AI, Explain menu, before/after turn card with **Revert this turn**, named conversations per workflow, adaptive suggested prompts |

### The two switches

- **Built-in Studio AI** off: AI tab, chat, assist buttons, Diagnose and Explain are hidden. `providers.ts` throws `BuiltInAIDisabledError` before any model call, so no LLM request can be made.
- **External agent access** on: Studio enables the server's live bridge for the active tab. `loom-mcp` reads the connection file the server writes and needs no API key. **Allow runs** is a separate switch.
- All four combinations are covered by tests in `studio/src/ai/__tests__` and `server/tests/test_agent_bridge.py`.

### MCP server

- Built on the published Python MCP SDK, **`mcp` 2.3.0** (with `mcp-types` 2.3.0), installed as the optional extra `server[mcp]`.
- Live mode drives the open Studio tab through the bridge. File mode (`--workflow-root`) edits `.swwf` files on disk.
- Opt-in gating:
  - The bridge is off until the Studio switch is on. A new token is made each time it is turned on, and the bridge is disabled on server shutdown.
  - Runs need `--allow-run` in file mode, or **Allow runs** in Studio.
  - `--read-only` removes every editing tool.
- Tools: `loom_status`, `list_workflows`, `get_workflow`, `list_tool_types`, `get_tool_type`, `validate_workflow`, `preview_tool_output`, `add_tool`, `update_tool_config`, `set_tool_comment`, `remove_tool`, `connect_tools`, `disconnect_tools`, `apply_edits`, `run_workflow`, and `create_workflow` (file mode only).

## Shared files touched (small, additive)

- Server:
  - `server/app/middleware/auth.py`: bridge agent routes skip session auth and use their own token.
  - `server/app/api/router.py`: adds the bridge routes.
  - `server/app/config.py`: adds `agent_bridge_file`.
  - `server/app/main.py`: shutdown disables the bridge.
  - `server/pyproject.toml` and `server/uv.lock`: `mcp` extra and the `loom-mcp` script.
- Studio:
  - `studio/src/App.tsx`: one `useEffect` starts the bridge listener.
  - `studio/src/components/viewer/ProblemsViewer.tsx` and `studio/src/components/viewer/LogViewer.tsx`: a **Diagnose with AI** button on error rows, rendered only when Built-in Studio AI is on.
- Docs:
  - `docs/sidebars.ts`
  - `docs/docs/user/interface/settings.md`
  - `docs/docs/user/interface/ai-assistant.md`

At push time none of these files are changed on `duet/studio-canvas-and-themes` or `duet/hub-ui-polish`.

## Commands run and results (final state of the branch)

| Area | Command | Result |
| --- | --- | --- |
| Studio | `bun run type-check` | clean |
| Studio | `bun run lint` | clean (0 warnings) |
| Studio | `npx vitest run` (includes `toolContract.test.ts`, `toolParity.test.ts`) | 160 files, 6285 passed |
| Studio | `bun run build:web` | built |
| Server | `uv run ruff check .` | passed |
| Server | `uv run mypy app/` | no issues, 122 files |
| Server | `uv run pytest -q` | 2740 passed, 14 skipped, 5 xfailed |
| Hub frontend | `bun run type-check`, `bun run lint` | clean |
| Hub frontend | `bun run test` | 25 files, 195 passed |
| Hub frontend | `bun run build` | built |
| Hub backend | `uv sync --all-extras`, `uv run pytest -q` | 794 passed (against a throwaway local Postgres 16 on port 25801) |
| Docs | `bun run build` in `docs/` | built |
| Repo | `python scripts/test.py --repo -p` | passed |

## Skipped or environment-dependent

- `bun run build` in `studio/` (`tauri build`) fails in the cloud sandbox because the GTK and WebKit system libraries are missing (`gdk-3.0.pc`). `build:web`, which Tauri runs first, passed.
- Hub backend tests need Postgres on port 25801. I ran them against a temporary local instance rather than the docker-compose one.
- One existing server test (in `test_ai_proxy.py`) tries to reach `api.openai.com`. The sandbox network refused it, and the suite still passed. No new test calls a real LLM: all built-in AI tests use the `ai/test` mock model.
- `ruff format --check` is not run in CI, and 42 files on `main` already fail it. New server files are formatted.
- Not tried on macOS or Windows, and not tried against a real Claude Code or Codex client. The server was exercised in-process and over stdio through the SDK's own client in `server/tests/test_mcp_server.py`.

## Limits and assumptions

- Live mode acts on the active Studio tab only. Agents can't preview tools that read through Studio client-side connections.
- There is no Hub mode for the MCP server yet. `loom-mcp` runs from a source checkout (`uv run --directory <loom>/server --extra mcp loom-mcp`); the setup docs say so.
- Errors shown in the preview panel have no Diagnose button. Only the Problems tab and the run log have one.
- **Continue** after a diagnose or explain turn keeps edit approval on.
- Conversations are saved per workflow id in local storage: 10 conversations of 50 messages each for 20 workflows, oldest dropped first.
- `server/app/domain/agent_bridge/enrich.py` is a Python port of Studio's `enrichToolConfig`. A Studio-generated fixture (`server/tests/fixtures/agent_enrich_cases.json`) keeps the two in step.

## Provenance

- No web pages, outside specs or other repositories were read.
- Outside material read:
  - The installed `mcp` 2.3.0 package source and docstrings: `mcp/server/mcpserver/server.py`, the `fastmcp` stub, `mcp/client/client.py`, `_memory.py`, `exceptions.py`, `stdio.py`.
  - `ToolAnnotations` in `mcp_types`.
  - The output of `uv pip install --dry-run mcp`.
- The Claude Code and Codex setup snippets in the docs and in `ExternalAgentPanel.tsx` were written from general knowledge of those tools' MCP config formats.
- Everything else builds on this repository's own code (`canvas.ts`, the tool registry, the existing AI loop and approval flow).
- No code was copied from any outside source.
- Packages installed in the cloud sandbox:
  - `mcp` 2.3.0, as the new extra.
  - Dependencies from the existing lock files: `uv sync` for server and hub backend, `bun install --frozen-lockfile` for studio, hub frontend and docs.
  - The system's own Postgres 16 binaries were used for the Hub tests.
