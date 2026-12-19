---
sidebar_position: 11
title: Security Model
---

# Security Model

What Hub protects, how, and where the limits are. Read this before you put real credentials into Hub.

:::note Pre-1.0
Loom has not had an external security audit, and parts of the security design are still being hardened. This page describes how things work today. It does not promise more than that. Report vulnerabilities as described in [SECURITY.md](https://github.com/Sigilweaver/Loom/blob/main/SECURITY.md).
:::

## The main idea

**Users never receive database credentials.** Credentials for Hub connections live in Hub, encrypted. A Server receives them only while it is handling a request that a user is entitled to make.

## How a Hub-mode request works

```mermaid
sequenceDiagram
    participant Studio
    participant Hub
    participant Server
    participant Database

    Studio->>Hub: Log in
    Hub-->>Studio: Session token
    Studio->>Hub: Ask for a Server token
    Hub-->>Studio: Server token and Server address
    Studio->>Server: Workflow request with the Server token
    Server->>Hub: Authorize this token for this request
    Hub-->>Server: Credentials for the granted connections
    Server->>Database: Query
    Database-->>Server: Data
    Server-->>Studio: Results
```

1. **Log in.** Studio sends the username and password to Hub. Hub verifies the password and returns a session token. Sessions last 24 hours by default.
2. **Get a Server token.** Studio asks Hub for a token for a healthy Server. Hub issues a random, opaque token that is valid for five minutes by default and records who asked for it and for which Server.
3. **Call the Server.** Studio sends the workflow to the Server with that token.
4. **Authorize.** The Server presents the token to Hub. Hub consumes the token, so it works once, checks that the user is entitled to every Hub connection the workflow uses, and returns the credentials for those connections and the file paths the user may use.
5. **Run.** The Server executes with those credentials and does not keep them.

Credentials travel from Hub to the Server. They do not go to Studio or to the user.

## What this defends against

| Threat                                | Defense today                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------ |
| Replaying a token                     | Server tokens are consumed the first time a Server uses them.                        |
| Guessing or forging a token           | Tokens are random and unguessable, and Hub validates them by lookup.                 |
| A stolen, old token                   | Tokens expire after `SERVER_TOKEN_TTL_SECONDS` (five minutes by default).            |
| A token used on the wrong Server      | A token is issued for one Server, and Hub checks that Server's identity when it consumes the token. |
| Using a connection you were not granted | Hub checks the user's grants at authorize time, not only in the interface.          |
| Weak or missing secrets               | Hub refuses to start when `SESSION_SECRET`, `CONNECTION_ENCRYPTION_KEY` or `SERVER_REGISTRATION_SECRET` is empty or still the example placeholder `CHANGE_ME_IN_PRODUCTION`. |
| Fake Servers registering              | Registration needs the shared registration secret, compared in constant time.        |
| Password theft from the database      | Passwords are hashed with Argon2id.                                                  |
| Credential theft from the database    | Connection credentials are encrypted with Fernet. The key is not in the database.    |
| Server identity theft from the database | Server auth tokens are stored as a SHA-256 hash and a Fernet-encrypted copy, never in plain text. See [Server auth tokens](#server-auth-tokens). |
| Leaked tokens in the audit trail      | The audit log stores identities and counts, not credentials.                         |
| Script in the Hub web app reading the session | The web app's session is an `HttpOnly`, `Secure`, `SameSite=Strict` cookie; script never sees the token, and nothing is kept in browser storage. |
| Cross-site requests riding the session cookie | Every state-changing request authenticated by the cookie must carry an `X-CSRF-Token` header bound to that session (an HMAC under `SESSION_SECRET`). Bearer-token clients such as Studio do not use the cookie. |
| A session that outlives a password change | Changing your password signs out your other sessions; an administrator's password reset signs out all of that user's sessions. |
| Finding valid usernames by timing     | A login for an unknown username spends the same password-hashing time as a wrong password. |
| A forged or replayed single sign-on answer | Hub checks the provider's signature on the ID token with its published keys, and the token's issuer, audience, expiry and a one-time nonce. A `state` value in a signed cookie ties the answer to the browser that started the sign-in, and PKCE ties the code to Hub. |
| Taking over an account by name at the provider | Provider accounts are linked by issuer and subject, never by username. A provider user whose name is already taken in Hub is refused. |
| Another site framing Hub to trick clicks, or a browser running a file as a different type | Every Hub response forbids framing (`X-Frame-Options: DENY` and `frame-ancestors 'none'`), turns off content-type guessing (`nosniff`), and sends only the origin in the `Referer` header to other sites. A header a route sets itself is kept. |
| API answers kept on a shared computer or proxy | Every `/api/` answer carries `Cache-Control: no-store` unless the route sets its own. |
| A leaked API token                    | Tokens expire after at most a year, can be read-only, and are stored only as hashes. A token cannot change its user's password or create more tokens, and its user can revoke it at once. |

Tokens are held in memory by default, so a Hub restart invalidates every token that is in flight. That fails safe. See [Hub Open Beta](./hub-beta.md).

## What you still have to do

- **Trust your Servers.** A Server receives plaintext credentials while it works, and it executes workflows. Anyone with shell access to a Server host can read what the Server process can read. Run Servers on hosts you control.
- **Use HTTPS.** Without TLS, session tokens, Server tokens and passwords cross the network in clear text. See [HTTPS with Caddy](./deployment.md#https-with-caddy). Hub does not send `Strict-Transport-Security` itself, since it may be reached over plain HTTP on a private network. The Caddy setup adds it; if you use your own proxy, add it there.
- **Protect the Owner account.** The first registration on a fresh Hub becomes the Owner, and it needs the [setup token](./hub-configuration.md#first-run-setup-token) that Hub logs at startup, so only someone who can read Hub's log or configuration can claim it. Keep the log private until the Owner exists. The database allows only one Owner, so if two first registrations arrive at once, one is refused. If yours is refused and you did not send the other, someone else holds the Owner account: start again with a new database.
- **Use read-only database logins.** Loom rejects queries that contain write or DDL keywords, but that is a filter, not a substitute for database permissions.
- **Set file access deliberately.** See [file access](#file-access).
- **Back up the encryption key.** Losing `CONNECTION_ENCRYPTION_KEY` makes stored connections unrecoverable, and leaking it lets anyone with a database copy read them and the Server auth tokens.

## Credential storage

Hub encrypts connection credentials with Fernet (AES-128-CBC with an HMAC-SHA256 integrity check) before writing them to PostgreSQL. The key is `CONNECTION_ENCRYPTION_KEY`, and it lives outside the database.

Hub's API never returns credentials. It returns names, types, hosts, health and read-only flags to authorized roles. Users see only the name, type and health of connections they were granted.

### Server auth tokens

A Server's auth token (`HUB_SERVER_TOKEN`, or the token entered in **Register Server**) works both ways. The Server presents it to Hub when it registers and when it asks Hub to authorize a request. Hub presents it to the Server as a bearer token for health checks and the connection list. So Hub keeps it in two forms:

- a SHA-256 hash, which Hub looks the Server up by and compares in constant time
- a copy encrypted with Fernet under `CONNECTION_ENCRYPTION_KEY`, which Hub decrypts only to build a request to the Server

The API never returns the token, in either form, and Hub never logs it or writes it to the audit log. An update records only that the token changed.

What this protects: someone with a database dump, a backup or read-only SQL access does not get a usable Server token. They cannot impersonate a Server to Hub, and they cannot call a Server that checks the token.

What it does not protect:

- **The key.** Anyone with `CONNECTION_ENCRYPTION_KEY` and a copy of the database can decrypt every Server token, as they can every connection credential.
- **A running Hub.** Hub decrypts a token in memory when it calls the Server. An attacker who controls the Hub process, or can read its memory, can read tokens and keys.
- **Weak tokens.** The hash is not salted or slowed down, which suits long random tokens only. A short or guessable token can be found from its hash. Choose a long random string for each Server.
- **The network.** The token crosses the network on every call. Use HTTPS.

If `CONNECTION_ENCRYPTION_KEY` changes, Servers can still authenticate to Hub, because the hash does not depend on the key. Hub can no longer decrypt its copy, logs an error, and calls the Server without a token. Register the Server again with the same token to store a new copy. A Server configured with `HUB_SERVER_TOKEN` does this on its own within 30 seconds. Migration 018 converts tokens stored by earlier versions, and needs the key that Hub runs with.

## Roles

Every API endpoint checks the caller's role. See [Roles and Permissions](./roles.md). In short: Owners and Admins manage infrastructure but cannot run workflows, Users run workflows but cannot administer, and Auditors read everything.

## File access

A Server decides which files workflows may touch. In Hub mode, the Server allows only the paths that Hub grants to the requesting user through filesystem connections. Outside Hub mode, the Server's `FILE_ACCESS_MODE` decides. `open` means no restriction. See [Server Configuration](./server-configuration.md#file-access). Set `allowlist` or `hub` on any shared Server. SQLite database paths (`sqlite://`) go through the same checks as file inputs, including Hub file grants. The desktop app only reads or writes files you picked in a native open or save dialog in the current session.

## Expressions and code

Filter and Calculate accept Polars expressions. Loom runs each expression in an allowlist sandbox. It sees only a restricted `pl` namespace, and file and network I/O, callables and format-string tricks are blocked. This lowers the risk, but it is not a guarantee. **Treat a workflow file like a script**: open workflows from people you trust, and remember that a workflow runs with the permissions of the Server process.

On a single-user desktop, the workflow author already controls the host, though native file reads and writes still require dialog grants. In Hub mode, workflow authors are untrusted relative to the Server: the expression allowlist prevents expressions from reaching Polars readers or Python callables that bypass per-request file and connection grants. Run shared Servers with `FILE_ACCESS_MODE=hub`, least-privilege database accounts and host permissions. The allowlist is not process isolation or a total memory limit; trusted Server hosts and grant enforcement remain part of the boundary.

## AI proxy

The Server includes a proxy that forwards Studio's AI requests to the model provider. It refuses to connect to loopback, private, link-local and other reserved addresses (except origins the operator lists in `AI_ALLOWED_PRIVATE_UPSTREAMS`), resolves names before connecting to prevent DNS tricks, and forwards only an allowlist of headers. It never forwards Loom's own tokens. Studio sends workflow context to the provider you configure, and sample data only when the user turns on sample data sharing. See [AI Assistant](../user/interface/ai-assistant.md).

## Audit log

Hub records events in a tamper-evident log. Each event stores a SHA-256 hash that covers its content and the previous event's hash. **Admin > Audit Log** lets auditors filter events and verify the chain for the most recent events.

Each event names its actor (a user, `anonymous`, or `system` for a Server registering with the registration secret, a sign-in lock, a role set by single sign-on or an [administration command](./deployment.md#administration-commands), whose identity is `hub-cli`), how a user's request was authenticated (`session` or `api_token`, and `password` or `oidc` for a sign-in), the client address and user agent, and small details such as ids, names and which fields changed. Passwords, connection credentials, Server auth tokens and session tokens are never recorded. A change and its event are written in the same transaction, so one is never stored without the other.

Hub logs these events:

| Event                                                               | When                                                                                                                 |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `auth.login_succeeded`, `auth.logout`                               | A user signed in with a password or single sign-on, or signed out.                                                   |
| `auth.login_failed`                                                 | A sign-in was refused. The actor is the username that was tried; the event does not say whether that account exists. |
| `auth.account_locked`                                               | Hub locked an account after repeated wrong passwords. The actor is `system`; the details give the account and when the lock ends. A sign-in while locked is `auth.login_failed` with the reason `account_locked`. |
| `auth.registered`                                                   | An account was created through registration (the first Owner, or by an Admin) or by a first single sign-on, with its role. |
| `auth.profile_updated`                                              | A user changed their own username or password. The event lists the fields, and the old and new username on a rename. |
| `auth.session_revoked`, `auth.other_sessions_revoked`               | A user signed out one of their other sessions, or all of them. The event gives the session's id, or how many ended. |
| `auth.api_token_created`, `auth.api_token_revoked`                  | A user created or revoked an API token. The event gives the token's id, and on creation its name, access and expiry, never the token. |
| `user.created`, `user.updated`, `user.deleted`                      | An Admin or Owner managed an account. A role change records the old and new role. A role set by a single sign-on role claim is `user.updated` with the actor `system`, and so are an Owner made by `create-owner` and a password set by `reset-password`. |
| `user.disabled`, `user.enabled`                                     | An Admin or Owner disabled or enabled an account. A sign-in to a disabled account is `auth.login_failed` with the reason `account_disabled`. |
| `user.sessions_revoked`                                             | An Admin or Owner signed a user out everywhere, which also revokes their API tokens.                                |
| `user.unlocked`                                                     | An Admin or Owner unlocked an account, or ended its lock by setting a new password, in the web app or with `unlock` or `reset-password`. |
| `group.created`, `group.updated`, `group.deleted`                   | A user group was managed.                                                                                            |
| `group.member_added`, `group.member_removed`                        | A user joined or left a group.                                                                                       |
| `group.grant_group_added`, `group.grant_group_removed`              | A grant group was assigned to or removed from a group.                                                               |
| `grant_group.created`, `grant_group.updated`, `grant_group.deleted` | A grant group was managed.                                                                                           |
| `grant_group.connection_added`, `grant_group.connection_removed`    | A connection was added to or removed from a grant group.                                                             |
| `connection.created`, `connection.updated`, `connection.deleted`    | A connection was managed. A credential change is recorded as the field `credentials`, without values.                |
| `server.registered`, `server.updated`, `server.deleted`             | A Server was registered, changed or removed. A Server's 30-second re-registration is recorded only when it creates the record or changes its name or address. |
| `server.group_added`, `server.group_removed`                        | A Server was assigned to or removed from a group.                                                                    |
| `access.denied`                                                     | A request was refused with 403 (wrong role, or not the owner of the resource), with its method and path.             |
| `access.csrf_rejected`                                              | A cookie-authenticated change was refused for a missing or wrong CSRF token. The actor is recorded as `anonymous`.   |
| `capability.token_issued`                                           | A user asked for a Server token.                                                                                     |
| `authorize.execute`, `authorize.preview`, `authorize.browse`        | A Server asked Hub to authorize a request, with the number of connections and file paths involved.                   |

Connection and Server tests, health checks and status refreshes are not logged. Neither are workflow, schedule and execution changes, apart from the authorization events above.

The `audit_events` table is append-only at the database: a trigger refuses `UPDATE` and `DELETE` on it. The trigger guards against mistakes and casual tampering; a database role that owns the table can still drop it, which is what the hash chain is for. Hub has no retention or cleanup for audit events yet, so the table grows until you archive it yourself.

The Server keeps its own separate request log. See [Server Configuration](./server-configuration.md#audit-log).

## Startup checks

- Hub validates that the four required secrets are set. `ALLOW_INSECURE_DEFAULTS=true` replaces missing ones with random values for development only.
- With `OIDC_ISSUER` set, Hub refuses to start without the client ID, secret and redirect address, or with a plain `http://` provider address. See [Single sign-on](./hub-configuration.md#single-sign-on-oidc).
- The Hub container entrypoint also checks `DATABASE_URL` and rejects the literal placeholder `CHANGE_ME_IN_PRODUCTION` for secrets, and refuses to start against a database that a newer Hub has migrated.
- A Server in `static` mode refuses to start without a token, and a Server in `hub` mode refuses to start without `HUB_URL`.
- A Server with contradictory file-access settings refuses to start.
