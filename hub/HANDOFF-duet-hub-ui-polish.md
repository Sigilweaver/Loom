# Handoff: `duet/hub-ui-polish` (Track L2)

Cut from `main` at the start of the work. All changes stay inside `hub/`. Not merged, no PR.

## What changed

### 1. Theme parity and custom accent
- Nine Hub themes matching Studio's palettes: Sigilweaver Signature, Dark, Light, Nord, Dracula,
  Catppuccin Mocha, Gruvbox Dark, Tokyo Night, GitHub Light. Colour values come from
  `studio/src/themes`, mapped onto the Hub's existing `--c-*` tokens in `hub/frontend/src/index.css`
  (one `.theme-<id>` block each).
- Theme registry and contrast helpers in `hub/frontend/src/themes/` (`registry.ts`, `contrast.ts`,
  `accent.ts`). Optional custom accent (presets or any hex) derives brand and accent tokens and is
  nudged until it meets WCAG AA against the active theme.
- Theme state in `state/themeStore.ts` (persisted as `sigilweaver-loom-hub-theme`; a stored value
  that is not a known theme falls back to the default).
- Swatch radio grid in `UserMenu`, plus an "Appearance and accent" dialog.
- `Button` primary text uses a new `on-brand` token so light accents stay readable.
- Tests assert AA (4.5:1 text, 3:1 focus/graphics) for every theme across page, raised, hover and
  field surfaces, tone badges, accent text and primary buttons, with and without a custom accent.

### 2. Executions, schedules, audit and navigation
- Backend `GET /executions`: `since`, `until`, `search` (workflow, server, triggered by; LIKE
  wildcards escaped), `sort` (`queued_at`, `started_at`, `workflow_name`, `status`, `duration`) and
  `order`. `GET /audit`: `search` (event type, actor, IP), `sort` (`timestamp`, `event_type`,
  `actor_identity`), `order`. Defaults keep the old ordering. OpenAPI and `schema.gen.ts`
  regenerated.
- `ExecutionsPage`: debounced search, workflow/server/status filters, From/To dates, clear
  filters, sortable Workflow/Status/Started/Duration columns, duration badges (fast/slow against
  that workflow's typical run time), CSV/JSON export of the filtered list, and "Run again" with a
  confirmation (only for the `user` role, which is the only role the backend lets trigger runs).
- Run details dialog: status, timings, error, searchable run log with highlighted matches, Copy
  log, Download log (`.log`), Run again.
- `HomePage` and admin `DashboardTab`: duration badges on recent runs and a 14-day run time trend
  card (daily median sparkline plus a text summary).
- `SchedulesPage` and `ScheduleBuilder`: plain-English cron descriptions (for example
  "At 9:00 AM on weekdays"), manual expression validation, and a preview of the next 5 runs in
  the viewer's local time zone (and the schedule's zone when it differs).
- `AuditTab`: search, sortable Time/Event/Actor columns, CSV/JSON export.
- `Ctrl/Cmd+K` command palette (also a "Go to..." button in the sidebar and mobile drawer):
  pages for the user's role, account dialogs, and switching theme.

## Commands run and results

Postgres 16 on a local socket for backend tests, as CI uses.

| Command (from `hub/frontend` unless noted) | Result |
| --- | --- |
| `bun run type-check` | pass |
| `bun run lint` | pass |
| `bun run test` | 35 files, 293 tests pass (195 on `main`) |
| `bun run build` | pass |
| `bun run check:api` | pass (generated files are committed and current) |
| `uv run pytest tests/ -q` (in `hub/backend`) | 804 passed (794 on `main`; 10 new) |
| `uv run ruff check app tests` (in `hub/backend`) | pass (`scripts/` has 27 pre-existing findings, untouched) |

## Skipped or not applicable
- Studio and Server suites: not run for this branch, since nothing outside `hub/` changed.
- `bun run format:check` and `ruff format --check`: both already fail on `main` (103 and 38
  pre-existing files); not a CI gate, so I left formatting of untouched files alone.
- No manual check in a browser; the UI is covered by component tests only.

## Assumptions and caveats
- The Server log endpoint (`/executions/{id}/logs`) reads `ExecutionRecord`, which nothing in the
  Hub writes today, so it usually returns 404. The run details dialog then shows a timeline built
  from the execution's own fields and says so.
- Schedule preview skips a local time that does not exist on a DST change and picks the earlier
  of an ambiguous one; APScheduler may differ inside that one hour.
- Exports page through the API and stop at 5,000 rows (the file says when it was cut short).
- Typical durations and trends use the latest 200 completed runs in the window.
- "Run again" starts the workflow's current saved version on the same server, not a frozen copy
  of the original run.

## Provenance
- Sources read: only this repository (Hub code, and `studio/src/themes` for palette colour
  values) and the TypeScript types of packages already in `hub/frontend/node_modules` and the
  backend virtualenv.
- No web pages, external documentation or other repositories were opened.
- No packages were added or upgraded; lockfiles are unchanged.
- No code was copied from outside the repository.
