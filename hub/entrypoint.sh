#!/bin/bash
# =============================================================================
# Sigilweaver Loom Hub - Container Entrypoint
# =============================================================================
# Handles:
#   - Graceful shutdown with signal trapping
#   - Startup validation (required secrets)
#   - Database migrations
#   - Server launch
#   - Administration commands (db-status, create-owner, reset-password, ...)
#
# Administration commands use the same secrets and DATABASE_URL as the Hub:
#   docker compose run --rm hub help
#
# Progress messages go to stderr, so standard output carries only what a
# command prints: TOKEN=$(docker compose run --rm -T hub setup-token) works.
# =============================================================================

set -e

# Progress and information, kept off standard output.
log() {
    echo "$@" >&2
}

# =============================================================================
# Signal Handling for Graceful Shutdown
# =============================================================================

# Track child process PID
CHILD_PID=""

cleanup() {
    log "Received shutdown signal, gracefully stopping..."
    if [ -n "$CHILD_PID" ]; then
        kill -TERM "$CHILD_PID" 2>/dev/null || true
        wait "$CHILD_PID" 2>/dev/null || true
    fi
    log "Shutdown complete."
    exit 0
}

# Trap SIGTERM and SIGINT for graceful shutdown
trap cleanup SIGTERM SIGINT

# =============================================================================
# Help
# =============================================================================
# Answered before any secret is read or checked, so it works on a Hub that is
# not configured yet.

print_help() {
    cat <<'HELP'
Usage: docker compose run --rm hub COMMAND [ARGS]

  serve                     Migrate the database and start Hub (the default)
  migrate                   Migrate the database and exit
  db-status                 Show the database's migration, users and Owner
  setup-token               Print the token for creating the first account
  create-owner              Create the Owner account of a Hub that has none
                            [--username NAME] [--password-stdin]
  reset-password USERNAME   Set a new password (printed, or --password-stdin),
                            ending the account's sessions and any lock
  unlock USERNAME           End a lock after repeated wrong passwords
  shell                     Open a shell in the container
  help                      Show this help

Add --help after a command for its options.
HELP
}

case "${1:-}" in
    help|--help|-h)
        print_help
        exit 0
        ;;
esac

# =============================================================================
# Secret Loading from Docker Secrets
# =============================================================================
# Docker secrets are mounted as files at /run/secrets/<name>
# Environment variables ending in _FILE point to these files
# This function reads the file and exports the value to the base variable name

load_secret_from_file() {
    local var_name="$1"
    local file_var="${var_name}_FILE"
    local file_path="${!file_var}"
    
    # If file path is set and file exists, read it
    if [ -n "$file_path" ] && [ -f "$file_path" ]; then
        if [ ! -r "$file_path" ]; then
            echo "ERROR: $file_var points to $file_path, which user $(id -u) cannot read." >&2
            echo "       Make the secret file readable by UID $(id -u) (docker/init-secrets.sh creates readable files)." >&2
            exit 1
        fi
        local value
        # Strip trailing newlines to avoid issues with cryptographic keys
        value="$(tr -d '\n' < "$file_path")"
        export "$var_name"="$value"
        log "Loaded $var_name from secret file"
    fi
}

# Load secrets from Docker secret files (if mounted)
load_secret_from_file "SESSION_SECRET"
load_secret_from_file "CONNECTION_ENCRYPTION_KEY"
load_secret_from_file "SERVER_REGISTRATION_SECRET"
load_secret_from_file "POSTGRES_PASSWORD"
load_secret_from_file "SETUP_TOKEN"

# =============================================================================
# Database URL Construction
# =============================================================================
# Preferred: DATABASE_URL_TEMPLATE with __PASSWORD__ placeholder + DATABASE_PASSWORD_FILE
# Fallback:  DATABASE_URL with empty password (user:@host) + POSTGRES_PASSWORD env var

construct_database_url() {
    # Preferred: Build DATABASE_URL from template + secret file
    if [ -n "$DATABASE_URL_TEMPLATE" ] && [ -n "$DATABASE_PASSWORD_FILE" ] && [ -f "$DATABASE_PASSWORD_FILE" ]; then
        if [ ! -r "$DATABASE_PASSWORD_FILE" ]; then
            echo "ERROR: DATABASE_PASSWORD_FILE points to $DATABASE_PASSWORD_FILE, which user $(id -u) cannot read." >&2
            echo "       Make the secret file readable by UID $(id -u) (docker/init-secrets.sh creates readable files)." >&2
            exit 1
        fi
        local password
        password="$(tr -d '\n' < "$DATABASE_PASSWORD_FILE")"
        local encoded_password
        encoded_password=$(printf '%s' "$password" | python3 -c "import sys, urllib.parse; print(urllib.parse.quote(sys.stdin.read(), safe=''))" 2>/dev/null || printf '%s' "$password")
        export DATABASE_URL="${DATABASE_URL_TEMPLATE//__PASSWORD__/$encoded_password}"
        log "Constructed DATABASE_URL from template + secret"
        return
    fi

    # Fallback: legacy pattern - DATABASE_URL with empty password (user:@host)
    if [ -n "$DATABASE_URL" ] && [[ "$DATABASE_URL" =~ :\/\/([^:]+):@([^/]+) ]]; then
        local user="${BASH_REMATCH[1]}"
        local host_and_rest="${BASH_REMATCH[2]}"
        local scheme="${DATABASE_URL%%://*}"
        local db_path="${DATABASE_URL#*@*/}"
        
        if [ -n "$POSTGRES_PASSWORD" ]; then
            # URL-encode the password to handle special characters (@, :, /, %, etc.)
            # Use stdin to avoid shell injection with special characters like '''
            local encoded_password
            encoded_password=$(printf '%s' "$POSTGRES_PASSWORD" | python3 -c "import sys, urllib.parse; print(urllib.parse.quote(sys.stdin.read(), safe=''))" 2>/dev/null || printf '%s' "$POSTGRES_PASSWORD")
            export DATABASE_URL="${scheme}://${user}:${encoded_password}@${host_and_rest}/${db_path}"
            log "Constructed DATABASE_URL with password from secret"
        else
            echo "WARNING: DATABASE_URL has empty password and POSTGRES_PASSWORD not set" >&2
        fi
    fi
}

construct_database_url

# =============================================================================
# Startup Validation
# =============================================================================

validate_required_env() {
    local var_name="$1"
    local var_value="${!var_name}"
    
    if [ -z "$var_value" ]; then
        echo "ERROR: Required environment variable $var_name is not set" >&2
        exit 1
    fi
    
    # Check for insecure defaults
    if [ "$var_value" = "CHANGE_ME_IN_PRODUCTION" ]; then
        echo "ERROR: $var_name is set to insecure default value" >&2
        exit 1
    fi
}

log "=== Sigilweaver Loom Hub Startup ==="
log "Version: $(python -c 'from app import __version__; print(__version__)' 2>/dev/null || echo 'unknown')"
log "Validating configuration..."

# Required variables
validate_required_env "DATABASE_URL"
validate_required_env "SESSION_SECRET"
validate_required_env "CONNECTION_ENCRYPTION_KEY"
validate_required_env "SERVER_REGISTRATION_SECRET"

log "Configuration validated."

# =============================================================================
# Database Migrations
# =============================================================================

wait_for_database() {
    # Wait for database to be ready (using asyncpg since that's what we have)
    local max_attempts=30
    local attempt=1
    
    while [ $attempt -le $max_attempts ]; do
        if python -c "
import asyncio
import asyncpg
import os

async def check():
    url = os.environ.get('DATABASE_URL', '')
    # Convert SQLAlchemy URL to asyncpg format
    # postgresql+asyncpg://user:pass@host:port/db -> postgresql://user:pass@host:port/db
    url = url.replace('+asyncpg', '')
    conn = await asyncpg.connect(url)
    await conn.execute('SELECT 1')
    await conn.close()

asyncio.run(check())
" 2>/dev/null; then
            log "Database connection successful."
            break
        fi
        
        log "Waiting for database... (attempt $attempt/$max_attempts)"
        sleep 2
        attempt=$((attempt + 1))
    done
    
    if [ $attempt -gt $max_attempts ]; then
        echo "ERROR: Could not connect to database after $max_attempts attempts" >&2
        exit 1
    fi
}

run_migrations() {
    log "Running database migrations..."
    wait_for_database

    # A database that a newer Hub migrated cannot be migrated by this one
    # (Alembic would fail with "Can't locate revision" on every start). Stop
    # with an explanation instead.
    local status=0
    python -m app.cli check-schema || status=$?
    if [ $status -ne 0 ]; then
        echo "Stopped before migrating: see the message above." >&2
        exit $status
    fi

    # Run Alembic migrations (use python -m to avoid shebang path issues)
    python -m alembic upgrade head
    log "Migrations complete."
}


# =============================================================================
# Commands
# =============================================================================

case "${1:-serve}" in
    serve)
        run_migrations
        log "Starting Hub server on ${HOST:-0.0.0.0}:${PORT:-25802}..."
        python -m uvicorn app.main:application \
            --host "${HOST:-0.0.0.0}" \
            --port "${PORT:-25802}" \
            --log-level "${LOG_LEVEL:-info}" \
            --no-access-log &
        CHILD_PID=$!
        wait "$CHILD_PID" || true
        ;;
    migrate)
        run_migrations
        ;;
    db-status|setup-token|create-owner|reset-password|unlock|check-schema)
        wait_for_database
        exec python -m app.cli "$@"
        ;;
    shell)
        exec /bin/bash
        ;;
    *)
        exec "$@"
        ;;
esac
