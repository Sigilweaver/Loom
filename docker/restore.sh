#!/usr/bin/env bash
# =============================================================================
# Restore a Loom Hub backup made by docker/backup.sh
# =============================================================================
#
# This REPLACES everything in Hub's database and its stored workflows and
# artifacts with the backup. It stops Hub and the Servers, restores, starts
# them again and waits until Hub reports ready. Hub runs any newer
# migrations on start, so a backup from an older Hub can be restored into a
# newer one. A backup from a newer Hub cannot be restored into an older one.
#
# Usage:
#   docker/restore.sh BACKUP_DIR --yes [-f COMPOSE_FILE]...
#
# Hub must have the same CONNECTION_ENCRYPTION_KEY as when the backup was
# made, or stored connection credentials cannot be read.
#
# Environment: COMPOSE, POSTGRES_USER and POSTGRES_DB, as for backup.sh.
#   READY_TIMEOUT    Seconds to wait for Hub to be ready (default: 180)
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKUP_DIR=""
CONFIRMED=false
COMPOSE_FILES=()

usage() {
    sed -n '/^# Usage:/,/^#$/p' "$0" | sed -e 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --yes) CONFIRMED=true; shift ;;
        -f|--file) COMPOSE_FILES+=("-f" "$2"); shift 2 ;;
        -h|--help) usage; exit 0 ;;
        -*) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
        *)
            if [[ -n "$BACKUP_DIR" ]]; then
                echo "Give one backup folder." >&2; exit 2
            fi
            BACKUP_DIR="$1"; shift ;;
    esac
done

if [[ -z "$BACKUP_DIR" ]]; then
    usage >&2
    exit 2
fi
if [[ ${#COMPOSE_FILES[@]} -eq 0 ]]; then
    COMPOSE_FILES=("-f" "$SCRIPT_DIR/docker-compose.yml")
fi

read -r -a COMPOSE_CMD <<< "${COMPOSE:-docker compose}"
PG_USER="${POSTGRES_USER:-sigilweaver_loom}"
PG_DB="${POSTGRES_DB:-sigilweaver_loom_hub}"
READY_TIMEOUT="${READY_TIMEOUT:-180}"

compose() {
    "${COMPOSE_CMD[@]}" "${COMPOSE_FILES[@]}" "$@"
}

manifest="$BACKUP_DIR/manifest.txt"
for file in "$manifest" "$BACKUP_DIR/database.dump" "$BACKUP_DIR/files.tar.gz"; do
    if [[ ! -f "$file" ]]; then
        echo "Not a complete backup: $file is missing." >&2
        exit 1
    fi
done
if ! grep -qx "format: 1" "$manifest"; then
    echo "Unknown backup format in $manifest." >&2
    exit 1
fi

echo "Checking the backup's files..."
# The manifest's checksum lines are the ones with a 64-digit hash.
grep -E '^[0-9a-f]{64}  (database\.dump|files\.tar\.gz)$' "$manifest" > /dev/null || {
    echo "The manifest has no checksums." >&2; exit 1;
}
(cd "$BACKUP_DIR" && grep -E '^[0-9a-f]{64}  ' manifest.txt | sha256sum --check --quiet) || {
    echo "The backup's files do not match its manifest; not restoring." >&2
    exit 1
}

if [[ "$CONFIRMED" != true ]]; then
    echo "This replaces Hub's database, workflows and artifacts with the backup in" >&2
    echo "$BACKUP_DIR ($(grep '^created:' "$manifest" | cut -d' ' -f2))." >&2
    echo "Run again with --yes to go ahead." >&2
    exit 1
fi

echo "Stopping Hub and the Servers..."
compose stop hub server

echo "Restoring the database..."
compose up -d postgres
for _ in $(seq 1 30); do
    if compose exec -T postgres pg_isready -U "$PG_USER" -d "$PG_DB" > /dev/null; then
        break
    fi
    sleep 2
done
# Start from an empty schema so nothing from the current database survives,
# such as a table added by a newer migration.
compose exec -T postgres psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 -qc \
    "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
compose exec -T postgres pg_restore -U "$PG_USER" -d "$PG_DB" \
    --no-owner --no-privileges --exit-on-error < "$BACKUP_DIR/database.dump"

echo "Restoring stored workflows and artifacts..."
compose run --rm --no-deps -T --entrypoint sh hub -c \
    'find /app/data/workflows /app/data/artifacts -mindepth 1 -delete && tar -C /app/data -xzf -' \
    < "$BACKUP_DIR/files.tar.gz"

echo "Starting Hub and the Servers..."
compose up -d hub server

echo "Waiting for Hub to be ready..."
deadline=$(( $(date +%s) + READY_TIMEOUT ))
answer=""
while (( $(date +%s) < deadline )); do
    if answer="$(compose exec -T hub curl -fsS http://localhost:25802/api/v1/health/ready 2>/dev/null)"; then
        echo "Restored. Hub is ready."
        exit 0
    fi
    sleep 3
done
echo "Hub did not report ready within ${READY_TIMEOUT}s. Its last answer:" >&2
compose exec -T hub curl -sS http://localhost:25802/api/v1/health/ready >&2 || true
echo >&2
echo "Check 'docker compose logs hub'. If it says the database was created or" >&2
echo "upgraded by a newer Hub, the backup came from a newer Hub than this image:" >&2
echo "set VERSION to that release, or restore an older backup." >&2
exit 1
