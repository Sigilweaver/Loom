---
sidebar_position: 2
---

# Packaging

How the Studio desktop installers are built. The sources of truth are `scripts/build.py`, `studio/tauri/tauri.conf.json`, `studio/tauri/tauri.conf.full.json`, `.github/workflows/build-server.yml` and `.github/workflows/build-studio-tauri.yml`.

## Overview

Studio ships as a Tauri app in two variants:

- **Full**: bundles the Server as a folder of files and starts it on launch. Users do not need Python installed.
- **Client**: no Server. It connects to a Server or Hub you run.

A Full build has three steps:

1. **Server**: PyInstaller turns the Server into a one-folder build, `server/dist/loom-server/` (`server/sigilweaver.spec`).
2. **Staging**: `scripts/build.py` copies that folder to `studio/tauri/binaries/loom-server/`.
3. **Studio**: `tauri build` builds the web assets (`bun run build:web`), compiles the Rust shell and writes the installers.

A Client build skips the first two steps.

## Quick build

```bash
# From the repository root
./scripts/build.py                # Full build
./scripts/build.py --client       # Client build
./scripts/build.py --server-only  # Server folder only
./scripts/build.py --studio-only  # Studio only, using an existing server/dist
./scripts/build.py --clean        # Remove server/build, server/dist, studio/dist and the staged server first
```

You need uv, Bun and the Rust toolchain. `build.py` reads the host target triple from `rustc -vV`. On Linux, Tauri also needs the WebKitGTK development packages; the "Install Linux dependencies" step in `build-studio-tauri.yml` lists them.

PyInstaller and Tauri both build for the machine they run on. There is no cross-compilation: build on each operating system and CPU architecture you want an installer for. CI does exactly that.

## Full vs Client

The variant is chosen at compile time:

- The Full build runs `bun run build:tauri:full`, which is `tauri build --features bundled-server -c tauri/tauri.conf.full.json`. The `bundled-server` Cargo feature turns on the code that starts the Server, and `tauri.conf.full.json` adds the `binaries/loom-server` folder to `bundle.resources`, installed as `loom-server/` in the app's resource directory. The app refuses to start when the feature and the config disagree.
- The Client build runs `bun run build:tauri`, which uses the base config with no server.

`build.py` always passes `--target <host triple>`, so the output lands in `studio/tauri/target/<triple>/release/bundle/`.

## Output

| Platform | Bundle | Directory |
| -------- | ------ | --------- |
| Linux | AppImage, deb, rpm | `bundle/appimage/`, `bundle/deb/`, `bundle/rpm/` |
| Windows | NSIS installer (per-user install) | `bundle/nsis/` |
| macOS | `.app` and DMG | `bundle/macos/`, `bundle/dmg/` |

The bundle targets are listed in `bundle.targets` in `tauri.conf.json`. The app identifier is `com.sigilweaver.loom-studio` and the minimum macOS version is 10.15.

A pre-release version such as `1.0.0-rc.1` is valid for every bundle except rpm. On Linux, `build.py` then compiles once, packages the deb and AppImage with the real version, and packages the rpm with the pre-release moved into the release field (`1.0.0-0.rc.1`).

## How the Full build runs the Server

`studio/tauri/src/commands/backend.rs` manages the bundled Server:

1. On launch, it stops a Server left behind by an earlier crash or force-quit. It only stops a process named `loom-server`, and never while another app instance runs.
2. It starts `loom-server/loom-server` (`.exe` on Windows) from the app's resource directory, in its own process group (Linux and macOS) or job object (Windows). The environment sets `AUTH_MODE=ephemeral`, a random `SESSION_TOKEN`, and writable `ARCHIVE_PATH`, `AUDIT_PATH`, `CACHE_PATH` and `CONNECTION_STORE_PATH` under the app's data directory.
3. It polls `GET /api/health/` on port 25811 until the Server answers. If the Server is missing or does not answer within 45 seconds, the app shows an error dialog and exits.
4. On exit, it sends `SIGTERM`, waits up to 10 seconds for in-flight work, then kills the process group. On Windows the job object is terminated.

A Full build skips the Server when **Auto-start bundled server** is turned off in Studio's settings (`backend.autoStart`). Development runs (`tauri dev`) and Client builds never start a Server.

## The Server folder

`server/sigilweaver.spec` is the PyInstaller spec. It makes a one-folder build: `server/dist/loom-server/` holds the `loom-server` executable (`loom-server.exe` on Windows) and an `_internal/` folder with Python and the libraries. `build.py` stages the whole folder. A one-folder build starts without first unpacking itself to a temporary folder, and each library in it can be signed where it ships. PyInstaller cannot see dynamic imports, so add a missing module to `hiddenimports` in the spec.

The app looks for the Server in its resource directory:

| Platform | Installed at |
| -------- | ------------ |
| Linux (deb, rpm) | `/usr/lib/Sigilweaver Loom/loom-server/` |
| Linux (AppImage) | `usr/lib/Sigilweaver Loom/loom-server/` inside the image |
| Windows | `loom-server\` in the install folder |
| macOS | `Contents/Resources/loom-server/` in the app |

`build-server.yml` builds the same folder in CI for Linux, Windows, macOS on Apple silicon and macOS on Intel. It packs each into `loom-server.tar`, so executable bits and links survive, and uploads them as the `server-linux`, `server-win`, `server-mac-arm64` and `server-mac-x64` artifacts. `build-studio-tauri.yml` unpacks the tar before the Studio build.

## Code signing

Signing happens in CI when the `sign` input is set. `release.yml` sets it.

- **Windows**: `build-server.yml` signs the Server exe, and `build.py --windows-sign` signs the staged copy again with `scripts/sign-windows.ps1` (Azure Artifact Signing). It also hands that script to Tauri as `bundle.windows.signCommand`, so Tauri signs the app exe and the installer. The job then checks every signature.
- **macOS**: `build-server.yml` signs every Mach-O file in the Server folder (the executable, Python and each extension library) with the Developer ID certificate, the hardened runtime and a timestamp, the executable last and with `studio/tauri/entitlements.plist`, then notarizes the folder. Tauri then signs the app with the same certificate and entitlements, sealing the Server folder as a resource, and notarizes and staples the app. A follow-up step staples again with retries. The smoke test checks `codesign` (the app, its executables and the Server executable), the stapled ticket and Gatekeeper (`spctl`).
- **Linux**: packages are not signed.

The secrets and environments are described in `.github/workflows/README.md`.

## Testing a build

`scripts/smoke_desktop.py` launches a built app and checks how it starts and stops:

```bash
./scripts/build.py
python scripts/smoke_desktop.py \
  --app studio/tauri/target/<triple>/release/sigilweaver-loom-studio \
  --check basic --check kill --check second-instance
```

Add `--client` for a Client build. On Linux without a display, run it under `xvfb-run -a`. The checks are a normal stop, recovery after a force-quit, a second launch while the first is running and (Linux, Full build only) shutdown with a request in flight. CI runs it against the built binary and against each installed layout: the AppImage, the deb in a clean Ubuntu container, the app inside the DMG and the silently installed NSIS build.

The smoke test does not exercise the UI. Before a release, also open a CSV file, run a workflow and check that the output is written.

## Troubleshooting

**`Server executable not found`.** Build the Server first (`./scripts/build.py --server-only`), or run a Full build without `--studio-only`.

**The app shows "The Loom server could not start".** The Server folder is missing, the Server exited early, or it did not answer within 45 seconds. The screen gives the reason and, under **Server output**, the Server's last 200 lines; **Copy details** copies both, and **Retry** stops any leftover Server and starts it again. For the shell's own `[Backend]` log lines as well, run the app from a terminal.

**`hdiutil` fails with "Resource busy" on macOS.** `build.py` already retries the macOS build up to three times. If it still fails, run it again.

---

Next: [Releasing](./releasing) for CI/CD and distribution.
