---
sidebar_position: 6
---

# Architectural Decisions

This page outlines why I made different decisions throughout Sigilweaver Loom's development. Some of these are documented because I did it the "wrong" way first and discovered a better approach. Others are just refined versions of my most significant Architecture Decision Records (ADRs). I'm not claiming these are objectively correct choices - just deliberate tradeoffs made with specific goals in mind.

None of this was ever set in stone, and it still isn't. Things change, needs change, stacks change. About four months into development, I discovered FlowFile - a similar visual data pipeline tool built with Polars. Honestly, I probably wouldn't have started Sigilweaver Loom if I'd known it existed beforehand. But I'm glad I didn't. Starting fresh meant I had to carefully consider every decision: what stack to use, how I wanted things to work, what the software should support long-term. That deliberate process shaped the architecture in ways that copying wouldn't have.

Every decision here could be revisited as the project grows.

## Why Monorepo?

**Decision**: Keep all components in a single repository.

**Context**: Many projects split components into separate repos for "separation of concerns." But separate repos create real problems:
- Version compatibility becomes a coordination problem
- "Which backend version works with frontend v2.3.1?" is a real question people ask
- CI/CD has to coordinate across repos
- Contributors have to clone multiple repos and keep them in sync

**What's in the monorepo**:
- **Server**  -  Python/FastAPI data processing engine
- **Studio**  -  React visual workflow designer with a Tauri desktop shell
- **Hub**  -  Multi-user orchestration platform (FastAPI backend + React frontend)
- **Docs**  -  Docusaurus documentation site

These components are tightly integrated. Hub imports Server's workflow execution logic. Studio and Hub share UI patterns and the `.swwf` file format. Docs references code examples from all components. When the workflow schema changes, everything needs to update together.

**Tradeoff**: The monorepo is larger and mixes languages (Python, TypeScript and Rust for the desktop shell). Some tooling (like language servers) can get confused. Cloning is heavier.

**Result**: One repo, one clone, one version. A single commit can update the workflow schema, the server that executes it, the studio that designs it, the hub that orchestrates it, and the docs that explain it - all atomically. `git checkout v1.0.0` gives you everything you need.

---

## Why Electron? (superseded)

**Status**: Superseded by [Tauri is the only desktop shell](#tauri-is-the-only-desktop-shell). Electron is removed in v0.13.0.

**Original decision**: Use Electron for the desktop shell, with Tauri as a secondary build target.

**Original reasons**: Electron delivered desktop apps on all three platforms from one TypeScript codebase. Its `safeStorage` encryption and NSIS installer were mature. At the time, Tauri's secure storage was not at parity and its `.msi` installer asked for admin rights even for a per-user install. Studio's platform adapter (`src/platform/`) kept shell-specific code behind one interface, so the shell could be swapped later.

---

## Tauri is the only desktop shell

**Decision**: Ship Studio as a Tauri app only. There is no Electron build.

**Context**: For several releases Studio had two desktop shells. Both had to be built, tested and kept at parity, and the Tauri crate once went 19 days without compiling because nothing in CI built it (#102). The platform adapter already had a complete Tauri implementation, so removing Electron was mostly deletion.

**Reasons**:
- **Credentials go to the OS keychain directly.** The Tauri shell stores connection passwords with the `keyring-core` stores (`studio/tauri/src/commands/credentials.rs`). Electron's `safeStorage` encrypted a blob that `electron-store` then wrote to disk.
- **A smaller shell.** Tauri uses the system webview instead of shipping Chromium. The bundled Server is still the largest part of a Full build.
- **A Rust command layer.** Native access is a short list of Tauri commands (settings, files, credentials and the credential proxy in `studio/tauri/src/lib.rs`). File commands only touch paths picked in a native dialog, and the credential proxy injects database credentials on the way to a Server on this computer, so the renderer never holds them.
- **One instance at a time.** `tauri-plugin-single-instance` focuses the running window when the app is launched again.
- **The Server stops with the app.** The Full build starts the bundled Server in its own process group on Linux and macOS and in a job object on Windows (`studio/tauri/src/commands/backend.rs`), so the whole process tree stops together. A Server left behind by a crash or force-quit is stopped on the next launch.
- **The previous blockers are gone.** Windows builds use a per-user NSIS installer (`installMode: currentUser` in `studio/tauri/tauri.conf.json`), not `.msi`.

**Tradeoff**: Rust is slower to iterate on than TypeScript, and the system webview differs between platforms (WebKitGTK on Linux, WebKit on macOS, WebView2 on Windows), so a rendering bug can show up on one platform only. Settings and saved client connections from the Electron builds were not migrated and have to be entered again.

**Result**: `release.yml` builds Full and Client installers with `build-studio-tauri.yml`, and every build is launched by `scripts/smoke_desktop.py` on Linux, Windows and macOS. See [Packaging](../building/packaging.md).

---

## Why Python Server?

**Decision**: Write the data processing server in Python.

**Context**: Go, Rust, and C++ would technically be faster. I know moderate Rust and some Go/Zig. But:
- **Python has excellent data tooling.** Polars, Pandas, FastAPI, Pydantic. The ecosystem is unmatched.
- **PyInstaller works.** Bundling Python into a standalone executable is solved.
- **Iteration speed matters.** The server still evolves quickly. The gap from idea to working code is shortest in Python. That velocity compounds.

**Tradeoff**: Slower execution than compiled languages. But Polars does the heavy lifting in Rust anyway, so Python is mostly orchestration.

**Future**: If performance becomes a bottleneck, the tool execution layer could be rewritten in Rust with Python bindings. The API contract wouldn't change.

---

## Why Polars?

**Decision**: Use Polars as the dataframe library, not Pandas.

**Context**: Pandas is the standard. Everyone knows it, most tutorials use it, I've used it for years, and Stack Overflow has a decade of Pandas answers.

**Polars was the obvious choice**:
- **Lazy evaluation philosophy.** "Why compute things if you're going to immediately throw them away?" This isn't just a feature - it's the right way to think about data pipelines. Polars makes it the default.
- **Blazing fast.** Written in Rust, uses all available cores automatically.
- **Cleaner syntax.** The API is more consistent and honestly easier to pick up than Pandas or Dask. Less "there are 5 ways to do this" confusion.
- **Memory efficient.** Lazy evaluation means we only load what we need for previews.
- **The natural evolution.** Polars is what Pandas/Dask should have become. It's the new age of dataframe libraries.

**Alternatives considered**:
- **Spark**: Too heavy. Requires JVM, cluster setup overhead. Not feasible for a desktop tool.
- **Dask**: Good for scaling Pandas, but still inherits Pandas' API quirks.
- **DuckDB**: Considered for SQL predicate pushdown. Polars may add this capability - when they do, it'll be the undisputed king of data engineering/science tooling.

**Future upside**: Polars is pushing into geospatial. Those with supply chain experience know that geospatial is one of the areas data science desperately needs better tooling. Polars following that path is a good sign.

**Tradeoff**: Smaller community, fewer tutorials, some operations need relearning. Most data scientists will need to learn Polars idioms. Worth it.

---

## Why FastAPI?

**Decision**: Use FastAPI for the REST API.

**Alternatives considered**: Flask, Django REST Framework, Starlette

**FastAPI wins because**:
- **Async by default.** Matches the async tool execution model.
- **Pydantic integration.** Request/response validation is automatic.
- **Auto-generated OpenAPI docs.** `/docs` gives you interactive API documentation for free.
- **Type hints everywhere.** Catches errors at development time, not runtime.

**Tradeoff**: Slightly more opinionated than Flask. But I feel the opinions are good ones.

**On rewriting Server in another language**: Probably never worth it. The heavy lifting is done by libraries - primarily Polars, which is already Rust. Python is orchestration glue. Rewriting orchestration in Go or Rust would be a lot of work for minimal performance gain.

---

## Why Studio/Server Split?

**Decision**: Studio (UI) and Server (data processing) are separate processes communicating over HTTP.

**Alternative**: Run Polars in the browser via WASM, or use in-process Python (like PyScript).

**Reasons for the split**:
- **Security.** Studio runs in a browser context. Server can access the filesystem, run arbitrary code (Formula tool), etc. Isolation is appropriate.
- **Performance.** Polars' Rust implementation doesn't run in WASM efficiently. Native execution is faster.
- **Debuggability.** I can test Server independently with curl. I can test Studio with mock data.
- **Hub was always the plan.** I knew from day one that I wanted a multi-user orchestration layer. There's a serious gap in sensitive data science environments - government, enterprise, military - for zero-trust architecture. Code review isn't enough; you need infrastructure that enforces isolation. The Studio/Server split made Hub possible without rearchitecting.

**Tradeoff**: Latency for API calls (negligible for local). Complexity of two processes.

---

## Why Zustand?

**Decision**: Use Zustand for frontend state management.

**Alternatives considered**: Redux, MobX, Jotai, React Context

**Zustand wins because**:
- **Minimal boilerplate.** Define a store in 10 lines, not 50.
- **No providers.** Just import and use.
- **Immer middleware.** Immutable updates with mutable syntax.
- **Devtools.** Full state inspection in browser.

**Tradeoff**: Less structure than Redux. For a small team (me), this is fine. For a large team, Redux's ceremony might be worth it.

---

## Why Xyflow?

**Decision**: Use Xyflow (React Flow) for the visual canvas.

**Context**: Xyflow is purpose-built for node-based editors. It's React-native (nodes are just components), has good defaults for panning/zooming/selection, and is actively maintained. For my stack, there wasn't really a close second choice.

**Tradeoff**: Commercial license for some features. Open source version is sufficient for Sigilweaver Loom.

---

## Why .swwf Files?

**Decision**: Workflows are saved as `.swwf` JSON files.

**Context**: I actually started building this with XML. It seemed like the "proper" format for structured documents. That was a mistake. I spent more time fighting XML parsing and schema validation than building features. Switching to JSON meant I could just use `JSON.stringify()` and `JSON.parse()`, leverage Zustand's state directly, and move on.

The switch paid off immediately: files are human-readable (debug by opening in a text editor), diffable (Git shows what changed), and require zero serialization libraries.

The `.swwf` extension is arbitrary branding. It's just JSON with a custom extension so the OS associates it with Sigilweaver Loom.

**Tradeoff**: Larger file sizes than binary, no built-in compression. For workflows (kilobytes), this is irrelevant.

---

## Why Desktop-First?

**Decision**: Build a desktop application, not a web app.

**Context**: Web apps are easier to deploy, update automatically, work on any device. Why build a desktop app?

**Reasons**:
- **File access.** Data science means local files: CSVs, Parquets, databases. Web apps struggle here.
- **Performance.** Native file dialogs, native process spawning, no browser sandboxing.
- **Privacy.** Your data stays on your machine. No cloud services required.
- **Offline.** Works without internet.

**Tradeoff**: Harder to update (need auto-update mechanism), platform-specific bugs, larger download.

---

## Summary

| Decision | Tradeoff | Why It's Worth It |
|----------|----------|-------------------|
| Monorepo | Mixed languages, heavier clone | Atomic updates across all components |
| Tauri desktop shell | Rust command layer, per-platform webviews | OS keychain, smaller shell, one shell to maintain |
| Python Server | Slower than compiled | Fastest iteration, unmatched data ecosystem |
| Polars | Smaller community | Lazy eval, speed, memory efficiency |
| Studio/Server split | HTTP overhead | Security, debuggability, Hub flexibility |
| Desktop-first | Harder updates | File access, privacy, offline |

Every decision here could be revisited as the project grows. The goal is shipping something useful, not achieving architectural purity.

---

Next: [Contributing Workflow](../contributing/workflow) to learn how to propose and submit changes.
