---
sidebar_position: 5
title: Hub Architecture
---

# Hub Architecture

Hub is the platform for team deployments. It manages accounts and roles, shared connections, workflow storage, schedules and an audit log, and it authorizes what Servers do on a user's behalf. Hub is in **open beta**. See [Hub Open Beta](../../admin/hub-beta.md) for its limits.

## Technology stack

| Layer | Technology | Why |
| ----- | ---------- | --- |
| Backend | FastAPI | Async, OpenAPI docs, dependency injection |
| Database | PostgreSQL with SQLAlchemy 2.0 (async) | ACID, migrations with Alembic |
| Scheduling | APScheduler (in process) | Cron schedules without another service |
| Frontend | React with Vite and Zustand | Same patterns as Studio |
| Password hashing | Argon2id | Memory-hard hashing |
| Credential encryption | Fernet (`cryptography`) | Authenticated symmetric encryption |

## Directory structure

```
hub/
|-- backend/
|   |-- app/
|   |   |-- main.py               App, startup checks, background tasks
|   |   |-- config.py             Settings (environment variables)
|   |   |-- api/
|   |   |   |-- dependencies.py   CurrentUser, RequireUser, RequireAdmin, RequireAuditor
|   |   |   `-- v1/routes/        auth, users, groups, grant_groups, connections,
|   |   |                         servers, workflows, executions, schedules,
|   |   |                         capabilities, internal, audit, health
|   |   |-- db/
|   |   |   |-- models.py         SQLAlchemy models
|   |   |   `-- migrations/       Alembic versions
|   |   |-- domain/
|   |   |   |-- auth/             passwords, roles, sessions, server-token store
|   |   |   |-- capabilities/     Issues Server tokens
|   |   |   |-- connections/      Encrypted store, health poller
|   |   |   |-- servers/          Server client, health poller
|   |   |   |-- workflows/        File store, parser, revisions
|   |   |   |-- executions/       Service, in-memory event broker
|   |   |   |-- schedules/        Scheduler and service
|   |   |   |-- artifacts/        Content-addressed output storage
|   |   |   `-- audit/            Hash-chained audit events
|   |   `-- middleware/           Rate limiting
|   |-- scripts/                  Dev seed scripts
|   `-- tests/
`-- frontend/
    `-- src/
        |-- pages/                User pages, plus pages/admin/ for administrators
        |-- components/           Layout, route guards, schedule builder
        |-- api/client.ts         API client
        `-- state/                Auth and settings stores
```

## API

All routes are under `/api/v1`. `GET /api/v1/health` and `GET /api/v1/health/ready` need no authentication. Every other route needs a session, except registration of the first account (which needs the setup token instead) and login. Interactive docs are served at `/docs`.

A session token reaches the Hub in one of two ways, chosen by `session_mode` on `POST /auth/login` (and first-run `POST /auth/register`):

- `bearer` (default, used by Studio and scripts): the token is returned in `access_token` and sent as `Authorization: Bearer <token>`.
- `cookie` (used by the Hub web app): the token is set in the `loom_hub_session` cookie (`HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api`) and `access_token` is null. A second, script-readable cookie, `loom_hub_csrf`, holds an HMAC of the session token under `SESSION_SECRET`. Requests authenticated by the cookie with a method other than `GET`, `HEAD` or `OPTIONS` must send that value in `X-CSRF-Token`, or get 403. `POST /auth/logout` clears both cookies.

When a request carries both, the `Authorization` header wins. See `app/domain/auth/cookies.py`.

Scripts can instead send a personal API token (`lhub_...`) as a bearer token. Tokens are created at `POST /auth/tokens` and stored as SHA-256 hashes in `api_tokens`; a `read` token may only use `GET`, `HEAD` and `OPTIONS`. Routes that manage the account itself (`PATCH /auth/me`, `/auth/sessions`, `/auth/tokens`) depend on `SignedInUser` and refuse API tokens. See `app/domain/auth/api_tokens.py`.

With `OIDC_ISSUER` set, people can also sign in with an OpenID Connect provider: `GET /auth/oidc/login` sends the browser to the provider with `state`, `nonce` and a PKCE challenge kept in a signed `loom_hub_oidc` cookie, and `GET /auth/oidc/callback` exchanges the code, verifies the ID token with joserfc against the provider's key set, finds the account by `users.oidc_subject` (`issuer|sub`) and starts an ordinary cookie session. See `app/domain/auth/oidc.py` and `app/api/v1/routes/oidc.py`.

| Resource | Routes | Roles |
| -------- | ------ | ----- |
| Auth | `/auth/register`, `/auth/login`, `/auth/logout`, `/auth/me`, `/auth/status`, `/auth/sessions`, `/auth/tokens`, `/auth/oidc/*` | Public, then any user |
| Users | `/users` and `/users/{id}` (with `/groups`) | Auditor reads, Admin writes (within role rules) |
| User groups | `/groups`, `/groups/{id}/members`, `/groups/{id}/grant-groups` | Auditor reads, Admin writes |
| Grant groups | `/grant-groups`, `/grant-groups/{id}/connections`, `/grant-groups/{id}/user-groups` | Auditor reads, Admin writes |
| Connections | `/connections`, `/connections/{id}/check`, `/connections/test` | Admin |
| Servers | `/servers`, `/servers/{id}/refresh`, `/servers/{id}/groups` | Admin writes, Auditor reads, self-registration by secret |
| Workflows | `/workflows`, `/workflows/{id}/content`, `/download`, `/revisions`, `/diff` | User owns, Admin deletes, Auditor reads |
| Executions | `/executions`, `/executions/stream`, `/executions/{id}/cancel`, `/artifacts`, and auditor-only `/record`, `/code`, `/plans`, `/connections`, `/logs` | User creates and reads own |
| Schedules | `/schedules`, `/schedules/{id}/toggle`, `/schedules/{id}/trigger` | User owns |
| Capabilities | `POST /capabilities/token` | Any authenticated user |
| Internal | `POST /internal/authorize` | Servers (by their `auth_token`) |
| Audit | `/audit/events`, `/audit/verify` | Auditor and above |

## Permission model

Access to connections flows one way:

```
Users -> User Groups -> Grant Groups -> Connections
```

```mermaid
flowchart LR
    User -->|user_groups| Group
    Group -->|user_group_grant_groups| GrantGroup
    GrantGroup -->|grant_group_connections| Connection
```

| Table | Purpose |
| ----- | ------- |
| `users` | Accounts, with a role |
| `groups` | User groups |
| `user_groups` | Junction: users and groups |
| `grant_groups` | Reusable permission bundles |
| `user_group_grant_groups` | Junction: groups and grant groups |
| `grant_group_connections` | Junction: grant groups and connections |
| `connections`, `connection_databases`, `connection_filesystems` | Connection metadata and type-specific settings, with encrypted credentials |
| `servers`, `server_groups` | Registered Servers, and which groups can see them |
| `workflows`, `workflow_revisions` | Workflow metadata, and stored revisions |
| `executions`, `execution_records`, `execution_artifacts` | Runs, their audit records and stored outputs |
| `schedules` | Cron schedules |
| `sessions`, `server_tokens` | Login sessions, and Server tokens when `TOKEN_STORE_BACKEND=postgres` |
| `audit_events` | The hash-chained audit log |

A single audit path answers "why can user X use connection Y?". Grant groups cannot contain grant groups or users, so cycles are impossible. Assignments are made from the user-group side only. The grant-group side shows them read-only.

### Roles

`domain/auth/roles.py` defines `owner`, `admin`, `auditor` and `user` with a hierarchy. Route dependencies in `api/dependencies.py`:

| Dependency | Allows |
| ---------- | ------ |
| `CurrentUser` | Any valid session |
| `RequireAuditor` | Owner, Admin, Auditor |
| `RequireAdmin` | Owner, Admin |
| `RequireUser` | The `user` role only (not Admin or Owner) |

```python
@router.post("/grant-groups")
async def create_grant_group(
    request: GrantGroupCreate,
    admin: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
): ...
```

`can_manage_role` and `can_assign_role` implement who may create, edit and delete whom. See [Roles and Permissions](../../admin/roles.md).

## Authorization flow

Studio requests a token at `POST /capabilities/token`. `CapabilityIssuer` picks an online Server, creates an opaque token in the token store (`memory` or `postgres`) with the user ID, the Server ID and a TTL, and returns it with the Server's endpoint. When the Server calls `POST /internal/authorize`, Hub authenticates the Server by its `auth_token`, atomically consumes the token, checks the user's grants for every requested connection, resolves the credentials and file paths, and writes an audit event. See [Component Relationships](./component-relationships.md).

## Background work

Everything below runs inside the Hub process, started in the app's lifespan hook in `main.py`:

| Task | Does |
| ---- | ---- |
| Server health poller | Checks every Server each `SERVER_POLL_INTERVAL_SECONDS`, with backoff and an offline threshold |
| Connection health poller | Tests every connection about hourly |
| Scheduler | APScheduler polls due database occurrences every second; a schedule row lock serializes occurrence advancement and execution insertion, and a unique `(schedule_id, scheduled_for)` index allows one execution per occurrence |
| Session cleanup | Deletes expired sessions in batches |
| Token store cleanup | Drops expired in-memory tokens |
| Execution dispatcher | Claims queued executions from PostgreSQL with `FOR UPDATE SKIP LOCKED` (up to `EXECUTION_MAX_CONCURRENT`), runs each under a lease refreshed every 15 seconds, and sweeps expired leases at startup and every 30 seconds |
| Event broker | In-memory fan-out of execution events to Server-Sent Events clients |

Executions and schedule occurrences are a queue in PostgreSQL that every Hub process works from, with no leader. Queued work survives a restart, a run is sent to a Server by one process at most, and a run whose process stopped is recovered when its lease expires. See [Hub Execution Dispatch](./hub-execution.md). The in-memory event broker and the default in-memory token store are the parts that still assume one process.

## Frontend

The Hub frontend is a Vite React app served by the backend in production (`STATIC_FILES_PATH`). Users see Home, Workflows, Executions and Schedules. Auditors and above see an admin area.

| Page | File |
| ---- | ---- |
| Dashboard | `pages/admin/DashboardTab.tsx` |
| Activity | `pages/admin/ActivityTab.tsx` |
| Audit Log | `pages/admin/AuditTab.tsx` |
| Servers | `pages/admin/ServersTab.tsx` |
| Users, User Groups, Grant Groups | `UsersTab.tsx`, `GroupsTab.tsx`, `GrantGroupsTab.tsx` |
| Connections | `pages/admin/ConnectionsTab.tsx` |
| Settings | `pages/admin/SettingsPage.tsx` (a placeholder) |

`api/client.ts` re-exports typed endpoint functions from resource modules in `api/`. `state/authStore.ts` keeps the session. There are three themes (Sigilweaver, Dark and Light) driven by semantic CSS variables.

## Testing

Backend tests are in `hub/backend/tests/`, grouped by area: authentication and roles, connections and permissions per role, servers, workflows, schedules, executions, artifacts, the token store, rate limiting and health polling.

```bash
cd hub/backend
uv run pytest -v
uv run pytest tests/test_grant_group_permissions.py -v
```

The backend tests need PostgreSQL on port 25801 (set `HUB_TEST_DB_PORT` for another port). They drop and recreate every table in the `sigilweaver_loom_hub_test` database, so two runs at the same time, from two checkouts for example, must each set their own `HUB_TEST_DB_NAME`.

Frontend tests use Vitest: `cd hub/frontend && bun run test`. `./scripts/test.py --hub` runs both, plus lint and type checks.

A typical permission test creates a user, a group, a grant group and a connection, links them, and asserts that the user can list the connection through that path and not without it.
