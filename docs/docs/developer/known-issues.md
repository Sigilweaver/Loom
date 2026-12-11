---
sidebar_position: 2
---

# Known Issues

Current limitations, platform quirks, and workarounds.

This is a living document. Things get fixed, new issues appear. Check [GitHub Issues](https://github.com/Sigilweaver/Loom/issues) for the most current list.

---

## Platform-Specific

### Linux

**X11 support**

- **Status**: Not tested, not a priority
- **Workaround**: Use XWayland or native Wayland
- **Notes**: Most modern Linux distros default to Wayland now

### Windows

**SmartScreen warnings on install**

- **Status**: Release builds are signed with Azure Artifact Signing. A new release can still trigger SmartScreen until it builds reputation.
- **Workaround**: Click "More info" then "Run anyway"

**Path length limits**

- **Issue**: Windows has a 260 character path limit (unless registry-enabled)
- **Workaround**: Keep workflow files close to root (e.g., `C:\Data\` not `C:\Users\...\OneDrive\...\`)
- **Notes**: Rare in practice, but affects deeply nested project structures

### macOS

**Gatekeeper and builds you make yourself**

- **Status**: Release builds are signed with a Developer ID certificate, notarized and stapled by CI. Builds you make locally with `scripts/build.py` are not.
- **Workaround**: For a local build, right-click the app, choose Open, then Open again

**Apple silicon and Intel**

- **Status**: Releases include a separate DMG for Apple silicon (arm64) and for Intel (x64) Macs

---

## Tool-Specific

### Filter Tool

**Complex nested expressions**

- **Issue**: Very deeply nested Polars expressions can be slow to validate
- **Workaround**: Break complex filters into multiple Filter tools
- **Notes**: Execution is fine, it's just the real-time validation

### Formula Tool

**No autocomplete for chained methods**

- **Issue**: Autocomplete shows `.str.` methods but not what's after
- **Example**: `pl.col("name").str.` suggests methods, but `pl.col("name").str.contains()` doesn't suggest `.alias()`
- **Workaround**: Refer to Polars docs for method chains
- **Notes**: Monaco autocomplete is tricky to extend

### Join Tool

**Many-to-many join performance**

- **Issue**: Joining two large tables on non-unique keys can explode row count
- **Notes**: This is how joins work, not a bug, but the UI doesn't warn you
- **Future**: Add row count estimates before execution

### Input Tool

**Large file preview delays**

- **Issue**: Opening a multi-GB file takes noticeable time for initial preview
- **Root cause**: Need to scan file for schema inference
- **Workaround**: Be patient, or use smaller sample files during development
- **Notes**: Execution uses lazy evaluation, so the actual pipeline is fast

---

## General

**Undo/redo across tabs**

- **Issue**: Undo history is per-tab, but it can feel disorienting when switching
- **Notes**: This is by design (each tab is independent), but some users expect global undo

**Large workflows (100+ nodes)**

- **Issue**: Canvas performance degrades with very large workflows
- **Root cause**: React re-renders, Xyflow limitations
- **Workaround**: Break large workflows into smaller sub-workflows
- **Future**: Investigate virtualization and rendering optimizations

**Memory usage**

- **Issue**: The bundled Server is a full Python process with Polars, so the Full desktop app uses noticeably more memory than the window alone
- **Peak**: Memory use follows the data. Large joins, sorts and other blocking tools can use a lot of it
- **Notes**: The Client build runs no Server, so its memory use is the system webview's

---

## Browser Mode

Studio also runs in a browser (the web build and `bun run dev`), with limitations:

**No native file access**

- **Issue**: Browser security prevents reading/writing local files
- **Workaround**: File picker works, but paths may not resolve correctly
- **Notes**: Use the desktop app for local files

**No backend bundling**

- **Issue**: Browser mode connects to a separate backend process
- **Notes**: Fine for UI development, not for testing full workflows

---

## Reporting New Issues

When reporting issues:

1. **Check existing issues** first
2. **Include environment**: OS, version, architecture (x64/ARM)
3. **Steps to reproduce**: What exactly you did
4. **Expected vs actual**: What should have happened vs what did
5. **Workflow file**: If relevant, attach (sanitize sensitive data first)
6. **Logs**: Start the desktop app from a terminal and copy its output. Studio's **Network Logs** tab shows requests to the Server

Good bug reports get fixed faster.

---

## Security Notes

**Workflow trust boundaries**

- Formula and Filter expressions use a restricted Polars namespace. File and network readers, Python callables and disallowed attribute chains are rejected before evaluation.
- On a single-user desktop, the workflow author controls the machine. Native file access still requires an open/save dialog grant; use trusted workflows and keep backups.
- In Hub mode, workflow authors are untrusted relative to the Server. Expressions must not bypass Hub-issued connection or file grants. Use Hub file-access mode and restricted database accounts on Servers you control.
- The expression sandbox does not isolate the whole Server process or guarantee resource isolation. See the [Security Model](../admin/security.md#expressions-and-code) for the limits.

**Data stays local**

- Desktop processing runs on the local Server; Hub workflows run on the selected Server.
- Database connections and configured AI providers can receive requests and data. AI use sends workflow context and sample data to that provider.
- **Your data, your responsibility**: Back it up, secure it appropriately

---

Next: Return to [Developer Guide](./) or explore [Architecture](./architecture/overview).
