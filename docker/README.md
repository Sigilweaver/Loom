# Sigilweaver Loom Docker Deployment

Docker Compose files for running Hub, PostgreSQL and a Server.

**To deploy, follow the [Deployment Guide](../docs/docs/admin/deployment.md)**
(also published at
[sigilweaver.app/loom/docs/admin/deployment](https://sigilweaver.app/loom/docs/admin/deployment)).
In short:

```bash
cd docker
cp .env.example .env       # set VERSION and PUBLIC_ENDPOINT_URL
./init-secrets.sh          # create any missing secret files in .secrets/
docker compose up -d
docker compose logs hub | grep "Setup token"   # for creating the Owner account
```

Administration commands (`db-status`, `create-owner`, `reset-password`,
`unlock`, ...) run in the Hub image: `docker compose run --rm hub help`.

The guide covers versions, addresses, HTTPS, backups, upgrades and
troubleshooting. This file describes what is in the directory.

## Files

| File                         | Purpose                                                                 |
| ---------------------------- | ----------------------------------------------------------------------- |
| `docker-compose.yml`         | The stack: PostgreSQL, Hub and one Server. `docker compose up` uses only this file |
| `docker-compose.tls.yml`     | Optional overlay: Caddy in front of Hub with automatic HTTPS            |
| `docker-compose.dev.yml`     | Optional overlay for working on the images locally. Never for a deployment |
| `Caddyfile`                  | Caddy configuration used by the TLS overlay                             |
| `init-secrets.sh`            | Creates any missing secret file (from an older `.env` value if there is one); never overwrites one |
| `.env.example`               | Compose settings: version, addresses, ports                             |
| `hub.env.example`            | Optional Hub settings (OIDC, rate limits, `SESSION_COOKIE_SECURE`, ...) |
| `server.env.example`         | Optional Server settings (execution limits, ...)                        |
| `backup.sh`, `restore.sh`    | Back up and restore the Hub database and volumes                        |
| `build.sh`                   | Build (and optionally scan) the images                                  |
| `test-docker.sh`             | Static and runtime checks of the images and compose files               |
| `sidecar/`                   | A remote Server reached over Tailscale; see [`sidecar/README.md`](sidecar/README.md) |

Overlays are named explicitly:

```bash
docker compose -f docker-compose.yml -f docker-compose.tls.yml up -d   # HTTPS
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build   # local development
```

For a throwaway stack with fixed, well-known secrets, use
`docker compose -f hub/docker-compose.yml up --build` from the repository root.

## Services and ports

| Service    | Published port                | Purpose                                                  |
| ---------- | ----------------------------- | -------------------------------------------------------- |
| `postgres` | none (`127.0.0.1:25801` with the dev overlay) | Hub database                             |
| `hub`      | 25802 (`HUB_PORT`)            | Web app, API, scheduler                                  |
| `server`   | 25811 (`SERVER_PORT`)         | Workflow execution. Studio calls it directly at `PUBLIC_ENDPOINT_URL` |

Hub, the Server and PostgreSQL talk over an internal network. Hub and the
Server are also on an external network so their ports can be published. To
keep a port off your network, bind it to loopback in `.env`, for example
`SERVER_PORT=127.0.0.1:25811`.

## Secrets

`init-secrets.sh` writes these files to `.secrets/` (or `SECRETS_DIR`), and the
compose file mounts them as Docker secrets under `/run/secrets/`:

| File                         | Read by                                  |
| ---------------------------- | ---------------------------------------- |
| `postgres_password`          | PostgreSQL and Hub                       |
| `session_secret`             | Hub                                      |
| `connection_encryption_key`  | Hub (a Fernet key)                       |
| `server_registration_secret` | Hub and Server                           |
| `server_token`               | Server (its identity in Hub)             |

The entrypoints read each `*_FILE` variable and export the value, so secrets
never appear in `docker inspect`. The directory is mode 0700; the files are
0644 so the containers' non-root user (UID 1000) can read the bind mounts.

## Testing

```bash
./test-docker.sh --quick      # static checks, no builds
./test-docker.sh --build      # include image builds and runtime checks
./test-docker.sh --security   # include vulnerability scanning
./test-docker.sh --all
```

`tests/` holds pytest tests for `init-secrets.sh`, the compose files,
`backup.sh` and `restore.sh`; `scripts/test.py --repo` runs them.

## Building images locally

```bash
# From the repository root
./docker/build.sh          # Build both
./docker/build.sh hub      # Hub only
./docker/build.sh server   # Server only

VERSION=1.0.0 ./docker/build.sh   # with a version tag
SCAN=1 ./docker/build.sh          # build and scan for vulnerabilities
./docker/build.sh scan            # scan existing images only
```

## Security features

- Read-only root filesystems and a non-root user (`appuser`, UID 1000)
- Docker secrets; passwords never appear in `docker inspect`
- Internal network for service-to-service traffic
- Memory limits on the Server
- Health checks and an init process (tini) for signal handling
- Hub refuses to start when a required secret is unset or still
  `CHANGE_ME_IN_PRODUCTION`, or when `connection_encryption_key` is not a
  valid Fernet key

## Production checklist

- [ ] Secrets created with `./init-secrets.sh`; `.secrets/` backed up apart
      from the database backups
- [ ] `VERSION` pinned to a release in `.env`
- [ ] `PUBLIC_ENDPOINT_URL` reachable from Studio users' machines
- [ ] `CORS_ORIGINS` set to the address people use to open Hub
- [ ] HTTPS in front of Hub (`docker-compose.tls.yml` or your own proxy)
- [ ] `ALLOW_INSECURE_DEFAULTS` not set
- [ ] Owner account created with the setup token before Hub's address was shared
- [ ] Backups scheduled with `./backup.sh` and a restore tried
- [ ] Monitoring on Hub's `/api/v1/health/ready`
