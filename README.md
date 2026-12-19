# Sigilweaver Loom

[![CI](https://github.com/Sigilweaver/Loom/actions/workflows/ci.yml/badge.svg)](https://github.com/Sigilweaver/Loom/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE.md)
[![Docs](https://img.shields.io/badge/docs-sigilweaver.app-blue.svg)](https://sigilweaver.app/loom/docs/)

A visual data pipeline tool built on [Polars](https://pola.rs). You build a
workflow by wiring tools together on a canvas, preview the data at any step,
and run it on your own machine or on a server you host. Loom is a hobby
project.

If Sigilweaver Loom is useful to you, starring the repo helps other people find it.

Documentation: [sigilweaver.app/loom/docs](https://sigilweaver.app/loom/docs/)

## Components

| Component | What it is |
| --------- | ---------- |
| **Studio** (`studio/`) | The workflow designer. React, as a Tauri desktop app or a static web build. |
| **Server** (`server/`) | The execution engine. A FastAPI service that runs workflows with Polars. |
| **Hub** (`hub/`) | Optional, for teams: users, roles, shared connections, workflow storage, schedules and an audit log. FastAPI, PostgreSQL and a React web app. |

Studio and a Server are enough for one person. The Full desktop app bundles a
Server and starts it for you. Hub adds shared storage, scheduling and access
control on top.

## Status

Loom is pre-release. The last release is v0.12.0. v0.13.0 is not released
yet. Expect breaking changes to the workflow format, configuration and APIs
before v1.0.

What works: building, previewing and running workflows in Studio; reading
CSV, Parquet, IPC, JSON and NDJSON, Excel, ODS, Avro, QVD and YXDB files and
PostgreSQL, MySQL, SQL Server and SQLite databases; Hub users, roles,
connections, schedules, workflow version history and the audit log; an
optional AI assistant that edits the canvas.

What is partial:

- Studio opens and saves Hub workflows (Open from Hub, Save to Hub), but
  folders, tags and version history are managed in the Hub web app.
- Self-hosting is Docker Compose only (`docker/`). There are no Helm charts or
  Kubernetes manifests.
- Hub runs as one process. Live execution updates are kept in memory, so more
  than one replica is not supported.
- Local AI models such as Ollama and LM Studio need one step: in the desktop
  app, allow the model server's address under Settings -> AI (the app restarts
  its built-in Server). A Server you run yourself reaches them only if its
  operator lists them in `AI_ALLOWED_PRIVATE_UPSTREAMS`.
- Database, Excel, ODS, Avro and plain JSON inputs are read fully into memory
  instead of lazily. YXDB files are scanned lazily when a workflow runs, but
  the file preview reads the whole file.
- Docker images are built for amd64 only.

The [roadmap](https://sigilweaver.app/loom/docs/roadmap) and the Known issues
section of the [changelog](CHANGELOG.md) have more.

## Install

Installers for the latest release are on the
[downloads page](https://sigilweaver.app/loom/downloads). Each comes as
**Full** (with a bundled Server) and **Client** (connects to a Server or Hub
you run). From v0.13.0 the desktop app is built with Tauri: AppImage, deb and
rpm for Linux, an NSIS installer for Windows, and a DMG each for Apple silicon
and Intel Macs. v0.12.0 and earlier were Electron builds.

To self-host a Server and Hub, follow the
[deployment guide](https://sigilweaver.app/loom/docs/admin/deployment).

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) and the
[developer guide](https://sigilweaver.app/loom/docs/developer/getting-started).
In short:

```bash
./scripts/dev.py    # Server, Studio in the browser, and Hub
./scripts/test.py   # tests for the components you changed
```

Component notes: [studio/](studio/README.md), [server/](server/README.md),
[hub/](hub/README.md).

## License

AGPL-3.0. See [LICENSE.md](LICENSE.md).

Contributors sign a CLA that assigns copyright to Sigilweaver Holdings LLC.
The assignment reverts to the contributor under the conditions in
[CLA.md](CLA.md), for example if the project stops being open source. See
[CONTRIBUTING.md](CONTRIBUTING.md).
