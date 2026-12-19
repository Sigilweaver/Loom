---
sidebar_position: 4
title: Hub Configuration
---

# Hub Configuration

Reference for Hub's environment variables. Names are case-insensitive. Set them in the environment or in a `.env` file in the backend's working directory. List values must be JSON arrays. With `docker/docker-compose.yml`, put them in `docker/hub.env` (see [Deployment](./deployment.md#hub-and-server-settings)).

## Required secrets

Hub refuses to start if any of these is empty, or if `CONNECTION_ENCRYPTION_KEY` is not a valid Fernet key:

| Variable                     | Meaning                                                                     |
| ---------------------------- | --------------------------------------------------------------------------- |
| `SESSION_SECRET`             | Signs Hub sessions. Use at least 32 random bytes.                           |
| `CONNECTION_ENCRYPTION_KEY`  | Fernet key that encrypts stored connection credentials                      |
| `SERVER_REGISTRATION_SECRET` | Shared secret that Servers present to register. Must match each Server's `HUB_REGISTRATION_SECRET`. |

With the Docker Compose files, `docker/init-secrets.sh` creates them; see [Deployment](./deployment.md#3-create-the-secrets). Otherwise generate them with OpenSSL:

```bash
openssl rand -hex 32                                    # SESSION_SECRET, SERVER_REGISTRATION_SECRET
openssl rand -base64 32 | tr '+/' '-_' | tr -d '\n'     # CONNECTION_ENCRYPTION_KEY
```

The Docker image also rejects the literal value `CHANGE_ME_IN_PRODUCTION` for the first three, and the entrypoint checks that `DATABASE_URL` is set.

### Docker secrets

In Docker, every secret can come from a file. Set `<NAME>_FILE` to a path and the entrypoint reads the value from it:

`SESSION_SECRET_FILE`, `CONNECTION_ENCRYPTION_KEY_FILE`, `SERVER_REGISTRATION_SECRET_FILE`, `SETUP_TOKEN_FILE`.

For the database password, set `DATABASE_URL_TEMPLATE` to a URL that contains `__PASSWORD__`, and `DATABASE_PASSWORD_FILE` to the file that holds the password. The entrypoint URL-encodes the password and builds `DATABASE_URL`. This keeps the password out of `docker inspect`.

### Development shortcut

`ALLOW_INSECURE_DEFAULTS=true` makes Hub generate random values for any missing secret at startup and log a warning. Sessions and tokens do not survive a restart. Never use it in production.

## First-run setup token

While Hub has no users, creating the first account (the Owner) needs a setup token, in the web app's setup page or the API's `setup_token` field. Whoever reaches a new Hub first cannot claim it without the token. Once the Owner exists, the token is neither needed nor accepted.

| Variable      | Default | Meaning |
| ------------- | ------- | ------- |
| `SETUP_TOKEN` | empty   | The token to ask for, at least 16 characters; Hub refuses to start with a shorter one. When empty, Hub derives one from `SESSION_SECRET`, so it stays the same across restarts and in every Hub process that shares the secret. That needs `SESSION_SECRET` to be set: with `ALLOW_INSECURE_DEFAULTS`, each start and each worker makes up its own secret, so the derived token changes too. |

Hub logs the token at startup while it has no users, in a line that ends `Setup token: <token>`. In Docker, `docker compose run --rm hub setup-token` prints it, and `docker compose run --rm hub create-owner` creates the Owner without it. See [Deployment](./deployment.md#6-create-the-owner-account).

## Core

| Variable            | Default       | Meaning                                                             |
| ------------------- | ------------- | ------------------------------------------------------------------- |
| `HOST`              | `0.0.0.0`     | Bind address                                                        |
| `PORT`              | `25802`       | HTTP port                                                           |
| `RELOAD`            | `false`       | Auto-reload (development only)                                      |
| `LOG_LEVEL`         | `info`        | `debug`, `info`, `warning` or `error`                               |
| `LOG_FORMAT`        | `text`        | `text` or `json`                                                    |
| `STATIC_FILES_PATH` | empty         | Directory of the built web app. The Docker image sets `/app/static`. When empty, Hub serves only the API. |
| `CORS_ORIGINS`      | `["http://localhost:25803","http://localhost:25810"]` | Browser origins allowed to call the API |

`ENVIRONMENT` (`development` or `production`) exists as a setting, but nothing in Hub reads it today.

## Database

| Variable       | Default                                                                                   | Meaning                     |
| -------------- | ----------------------------------------------------------------------------------------- | --------------------------- |
| `DATABASE_URL` | `postgresql+asyncpg://sigilweaver_loom:sigilweaver_loom@localhost:25801/sigilweaver_loom_hub` | PostgreSQL connection URL. Must use the `postgresql+asyncpg` driver. |

The Docker image applies database migrations each time it starts. It refuses to start against a database that a newer Hub has migrated; see [Go back to an older version](./deployment.md#go-back-to-an-older-version). The image's [administration commands](./deployment.md#administration-commands) show the database's migration and manage accounts from the command line.

## Sessions and tokens

| Variable                            | Default  | Meaning                                                                        |
| ----------------------------------- | -------- | ------------------------------------------------------------------------------ |
| `SESSION_LIFETIME_HOURS`            | `24`     | How long a login lasts                                                         |
| `SESSION_COOKIE_SECURE`             | `true`   | Mark the web app's session cookies `Secure` (HTTPS only). Browsers treat `http://localhost` as secure, so leave this on for local development too. Set `false` only for a Hub served over plain HTTP on another host. |
| `SESSION_CLEANUP_INTERVAL_SECONDS`  | `3600`   | How often expired sessions are removed                                         |
| `SESSION_CLEANUP_BATCH_SIZE`        | `1000`   | Most sessions removed per pass                                                 |
| `SERVER_TOKEN_TTL_SECONDS`          | `300`    | Lifetime of the token that lets Studio call a Server                           |
| `TOKEN_STORE_BACKEND`               | `memory` | Where issued Server tokens are kept: `memory` or `postgres`                    |

The Hub web app keeps its session in an `HttpOnly` cookie and sends an `X-CSRF-Token` header with every state-changing request. API clients, including Studio, send `Authorization: Bearer <token>` instead.

With `memory`, tokens are lost when Hub restarts and cannot be shared between Hub processes. Use `postgres` if you ever run more than one Hub process. See [Hub Open Beta](./hub-beta.md).

## Servers

| Variable                        | Default | Meaning                                                                    |
| ------------------------------- | ------- | -------------------------------------------------------------------------- |
| `SERVER_POLL_INTERVAL_SECONDS`  | `30`    | How often Hub checks each Server's health                                  |
| `SERVER_TIMEOUT_SECONDS`        | `10`    | Timeout for a health check                                                 |
| `SERVER_OFFLINE_THRESHOLD`      | `3`     | Consecutive failed checks before a Server is marked Offline                |
| `SERVER_BACKOFF_MAX_SECONDS`    | `60`    | Upper limit on the retry delay for a failing Server                        |

## Execution recovery

| Variable | Default | Meaning |
| -------- | ------- | ------- |
| `EXECUTION_STALE_SECONDS` | `120` | Lease length (at least 30). A claimed run not refreshed for this long is recovered: claimed again if it never reached a Server, otherwise marked failed |
| `EXECUTION_MAX_CONCURRENT` | `32` | Executions one Hub process runs at the same time; more wait in the queue |
| `EXECUTION_MAX_ATTEMPTS` | `3` | Claims of a run before it is failed as "Not started" |
| `EXECUTION_SHUTDOWN_GRACE_SECONDS` | `5` | On shutdown, how long running executions may finish before they are marked interrupted. Keep it below the container stop timeout |

Runners refresh their lease every 15 seconds. Recovery runs at startup and every 30 seconds. A run that may have reached a Server is recorded as interrupted with unknown outcome and is not retried. See [Hub Execution Dispatch](../developer/architecture/hub-execution.md). Migration `010_execution_leases` adds the lease columns: stop every Hub process before you upgrade, then run the migration.

## Storage

| Variable                | Default         | Meaning                                                    |
| ----------------------- | --------------- | ---------------------------------------------------------- |
| `WORKFLOW_STORAGE_PATH` | `./workflows`   | Where uploaded workflow files and revisions are stored     |
| `ARTIFACT_STORAGE_PATH` | `./artifacts`   | Where execution outputs are stored                         |

Both paths are relative to Hub's working directory unless you give an absolute path. In Docker the root filesystem is read-only, so both must be absolute paths on mounted volumes. The provided compose files set them to `/app/data/workflows` and `/app/data/artifacts` and mount a volume at each.

## Rate limiting

On by default. Hub returns `429` with a `Retry-After` header once a limit is exceeded. Login and registration are counted per client address, Server tokens per user, and authorization requests per Server. Counts are kept in memory by each Hub process, so with several replicas each one counts on its own, and a restart clears them.

| Variable                            | Default          | Applies to                                 |
| ----------------------------------- | ---------------- | ------------------------------------------ |
| `RATE_LIMIT_ENABLED`                | `true`           | Master switch                              |
| `RATE_LIMIT_LOGIN`                  | `10/15 minutes`  | Login attempts                             |
| `RATE_LIMIT_REGISTER`               | `5/hour`         | Registration                               |
| `RATE_LIMIT_SERVER_REGISTRATION`    | `20/hour`        | Server registration from an admin session or without the right registration secret. A Server's re-registration with the secret is not counted |
| `RATE_LIMIT_CAPABILITY_TOKEN`       | `60/minute`      | Requests for Server tokens                 |
| `RATE_LIMIT_INTERNAL_AUTHORIZE`     | `600/minute`     | Servers asking Hub to authorize a request  |

### Behind a reverse proxy

Behind a proxy, every request reaches Hub from the proxy's address. Unless Hub trusts the proxy, all clients share one login limit, and the audit log records the proxy's address. Set `FORWARDED_ALLOW_IPS` to the proxy's address or network, as a comma-separated list of addresses or CIDR ranges. Hub then takes the client's address from `X-Forwarded-For`. The default is `127.0.0.1`. The Caddy overlay (`docker-compose.tls.yml`) sets it to the private address ranges, which include the Docker network.

Set it only to addresses that belong to your proxy. Any address in the list can claim to be any client.

## Account lockout

After `LOGIN_LOCKOUT_THRESHOLD` wrong passwords in a row, an account cannot sign in for `LOGIN_LOCKOUT_MINUTES`, even with the right password. Hub answers as it would a wrong password, so a guesser cannot tell that the account is locked. The rate limit above counts per client address; lockout counts per account, so it also slows guessing spread across many addresses. A good sign-in starts the count again, and wrong passwords during a lock are not counted, so a lock never lasts longer than `LOGIN_LOCKOUT_MINUTES`.

Anyone who knows a username can lock that account for a while by guessing. An Owner or Admin can unlock it early from **Admin > Users**, and setting a new password unlocks it too.

| Variable                   | Default | Meaning                                          |
| -------------------------- | ------- | ------------------------------------------------ |
| `LOGIN_LOCKOUT_THRESHOLD`  | `10`    | Wrong passwords in a row before a lock. `0` turns lockout off |
| `LOGIN_LOCKOUT_MINUTES`    | `15`    | How long a lock lasts                            |

## Single sign-on (OIDC)

Hub can sign people in with an OpenID Connect provider, such as Keycloak, Authentik, Okta, Entra ID or Google Workspace, alongside Hub passwords. Setting `OIDC_ISSUER` turns it on and adds a button to the sign-in page. Hub uses the authorization code flow with PKCE as a confidential client, so it needs a client ID and secret.

At the provider, register Hub as a web application with this redirect address, using the address people open Hub at:

```
https://hub.example.com/api/v1/auth/oidc/callback
```

Then set:

| Variable                  | Default                 | Meaning |
| ------------------------- | ----------------------- | ------- |
| `OIDC_ISSUER`             | (empty, off)            | The provider's issuer URL. Hub reads `/.well-known/openid-configuration` under it |
| `OIDC_CLIENT_ID`          | (empty)                 | The client ID the provider gave Hub |
| `OIDC_CLIENT_SECRET`      | (empty)                 | The client secret. Treat it like the other secrets above |
| `OIDC_REDIRECT_URI`       | (empty)                 | The redirect address registered at the provider, exactly as registered |
| `OIDC_SCOPES`             | `openid profile email`  | Scopes to ask for. Must include `openid` |
| `OIDC_TOKEN_AUTH_METHOD`  | `client_secret_basic`   | How Hub sends its secret to the token endpoint: `client_secret_basic` or `client_secret_post` |
| `OIDC_USERNAME_CLAIM`     | `preferred_username`    | The ID token claim used as the username of a new account |
| `OIDC_ALLOW_SIGNUP`       | `true`                  | Make a Hub account for a provider user Hub has not seen. With `false`, only linked accounts can sign in |
| `OIDC_ROLE_CLAIM`         | (empty)                 | An ID token claim (a string or a list, such as `groups`) that sets the Hub role on every sign-in |
| `OIDC_ADMIN_VALUES`       | (empty)                 | Comma-separated values of the role claim that make someone an Admin |
| `OIDC_AUDITOR_VALUES`     | (empty)                 | Comma-separated values that make someone an Auditor. Anyone else is a User |
| `OIDC_BUTTON_LABEL`       | `Sign in with SSO`      | The words on the sign-in button |
| `OIDC_ALLOW_INSECURE_HTTP`| `false`                 | Allow `http://` provider and redirect addresses. Only for a provider on your own machine during development |

Hub refuses to start when `OIDC_ISSUER` is set but the client ID, secret or redirect address is missing, or when an address is plain `http://` without `OIDC_ALLOW_INSECURE_HTTP`.

How accounts are matched:

- Hub links a provider account by its issuer and subject (`sub`), which the provider never reuses. A renamed provider user still reaches the same Hub account.
- Hub never links a provider account to an existing Hub account by name. If the username from `OIDC_USERNAME_CLAIM` is already taken, the sign-in is refused, because anyone who can choose their name at the provider could otherwise take over that account.
- The Owner is made on the setup page with a password and the [setup token](#first-run-setup-token). Single sign-on cannot make the first account, and a role claim never changes the Owner's role.
- Accounts made by single sign-on have no Hub password. An Owner or Admin can set one in **Admin > Users** if the person should also be able to sign in without the provider.
- With `OIDC_ROLE_CLAIM` set, the provider decides each person's role at every sign-in, and a role set in **Admin > Users** lasts only until their next sign-in. Without it, new accounts start as Users and roles are managed in Hub.

Disabling an account in Hub stops single sign-on for it as well. Removing someone at the provider stops new sign-ins, but a Hub session they already have lasts until it expires; disable the account in Hub to end it at once.

## Legacy settings

`SECRET_KEY`, `ALGORITHM`, `ACCESS_TOKEN_EXPIRE_MINUTES`, `JWT_PRIVATE_KEY` and `JWT_ISSUER` are not used. Hub still accepts them in an older `.env` file so it keeps loading, but you do not need to set them, and you can delete the `secret_key` Docker secret file.
