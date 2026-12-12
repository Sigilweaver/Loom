# Handoff: duet/studio-canvas-and-themes

Branch cut from `main` at 43b3d6d. Not merged. Changes stay in `studio/` and outside `studio/src/ai/`.

## Commits

1. `feat(studio): theme picker and custom theme editor`
2. `feat(studio): tool containers, alignment and distribution`
3. `feat(studio): command palette for jumping to and inserting tools`
4. `fix(studio): keyboard-resizable panels and a header that fits narrow windows`

## What changed

### Theme Studio and custom colors
- Settings now shows a Theme Picker: swatch grid grouped Dark / Light / High Contrast, plus a "Custom" group.
- Custom Theme Editor (`components/shell/theme/CustomThemeEditor.tsx`): start from any theme, set accent, surface, canvas background and the four node-category colors (connect, compute, reshape, combine). Live WCAG AA checks list each pair with its ratio (4.5:1 for text, 3:1 for accent, focus and category colors against the canvas).
- Save, duplicate, delete, import and export custom themes as JSON (`{"format":"loom-custom-themes","version":1,"themes":[...]}`). Import sanitizes input and skips malformed entries with a message.
- Logic in `themes/customTheme.ts`; `createTheme.ts` gained an optional `canvasBackground`. Stored as `customThemes` in `settingsStore` (additive).

### Canvas organization
- Tool Containers: titled, color-coded, resizable frames stored in `workflowMeta.containers`. Drag the title bar to move the container and its tools; drop tools in or out to change membership; collapse hides member tools and their wires; mute dims members and leaves them out of Run and Preview All in Studio. Right-click or the options button: rename, collapse/expand, mute/unmute, select tools, recolor, ungroup (keeps tools). Ctrl/Cmd+G groups the selection, Ctrl/Cmd+Shift+G removes it from its container. Every change is one undo step in `historyStore`.
- Alignment and distribution: "Arrange tools" button in the canvas controls and "Align and distribute…" in the selection menu. Align left/center/right/top/middle/bottom (2+ tools), distribute horizontally/vertically (3+ tools), next to the existing Auto layout. Pure functions in `domain/workflow/services/alignment.ts`.
- Command palette: Ctrl/Cmd+K finds tools, containers and comments on the canvas and jumps to them (expanding a collapsed container if needed), or inserts any tool at the center of the view.
- Workflow files: containers serialize only when present; malformed container data is dropped on load and never blocks opening a workflow. The server's pydantic `WorkflowMeta` ignores the extra field.

### UI polish
- Side panel and results panel resize handles are focusable separators: arrow keys (Shift for bigger steps), Home/End, double-click to reset. Both shrink to fit a smaller window.
- The side panel keeps its width when it switches between the tool list and tool settings (it used to snap back to 450px).
- Header truncates long workflow names instead of crowding the buttons.
- Empty canvas mentions Ctrl/Cmd+K. Shortcut list includes the palette and container shortcuts. Canvas control buttons got labels and pressed states. Context menu width capped so long labels don't stretch it.

## Commands run and results

Studio (`cd studio`, bun 1.4.4, `bun install --frozen-lockfile`):
- `bun run type-check`: pass
- `bun run lint`: pass, 0 warnings
- `bun run test`: 164 files, 6318 tests pass (baseline before this branch: 153 files, 6226). Includes `toolContract.test.ts` and `toolParity.test.ts` (17 tests, pass).
- `bun run build:web`: pass (the INEFFECTIVE_DYNAMIC_IMPORT warnings are not new)

Hub frontend (`cd hub/frontend`): `bun run type-check`, `bun run lint`, `bun run test` (25 files, 195 tests), `bun run build`: all pass. No Hub code changed on this branch.

Server (`cd server`, `uv sync --frozen --all-extras`): `uv run pytest -q`: 2686 passed, 14 skipped, 5 xfailed.

Hub backend (`cd hub/backend`, `uv sync --frozen --all-extras`): `uv run pytest -q`: 794 passed. Needs Postgres on port 25801 (as in `hub/docker-compose.yml`); I ran a local Postgres 16 with the compose credentials for the run.

## Skipped or environment-dependent checks
- `bun run build` in Studio is `tauri build` (Rust toolchain and system webview libraries); not run. `build:web` was run instead.
- No manual check in a real browser or the desktop app; behavior is covered by unit and component tests in jsdom only.
- Server skips are the suite's own (aggregations that don't apply to a type). One server test tried to reach api.openai.com, which this machine can't reach; the suite still passed.
- Container features weren't tested on Mac (Cmd shortcuts are covered by the platform-switching tests only).

## Assumptions and notes for review
- Mute is Studio-only: Studio's Run and Preview All skip muted tools and log how many. Hub runs and scheduled runs execute the saved workflow and ignore mute.
- Collapsing a container hides wires that touch its members.
- Several built-in light and high-contrast palettes have node-category colors under 3:1 against their canvas (for example light connect 2.06, gruvbox-light compute 2.14, rose-pine-dawn connect 2.05). The contrast checker reports this for custom themes; built-in palettes were left unchanged. The built-in theme test asserts only the text/accent/focus checks.
- New lucide icons used in components were added to the mock list in `test-setup.ts`.

## Overlap with the other branches
Files shared Studio code that L2 or L3 may also touch (all changes are small and additive):
`state/settingsStore.ts`, `types/settings.ts`, `contexts/ThemeContext.tsx`, `state/workflowStore.ts` (new `setContainers`, `removeTool` prunes containers), `domain/workflow/services/WorkflowSerializer.ts`, `domain/workflow/entities/workflow.ts` (`WorkflowMeta.containers`), `hooks/useWorkflowRunner.ts`, `test-setup.ts` (icon list), `utils/shortcuts.ts`, `components/shell/Header.tsx`. Nothing under `studio/src/ai/`, `studio/src/components/ai/`, `hub/` or `server/` changed.

## Provenance
No outside sources were read for this work: no web pages, specs or other projects. I worked only from files in this repository and the packages already installed by its lockfiles (for example the React Flow stylesheet under `node_modules` to confirm layer order). No code was copied from anywhere.
