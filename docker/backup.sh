#!/usr/bin/env bash
# =============================================================================
# Back up a Loom Hub deployment made with docker/docker-compose.yml
# =============================================================================
#
# Writes one folder holding:
#   database.dump    PostgreSQL dump in pg_dump's custom format
#   files.tar.gz     Hub's stored workflows and artifacts
#   manifest.txt     When, which migration, and a SHA-256 for each file
#
# Usage:
#   docker/backup.sh [--output DIR] [-f COMPOSE_FILE]...
#
# Run it from any folder; compose files default to docker/docker-compose.yml.
# Hub and PostgreSQL may keep running: pg_dump reads one consistent snapshot.
# Files written by a run that finishes during the backup may be missing.
#
# Secrets are NOT in the backup. Keep a copy of CONNECTION_ENCRYPTION_KEY
# with it: without that key, restored connection credentials cannot be read.
#
# Environment:
#   COMPOSE          Command that runs Docker Compose (default: docker compose)
#   POSTGRES_USER    As in the compose file (default: sigilweaver_loom)
#   POSTGRES_DB      As in the compose file (default: sigilweaver_loom_hub)
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUTPUT_DIR="."
COMPOSE_FILES=()

usage() {
    sed -n '/^# Usage:/,/^#$/p' "$0" | sed -e 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --output) OUTPUT_DIR="$2"; shift 2 ;;
        -f|--file) COMPOSE_FILES+=("-f" "$2"); shift 2 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

if [[ ${#COMPOSE_FILES[@]} -eq 0 ]]; then
    COMPOSE_FILES=("-f" "$SCRIPT_DIR/docker-compose.yml")
fi

read -r -a COMPOSE_CMD <<< "${COMPOSE:-docker compose}"
PG_USER="${POSTGRES_USER:-sigilweaver_loom}"
PG_DB="${POSTGRES_DB:-sigilweaver_loom_hub}"

compose() {
    "${COMPOSE_CMD[@]}" "${COMPOSE_FILES[@]}" "$@"
}

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
dest="$OUTPUT_DIR/loom-hub-backup-$stamp"
if [[ -e "$dest" ]]; then
    echo "Refusing to overwrite $dest" >&2
    exit 1
fi

# The backup holds password hashes and encrypted credentials: keep it private.
umask 077
mkdir -p "$dest"

cleanup_on_failure() {
    echo "Backup failed; $dest is incomplete and should be deleted." >&2
}
trap cleanup_on_failure ERR

echo "Dumping the database..."
compose exec -T postgres pg_dump -U "$PG_USER" -d "$PG_DB" \
    --format=custom --no-owner --no-privileges > "$dest/database.dump"

revision="$(compose exec -T postgres psql -U "$PG_USER" -d "$PG_DB" -Atc \
    "SELECT string_agg(version_num, ',') FROM alembic_version" | tr -d '\r')"

echo "Copying stored workflows and artifacts..."
# A one-off container on the same volumes works whether Hub runs or not.
compose run --rm --no-deps -T --entrypoint tar hub \
    -C /app/data -czf - workflows artifacts > "$dest/files.tar.gz"

{
    echo "format: 1"
    echo "created: $stamp"
    echo "migration: ${revision:-none}"
    (cd "$dest" && sha256sum database.dump files.tar.gz)
} > "$dest/manifest.txt"

trap - ERR
echo "Backup written to $dest"
echo "It does not hold Hub's secrets. Keep CONNECTION_ENCRYPTION_KEY with it."
