# Changelog

All notable changes to Sigilweaver Loom are documented in this file.

This changelog was retroactively assembled from commit history. Starting with
v0.11.0, entries are maintained alongside each release.

## [v0.13.0] - Unreleased

A foundation release: security hardening across every component, a rebuilt
Hub frontend, real workflow validation in Studio, a safer release pipeline,
and documentation checked against the code.

### Added

- **Open and save Hub workflows from Studio** - In Hub mode a **Hub** menu has **Open from Hub…**, **Save to Hub** and **Save to Hub as…**. Open lists your workflows with owner, folder and last update and filters as you type; each tab remembers where it came from, shows a Hub badge with the revision, and `Ctrl+S` saves a new revision. If someone saved a newer revision since you opened it, Studio names it and asks before saving over it. Edits made while a save is in flight stay unsaved (#389)
- **Sign in to Hub from Studio with an API token** - The Hub login dialog has an API token mode, so accounts that sign in with single sign-on can use Hub mode (#389)
- **Local model servers in the desktop app** - Under an OpenAI-compatible Base URL that points at this computer or the local network, AI settings offer **Allow this local model server**. The desktop app then restarts its bundled Server with exactly the allowed origins in `AI_ALLOWED_PRIVATE_UPSTREAMS`. Only local addresses can be allowed (loopback, private ranges, `localhost`, single-label, `.local`, `.lan` and `.home.arpa` names), and the Server still refuses link-local, unspecified and multicast answers for allowed names. With another Server, Studio names the origin to ask its admin to allow (#391)
- **Settings summaries on the canvas** - Every tool shows a one-line summary of its settings under its name (the file, the filter, the join keys, the grouping), or a muted **Not set up**. Your own comment shows above it. **Show settings summaries** in Settings > Appearance and a toggle in the canvas controls turn them off; it starts off for anyone who had hidden comments. Database inputs never show their source (#387)
- **Tool search** - The tool palette has a search box that matches names, descriptions and common words for the same job ("group by" finds Aggregate, "dedupe" finds Unique, "vlookup" finds Join). Every tool has a description, shown in tooltips and the command palette. With one tool selected, `Ctrl+K` places the new tool after it, wires it and adds it to the same container, as one undo step (#385)
- **Connect to a Server on first run** - Builds without a bundled Server start in External mode and, if nothing answers, ask for the Server address with a **Test** button. Settings > Execution shows a real health check (Connected with the Server version, Can't reach, or Can't use) instead of a fixed "Connected" (#384)
- **Why a tool has no columns** - When an upstream tool is misconfigured or a file can't be read, configuration panels show the Server's message, name the tool at fault with a **Select** button that frames it on the canvas, and offer **Retry**; saved column choices stay listed until the input works again (#386)
- **Hub admin commands** - `docker compose run --rm hub <command>` runs `db-status`, `migrate`, `setup-token`, `create-owner`, `reset-password`, `unlock` and `help` with the container's own secrets (#390)
- **Hub first-run setup token** - Creating the first account needs a setup token (`SETUP_TOKEN`, `SETUP_TOKEN_FILE`, or one derived from `SESSION_SECRET` and logged while the Hub has no users), so the first visitor no longer becomes Owner (#390)
- **Docker first run** - `docker/init-secrets.sh` creates every missing secret file, including a new `server_token`, and never overwrites one; an older `HUB_SERVER_TOKEN` and other secrets set in `.env` are carried into the files. The bundled Server registers itself with the Hub. Optional `hub.env` and `server.env` files pass any setting to the services (#383)
- **Hub run logs, workflow diagram, structured diffs, run compare and failure webhooks** - Run Details shows each run's step log, the workflow view has a read-only diagram marking the failed tool, History compares versions tool by tool, two runs can be compared side by side, and a webhook can be sent when a run fails, per schedule or Hub-wide, signed with HMAC, with a test send and a delivery log (migrations 020 and 021) (#381)
- **Data Viewer profiler** - Each column header opens a profile (nulls, distinct values, top values, and min, max, mean and median for numbers), a search box filters rows, and the table can be copied as TSV, CSV, JSON or Markdown (#379)
- **MCP server for outside agents** - `loom-mcp` (`python -m app.mcp`, optional `server[mcp]` extra) lets coding agents build workflows live on the Studio canvas (opt-in **External agent access**) or in files, including containers, auto layout, schema and profile inspection, and Hub workflows and runs with `--hub-url`; runs need explicit permission. Settings > AI has separate switches for the built-in assistant and outside agents (#375, #380)
- **Studio themes, containers and arrangement** - A custom theme editor with contrast checks, tool containers (move, resize, collapse, mute, rename, recolor; `Ctrl+G`, `Ctrl+Shift+G`), align and distribute, and a `Ctrl+K` command palette (#374)
- **Hub themes and run tools** - Nine themes and a custom accent, execution search, filters, sorting and export, run-time trends, plain-English schedules with a preview of the next runs, audit search and export, and a `Ctrl+K` command palette (#373)
- **Find Replace tool** - New Combine tool (`FindReplace`) that replaces values in one column with values from a lookup table: state codes with state names, old spellings with new ones. Connect the data to **D** and a table with a find column and a replace column to **L**. A value equal to a find value becomes that row's replace value; if a find value is listed more than once the first row wins, so no rows are ever added, and the data's row order is kept. Empty values never match. **Match case** can be turned off (lowercase forms are compared). Values with no match are kept or set to empty, and the result overwrites the column in place or goes into a new column at the end. Keys of different types are compared as text, and a kept column mixed with replacements of another type becomes text. A missing column, a new column name that already exists and a missing input are errors, shown in the panel before running. Find Replace is blocking and cached, its output schema is known before a run, and exported Python, the AI assistant's tool reference and workflow validation cover it
- **Bin tool** - New Compute tool (`Bin`) that adds a column with the bin or tile each row's number falls in: age bands, price ranges, sales quartiles. **Equal width** splits the smallest-to-largest range into N bins (4 by default, up to 1000), **Quantile (equal counts)** makes N tiles of about the same size, and **Break points** uses the ascending numbers you enter (N breaks make N + 1 bins). Equal width and quantile can be computed per group. The new column holds the 1-based bin number or the interval label, such as `(0, 10]`; bins include their right edge unless **Include the left edge** is on. Empty and NaN values get no bin; equal values share a quantile tile, so tiles can be empty when values repeat; when every value is the same, equal width puts them all in bin 1. Every row is kept in its order. A column that is not a number, a bad count, break points that do not go up, and a new column name that already exists are errors, shown in the panel before running. Equal width and quantile are blocking and cached, break points stream; the output schema is known before a run, and exported Python, the AI assistant's tool reference and workflow validation cover it
- **Generate Rows tool** - New Connect tool (`GenerateRows`) that makes one column of evenly spaced values with no input and no file: numbers from a start to an end by a step (negative to count down), dates by days, weeks, months, quarters or years, or dates and times (no time zone) also by hours, minutes or seconds. The end is included when the steps land on it. Whole-number settings make an `Int64` column, others `Float64`, each value worked out as start + row number × step so decimals do not drift. A month step from the 31st gives the last day of shorter months. At most 10,000,000 rows: the count is worked out from the settings before anything is built, and a larger count is an error naming it. The interval is checked against a fixed list of units, a zero step or one whose sign cannot reach the end is an error, and the panel shows the row count and any problem before the run. The output schema and row count are known before a run, exported Python builds the same column with Polars range functions, Validate accepts Generate Rows as a data source, and the AI assistant's tool reference covers it
- **JSON Parse tool** - New Compute tool (`JSONParse`) that pulls values out of a text column holding a JSON object on each row, into new columns: the city from an address, the first item's price. Each field has a dotted path such as `address.city` or `items.0.price` (numbers are list positions), an optional column name (by default the path with dots as underscores) and a type: text, whole number, decimal number, true or false, or JSON text. Invalid JSON, a missing key, a JSON null and a value that does not fit the type give null for that row, never an error. Up to 200 fields; the new columns follow the JSON column, which can be kept or dropped. Paths may use only letters, digits, underscores, hyphens and dots, and the Server builds the JSON path from those parts itself. A column that is not text, a bad path, two fields with the same name and a name that already exists in the input are errors, shown in the panel before running. JSON Parse streams, its output schema is known before a run, and exported Python, the AI assistant's tool reference and workflow validation cover it
- **Nearest Join tool** - New Combine tool (`NearestJoin`) that matches each left row to the right row whose key is nearest: the latest exchange rate at or before each payment, the next departure after each arrival, the closest reading to each sample. Keys are numbers, dates, date-times or durations, the same kind on both sides. Match **at or before** (the default), **at or after** or **nearest either way**, optionally only within a tolerance (a number, or a duration such as `30m`, `2h` or `1d`), with equal keys allowed or skipped, and optionally only between rows with equal match columns, as in Join. The inputs need not be sorted. Every left row is kept once and in its order, so the output has as many rows as the left input; rows with no match, or with an empty key, get empty right columns. When right rows share the matched key, the first one wins. The right key is kept and clashing right names get a suffix (`_right` by default). Wrong column types, a tolerance that does not fit the keys and clashing names are errors, shown in the panel before running. Nearest Join is blocking and cached, its output schema is known before a run, and exported Python, the AI assistant's tool reference and workflow validation cover it
- **Top N tool** - New Compute tool (`TopN`) that keeps the N rows (5 by default) with the highest or lowest values, for the whole table or for each group: the three best sellers per store, the ten newest orders. Choose one or more columns to rank by, each highest or lowest first; empty values are never top. **Exactly N rows** takes tied rows in their input order; **Keep every row tied with the last one** can return more than N rows for a group. Every column is kept, and the rows come out sorted by group and then best first. A missing column, a column used both to group and to rank, and N below 1 are errors, shown in the panel before running. Top N is blocking and cached, its output schema is known before a run, and exported Python, the AI assistant's tool reference and workflow validation cover it
- **Sample workflows on the empty canvas** - An empty workflow offers three samples, Sales by region, Tidy a contact list and Match orders to customers, built on Text Input tables so they need no files. A click adds the sample (Undo removes it) and fits it in view. The Server's test suite runs every sample and checks its result. The empty canvas hint now shows Cmd+O on macOS instead of Ctrl+O.
- **Text Input tool** - New Connect tool (`TextInput`) for a small table typed into the workflow, with no file: a lookup list, test rows or a few parameters. Name each column and choose its type (text, whole number, decimal number, true or false, or date), then type the cells, or paste cells copied from a spreadsheet. An empty cell is null, and a cell that does not fit its column's type is marked and named by row and column before the run. The table is saved in the workflow file, so it is limited to 100 columns, 1000 rows and 20,000 cells. Exported Python builds the same table. Validate now accepts Text Input as a workflow's data source.
- **Stop a running workflow** - A **Stop** button next to **Run**, and `Shift+F5`, stop the run. The Server checks for a stop before each tool and interrupts a query that is collecting; a file that a Write tool is already streaming out is finished first, so no half-written file is left. A stopped run shows as stopped, not as a failure, and marks no tool. Write tools now run their queries off the Server's event loop, so other requests keep being answered during a long write, and the run time limit now interrupts them too. Only the caller that started a run can stop it: the Server binds each run to a digest of its credential (in Hub mode, the run's own server token). New `run_id` field on `POST /api/workflow/execute` and new `POST /api/workflow/execute/cancel`
- **Restore unsaved work** - Studio keeps a copy of every workflow with unsaved changes while it runs, and the next start offers to restore them after a crash or a close without saving. Restored tabs come back unsaved, with their file paths. The copy holds what Save would write and is read back like a saved file; it is removed once every tab is saved or closed
- **Ask before closing Studio with unsaved changes** - Closing the desktop window while any tab has unsaved changes shows a dialog with **Close without saving** and **Cancel**; the browser build shows the browser's "leave this page?" prompt. The decision stays in the desktop shell, so the window gets no extra permissions
- **Cleanse tool** - New Compute tool (`Cleanse`) that cleans many columns at once, in place: each column keeps its name, place and type, and other columns are not changed. Choose the columns, or clean every text column. Text columns can have digits (0-9) and ASCII punctuation removed, whitespace trimmed at both ends, the start or the end (both by default), runs of whitespace collapsed to one space, the case changed to upper, lower or title case, and empty text turned into null or null into empty text, always in that order. Number columns can have nulls turned into 0 of their own type. Missing columns, no columns chosen, and blanks to null together with nulls to blank are errors, shown in the panel before running; with every option off, Validate warns that the data passes through unchanged. Cleanse streams, its output schema is known before a run, and exported Python, the AI assistant's tool reference and workflow validation cover it
- **Window tool** - New Compute tool (`Window`) that adds columns calculated over ordered rows of each group: running total, running average, running count, row number, previous and next value (any number of rows back or ahead), rank (ties share the lowest rank, share a rank with no gaps, or none) and moving average or total over a set number of rows, with a minimum number of values. Groups and order are optional (whole table, input order); empty order values sort last. Every input row is kept in its original order and the new columns are added at the end. Missing columns, a total or average of a non-number column, and new names that already exist are errors, shown in the panel before running. Running and moving totals of whole numbers are Int64, so they do not overflow. Exported Python, the AI assistant's tool reference and workflow validation cover it
- **Hub backup and restore** - `docker/backup.sh` saves the Hub database (`pg_dump`), stored workflows and artifacts, with a manifest of checksums, while Hub runs. `docker/restore.sh` checks the backup, stops Hub and the Servers, replaces the database and files, starts them again and waits for Hub to be ready. Secrets are not included
- **Split Text tool** - New Compute tool (`SplitText`) that splits one text column on a literal delimiter. **Split to columns** adds `<column>_1` to `<column>_N` (1 to 100) after the column, with null for missing pieces, and either drops extra pieces or keeps the rest of the text in the last column; the original column can be kept or dropped. **Split to rows** gives each piece its own row and repeats the other columns, optionally skipping empty pieces. Pieces are trimmed by default and null values stay null. New column names that already exist in the input are an error naming the clash, shown in the panel before running. Rows mode is limited by `SAFETY_MAX_SPLIT_ROWS` (default 100,000,000). Exported Python, the AI assistant's tool reference and workflow validation cover it
- **Hub readiness check** - `GET /api/v1/health/ready` answers `503` unless PostgreSQL answers and its schema is at the newest migration, naming which check failed. The Hub image's health check and both compose files use it, so the Server waits for a ready Hub. `GET /api/v1/health` stays a liveness check
- **Hub single sign-on (OIDC)** - With `OIDC_ISSUER` set, the sign-in page offers single sign-on with an OpenID Connect provider (authorization code flow with PKCE). Provider accounts are linked by issuer and subject, never by username; a first sign-in can make the account (`OIDC_ALLOW_SIGNUP`), and an optional role claim sets Admin, Auditor or User at each sign-in, never the Owner. Hub refuses to start with a half-configured provider. Admins see an **SSO** badge on linked accounts (migration 017)
- **Hub API tokens** - Personal API tokens for scripts, from **API tokens** in the account menu. Each is read-only or read-and-write, expires within a year, and is shown once and stored as a hash. Tokens act with their user's current role and cannot manage the account (password, sessions or tokens). Disabling a user or signing them out everywhere revokes their tokens (migration 016)
- **Your sessions in Hub** - The account menu lists where you are signed in, with the browser, address and last use, and can sign out any other session or all of them at once (`GET` and `DELETE /auth/sessions`)
- **Hub account lockout** - After 10 wrong passwords in a row (`LOGIN_LOCKOUT_THRESHOLD`), an account cannot sign in for 15 minutes (`LOGIN_LOCKOUT_MINUTES`), even with the right password. Owners and Admins see a **Locked** badge and can unlock it from **Admin > Users**; a new password also unlocks it (migration 015)
- **Disable Hub accounts** - Owners and Admins can disable an account from **Admin > Users** instead of deleting it. A disabled account is signed out, cannot sign in and runs nothing, and Servers refuse its tokens; its workflows, schedules and groups are kept, and its schedules resume when it is enabled again (migration 014). **Sign out everywhere** ends every session of an account
- **Local model servers for the AI assistant** - `AI_ALLOWED_PRIVATE_UPSTREAMS` (JSON array of origins, empty by default) lets the Server's AI proxy reach OpenAI-compatible servers such as Ollama on loopback or private addresses; refusals name the setting
- **AI agent evals** - An offline eval suite drives the real agent loop with scripted model responses and a fake Server (build, recover from a tool error, data sharing, approval, cancel, step limit, Anthropic caching, provider errors)
- **AI assistant safety settings** - **Share sample data with the AI provider** (off by default) controls whether sample rows, query results and value statistics are sent; column names, types and counts are always sent, and the assistant is told which mode is on. **Ask before destructive edits** (on by default) makes the assistant wait for approval before removing tools or replacing a non-empty canvas. Each turn that changed the canvas shows a **Canvas changes** summary with an **Undo** for that turn
- **AI assistant checks its work** - New `validate_workflow` tool runs Studio's structural checks and a Server preview of every tool, reporting row counts and columns per output or the error; `get_tool_config` reads a tool's complete config. The chat shows which tool is running. Oversized tool results are cut to 12,000 characters with a note, and a tool that throws returns an error the assistant can act on. Large workflows (canvas summary over 12,000 characters) are summarized without configs. On Anthropic, each step moves a cache breakpoint to the newest message so multi-step turns reuse the cached conversation
- **Workflow validation (Studio)** - A Validate button (and desktop menu action) checks for unconnected inputs, loops, missing required settings and more; a Problems tab jumps to the offending tool and canvas nodes show warning badges. Validation is advisory and never blocks Run or Preview (#65)
- **Workflow version history (Hub)** - List, diff, download and restore any version of a workflow, and upload a new version from Edit workflow (#109)
- **Hub responsive layout** - Mobile drawer navigation, grouped admin navigation, skip link, toasts and confirmation dialogs, page error boundary, session-expired notice, and return to the requested page after login
- **Release pipeline** - `mirror-release.yml` mirrors assets to R2 when a release is published; `check_ci_status.py` gate; CI `docker-build-check` job; release-script test suite wired into `scripts/test.py --repo`; Dependabot for Docker base images
- **Documentation** - Getting Started, Core Concepts, Studio Settings, Hub Configuration and Hub Open Beta pages

### Changed

- **Server stays responsive during big runs** - Cache writes stream to disk and eager reads (Excel, ODS, JSON, databases), safety counts, Sample and Pivot run off the Server's event loop, so Stop, the run time limit and health checks answer during large Sorts and Joins. Blocking calls use their own pool (`BLOCKING_WORKER_THREADS`, default 16). Excel inspect infers types from at most 10,000 rows (set `infer_schema_length` to null to read the whole sheet), and the YXDB preview reads only the rows it shows (#382)
- **Docker compose layout** - `docker compose up -d` in `docker/` now runs the production stack only; `docker-compose.override.yml` is gone, so development settings are no longer loaded by themselves: pass `-f docker-compose.dev.yml`, which binds Postgres to 127.0.0.1. `init-dev-secrets.sh` is now `init-secrets.sh`. Compose stops with a clear message while `VERSION` is unset (#383)
- **Hub heartbeats** - A Server re-registering with the right registration secret no longer counts against `RATE_LIMIT_SERVER_REGISTRATION`, and a heartbeat is audited only when it creates the Server or changes its name or address (#383)
- **First registration needs the setup token** - Scripts that create the first account through `POST /auth/register` must send `setup_token`; `GET /auth/status` no longer reports `user_count` (#390)
- **The Hub checks its encryption key at start** - A `CONNECTION_ENCRYPTION_KEY` that isn't a valid Fernet key now stops the Hub at start instead of failing at the first connection save (#383)
- **Hub login in Studio** - The session token is kept only for the session unless **Remember login** is on; then the desktop app keeps it in the OS keychain, tied to that Hub's address, or in Studio's settings file with a notice where there is no keychain (the web build, Linux without a Secret Service). Changing the Hub address signs out, and only a 401 forgets a remembered sign-in (#389)
- **Clearer Server errors in Studio** - An unreachable Server reads "Can't reach the Loom Server at <address>" with where to fix it; other failures keep their detail, and Hub mode points to the Hub administrator (#384)
- **The desktop app's bundled Server is a folder** - Full builds ship the Server as a PyInstaller one-folder build (`loom-server/` in the app's resources) instead of one self-unpacking executable, so it starts without first unpacking about 650 MB to a temporary folder (about 0.7 seconds to its first answer on a Linux test machine). On macOS every library in it is signed with the hardened runtime, so the notarized app holds no unsigned code. The CI server artifacts are now `loom-server.tar`.
- **Node engines** - Studio and the Hub frontend now require Node ^22.22.2, ^24.15.0 or >=26, matching the range jsdom 31 supports
- **AI assistant providers** - Default and suggested models are updated (Anthropic claude-sonnet-5-5, claude-opus-5-5, claude-haiku-5-5; OpenAI gpt-6.1-sol, gpt-6-astra, gpt-6-luna; Google gemini-3.8-flash, gemini-3.1-pro-preview, gemini-3.5-flash-lite). Provider errors are classified from the HTTP status, with distinct messages for a missing model and an oversized conversation. On Anthropic, only the stable instructions carry the prompt-cache breakpoint, so editing the canvas no longer invalidates the cache
- **Hub lists** - **Workflows** shows 24 workflows a page and **Admin > Users** shows 50 accounts a page, with a username search once the list is long; a new search or folder starts again from the first page. **Schedules** refreshes every 30 seconds so next and last run times stay current. An address that matches no page shows **Page not found** instead of quietly going to the start page
- **Hub tests in parallel** - `HUB_TEST_DB_NAME` names the Hub test database, and the migration tests use a fresh scratch database each run, so two test runs can share one Postgres
- **Hub connections page** - Rebuilt on the shared components: accessible add/edit dialog with per-field errors, confirmation before delete, toasts, and loading, empty and error states (#90)
- **Hub API types** - Hub frontend wire types are generated from the backend OpenAPI schema (`bun run gen:api`) and CI fails when they drift (#76)
- **Studio polish** - Notifications appear at the bottom right instead of covering the header buttons; the empty canvas shows a starting hint; favorite tools appear once, under Favorites
- **Studio design system and accessibility** - Shared `Button` and `IconButton` primitives in `components/ui` (dialogs, Settings and error screens use them); canvas zoom controls, toggle switches and the code editor follow the theme, including theme switches and every light theme; the accent hover color is derived per theme instead of matching the accent; the Hub login dialog uses the shared dialog (focus trap, Esc, labelled fields); palette tools can be added with `Enter` or a double-click and have 10px labels; the tool configuration header has a close button that returns to the palette; workflow tabs are keyboard tabs (arrows, `Enter`, `Delete`); `?` or the header keyboard button opens a shortcut list and tooltips show `Cmd` on macOS; error notifications stay until dismissed, warnings stay 8 seconds, routine messages no longer replace an open error, and notifications are announced to screen readers; a rendering error in the canvas or bottom pane shows a recovery message in that area instead of taking down the whole window
- **Desktop app is Tauri only** - Studio ships as a Tauri app in Full (bundled Server sidecar) and Client variants: AppImage, deb and rpm for Linux, an NSIS installer for Windows, and a DMG each for Apple silicon and Intel Macs. The app identifier is `com.sigilweaver.loom-studio`. Settings and saved connections are stored by the new shell, so enter them again on first launch. The Linux snap and Windows portable exe are no longer built
- **Desktop lifecycle** - One app instance at a time; a second launch focuses the first. The bundled Server runs in its own process group (Windows: job object) so the whole tree stops together: `SIGTERM` with 10 seconds for in-flight work, then `SIGKILL`. The shell also stops it on `SIGINT`, `SIGHUP` and Ctrl+C, and on the next launch stops a Server left behind by a force-quit or crash (only a process named `loom-server`). Startup fails with an error dialog if the Server is missing or does not answer within 45 seconds
- **Desktop security** - Links and `window.open` to other sites open in the system browser and are never loaded in the app window; webview permission requests (camera, microphone, location) are denied; the window title is `Sigilweaver Loom - Version X`; developer tools are available in debug builds only
- **Desktop CI** - `ci.yml` checks, lints (clippy, rustfmt) and tests the Tauri crate on Linux, Windows and macOS, builds the Full installers on every platform and launches each one (`scripts/smoke_desktop.py`) when desktop code changes. `release.yml` builds Full and Client installers from the same workflow
- **Studio dependencies** - React Flow 13 (`@xyflow/react`), Tailwind CSS 4 (via the Vite plugin, with a compatibility layer for v3 defaults), TanStack Table 9 (data preview grid), React 19, Zustand 5, Vitest 5, jsdom 30 and the in-range updates for the AI SDK, Radix, Tauri API, Monaco and tooling
- **Node toolchain** - Node 22 is pinned in `.nvmrc` and `.node-version`, the `engines` minimum is 20.19 in every JavaScript package, and CI installs the pinned version before running the Studio and Hub frontend suites (#70)
- **Hub backend dependencies** - pydantic 2.14.2 (fixes GHSA-qpmf-fgh3-ff25 and GHSA-3r8g-cqwr-jr29), pydantic-settings 2.16.2, pytest 9.2, ruff 0.17.3, mypy 2.4.1; the Hub image builds on Python 3.11.18
- **Hub backend Polars 2** - The Hub backend requires Polars 2, matching the Server
- **Server and Hub Python dependencies** - FastAPI 0.168, uvicorn 0.56, pytest-xdist 3.9 and ruff 0.17.7 in both; cryptography 51 in the Server; Polars 2.2 in the Hub, matching the Server. passlib stays at 1.7.4
- **Hub on SQLAlchemy 2.1** - The Hub backend's lockfile moves to SQLAlchemy 2.1.10. The execution dispatcher now checks that each claimed run has its claim token, which 2.1's typing made visible, and a migration test no longer uses the deprecated `Result.tuples()`
- **Unused Python dependencies removed** - The Hub no longer installs passlib, bcrypt or structlog, and the Server no longer installs python-multipart; nothing imported them. Hub passwords were already hashed and checked with argon2-cffi (Argon2id), so stored passwords keep working unchanged
- **Unused JavaScript packages removed** - Studio drops `@radix-ui/react-slot`, `lucide` (the icons come from `lucide-react`), `@types/uuid` (uuid ships its own types), `simple-icons`, `postcss` (Vite brings its own) and the separate `@typescript-eslint/eslint-plugin` and `@typescript-eslint/parser` packages (the lint config uses `typescript-eslint`, which includes both). The Hub frontend drops five Radix packages it never imported and the same two typescript-eslint packages. The docs site drops `clsx`
- **Releases are drafts** - `release.yml` creates a draft for human review, marks tags containing `-` as pre-releases, requires a semver tag on `main` with a passing CI run, and pre-releases never update the stable download index or the `latest` Docker tag
- **Hub server selection** - Automatic selection picks the least-loaded online server (ties broken at random) instead of always the first (#71)
- **Hub-triggered runs** - Manual runs execute as the triggering user and scheduled runs as the schedule creator
- **Hub frontend rebuilt** - API client split by resource with a typed `ApiError` (#91); shared component layer with per-theme status colors (#90); all pages rebuilt with loading, empty and error states
- **Server execution** - One execution path for run, schema, metadata and profile, so all honour the timeout, execution mode and locking (#83); the domain layer no longer depends on the API layer (#82)
- **Studio canvas** - Edges are derived at render time and follow the theme instead of being stored with the workflow (#88); Preview All keeps the UI responsive on large workflows (#67); only the wire that closes a loop is flagged invalid
- **Hub connection testing** - The Test buttons and the health poller share one tester with a URL builder for every supported database type (PostgreSQL, MySQL, SQL Server, SQLite); the Test endpoints no longer block the Hub while a database answers (#63)
- **Server Python version** - The Server supports Python 3.13 only: `requires-python`, mypy and ruff now target 3.13, matching `server/.python-version`, the Docker image and CI (#117)
- **Server type checks** - The remaining unexplained `type: ignore` comments are replaced by typed code (join `how`, pivot aggregate, profiler statistics); a failed profiling metric and an audit log that cannot be deleted or summarised are now logged instead of passing silently (#115)
- **Unknown tool config keys** - A config key the engine does not read is no longer dropped silently: Sort rejects it, Studio editor state (`_`-prefixed keys, Filter condition-builder keys, Summarize `actions`) is ignored, Input and Output forward it to the reader or writer, and any other unknown key is reported in the run response's `config_warnings` and the server log (#77)
- **Clearer errors** - Server tool input/output errors say what to do; file-access failures return 400/403/404 instead of 500
- **Documentation** - Roadmap rewritten around the path to v1.0; sidebar rebuilt as a reading path; deployment guide, configuration references, security model, Studio, connections, Hub and AI pages corrected against the code; developer guide updated for Bun and uv
- **README and SECURITY.md** - Security support now covers the latest 0.x release until v1.0
- **Durable Hub executions** - Executions are a queue in PostgreSQL that every Hub process claims from (`FOR UPDATE SKIP LOCKED`) and runs under a lease with a fencing token. Queued runs survive a restart; a run that never reached a Server is claimed again by another process (up to `EXECUTION_MAX_ATTEMPTS`), and one that may have reached it is marked interrupted, not retried. Shutdown releases preparing runs and gives running ones `EXECUTION_SHUTDOWN_GRACE_SECONDS`. Cancel is seen by the runner within 15 seconds. New settings `EXECUTION_MAX_CONCURRENT`, `EXECUTION_MAX_ATTEMPTS` and `EXECUTION_SHUTDOWN_GRACE_SECONDS`; migration `010_execution_leases` (#68)
- **Scheduled occurrences run once** - A unique `(schedule_id, scheduled_for)` index allows one execution per cron occurrence across Hub processes; an occurrence that cannot start yet (no Server online) stays due and is logged once instead of every second (#69)

### Fixed

- **Hub sign-in failed with rate limiting on** - With `RATE_LIMIT_ENABLED=true`, the default, `/auth/login`, `/auth/register`, `/capabilities/token`, `/internal/authorize` and Server registration answered 500, so nobody could sign in to a Hub with default settings (#388, #383)
- **Hub pages 404 on reload** - Reloading or bookmarking any Hub page, and single sign-on's error redirect, returned 404; page loads now get the app, with real 404s for API paths and missing files. `index.html` is sent with `Cache-Control: no-cache` (#390)
- **Downgrading the Hub image crash-looped** - Starting an older image on a database a newer Hub migrated now stops with a clear message instead of restarting forever on "Can't locate revision" (#390)
- **Docker quick start couldn't reach the database** - The old quick start loaded the development override, whose Postgres password didn't match the Hub's secret (#383)
- **Hub "Remember login" in Studio did nothing** - The token was always saved and restored (#389)
- **Settings summaries were wrong for some tools** - The old auto comments read the wrong settings for Select, ignored Filter's custom mode and mislabelled Union; comments the assistant saved from them are no longer shown as your own (#387)
- **Cache directory after a forced refresh** - `force_refresh` left the cache directory missing, so caching silently failed for that run (#382)
- **Stop pressed as a step finishes** - When Stop was pressed while a step's query was finishing, the run could carry on to the next tool as if nothing had been pressed. The run now stops. A file being written is still finished whole first
- **Pivot aggregate after changing the values column** - Choosing Sum, Mean or Median and then a values column that is not a number left that aggregate saved, while the menu showed First, so the run failed. The panel now saves First as well when the new values column cannot use the chosen aggregate.
- **CSV write: whole numbers for float precision and batch size** - The Write CSV panel accepted fractions such as 2.5 for **Float Precision** and **Batch Size**, and the write then failed. Both now ask for a whole number.
- **No more "Coming soon" in Studio** - The source picker marked MariaDB and Oracle "Coming Soon" and two fallback messages said "Coming soon...", promising work nobody has planned. The badge now says **Not supported yet**, the fallbacks say that this version of Studio cannot edit those settings, and new Input and Output tools no longer carry a hidden "Configuration coming soon..." setting

- **Server and Hub error messages** - Studio showed "[object Object]" for errors whose detail is not plain text: run timeouts, unexpected Server errors and rejected requests. It now shows the message, with the error id the Server logged when there is one, and lists which request fields were rejected
- **Failed runs reported as success** - When a Run failed, Studio still logged "Workflow execution completed successfully" and showed a success message. It now reports the failure, and when the Server can tell which tool caused it, Studio marks that tool on the canvas with a red border and badge, selects it and brings it into view. The Server now names the tool in its error response (`tool_id`) for invalid settings, tool errors and errors that Polars raises only when the result is collected, which it reports as a tool error (400) instead of an unexpected error (500). In Hub mode the tool name is kept too
- **Desktop Server start failures** - When the bundled Server could not start, the desktop app showed an error box and quit. The window now stays open on the failure screen, which gives the reason and the Server's last output lines, with **Copy details** and **Retry**. Retry stops any Server left from the failed start and starts it again
- **File read and write mode menus** - The Reading Mode and Output Mode menus for CSV, IPC, NDJSON and Parquet offered "Use default". Picking it gave the mode switch no mode, so the panel failed with an error (in CSV, "Cannot read properties of undefined"). The menus now list only the real modes, and each shows its own name instead of a second "Select option" heading
- **Desktop startup** - The window opens at once and shows "Starting the Loom server" until the bundled Server answers, instead of staying hidden for up to 45 seconds. When another program holds port 25811 the bundled Server starts on a free port, and Studio, the credential proxy and the leftover-server cleanup follow it. The standalone Server binary honours `PORT`. Workflow requests now use the Server URL from Settings in a Client build (they always went to localhost:25811), and the "external" execution mode sends them to the Server you set
- **Tool settings kept when saving** - Some settings changed in Studio were left out of the saved workflow and out of what Studio sends to the Server for runs and previews, so the tool silently went back to its default. In Unique, the columns to check were dropped once the mode had been changed, so the workflow deduplicated on every column. A file Read or Write lost its Parquet, IPC or NDJSON read/write mode as soon as another setting was edited, settings carried over a read/write mode switch were dropped by the next edit, and editing any setting of a tool in a reopened workflow dropped its other saved settings. Changes made by the AI assistant to a tool already edited by hand were dropped too. Saving now also keeps any tool setting that differs from its default, even if the editor did not flag it
- **Hub registration secret in Docker and the examples** - The Docker entrypoint now stops at once with a clear message when `SERVER_REGISTRATION_SECRET` is empty, instead of warning that registration is open and then failing in Hub. `hub/backend/.env.example` no longer says an empty secret leaves registration open, and the sample `CONNECTION_ENCRYPTION_KEY` in `docker/.env.example` is now a valid Fernet key
- **Hub has one Owner** - Two first registrations on a fresh Hub at the same moment could both become Owner. The database now allows one Owner (migration 019), and the second request is refused with `409` and leaves no account behind. An upgrade stops and names the accounts if a Hub already has more than one Owner
- **Desktop first render** - Studio no longer waits for the OS keyring check before it draws the window. The check runs once per launch in the background, and client connection features wait for its answer instead. On Linux without a Secret Service that check can take many seconds
- **`dev.py --studio-tauri` starts a Server** - The desktop app needs a Server to talk to, so `--studio-tauri` now starts one, as running with no flags does. The usage examples no longer say that no flags starts Studio alone
- **Hub rate limits on by default** - Login, registration, Server registration, Server tokens and authorization are now rate limited unless `RATE_LIMIT_ENABLED=false`. Before, they were off unless switched on. The Caddy overlay sets `FORWARDED_ALLOW_IPS` so Hub sees each client's own address behind Caddy instead of Caddy's, for rate limits and the audit log
- **Hub Server groups enforced** - A Server assigned to user groups can now be used only by members of those groups, for capability tokens, manual runs, schedules and Hub's automatic choice. Before, groups only filtered the Server list, and Hub could send a user's work to any Server. Servers with no group stay open to everyone, and Owners and Admins can use every Server
- **Docs site dependencies** - The documentation site's lockfile moves to Docusaurus 3.10 within its ranges, and `overrides` lift css-what, serialize-javascript, tinypool, uuid and websocket-driver to fixed releases, clearing 184 audit findings (7 critical). These packages run only when building or previewing the docs. The docs keep the webpack bundler (`future.faster: false`), since Docusaurus 3.10's v4 flag would otherwise require `@docusaurus/faster`. Dependabot and the Audit workflow now cover `docs/`
- **Hub ownership by account** - Workflows, schedules and executions belong to a user by id instead of by username (migration 012 backfills existing rows). Renaming a user no longer cuts them off from their own work, and a new account that reuses a deleted user's name no longer inherits their workflows, schedules or the identity scheduled runs execute as. Deleting a user switches off their schedules, and the scheduler switches off any schedule left without an owner. Users now see the scheduled runs of their own schedules
- **Open your own Hub runs and schedules** - A User could list their own executions and schedules but got `403` on opening one: `GET /executions/{id}` and its `record`, `code`, `plans`, `connections` and `logs` routes, and `GET /schedules/{id}`, needed Auditor or higher. They now answer the user who started the run or made the schedule, as the roles page says, and still refuse other users with `403`. Auditors and above still read every one
- **Hub audit log** - Hub now records sign-ins (including failed ones, without the password or whether the account exists), sign-outs, registration, profile changes, every admin change to users, groups, grant groups, connections and Servers, and 403 denials (`access.denied`, `access.csrf_rejected`). Each change and its event commit together, and no secrets are recorded. Migration `013` adds a trigger that refuses `UPDATE` and `DELETE` on `audit_events`. Before, the log held only Server token and authorization events, and nothing at the database stopped rows from being rewritten
- **Hub artifacts in Docker** - The production and development compose files mount a volume for execution artifacts and set `ARTIFACT_STORAGE_PATH` to it. Before, the path fell back to `./artifacts` on the Hub container's read-only root filesystem, so storing an execution's outputs failed
- **opentelemetry-api CVE-2026-126360** - Server and Hub backend lockfiles move opentelemetry-api from 1.45.1 to 1.45.2 so the pip-audit checks pass
- **Silent exceptions (Server)** - Best-effort fallbacks no longer discard the error: the database schema query and cache directory cleanup log it at debug level, and a failing cache eligibility check logs a warning; the tool config schema route returns 404 only for an unknown tool type (a registry bug now surfaces as a 500)
- **Editing client connections** - Leaving the username blank when editing a connection keeps the stored username instead of clearing it
- **AI assistant with OpenAI-compatible servers** - Requests use Chat Completions instead of the Responses API most such servers lack, and the upstream URL travels in a header instead of a query string that the request path was appended to. When a turn fails, the chat shows the provider's error instead of "No output generated". The Basic-mode Filter and Calculate assists use the provider's structured JSON output (cloud providers) and report malformed replies clearly. A failed model list in Settings says why it fell back to the suggested models
- **AI assistant audit and cancel** - Audit results are shown as audit verdicts again (the chat looked for a different prefix than the auditor wrote); an audit that fails, has no model, or returns no verdict is reported as a warning instead of being dropped or shown as a pass. Cancelling while the assistant waits on a question ends the turn instead of leaving it waiting
- **AI assistant tool configs** - The assistant's instructions and schemas now match what the Server reads: Sort uses `direction` (`asc`/`desc`), Output uses `destination`, Select columns use `name` and `targetType`, Pivot offers `len` instead of the unsupported `count`, and Summarize offers `Concat`. Previously these configs were silently ignored or fell back to defaults. Adding a tool after a Join connects the matched rows (`output-match`) instead of the unmatched left rows. Filter values containing quotes or backslashes produce valid expressions. Tool calls accept display names such as "Aggregate". A tool with a missing upstream is no longer added unconnected, rejected wires are reported to the assistant, and `build_workflow` rejects socket IDs a tool does not have. The canvas state given to the assistant uses full tool IDs. A Server test snapshots the tool config contract and Studio tests fail when the assistant's schemas, examples or Polars names drift from it
- **AI assistant turns failed** - Every assistant turn failed with "System messages are not allowed in the prompt or messages fields" after the AI SDK 7 update; the system prompt is now sent as instructions
- **Hub sign-in message** - A wrong username or password now says so instead of reporting an expired session
- **Summarize on Polars 2** - The Concat aggregation failed on Polars 2 (`str.concat` was removed) and now uses `str.join`; Count Distinct no longer counts null as a value, matching Count and the documentation; output schemas are derived from Polars, so previews show the real result dtype (an Int8 Sum is Int64, a Float32 Mean stays Float32, a Date Mean is a Datetime)
- **Union type mismatches** - Union widens numeric columns (Int32 + Int64, Int64 + Float64) but stops with an error naming the column for any other mismatch, instead of silently converting, for example, numbers to strings; the schema preview shows the widened type
- **Sample First Percent** - 0% now returns no rows instead of one
- **Join `leftSuffix`** - Removed from the Join config: it was accepted but never applied (left columns always keep their names)
- **Schema dtypes** - Polars Enum columns are reported as Categorical and Array columns as List instead of Utf8
- **Server operations (silent wrong data)** - Filter now sends rows whose predicate is null to the False output instead of dropping them from both outputs; Sort is stable; Summarize group-by, distinct and Join keep input row order; Union by name/position widens mismatched numeric types instead of failing; generated Python quotes column names safely
- **Hub dashboard figures** - The success rate counts finished runs only and is hidden until a run has finished (it showed 100% with no runs). The 24-hour total shows the previous day's count instead of an unlabeled trend arrow, and is marked as a lower bound when more runs exist than the dashboard fetched. Stat cards sit two to a row on phones
- **Hub form controls** - Controls given their own width (the schedule builder's selects) no longer stretch to full width
- **Hub accessibility** - Faint secondary text meets WCAG AA contrast (4.5:1) on cards in all three themes (the light theme was 2.5:1); empty-state titles no longer pose as section headings and workflow cards use the next heading level; the sidebar and folder panes have distinct landmark names
- **Duplicate scheduled runs** - PostgreSQL row locks coordinate persisted cron occurrences across competing dispatchers. The next occurrence advances atomically with execution insertion; replacement processes see overdue work and schedule edits without local re-registration. Missed intervals are coalesced into one attempt. Hub deployment remains single replica because live updates still use an in-memory broker (#69)
- **Hub executions stuck as running** - A run left running when its Hub stops is marked failed ("interrupted") once its lease expires (`EXECUTION_STALE_SECONDS`, default 120); finished runs cannot be cancelled and terminal runs cannot be restarted. Requires migrations `009_execution_heartbeat` and `010_execution_leases` (#68)
- **Hub audit log verification** - `/api/v1/audit/verify` reported every event as tampered because the hash was computed before the event id and timestamp were set. The hash now also covers auth method, client IP, user agent and server id, and concurrent writers are serialized with an advisory lock. Requires migration `008_audit_hash_version`; events written before the upgrade are reported as legacy (unverifiable), not tampered (#110)
- **Hub workflow saves** - Replacing a workflow updates the database before the file, under a row lock, with an atomic file write; a failed save no longer leaves the stored file out of step with its checksum, and concurrent saves no longer collide on a revision number
- **Hub workflow uploads** - Wrong field types and names over 255 characters return 400 instead of 500; names with non-Latin-1 characters download correctly
- **Hub deletes** - Deleting a workflow or Server that schedules or execution history refer to returns 409 with the reason, instead of a 500 that had already removed the workflow file
- **Hub health polling** - A Server with a malformed URL or health response no longer stops every Server's status from being saved; one failing connection no longer discards a whole connection health pass
- **Hub API errors** - Schedule Run Now returns 503 when no Server is online; `?enabled=false` lists disabled schedules; a duplicate connection name created concurrently returns 409; long user agents no longer fail audited requests; two Servers can no longer share an auth token
- **Hub authorize** - Connection credentials that cannot be decrypted now deny the request with a reason instead of authorizing it without credentials
- **Hub live updates** - Execution streams no longer hold a database connection while open, and a per-execution stream re-reads the run every 15 seconds so it also ends for runs another Hub process owns
- **Hub workflow ownership** - Users can start and schedule only workflows they uploaded, as the role model documents; another user's workflow returns 403
- **Hub schema drift** - Migration `011_not_null_drift` makes PostgreSQL enforce the 15 NOT NULL columns the models declare (backfilled with their defaults); it stops without changes if `audit_events.details` or `execution_records.execution_id` hold NULLs. A test now fails if the migrated schema and the models differ
- **Hub server registration** - Registering a server without a token overwrote another tokenless server's record
- **Preview and inspection** - Preview All, socket previews, schema inspection and profiling skip Output writers; Run still writes configured outputs
- **Workflow validation errors** - Invalid tool configuration, invalid graphs and empty workflows return HTTP 400
- **Studio tool configuration** - Input, Output and Sample validation uses their serialized keys; Unique is marked blocking and Unpivot streaming
- **Partial executions** no longer run unrelated workflow branches; an unknown target returns 400 (#84)
- **Workflow routes** returned 500 for deliberate 400/401 responses
- **Connection resolution** dropped workflow `version` and `engines`
- **Hub-triggered executions** failed at `/internal/authorize` with a 500
- **Hub cron weekdays** - Standard Sunday 0/7 and Monday 1, symbolic weekdays, lists, ranges and steps now map correctly to APScheduler. Create and update validate the same cron syntax and timezone
- **Hub schedules** at midnight or on Sundays were mis-parsed; clearing schedule fields did not clear them; the dashboard's active schedule count included inactive ones
- **Hub workflow folder filter** matched lookalike paths; half-typed tags were dropped on submit
- **Hub mobile layout** was unusable at phone widths
- **Electron packaging configuration** - Signing publisher names now use `win.signtoolOptions`, matching the electron-builder 26 schema
- **Electron preload** never loaded (built as an ES module), so the desktop bridge was unavailable
- **Tauri** was detected as the web build, dropped newer settings on save, looked for the bundled server at the wrong sidecar path, and orphaned the server process on exit (#105)
- **Studio canvas** Backspace did not delete selected tools (typo in the key binding)
- **Studio theming** - 13 undefined theme class names (75 uses in 26 files) produced no CSS: required-field asterisks, delete-button hovers, database warning callouts, error-screen surfaces and Join focus rings had no color. A test now fails on any unknown `theme-*` class. The Filter builder's AND/OR toggle referenced unset variables and was invisible on light themes; the code block background, canvas menu hover and disabled colors and the default tool color also referenced unset variables
- **Studio shortcuts** - With a field focused, `Ctrl+S`, `Ctrl+P` and `F5` fell through to the browser (save page, print, reload with unsaved work lost); `Ctrl+Alt+X` also cut the selected tools
- **Studio** marked a workflow modified just by selecting a Read or Write tool; desktop menu actions used stale workflow state; expression editors hung when the code editor could not load offline
- **Hub Docker image** build failed (`npm ci` without a lockfile; now uses Bun)
- **File search** rescanned symlink cycles; browse and execute now share one allowlist rule
- **Keyboard access to the add-tool menu and side panel** - The menu that adds a tool from the canvas (right-click, or a wire dropped on empty canvas) worked only with a mouse; it now uses the shared menu, so arrow keys, Enter, Escape and typing a letter work, and its keys no longer also move or deselect tools on the canvas. The Tools, Workflow, Settings and AI buttons in the left pane are now a real tab list with arrow keys. The favorites star shows when a tool has keyboard focus and on touch screens, and the AI helpers' close buttons and the model list refresh buttons have names for screen readers
- **Empty results, silent failures and confirm dialogs** - A tool that ran and produced no rows showed "No data available", the same as one that had not run; Data Preview now shows its columns and "0 rows" (and says "1 row" and "1 column"). Opening a file dialog, copying the generated code and refreshing Hub connections in Settings now show a notification when they fail, not only a console message. Closing tabs with unsaved changes and resetting settings asked with the browser's own prompt and deleting a connection with an inline check mark; all three now use one in-app confirm dialog, with Cancel focused first

### Security

- **Local model allow list is strict** - The desktop shell only accepts local origins for `AI_ALLOWED_PRIVATE_UPSTREAMS`, and the model list no longer fetches a caller-supplied `base_url` for provider `openai` (#391)
- **First Owner needs a setup token** - The first account can no longer be created by whoever reaches a new Hub first (#390)
- **Hub session token in the keychain** - A remembered Studio sign-in is kept in the OS keychain where there is one, and only restored for the Hub it belongs to (#389)
- **Hub refuses the example session secret** - Hub would start with `SESSION_SECRET=CHANGE_ME_IN_PRODUCTION`, the value in `hub/backend/.env.example`, although that secret signs CSRF tokens and the single sign-on state. A required secret that is still `CHANGE_ME_IN_PRODUCTION` is now treated like an empty one: Hub refuses to start, or with `ALLOW_INSECURE_DEFAULTS=1` makes a throwaway value
- **Hub security headers** - Every Hub response now forbids framing by other sites, turns off content-type guessing and limits the `Referer` sent to other sites, and API answers are marked `no-store`, also when Hub runs without the Caddy proxy. A header a route sets itself is kept. HSTS stays with the TLS proxy
- **Hub Server auth tokens at rest** - Hub no longer stores a Server's auth token in plain text. It keeps a SHA-256 hash, which it recognises the Server by, and a copy encrypted with `CONNECTION_ENCRYPTION_KEY`, which it decrypts only to call the Server. Migration 018 converts existing tokens in place and needs `CONNECTION_ENCRYPTION_KEY` when any Server has one; its downgrade decrypts them back. A Server that re-registers refreshes the encrypted copy. An empty token is stored as no token
- **Hub web sessions in HttpOnly cookies** - The Hub web app no longer keeps its session token in `localStorage`. `POST /auth/login` (and first-run `POST /auth/register`) accept `session_mode: "cookie"`, which sets an `HttpOnly`, `Secure`, `SameSite=Strict` session cookie and returns no token; the app restores the session from `/auth/me` on load and removes the old `localStorage` entry. State-changing cookie requests must send an `X-CSRF-Token` header bound to the session, or get 403. Bearer tokens for Studio and scripts are unchanged. New setting `SESSION_COOKIE_SECURE` (default `true`) (#118)
- **Hub sessions end on password changes** - Changing your password signs out your other sessions, and an administrator's password reset signs out all of that user's sessions
- **Hub registration by an administrator** - `POST /auth/register` called by an admin creates the user without also creating a session for them; `access_token` is null
- **Hub login timing** - A login for an unknown username takes as long as one with a wrong password, so response times do not reveal which usernames exist
- **Hub capability authorization** - Browse requests enforce connection grants before resolving credentials, matching execute and preview. In-memory tokens expire at the deadline, matching PostgreSQL. HTTP regressions cover issuer failure, server identity, expiry, replay, grant revocation and credential scope (#110)
- **Bounded data profiling** - Column statistics collect at most `MAX_PROFILE_ROWS` plus a truncation check, share the upstream request deadline and label sampled results. Sampled pivot counts are lower bounds; skipped Output placeholders use the same results lock (#83)
- **JavaScript dependency audits** - Patch brace-expansion, Axios, Joi and Undici advisories; upgrade Electron to 41.10.6 for popup sandbox, protocol CORS and webview worker restrictions
- **Studio tooling advisories** - minimatch 11.0.4 (GHSA-g3hv-75wg-m249, via ESLint and typescript-eslint) and postcss-selector-parser 6.1.5 (GHSA-rj75-hqrm-r3gf, via `@tailwindcss/typography`) are forced through `overrides` until those packages widen their ranges; `bun audit` is clean
- **Server session tokens** - Automatically generated authentication tokens remain available to subprocesses through the environment and are no longer disclosed in logs
- **Expression sandbox** - Polars expressions run against an allowlisted namespace that blocks file and network access, callables, format-string tricks and memory-exhaustion literals (#74). Expressions using `pl.selectors`, `pl.Series` or `pl.sql_expr` now error
- **Desktop file access** - Electron and Tauri only read or write paths chosen in a native open/save dialog (#75, #106)
- **Desktop credential errors** - Studio logs a generic credential-resolution failure without logging the raw native exception
- **Desktop hardening** - Electron window sandboxed with CSP, navigation and external-URL limits and IPC sender checks; Tauri capabilities reduced to opening URLs; credentials are no longer stored as base64 when no OS keychain is available
- **Connection credentials** - Database credentials for client connections never reach the Studio renderer or the AI assistant. The `resolve_connection` command is gone: the renderer sends a `loom-connection://<id>` reference and the Tauri shell injects the credentials on the way to the Server, then redacts them from the response. The shell forwards such requests only to the bundled Server or, when it runs none, to a Server on loopback; client connections no longer work with a remote External Server (use Hub connections) (#89)
- **Client connection edits** - Changing the host or port of a saved client connection requires typing its password again, so a stored password cannot be redirected to another host
- **Capability tokens** - Hub no longer falls back to a server's shared secret when token issuance fails (#81); `/internal/authorize` denies tokens not issued for a Hub user
- **AI proxy** - SSRF guard blocks CGNAT (100.64.0.0/10) and IPv6-embedded internal addresses
- **SQLite path bypass** - `sqlite://` database URIs are now validated against the server file allowlist and Hub file grants in the loader, datasource routes, connection test and connection create/update; previously a workflow could read any SQLite file on the server, and missing paths were created
- **File access** - Permission is checked before existence; with `RESTRICT_FILE_ACCESS=true` the server allowlist is enforced at execution as well as browsing
- **zbus RUSTSEC-2026-0724** - The Studio Tauri lockfile moves zbus from 5.13.2 to 5.19.1 (on Linux, a D-Bus message with an unknown header field could cut the app off from the bus). keyring 3, which also locked an unused zbus 4.4.0 with no fix, is replaced by the `keyring-core` store for each platform. Saved connection passwords and Hub sign-ins still load
- **url RUSTSEC-2026-0592** - The Studio Tauri lockfile moves url from 2.5.8 to 2.5.9 (stack overflow in `Url::origin()` on nested `blob:` URLs) so `cargo audit (studio/tauri)` passes
- **cookie, serde_json and JavaScript advisories** - The Studio Tauri lockfile moves cookie from 0.18.1 to 0.18.3 (RUSTSEC-2026-0594, private cookie nonces can repeat after a fork) and serde_json from 1.0.154 to 1.0.157 (RUSTSEC-2026-0649 and RUSTSEC-2026-0650). The Studio and Hub frontend lockfiles move cross-spawn from 7.0.6 to 7.1.2 (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f), and Studio's dompurify from 3.4.17 to 3.5.1 (GHSA-hrxw-jjj6-2g2j) and minimatch from 11.0.4 to 11.0.12 (GHSA-cf2h-pxjq-68xw), so `cargo audit` and both `bun audit` checks pass
- **Dependencies** - anyio 4.15.1 (CVE-2026-63374, CVE-2026-64847, CVE-2026-63349), polars 1.43.2, js-yaml and other Studio advisories, quick-xml 0.41; the Audit workflow is green
- **Lint policy** - Zero-ignore ruff and mypy policy is now enforced for the Hub backend (#142)

### Removed

- **Hub `SECRET_KEY` requirement** - Hub no longer needs `SECRET_KEY`, which nothing used. It is gone from the Docker setup, the entrypoint, `reset.py` and the docs. `SECRET_KEY`, `ALGORITHM`, `ACCESS_TOKEN_EXPIRE_MINUTES`, `JWT_PRIVATE_KEY` and `JWT_ISSUER` are still accepted in an older `.env` so it keeps loading, and an existing `secret_key` Docker secret file can be deleted
- **`users.api_key` column** - Never read or written; dropped by migration 016 in favour of `api_tokens`
- **Hub Admin > Settings** - The placeholder page and its navigation entry; Hub is configured through environment variables
- Completed B2-to-R2 migration scripts, `convert-tags.sh`, `generate-downloads-manifest.py`, `cleanup-r2-staging.py` and the orphaned `scripts/lint_repo.py` (#140)
- Dead server modules and helpers; unused platform-layer APIs (`listByType`, `isDesktop`, `isBrowser`, `nativeMenus`, `backendManagement`) and the Tauri `list_connections_by_type` command
- Unused Studio desktop-menu plumbing (`platform.menu`, `MenuOperations`) and a duplicated canvas style block
- Hub frontend `window.confirm`/`alert` usage, hand-rolled popups and unused barrel files

### Known issues

- **Saving to the Hub has a small race** - The Hub has no expected-revision check, so a revision saved by someone else in the moment between Studio's check and its save is overwritten without the warning
- **A stopped cache write finishes in the background** - Polars can't interrupt a running `sink_parquet`, so after a Stop the Server finishes that write and discards it; the run itself stops at once
- **Cmd+Q on macOS does not ask about unsaved changes** - Quit in the macOS app menu ends Studio without a close request, so only closing the window asks
- **Hub runs as one process** - Executions and schedules are safe across processes, but live execution events use an in-process broker, so more than one Hub replica is not supported yet. Set `TOKEN_STORE_BACKEND=postgres` if you run more than one process anyway
- **Interrupted executions are not resumed** - A run that was already sent to a Server and whose Hub process stopped is marked failed as interrupted once its lease expires; it is not retried
- **Hub cancel does not stop the Server** - Cancelling a running execution stops Hub waiting for it. The Server has a cancel endpoint, but Hub doesn't call it yet, so the work keeps running there and its result is discarded
- **Docker images are amd64 only** - `docker-build.yml` builds `linux/amd64` images
- **Credential isolation in Studio is partial** - Client database credentials stay in the desktop shell, and a remembered Hub session token is in the OS keychain where there is one (otherwise in the settings file), but AI provider keys are kept in the webview's `localStorage`

## [v0.12.0] - 2026-06-06

### Added

- **QVD (QlikView Data) reader** - Read `.qvd` files via [OpenQVD](https://github.com/Sigilweaver/OpenQVD); surfaced in the Studio Input tool data-source picker
- **Hub theme switcher** - Three themes (Sigilweaver Signature, Dark, Light) for the Hub frontend, persisted per browser via semantic CSS-variable design tokens

### Security

- **Expression sandbox hardening (C1)** - Added AST validation before `eval()` in the expression engine to block sandbox escapes (e.g., `__import__`, attribute access to builtins)
- **Reject default secrets at startup (S1/HUB-1)** - Hub validates `SESSION_SECRET` and `SECRET_KEY` are not `CHANGE_ME_IN_PRODUCTION`; fatal in production (`ENVIRONMENT=production`), warning in development
- **Constant-time secret comparison (C6)** - Server registration endpoint uses `secrets.compare_digest` instead of `==` to prevent timing attacks
- **SSRF protection in AI proxy (C3/C4)** - Block requests to private/reserved IP ranges and use a header allowlist instead of forwarding all headers
- **DDL/DML rejection in database datasource (C2)** - Queries containing `DROP`, `DELETE`, `INSERT`, `UPDATE`, `ALTER`, `CREATE`, `TRUNCATE`, or `GRANT` are rejected before execution
- **Database URL password via Docker secrets (INF-1)** - `docker-compose.yml` uses `DATABASE_URL_TEMPLATE` with `__PASSWORD__` placeholder + `DATABASE_PASSWORD_FILE` to keep passwords out of `docker inspect`
- **Cryptographic entropy for dev secrets (INF-2)** - `init-dev-secrets.sh` uses `/dev/urandom` via `openssl rand` instead of timestamp-based values
- **Empty registration secret warning (S5/HUB-4)** - Hub logs a warning at startup when `SERVER_REGISTRATION_SECRET` is empty

### Fixed

- **Parallel executor race condition (SRV-3)** - Added `asyncio.Lock` around `self.results` writes in `_execute_single_tool_tracked` to prevent concurrent dict mutation
- **Ruff lint violations (SRV-5/SRV-6)** - Fixed 16 lint issues (import sorting, f-strings), reformatted 77 files, removed 3 unused `type: ignore[import-untyped]` comments
- **Dev startup crash with default secrets** - Hub no longer crashes in development mode when secrets are left at defaults; only enforced when `ENVIRONMENT=production`
- **Non-deterministic test in manifest builder** - Fixed flaky CI test caused by unstable sort order
- **Sigilweaver Signature toolbar contrast** - Studio toolbar buttons now render crisp white text in the Sigilweaver Signature theme instead of a muddy mix of black and white labels

### Changed

### Documentation

- Updated security model docs with expression sandboxing, AI proxy protection, database query safety, and startup secret validation sections
- Updated backend architecture docs with expression security details
- Updated deployment guide with `ENVIRONMENT` setting and secret validation behavior
- Updated connections docs with query safety section
- Enhanced YXDB documentation
- Expanded Docker README with secrets management, `ENVIRONMENT` variable, and production checklist items

## [v0.11.3] - 2026-03-08

### Fixed
- Primary download button on website not triggering download - smooth-scroll handler attached at page load called `preventDefault()` even after the hero button's `href` was updated from `#downloads-grid` to the actual download URL
- Bundled backend not launching in desktop builds - `require("fs")` call in ESM-bundled Electron main process silently failed, preventing server binary detection
- Server crash on first request in packaged builds (AppImage, NSIS) due to read-only filesystem - data paths (archive, audit, cache, connections) now use writable `userData` directory via environment variables
- Missing `cwd` in server `spawn()` call caused working directory mismatch in production
- Backend process early exit not rejecting startup promise - added settled flag pattern so crashes are reported immediately instead of waiting for health check timeout

### Changed
- Comprehensive startup logging in Electron main process (version, platform, arch, paths, backend lifecycle events)
- Build script handles host vs. target platform correctly for server binary verification and copy steps

---

## [v0.11.2] - 2026-03-08

### Changed
- Docker builds now target amd64 only; removed ARM64/QEMU cross-compilation that caused builds to hang compiling sigilyx from source
- CI workflow (`ci.yml`) upgraded to WarpBuild runners

### Fixed
- Hero download button not working on macOS (OS string mismatch: `mac` vs `macos`)
- Download links now use `download` attribute for more reliable browser behavior
- Windows download note updated to reflect signed builds

---

## [v0.11.1] - 2026-03-08

### Added
- Windows code signing via Azure Trusted Signing

### Changed
- Signing secrets scoped to `windows-signing` GitHub environment

---

## [v0.11.0] - 2026-03-07

The first non-alpha release. This cycle focused on the AI agent for Studio,
a new theme system, and infrastructure improvements.

### Added
- AI chat panel with prompt input and suggested prompts
- Tab-scoped AI sessions with multi-agent concurrency guardrails
- Streaming AI proxy with error classification
- Batch canvas operations tool for multi-tool chaining from AI
- Structured formula operations for the AI agent
- Tool comment system with canvas overlay
- Auto-connect tools to nearest compatible socket on drop
- Auto-layout utility for workflow DAGs
- `ask_user` tool and case-insensitive column resolution on the server
- Beta banner component across the site/docs

### Changed
- Switched object storage from Backblaze B2 to Cloudflare R2
- Build workflows now use Warp images
- Semantic version sorting for releases in the manifest builder and API
- Renamed tool categories with blocking indicators
- Improved button styles and color contrast for accessibility
- Strict-mode hardening across Studio and Server

### Fixed
- ESLint configuration cleanup and missing dependency

---

## [v0.10.2-alpha] - 2026-02-14

Patch release for MSI versioning.

### Fixed
- MSI compatibility for versioning in the `set-version` script
- Secret inheritance in build workflows

---

## [v0.10.0-alpha] &ndash; [v0.10.1-alpha] - 2026-02-03 to 2026-02-13

Major release introducing the multi-engine system, visual builders for
Filter and Formula, and a large documentation overhaul.

### Added
- Multi-engine system with precedence-based resolution (`tool.engine` > `meta.defaultEngine` > `DEFAULT_ENGINE`)
- Visual filter expression builder with Hub-aware metadata
- Multi-operation Formula tool with visual GUI builder
- YXDB format support and devcontainer Docker host detection
- Dotenv reading and updated registration secret handling
- Tauri build target added to release pipeline
- Devcontainer with zero-friction developer experience
- Production Docker deployment with security hardening via Docker secrets
- Tauri as an alternative desktop runtime alongside Electron

### Changed
- Comprehensive audit and update of all Docusaurus documentation
- Pivot aggregations cleanup, Pydantic v2 migration, stricter types
- Hub API migrated to v1 versioned format
- Hub authorization simplified to opaque tokens
- Unified connections with file browser support
- Hub grant groups for permission bundling
- Legal housekeeping: updated license files, CLA enhancements
- Standardized dev ports to `258xx` scheme
- Server runtime data moved to `.working` directory

### Fixed
- Postgres host access in dev mode
- Empty string values in `ConfigSelect`; added error boundaries
- Capitalization of "Sigilweaver" standardized across docs and code

---

## [v0.9.0-alpha] - 2025-12-26

A massive release building out the Hub orchestration platform from scratch,
along with the documentation site, marketing website, and many Studio
quality-of-life improvements.

### Added
- **Hub platform** (initial scaffold through full RBAC):
  - Server registry with health polling
  - Session-based authentication (registration, login, admin panel)
  - Transparent Hub execution layer for Studio
  - Workflow management CRUD and execution orchestration
  - Connection health monitoring and self-service endpoints
  - Groups-based access control for connections
  - Server groups, audit events, execution records
  - Role-based view separation
  - Delayed schedule activation (`start_at`)
- **Documentation site** (Docusaurus):
  - Full tool crash courses, expressions docs, UI guide
  - Mermaid diagram support
  - Downloads page with retry and server/web sections
- **Marketing website**:
  - Interactive landing page, downloads, contributing guide
  - Terms of Use, Privacy Policy, Code of Conduct
  - Cloudflare Pages hosting with caching headers
- Touchscreen support for the canvas
- Light variants for 5 popular themes
- Safety checks to prevent resource exhaustion in Pivot/Join/Unpivot
- Custom icon for Join tool

### Changed
- Renamed `backend`/`frontend` to `server`/`studio` throughout
- `backend` directory renamed to `server`
- Contributing guidelines and CLA added

### Fixed
- Viewport state restoration when switching tabs

---

## [v0.8.0-alpha] - 2025-12-20

Introduced the comprehensive theme system and Radix UI component library.

### Added
- 20+ themes with comprehensive token system
- Radix UI primitive component library (menus, checkboxes, selects)
- `tailwindcss-animate` integration
- Platform abstraction layer for Electron/Web
- `ConfigColumnSelector` primitive with multi-select reordering
- Delete button in `ConfigColumnSelector` and `SummarizeConfiguration`
- Tool selection menus for drag-from-socket and right-click canvas

### Changed
- Migrated hardcoded colors to semantic theme tokens (two passes)
- `ConfigSelect` migrated to Radix UI
- System menu bar removed for a cleaner UI
- Tool palette consolidated into a collapsible left pane

### Fixed
- Viewport synchronization with `UIStore`
- Tab drag-and-drop reordering
- Tabs mark dirty on tool move
- Wire management: users can replace connections in-place

---

## [v0.7.0-alpha] - 2025-12-19

Data profiling, new reshape tools, and component reorganization.

### Added
- Data profile viewer with quality metrics and numeric formatting
- Column profiling endpoint (used for pivot safety checks)
- Pivot and Unpivot tools for data reshaping
- Unique tool for deduplication (two output modes)
- Sample tool for row sampling (multiple modes)
- Frequency filtering in the profile viewer

### Changed
- Components reorganized into domain-based directory structure

### Fixed
- Removed arrowheads due to janky rendering (placeholder for future custom implementation)

---

## [v0.6.0-alpha] - 2025-12-19

Caching, parallel execution, and backend code quality improvements.

### Added
- Tool-level result caching with TTL and LRU eviction
- Batch cache close endpoint for efficient shutdown
- Frontend cache eviction on workflow close
- Optional parallel execution for independent tools
- `useToolConfiguration` hook (Phase 2 of frontend contracts)
- Phase 1 socket constants and type contract tests

### Changed
- Extracted `ExecutionPlanner` and `CacheManager` from the monolithic executor

### Fixed
- Pydantic model construction (field names vs. aliases)
- Remaining backend linting errors (ruff auto-fix + manual)
- `SortTool` missing from `register.py` exports
- Console logs replaced with structured logger
- `connectionResolver` block scope for SQLite case

---

## [v0.5.0-alpha] - 2025-12-14

Focus on caching UX, data table polish, SQL connections, and build tooling.

### Added
- Blocking tool cache with clear/manage UI and `force_refresh` support
- Cache bypass toggle in the header
- DataTable enhancements: copy, formatting, sorting, selection
- SQL database connections: connection manager UI, local + server-managed
- Monaco code editor for SQL input configuration
- Support for untested SQL flavors (MySQL, MSSQL, etc.)
- `uv` for backend dependency management and faster builds
- Titanic dataset in multiple formats as test fixtures

### Changed
- Connection resolution extracted from executor to dedicated resolver

### Fixed
- Backend port updated from 8000 to 8001 (dev server + tests concurrently)
- `connectorx` added as hidden import for PyInstaller SQL builds
- `SummarizeConfiguration` cursor issue (memoized `ActionRow`)
- Decimal recognized as numeric in DataTable code editor

---

## [v0.4.0-alpha] - 2025-12-06

Major file format expansion, emission maps, and early build/release pipeline.

### Added
- Excel input/output support (`.xlsx`, legacy `.xls`)
- ODS (OpenDocument Spreadsheet) support
- Apache Avro file format support
- Apache Arrow IPC/Feather support
- JSON/NDJSON data source support
- Row virtualization in DataTable for large datasets
- Cross join support (no keys specified)
- Emission maps for Filter and Formula tools (track changes from defaults)
- Documentation help links in tool configuration UI
- Search and reset options for column configurations
- Lucide icons replacing emoji icons across components

### Changed
- B2 upload process streamlined; removed `latest/` paths

### Fixed
- `joinType` update logic to prevent unnecessary re-renders / freezes
- Multiline expression structure preserved (supports comments)
- `_emit` undefined handling in `FormulaConfiguration`
- DataTable revert for application freeze issue (deferred to future release)

---

## [v0.3.7-alpha] - 2025-12-03

Tooling, testing, and developer experience improvements.

### Added
- Join tool with socket-specific metadata API
- Sort tool with configuration and UI
- Summarize tool with dropdown field actions and aggregation counts
- Audit logging middleware for request/response tracking
- Edge style settings and connection line types
- Copy/paste preserves tool config and sockets
- Cross-platform `dev.py` and `test.py` scripts replacing shell scripts

### Changed
- Build scripts consolidated into single cross-platform `build.py`
- Test suite enhanced with linting, type checking, and tests
- Backend API refactored for socket-specific schema and preview data
- Execution and code generation unified via `expr_builder`
- Outdated docs removed (migrated to docs.sigilweaver.app)

### Fixed
- Comprehensive type annotations added for static analysis
- TypeScript and ruff lint issues resolved
- Wayland compatibility improvements
- Workflow version corrected from 2.0 to 1.0

---

## [v0.3.6-alpha] - 2025-11-30

Large release covering the Formula/Filter visual builders, multi-tab
workflows, caching, and many quality-of-life features.

### Added
- Multi-tab workflow management with drag-and-drop reordering
- Monaco Editor integration for Formula and Filter tools
- Metadata autocomplete for Formula/Filter (method chaining, multi-line)
- `preview_all` endpoint and UI toggle
- Workflow caching with automatic invalidation
- Workflow archival system with structured logging
- Keyboard shortcuts for workflow actions
- Union tool with N-input support and code generation
- Select tool implementation
- Socket tabs sidebar for quick data preview switching
- DataTable: row numbers, formatting, clipboard copy
- Configurable preview row count
- Centralized logging system with configurable levels
- Cross-session state management and credits dialog
- Animation toggle and user preference management on the website

### Changed
- Unified workflow caching with explicit invalidation
- Socket IDs changed from sequential integers to readable strings
- `Export Workflow` removed (functionally equivalent to Save As)

### Fixed
- "Preview All" stuck as "Loading..." due to state issues
- Workflow viewer toggle in Header (long-standing bug)
- Upstream subgraph extraction for single-tool previews
- `ctrl+N` opening two workflows instead of one

---

## [v0.3.5-alpha] - 2025-11-23

First published release. Marks the point where the application was
distributable as a packaged desktop app with automated builds.

### Added
- Core workflow designer with React, TypeScript, and Electron
- Input tool (CSV, Parquet) and Output tool
- Filter and Formula tools with expression support
- Standalone backend executable via PyInstaller
- Electron-managed backend lifecycle with ephemeral token auth
- Build and release workflows (GitHub Actions)
- Backblaze B2 upload pipeline with manifest generation
- `set-version` script for coordinated version bumps
- Parquet input support

### Changed
- Migrated from Dask to Polars as the execution engine

---

## Pre-release history

The following sections cover development before any versioned releases I kept.
Dates are approximate, grouped by milestone rather than by tag.

### v0.3.x development (Oct -- Nov 2025)

Configuration primitives, Zustand migration, backend integration, and
comprehensive testing.

**Added**
- Configuration primitive library: `ConfigFile`, `ConfigBoolean`, `ConfigText`, `ConfigSelect`, `ConfigNumberRange`, `ConfigNumber`, `ConfigKeyValueList`, `ConfigMultiSelect`, `ConfigColumnSelector`
- CSV data source with native file browser and full Polars `read_csv` options
- Backend server: FastAPI skeleton, health check, data source factory, tool registry
- Formula tool implementation with arithmetic, comparison, and string operations
- Output tool for saving data to files
- Python code generation from workflows with syntax highlighting
- Multi-tab workflow management
- Workflow archival system with structured logging
- XXE protection in workflow manager
- Comprehensive test suites (XMLWorkflowManager, WorkflowStore, UIStore, clipboardStore, historyStore, utility functions, hooks)

**Changed**
- Migrated from XML-based state to Zustand-first state management
- Socket IDs changed from UUID4 to 8-char base62 for readability
- Replaced XMLViewer with WorkflowViewer (JSON-based)
- Clipboard management migrated to Zustand store
- Table implementation switched to `@tanstack/react-table`

### v0.2.x development (Sep -- Oct 2025)

Desktop packaging, canvas interactions, and CI/CD foundations.

**Added**
- Copy/paste with clipboard XML for cross-instance support
- Undo/redo history management
- Arrow key movement for selected nodes
- Alignment and distribution tools for selected nodes
- Edge context menu, marquee selection
- `.swwf` file format for workflows
- CI/CD pipeline: GitHub Actions for build, test, lint, type-check
- Release validation (tags must point to `main`)
- Backblaze B2 artifact publishing
- Downloads page on the marketing website

**Changed**
- Centralized menus and extracted clipboard logic into `clipboardStore`
- Build workflows iterated through self-hosted runners, back to GitHub runners

### v0.1.x development (Aug -- Sep 2025)

The initial prototype: canvas, tools, theming, and the marketing website.

**Added**
- React Flow canvas with tool palette, wire connections, cycle detection
- Notification system and data preview panel
- Developer menu with workflow viewer
- Theming system with CSS custom properties and Tailwind integration
- Grid snapping for tool placement
- Resizable configuration panel with Summarize tool aggregation
- Marketing website (sigilweaver.app): landing page, contributing guide, favicon, SEO
- PWA manifest

**Changed**
- Workflow connections renamed from "edges" to "wires"
- Branding consolidated under "Sigilweaver"

---

[v0.12.0]: https://download.sigilweaver.app/releases/v0.12.0/manifest.json
[v0.11.3]: https://download.sigilweaver.app/releases/v0.11.3/manifest.json
[v0.11.2]: https://download.sigilweaver.app/releases/v0.11.2/manifest.json
[v0.11.1]: https://download.sigilweaver.app/releases/v0.11.1/manifest.json
[v0.11.0]: https://download.sigilweaver.app/releases/v0.11.0/manifest.json
[v0.10.2-alpha]: https://download.sigilweaver.app/releases/v0.10.2-alpha/manifest.json
[v0.10.0-alpha]: https://download.sigilweaver.app/releases/v0.10.0-alpha/manifest.json
[v0.10.1-alpha]: https://download.sigilweaver.app/releases/v0.10.0-alpha/manifest.json
[v0.9.0-alpha]: https://download.sigilweaver.app/releases/v0.9.0-alpha/manifest.json
[v0.8.0-alpha]: https://download.sigilweaver.app/releases/v0.8.0-alpha/manifest.json
[v0.7.0-alpha]: https://download.sigilweaver.app/releases/v0.7.0-alpha/manifest.json
[v0.6.0-alpha]: https://download.sigilweaver.app/releases/v0.6.0-alpha/manifest.json
[v0.5.0-alpha]: https://download.sigilweaver.app/releases/v0.5.0-alpha/manifest.json
[v0.4.0-alpha]: https://download.sigilweaver.app/releases/v0.4.0-alpha/manifest.json
[v0.3.7-alpha]: https://download.sigilweaver.app/releases/v0.3.7-alpha/manifest.json
[v0.3.6-alpha]: https://download.sigilweaver.app/releases/v0.3.6-alpha/manifest.json
[v0.3.5-alpha]: https://download.sigilweaver.app/releases/v0.3.5-alpha/manifest.json
