#!/usr/bin/env bash
# =============================================================================
# Create the secret files the Docker Compose stack reads
# =============================================================================
# Creates every missing secret file with a fresh random value. A file that
# already has content is never changed, so the script is safe to run again at
# any time, for example after an upgrade adds a new secret.
#
# Usage:
#   ./init-secrets.sh                               # secrets go to docker/.secrets
#   SECRETS_DIR=/srv/loom/secrets ./init-secrets.sh
#
# SECRETS_DIR is read from the environment or from docker/.env, the same
# setting docker-compose.yml uses. A relative path is relative to docker/.
#
# Permissions: the directory is 0700, so only its owner can open the files on
# this host. The files are 0644 because Compose bind-mounts them into the
# containers, where Hub and Server run as a non-root user (UID 1000) that
# must be able to read them.
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# SECRETS_DIR: environment first, then docker/.env, then the default.
if [ -z "${SECRETS_DIR:-}" ] && [ -f "$SCRIPT_DIR/.env" ]; then
    SECRETS_DIR="$(sed -n 's/^[[:space:]]*SECRETS_DIR[[:space:]]*=[[:space:]]*//p' "$SCRIPT_DIR/.env" | tail -n 1)"
    SECRETS_DIR="${SECRETS_DIR%\"}"
    SECRETS_DIR="${SECRETS_DIR#\"}"
fi
SECRETS_DIR="${SECRETS_DIR:-./.secrets}"
case "$SECRETS_DIR" in
    /*) ;;
    *) SECRETS_DIR="$SCRIPT_DIR/${SECRETS_DIR#./}" ;;
esac

random_hex() {
    # $1 bytes of randomness as lowercase hex
    od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'
}

fernet_key() {
    # A Fernet key is 32 random bytes in url-safe base64 (44 characters).
    head -c 32 /dev/urandom | base64 | tr -d '\n' | tr '+/' '-_'
}

generate() {
    case "$1" in
        postgres_password) random_hex 24 ;;
        connection_encryption_key) fernet_key ;;
        *) random_hex 32 ;;
    esac
}

SECRETS=(
    postgres_password
    session_secret
    connection_encryption_key
    server_registration_secret
    server_token
)

umask 077
mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"

created=0
for name in "${SECRETS[@]}"; do
    path="$SECRETS_DIR/$name"
    if [ -s "$path" ]; then
        echo "kept     $name"
        owner="$(stat -c %u "$path" 2>/dev/null || true)"
        mode="$(stat -c %a "$path" 2>/dev/null || true)"
        # The containers' user (UID 1000) reads the file through "others"
        # unless it owns the file.
        if [ -n "$owner" ] && [ -n "$mode" ] && [ "$owner" != "1000" ] \
            && [ $(( ${mode: -1} & 4 )) -eq 0 ]; then
            echo "WARNING: $name (mode $mode, owner UID $owner) cannot be read by the" >&2
            echo "         containers' user (UID 1000). Fix with: chmod 644 '$path'" >&2
        fi
        continue
    fi
    tmp="$(mktemp "$SECRETS_DIR/.$name.XXXXXX")"
    generate "$name" > "$tmp"
    chmod 644 "$tmp"
    mv -f "$tmp" "$path"
    echo "created  $name"
    created=$((created + 1))
done

echo ""
echo "Secrets directory: $SECRETS_DIR ($created created)"
echo "Back up connection_encryption_key apart from your database backups:"
echo "without it, stored connection credentials cannot be decrypted."
