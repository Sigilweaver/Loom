#!/usr/bin/env bash
# =============================================================================
# Create the secret files the Docker Compose stack reads
# =============================================================================
# Creates every missing secret file. A file that already has content is never
# changed, so the script is safe to run again at any time, for example after
# an upgrade adds a new secret.
#
# A new file gets a fresh random value, unless an older setup kept that
# secret in a variable (environment or docker/.env): then the file gets that
# value, so an upgrade keeps the same database password, encryption key and
# Server identity.
#
#   File                         Variable it is taken from
#   postgres_password            POSTGRES_PASSWORD
#   session_secret               SESSION_SECRET
#   connection_encryption_key    CONNECTION_ENCRYPTION_KEY
#   server_registration_secret   SERVER_REGISTRATION_SECRET
#   server_token                 HUB_SERVER_TOKEN
#
# Usage:
#   ./init-secrets.sh                               # secrets go to docker/.secrets
#   SECRETS_DIR=/srv/loom/secrets ./init-secrets.sh
#   ./init-secrets.sh --list                        # print the secret names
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
ENV_FILE="$SCRIPT_DIR/.env"

SECRETS=(
    postgres_password
    session_secret
    connection_encryption_key
    server_registration_secret
    server_token
)

if [ "${1:-}" = "--list" ]; then
    printf '%s\n' "${SECRETS[@]}"
    exit 0
fi

# Print the value docker/.env gives a variable, as Docker Compose reads it:
# the last assignment wins, an optional "export " is ignored, a quoted value
# is taken whole, and an unquoted value ends at " #" (an inline comment).
env_file_value() {
    local name="$1" line value
    [ -f "$ENV_FILE" ] || return 0
    line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?$name[[:space:]]*=" "$ENV_FILE" | tail -n 1 || true)"
    [ -n "$line" ] || return 0
    value="${line#*=}"
    value="${value#"${value%%[![:space:]]*}"}"   # leading blanks
    case "$value" in
        \"*) value="${value#\"}"; value="${value%%\"*}" ;;
        \'*) value="${value#\'}"; value="${value%%\'*}" ;;
        *)
            value="$(printf '%s' "$value" | sed -E 's/[[:space:]]+#.*$//')"
            value="${value%"${value##*[![:space:]]}"}"   # trailing blanks
            ;;
    esac
    printf '%s' "$value"
}

# The value of a setting: the environment first, then docker/.env.
setting() {
    local name="$1"
    if [ -n "${!name:-}" ]; then
        printf '%s' "${!name}"
    else
        env_file_value "$name"
    fi
}

SECRETS_DIR="$(setting SECRETS_DIR)"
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

# The variable an older setup kept each secret in.
legacy_variable() {
    case "$1" in
        postgres_password) echo POSTGRES_PASSWORD ;;
        session_secret) echo SESSION_SECRET ;;
        connection_encryption_key) echo CONNECTION_ENCRYPTION_KEY ;;
        server_registration_secret) echo SERVER_REGISTRATION_SECRET ;;
        server_token) echo HUB_SERVER_TOKEN ;;
    esac
}

umask 077
mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"

created=0
failed=0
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

    variable="$(legacy_variable "$name")"
    value="$(setting "$variable")"
    if [ "$value" = "CHANGE_ME_IN_PRODUCTION" ]; then
        value=""
    fi

    if [ -e "$path" ] && [ -z "$value" ]; then
        # An empty file is usually a mistake. A new random database password
        # or encryption key would not match the data that already exists.
        case "$name" in
            postgres_password|connection_encryption_key)
                echo "ERROR: $name is empty. A new value would not match an existing database." >&2
                echo "       Put the old value back in '$path', or delete the file to create" >&2
                echo "       a new one (only for a database that has never started)." >&2
                failed=$((failed + 1))
                continue
                ;;
            server_token)
                echo "WARNING: server_token was empty; Hub will list the bundled Server as a new Server." >&2
                ;;
            *)
                echo "WARNING: $name was empty; writing a new value." >&2
                ;;
        esac
    fi

    tmp="$(mktemp "$SECRETS_DIR/.$name.XXXXXX")"
    if [ -n "$value" ]; then
        printf '%s' "$value" > "$tmp"
        how="from $variable"
    else
        generate "$name" > "$tmp"
        how="random"
    fi
    chmod 644 "$tmp"
    mv -f "$tmp" "$path"
    echo "created  $name ($how)"
    created=$((created + 1))
done

echo ""
echo "Secrets directory: $SECRETS_DIR ($created created)"
echo "Back up connection_encryption_key apart from your database backups:"
echo "without it, stored connection credentials cannot be decrypted."
if [ "$failed" -gt 0 ]; then
    exit 1
fi
