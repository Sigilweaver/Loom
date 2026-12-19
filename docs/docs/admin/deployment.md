---
sidebar_position: 2
title: Deployment Guide
description: Deploy Sigilweaver Loom Hub, PostgreSQL and Servers with Docker Compose
---

# Deployment Guide

Deploy Hub, PostgreSQL and a Server with Docker Compose. The compose files live in the [`docker/`](https://github.com/Sigilweaver/Loom/tree/main/docker) directory of the repository.

:::caution Open beta
Hub runs as a **single replica**. Executions and schedule occurrences are queued and claimed through PostgreSQL and survive restarts, but live updates run inside the Hub process. Read [Hub Open Beta](./hub-beta.md) before you plan for high availability.
:::

## What you get

| Service      | Image                                          | Port  | Purpose                                      |
| ------------ | ---------------------------------------------- | ----- | -------------------------------------------- |
| **postgres** | `postgres:16`                                  | 5432 (internal) | Hub database                        |
| **hub**      | `ghcr.io/sigilweaver/sigilweaver-loom-hub`     | 25802 | Web app, API, scheduler                      |
| **server**   | `ghcr.io/sigilweaver/sigilweaver-loom-server`  | 25811 | Workflow execution engine                    |
| **caddy** (optional) | `caddy:2`                              | 80, 443 | HTTPS reverse proxy (TLS overlay)          |

Hub serves both the API (`/api/v1`) and the web app on port 25802. The containers run as a non-root user with read-only root filesystems. Images are built for amd64 only.

## Prerequisites

- Docker Engine and Docker Compose 2.24 or newer
- A host that Studio users can reach on the ports you publish

## Quick start

### 1. Get the compose files

```bash
git clone https://github.com/Sigilweaver/Loom.git
cd Loom/docker
```

### 2. Choose a version and an address

```bash
cp .env.example .env
```

Edit `.env`:

- `VERSION`: the release to run, from the [releases page](https://github.com/Sigilweaver/Loom/releases), for example `1.4.2`. Pinning a release means `docker compose pull` never upgrades Hub before you have made a backup. If you build the images yourself, any label works, such as `VERSION=local`. While `VERSION` is empty, every `docker compose` command stops with "Set VERSION in docker/.env".
- `PUBLIC_ENDPOINT_URL`: the address of the Server as your Studio users reach it, for example `http://loom.example.lan:25811`. The default, `http://server:25811`, works only inside the Docker network: Hub reaches the Server, Studio does not. See [Connect a Server](#connect-a-server).
- `CORS_ORIGINS`: the address people use to open Hub, as a JSON array, for example `["http://loom.example.lan:25802"]`. An empty or malformed value stops Hub from starting.
- `SECRETS_DIR`, only if the secrets should live somewhere other than `docker/.secrets`. The next step reads it from `.env`.

Secrets never go in `.env`. Other settings that matter:

| Variable        | Default                                        | Meaning                                                   |
| --------------- | ---------------------------------------------- | --------------------------------------------------------- |
| `HUB_PORT`      | `25802`                                        | Published Hub port                                        |
| `SERVER_PORT`   | `25811`                                        | Published Server port, which Studio uses to run workflows |
| `SERVER_NAME`   | `server-1`                                     | Name of the bundled Server in Hub                         |
| `LOG_LEVEL`     | `info`                                         | `debug`, `info`, `warning` or `error`                     |

#### Hub and Server settings

Any other [Hub setting](./hub-configuration.md) goes in `hub.env`, and any other [Server setting](./server-configuration.md) in `server.env`. Both files are optional and git-ignored; start from the examples:

```bash
cp hub.env.example hub.env
cp server.env.example server.env
```

Variables the compose file sets itself take precedence over these files, so a line for them there has no effect; `hub.env.example` and `server.env.example` list them. Change `CORS_ORIGINS`, `SERVER_NAME`, `PUBLIC_ENDPOINT_URL` and `LOG_LEVEL` in `.env`.

:::tip Plain HTTP on your network
Hub's session cookie is marked `Secure`, so browsers only send it over HTTPS or to `http://localhost`. If people open Hub at a plain `http://` address on your network, sign-in fails until you add `SESSION_COOKIE_SECURE=false` to `hub.env`. Leave it on once Hub is behind [HTTPS](#https-with-caddy).
:::

### 3. Create the secrets

```bash
./init-secrets.sh
```

The script creates the five secret files the compose file reads, in `.secrets/` (or `SECRETS_DIR`), each with a fresh random value. It never changes a file that already has content, so run it again whenever you like, for example after an upgrade that adds a secret.

| Secret file                  | Used for                                                           |
| ---------------------------- | ------------------------------------------------------------------ |
| `postgres_password`          | PostgreSQL password                                                |
| `session_secret`             | Signing Hub sessions                                               |
| `connection_encryption_key`  | Encrypting connection credentials in the database (a Fernet key)   |
| `server_registration_secret` | Shared secret that Servers present when they register              |
| `server_token`               | Identifies the bundled Server to Hub                               |

The directory is readable only by you. The files themselves are world-readable inside it, because Compose bind-mounts them into the containers, where Hub and the Server run as a non-root user (UID 1000).

If a secret file exists but is empty, the script warns and writes a new value, except for `postgres_password` and `connection_encryption_key`: a new value would not match an existing database, so it stops and asks you to put the old value back or delete the file.

:::warning Back up the encryption key
If you lose `connection_encryption_key`, every stored Hub connection becomes unrecoverable. Store a copy somewhere safe, apart from the database backups.
:::

### 4. Start the stack

```bash
docker compose up -d
```

Compose pulls the images for your `VERSION`. If that tag is not published, build the images locally instead:

```bash
docker compose build
docker compose up -d
```

`docker compose up` uses `docker-compose.yml` alone. The other compose files in the directory are overlays you name with `-f`: `docker-compose.tls.yml` for [HTTPS](#https-with-caddy) and `docker-compose.dev.yml`, which is for working on the images locally (writable filesystems, debug logs, PostgreSQL on `127.0.0.1:25801`) and never for a deployment.

### 5. Check it

```bash
docker compose ps
docker compose logs -f hub
```

Hub is ready when `curl -f http://localhost:25802/api/v1/health/ready` succeeds. The Server's health endpoint is `/api/health` on port 25811.

Hub has two checks, both public:

- `GET /api/v1/health` answers while the process runs. Use it to decide whether to restart Hub.
- `GET /api/v1/health/ready` also checks that PostgreSQL answers and that its schema is at the newest migration this Hub ships. It answers `503` with `checks.database` (`ok` or `unavailable`) and `checks.migrations` (`ok`, `pending`, `ahead`, `missing` or `unknown`) when Hub cannot serve requests. `ahead` means a newer Hub migrated the database, as after a rollback; the Docker image does not start against such a database at all (see [Go back to an older version](#go-back-to-an-older-version)). Use it to decide whether to send Hub traffic. The Docker image's health check and both compose files use it, so the Server waits until Hub is ready.

### 6. Create the Owner account

The first account on a new Hub is the Owner. Creating it needs the Hub's **setup token**, so whoever reaches the address first cannot claim the Hub. Hub prints the token in its log while it has no users:

```bash
docker compose logs hub | grep "Setup token"
```

Open Hub in a browser, enter the setup token, and choose the Owner's username and password. After that, the token is not needed or accepted any more, and only an Owner or Admin can create accounts.

You can also create the Owner from the command line, without the browser:

```bash
docker compose run --rm hub create-owner
```

In a script, or without a terminal, give the username and pass the password on standard input. `-T` stops Compose from attaching a terminal, so the file reaches the command:

```bash
docker compose run --rm -T hub create-owner --username ada --password-stdin < owner-password.txt
```

`docker compose run --rm hub setup-token` prints the token again if the log has moved on. It prints only the token, so `TOKEN=$(docker compose run --rm -T hub setup-token)` captures it. The token stays the same across restarts because Hub derives it from `session_secret`. That holds only while `session_secret` is set: with `ALLOW_INSECURE_DEFAULTS`, Hub makes up a new secret, and so a new token, on every start and in every worker, and `setup-token` refuses to guess one. To choose the token yourself, set `SETUP_TOKEN` (or `SETUP_TOKEN_FILE`) in `hub.env`, at least 16 characters long; see [Hub Configuration](./hub-configuration.md#first-run-setup-token).

The bundled Server registers itself within a minute of Hub becoming ready and shows as Online in **Admin > Servers**.

## Connect a Server

Hub only sends work to Servers it knows about. There are two ways to add one.

### Let the Server register itself

A Server registers when these variables are set:

| Variable                  | Value                                                                      |
| ------------------------- | -------------------------------------------------------------------------- |
| `AUTH_MODE`               | `hub`                                                                      |
| `HUB_URL`                 | Where the Server reaches Hub, for example `http://hub:25802`               |
| `HUB_REGISTRATION_SECRET` | The contents of `server_registration_secret`                               |
| `HUB_SERVER_TOKEN`        | A long random string you choose. It identifies this Server to Hub          |
| `SERVER_NAME`             | Display name in Hub                                                        |
| `PUBLIC_ENDPOINT_URL`     | The address Hub **and Studio users** use to reach this Server              |

The Server then re-registers with Hub every 30 seconds, so it recovers if either side restarts.

`docker-compose.yml` sets all of these for the bundled `server` service. The token comes from the `server_token` secret file, and `SERVER_NAME` and `PUBLIC_ENDPOINT_URL` from `.env`.

`PUBLIC_ENDPOINT_URL` matters because Hub hands that address to Studio, which runs workflows on the Server directly. It must work from your users' machines and from inside the Hub container. The default, `http://server:25811`, satisfies only Hub: scheduled and Hub-run workflows work, but Studio cannot reach the Server until you set an address such as `http://loom.example.lan:25811` in `.env` and run `docker compose up -d` again.

Re-registrations that carry the right registration secret do not count against Hub's `RATE_LIMIT_SERVER_REGISTRATION` (20 an hour by default), so any number of Servers can share one address. The limit applies to registrations from an admin session and to every attempt without the right secret.

### Register a Server by hand

1. Sign in as Owner or Admin.
2. Open **Admin > Servers** and click **Register Server**.
3. Enter a name and the Server's endpoint URL, for example `https://loom-server.example.com`.
4. Save. Hub checks the Server's health immediately.

See [Server Management](./servers.md).

## Give the Server data

Hub mode restricts a Server to the folders that Hub grants to each user, through **filesystem connections**. The compose file mounts a volume read-only at `/app/data/files` inside the Server container. To use your own data, bind-mount a host directory there, then create a filesystem connection in **Admin > Connections** that points at `/app/data/files` and grant it through a grant group.

Servers that read database data use **database connections** instead. See [Hub Connections](./connections.md).

## Persistent data and backups

| Volume                             | Holds                            |
| ---------------------------------- | -------------------------------- |
| `sigilweaver_loom_postgres_data`   | The Hub database                 |
| `sigilweaver_loom_hub_workflows`   | Uploaded workflow files          |
| `sigilweaver_loom_hub_artifacts`   | Execution outputs (artifacts)    |

Back up all three, plus your `.secrets/` directory. The compose file sets `ARTIFACT_STORAGE_PATH=/app/data/artifacts` to match the artifacts volume. If you run the Hub image some other way, point that variable at a writable mounted directory: the container's root filesystem is read-only. See [Hub Configuration](./hub-configuration.md).

### Back up

`docker/backup.sh` backs up the database and both Hub volumes into one folder, while Hub keeps running:

```bash
cd Loom/docker
./backup.sh --output /srv/loom-backups
```

It writes `loom-hub-backup-<time>/` with `database.dump` (from `pg_dump`), `files.tar.gz` (workflows and artifacts) and `manifest.txt`, which records the time, the database's migration and a SHA-256 for each file. The folder is readable only by you, since it holds password hashes and encrypted credentials. A run that finishes while the backup is being made may have its artifacts left out.

The backup does not hold your secrets. Keep a copy of `.secrets/connection_encryption_key` with your backups but apart from them: without it, the restored connection credentials cannot be read.

Pass `-f` for each compose file if you start the stack with more than `docker-compose.yml`, and set `POSTGRES_USER` and `POSTGRES_DB` if you changed them.

### Restore

`docker/restore.sh` replaces everything in Hub's database and volumes with a backup:

```bash
./restore.sh /srv/loom-backups/loom-hub-backup-20261211T120000Z --yes
```

It checks the files against the manifest, stops Hub and the Servers, empties the database and restores the dump, replaces the workflows and artifacts, starts Hub and the Servers again and waits until `/api/v1/health/ready` answers. Without `--yes` it only says what it would replace.

Hub runs newer migrations when it starts, so a backup from an older Hub restores into a newer one. A backup from a newer Hub does not restore into an older one: Hub stops at startup with "This database was created or upgraded by a newer Hub", the script times out waiting for it and points you to `docker compose logs hub`. Restore with the same `connection_encryption_key` the backup was made with. The dump is made by the `postgres` container, so restore into the same PostgreSQL major version (the compose file pins 16); a dump from a newer PostgreSQL may not restore into an older one.

Try a restore on a spare machine now and then. A backup you have never restored is a guess.

## HTTPS with Caddy

The base file serves plain HTTP. For anything reachable from the internet, put TLS in front. `docker-compose.tls.yml` adds a Caddy reverse proxy that gets and renews certificates automatically. Live execution updates (server-sent events) pass through without buffering.

1. Point a DNS `A` or `AAAA` record, for example `loom.example.com`, at the host. Ports 80 and 443 must be reachable from the internet for the certificate challenge.
2. Add to `.env`:

   ```bash
   CADDY_DOMAIN=loom.example.com
   ACME_EMAIL=admin@example.com
   CORS_ORIGINS=["https://loom.example.com"]

   # Keep the app ports on loopback so only Caddy faces the internet
   HUB_PORT=127.0.0.1:25802
   SERVER_PORT=127.0.0.1:25811
   ```

   While testing, set `CADDY_ACME_CA=https://acme-staging-v02.api.letsencrypt.org/directory` to avoid rate limits.

3. Start both files:

   ```bash
   docker compose -f docker-compose.yml -f docker-compose.tls.yml up -d
   ```

The overlay tells Hub to trust Caddy's forwarded client addresses, so rate limits and the audit log see each client. See [Behind a reverse proxy](./hub-configuration.md#behind-a-reverse-proxy).

If Studio users connect to the Server directly through Hub-issued endpoints, that Server needs its own HTTPS address too. Caddy in this overlay fronts Hub only.

## Remote Servers over Tailscale

By default Hub reaches Servers over the Docker network. If a Server runs somewhere Hub cannot reach, such as a home lab or another network, join both to a [Tailscale](https://tailscale.com) tailnet. The stack in `docker/sidecar/` runs a Tailscale sidecar next to the Server and advertises its MagicDNS name through `PUBLIC_ENDPOINT_URL`.

```bash
cd docker/sidecar
cp .env.example .env    # set TS_AUTHKEY, TS_HOSTNAME, TS_TAILNET, HUB_URL, HUB_REGISTRATION_SECRET, HUB_SERVER_TOKEN
docker compose -f docker-compose.tailscale.yml up -d
```

Hub must be on the tailnet too. See `docker/sidecar/README.md` for the full walkthrough.

## Use an external PostgreSQL

1. Put the Hub's `DATABASE_URL` in `hub.env`: `postgresql+asyncpg://user:password@host:5432/database`. The Hub image runs database migrations on start.
2. In your copy of the compose file, remove the `postgres` service, the Hub's `depends_on` entry for it, and the Hub's `DATABASE_URL_TEMPLATE` and `DATABASE_PASSWORD_FILE` lines. The template builds `DATABASE_URL` from the bundled database's password and would replace yours.

## Add Server capacity

Run another Server container with its own `HUB_SERVER_TOKEN`, `SERVER_NAME` and `PUBLIC_ENDPOINT_URL`. Hub identifies a Server by its token, so containers that share a token count as one Server. Do not use `docker compose --scale` for this: the copies would share the bundled Server's token.

## Update

```bash
cd Loom
git pull
cd docker
# set VERSION in .env to the new release
./init-secrets.sh                 # adds any secret a new version needs
docker compose pull               # or: docker compose build --pull
docker compose up -d
```

If your `.env` still holds secrets from an older guide, such as `HUB_SERVER_TOKEN`, `CONNECTION_ENCRYPTION_KEY`, `SESSION_SECRET`, `SERVER_REGISTRATION_SECRET` or `POSTGRES_PASSWORD`, run `./init-secrets.sh` before you remove them. It writes each value into the matching secret file instead of a new random one, so the bundled Server keeps its identity in Hub (and the schedules on it), and the database password and stored credentials keep working. The compose file no longer reads these variables from `.env`; once the files exist, delete the lines.

Hub applies database migrations when it starts. Run `./backup.sh` before you upgrade a beta deployment, so you can go back with `./restore.sh` and the older image.

### Go back to an older version

Migrations only move forward. Once a newer Hub has migrated the database, an older image cannot run against it: it stops at startup with "This database was created or upgraded by a newer Hub" instead of starting, and Docker restarts it with the same message. To go back, set `VERSION` to the older release and restore the backup you made before the upgrade with `./restore.sh`. Or set `VERSION` back to the newer release.

`docker compose run --rm hub db-status` shows the database's migration next to the newest one the image ships.

## Administration commands

The Hub image has commands for the jobs the web app cannot do. Run them with `docker compose run --rm hub <command>` from `docker/`. Each starts a short-lived container with the same secrets and database settings as Hub, so the database password never has to be typed. (`docker compose exec hub alembic ...` does not work: only the entrypoint builds the database address from the secret files.)

| Command | What it does |
| ------- | ------------ |
| `db-status` | Shows the database's migration and the newest one this image ships, the number of accounts and who the Owner is. Exits non-zero unless the schema is current. |
| `migrate` | Applies migrations and exits, as Hub does on start. |
| `setup-token` | Prints the [setup token](#6-create-the-owner-account) while Hub has no users, and nothing else on standard output. It refuses when `SETUP_TOKEN` is not set and `session_secret` is empty or the placeholder, since Hub would not accept a token derived from that. |
| `create-owner` | Creates the Owner account of a Hub that has none. In a terminal it asks for the username and password; leave the password empty to have one generated. Without a terminal, pass `--username` and either `--password-stdin` or nothing, and the generated password is printed. A Hub has only one Owner, so this refuses when an Owner exists. |
| `reset-password <username>` | Sets a new password for any account, the Owner's included, and prints it once. `--password-stdin` reads the password instead. It also ends the account's sessions and any lock, as a reset by an Admin does; API tokens are kept. |
| `unlock <username>` | Ends a lock after too many wrong passwords. |
| `help` | Lists the commands, even before any secret is set. Add `--help` after a command for its options. |

`create-owner`, `reset-password` and `unlock` need a database that Hub has migrated to the image's newest migration. On a new or partly migrated database they stop and ask you to run `migrate` or start Hub first; on a database a newer Hub migrated they stop with the same message as Hub. The containers' progress messages go to standard error, so standard output holds only what the command prints.

For example, if the sole Owner forgets their password:

```bash
docker compose run --rm hub reset-password ada
```

Changes made with these commands appear in the audit log with the actor `system` and the identity `hub-cli`.

## Troubleshooting

**Hub exits at startup.** Read `docker compose logs hub`. The usual cause is a missing or empty secret: run `./init-secrets.sh`. Hub also stops if `connection_encryption_key` is not a valid Fernet key, if `CORS_ORIGINS` is not valid JSON, if the database is unreachable after 30 attempts, or if a newer Hub migrated the database (see [Go back to an older version](#go-back-to-an-older-version)). If a migration fails, Hub does not start and the log names the migration. Migration `011_not_null_drift` stops without changing anything if `audit_events.details` or `execution_records.execution_id` contain NULLs; the message gives the row counts to fix before you start Hub again.

**Hub logs "Could not connect to database".** Hub and PostgreSQL read the same `postgres_password` file. If you changed that file after PostgreSQL first started, the database still has the old password: PostgreSQL sets it only when it creates the `sigilweaver_loom_postgres_data` volume. Put the old password back, or change it inside PostgreSQL.

**Nobody can sign in to Hub.** If the only Owner or Admin forgot their password or is locked out, use [`reset-password` or `unlock`](#administration-commands).

**Sign-in fails over plain HTTP.** Set `SESSION_COOKIE_SECURE=false` in `hub.env`, or serve Hub over HTTPS. See [Hub and Server settings](#hub-and-server-settings).

**A Server never appears in Admin > Servers.** Check that it has `HUB_SERVER_TOKEN` and `HUB_URL`, that `HUB_REGISTRATION_SECRET` matches Hub's `server_registration_secret`, and that the Server's log shows a successful registration.

**A Server shows Offline.** Hub cannot reach the endpoint it has on file. Open the endpoint's `/api/health` URL from the Hub container.

**Studio cannot run workflows.** The endpoint Hub gives to Studio must be reachable from the user's machine. Set `PUBLIC_ENDPOINT_URL` accordingly.

**Local development.** `docker compose -f hub/docker-compose.yml up --build` starts a throwaway stack with fixed, well-known secrets. Never use it for real data.
