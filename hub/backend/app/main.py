"""FastAPI application entry point for Sigilweaver Loom Hub"""

import json
import logging
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, Request, Response
from fastapi.exception_handlers import http_exception_handler
from fastapi.middleware.cors import CORSMiddleware
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
from sqlalchemy.exc import SQLAlchemyError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app import __version__
from app.api.dependencies import CsrfRejected
from app.api.v1.router import v1_router
from app.config import settings
from app.db.database import async_session_maker
from app.domain.audit.requests import record_access_denied
from app.domain.auth.sessions import SessionManager
from app.domain.auth.setup_token import announce_setup_token, setup_token_problem
from app.domain.auth.tokens import init_token_store
from app.domain.capabilities import init_issuer
from app.domain.connections.health_poller import connection_health_poller
from app.domain.executions.dispatcher import get_dispatcher
from app.domain.schedules.scheduler import get_scheduler
from app.domain.servers.health_poller import health_poller
from app.middleware.rate_limit import limiter
from app.middleware.security_headers import SecurityHeadersMiddleware
from app.web_app import mount_web_app


class JsonFormatter(logging.Formatter):
    """JSON log formatter for production environments."""

    def format(self, record: logging.LogRecord) -> str:
        log_obj = {
            "timestamp": self.formatTime(record, self.datefmt),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        if record.exc_info:
            log_obj["exception"] = self.formatException(record.exc_info)
        return json.dumps(log_obj)


def configure_logging() -> None:
    """Configure logging based on settings."""
    root_logger = logging.getLogger()
    root_logger.setLevel(settings.log_level.upper())

    # Clear existing handlers
    root_logger.handlers.clear()

    handler = logging.StreamHandler(sys.stdout)
    if settings.log_format == "json":
        handler.setFormatter(JsonFormatter())
    else:
        handler.setFormatter(
            logging.Formatter("%(asctime)s - %(name)s - %(levelname)s - %(message)s")
        )
    root_logger.addHandler(handler)


# Configure logging at module load
configure_logging()
logger = logging.getLogger(__name__)


# Placeholder value in the example .env files; refused like an empty value.
_INSECURE_DEFAULT = "CHANGE_ME_IN_PRODUCTION"

# Required secrets that must be set (or auto-generated when
# ALLOW_INSECURE_DEFAULTS=1) before Hub can start.
_REQUIRED_SECRETS = (
    "session_secret",
    "connection_encryption_key",
    "server_registration_secret",
)

_TOKEN_RECIPE = 'python3 -c "import secrets; print(secrets.token_urlsafe(32))"'
# A Fernet key is exactly 32 random bytes in url-safe base64.
_FERNET_RECIPE = (
    'python3 -c "from cryptography.fernet import Fernet; '
    'print(Fernet.generate_key().decode())"'
)


def _recipe(name: str) -> str:
    return _FERNET_RECIPE if name == "connection_encryption_key" else _TOKEN_RECIPE


def _invalid_fernet_key(key: str) -> bool:
    from cryptography.fernet import Fernet

    try:
        Fernet(key.encode())
    except (ValueError, TypeError):
        return True
    return False


def validate_required_secrets() -> None:
    """Refuse to boot if required secrets are missing or malformed.

    The dev escape hatch (``ALLOW_INSECURE_DEFAULTS=1``) auto-generates
    ephemeral values for missing secrets and logs them once. Tokens/sessions
    issued with these values will not survive a restart. A
    CONNECTION_ENCRYPTION_KEY that is set but is not a Fernet key always stops
    Hub, since replacing it would make stored credentials unreadable.

    Must run before FastAPI/middleware import the values.
    """
    import os
    import secrets as _secrets

    # The example .env ships a placeholder, which is as public as an empty value.
    missing = [
        name
        for name in _REQUIRED_SECRETS
        if getattr(settings, name) in ("", _INSECURE_DEFAULT)
    ]

    if missing and settings.allow_insecure_defaults:
        for name in missing:
            if name == "connection_encryption_key":
                from cryptography.fernet import Fernet

                value = Fernet.generate_key().decode()
            else:
                value = _secrets.token_urlsafe(32)
            setattr(settings, name, value)
            os.environ[name.upper()] = value
            logger.warning(
                "ALLOW_INSECURE_DEFAULTS: generated ephemeral %s. "
                "Do not use this in production.",
                name.upper(),
            )
        missing = []

    problems = []
    if missing:
        recipes = "; ".join(f"{name.upper()}: {_recipe(name)}" for name in missing)
        problems.append(
            "the following secrets are unset or still "
            f"{_INSECURE_DEFAULT}: {', '.join(s.upper() for s in missing)}. "
            "With the Docker Compose files, run docker/init-secrets.sh to create "
            f"the missing secret files. Otherwise generate each value - {recipes}. "
            "For local development you may set ALLOW_INSECURE_DEFAULTS=1 to "
            "auto-generate ephemeral values (NOT for production)"
        )
    setup_problem = setup_token_problem()
    if setup_problem:
        problems.append(setup_problem)
    key = settings.connection_encryption_key
    if "connection_encryption_key" not in missing and _invalid_fernet_key(key):
        problems.append(
            "CONNECTION_ENCRYPTION_KEY is not a valid Fernet key (32 random "
            "bytes in url-safe base64). Generate one with: "
            f"{_FERNET_RECIPE}. If Hub already stores connections, restore the "
            "key it used instead: a new key cannot decrypt them"
        )
    if not problems:
        return

    msg = "FATAL: Hub refuses to start - " + ". Also, ".join(problems) + "."
    logger.critical(msg)
    raise SystemExit(msg)


validate_required_secrets()


def validate_oidc_settings() -> None:
    """Refuse to boot with single sign-on half set up.

    An issuer with no client secret or redirect address would fail at the
    first sign-in, and a plain http:// provider would send ID tokens in the
    clear, so both stop Hub at startup instead.
    """
    from app.domain.auth import oidc

    problems = oidc.configuration_problems()
    if not problems:
        return
    msg = "FATAL: Hub refuses to start - OIDC_ISSUER is set but " + "; ".join(problems) + "."
    logger.critical(msg)
    raise SystemExit(msg)


validate_oidc_settings()


# Session cleanup interval (default 1 hour, configurable via settings)
SESSION_CLEANUP_INTERVAL = settings.session_cleanup_interval_seconds


async def _session_cleanup_loop() -> None:
    """Background task to periodically clean up expired sessions.

    Runs forever until cancelled; each pass deletes at most
    ``settings.session_cleanup_batch_size`` rows to keep the delete
    transaction short. If a pass removes a full batch, an immediate
    follow-up pass drains the remaining backlog before sleeping again.
    """
    import asyncio

    batch_size = settings.session_cleanup_batch_size
    while True:
        try:
            await asyncio.sleep(SESSION_CLEANUP_INTERVAL)
            while True:
                async with async_session_maker() as db:
                    manager = SessionManager(db)
                    deleted = await manager.cleanup_expired_sessions(
                        batch_size=batch_size
                    )
                if deleted > 0:
                    logger.info(f"Cleaned up {deleted} expired sessions")
                if deleted < batch_size:
                    break
        except asyncio.CancelledError:
            break
        except SQLAlchemyError:
            # Keep the cleanup loop alive across transient database failures;
            # the next pass retries after the normal interval.
            logger.exception("Session cleanup database error")



@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Manage application lifespan events."""
    import asyncio

    logger.info("Sigilweaver Loom Hub starting up...")

    # A new Hub's first account needs the setup token; say what it is.
    await announce_setup_token(async_session_maker)

    # Initialize server token infrastructure
    token_store = init_token_store()
    init_issuer(token_store, settings)
    await token_store.start()

    # Start server health polling
    await health_poller.start()

    # Start connection health polling
    await connection_health_poller.start()

    # Start the execution dispatcher: claims queued executions from the
    # database (including ones queued before a restart) and runs the
    # recovery sweep.
    dispatcher = get_dispatcher()
    await dispatcher.start()

    # Start workflow scheduler
    scheduler = get_scheduler()
    await scheduler.start()

    # Start session cleanup background task
    session_cleanup_task = asyncio.create_task(_session_cleanup_loop())

    yield

    logger.info("Sigilweaver Loom Hub shutting down...")

    # Stop creating scheduled executions, then stop claiming work and wind
    # down this process's runs (preparing runs are released to other Hub
    # processes; running ones get EXECUTION_SHUTDOWN_GRACE_SECONDS).
    await scheduler.stop()
    await dispatcher.stop()

    # Give failure webhooks still being sent a moment to finish.
    from app.domain.notifications.dispatch import shutdown as stop_webhooks

    await stop_webhooks(settings.webhook_timeout_seconds)

    # Stop session cleanup
    session_cleanup_task.cancel()
    try:
        await session_cleanup_task
    except asyncio.CancelledError:
        pass

    # Stop token store cleanup
    await token_store.stop()

    # Stop health polling
    await health_poller.stop()

    # Stop connection health polling
    await connection_health_poller.stop()


application = FastAPI(
    title="Sigilweaver Loom Hub",
    description="Workflow management and server coordination for Sigilweaver Loom",
    version=__version__,
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
)

# Configure CORS
application.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Rate limiting
application.state.limiter = limiter


async def _handle_rate_limit_exceeded(request: Request, exc: Exception) -> Response:
    """Return the 429 response (with Retry-After) for an exceeded rate limit."""
    if not isinstance(exc, RateLimitExceeded):
        raise exc
    return _rate_limit_exceeded_handler(request, exc)


application.add_exception_handler(RateLimitExceeded, _handle_rate_limit_exceeded)
application.add_middleware(SlowAPIMiddleware)

# Added last, so it is the outermost middleware and also covers CORS answers,
# rate-limit refusals and error responses.
application.add_middleware(SecurityHeadersMiddleware)


async def _handle_http_exception(request: Request, exc: Exception) -> Response:
    """Answer an HTTPException as FastAPI does, auditing every 403 first.

    Role checks, ownership checks and CSRF rejections all end as a 403
    HTTPException, so recording here covers each of them once per request.
    The route's database session is already closed when this runs.
    """
    if not isinstance(exc, StarletteHTTPException):
        raise exc
    if exc.status_code == 403:
        await record_access_denied(request, csrf=isinstance(exc, CsrfRejected))
    return await http_exception_handler(request, exc)


application.add_exception_handler(StarletteHTTPException, _handle_http_exception)

# Include API v1 routes
application.include_router(v1_router, prefix="/api/v1")


# Mount static files for production (when frontend is bundled with backend)
_static_mounted = False
if settings.static_files_path:
    static_path = Path(settings.static_files_path)
    if static_path.exists() and static_path.is_dir():
        # Note: Mount at "/" must come after all API routes are registered
        mount_web_app(application, str(static_path))
        _static_mounted = True
        logger.info(f"Serving static files from {static_path}")
    else:
        logger.warning(f"Static files path does not exist: {static_path}")


# Only register root endpoint when not serving static files
if not _static_mounted:

    @application.get("/")
    async def root() -> dict[str, str]:
        """Root endpoint - basic service information"""
        return {
            "service": "Sigilweaver Loom Hub",
            "version": __version__,
            "docs": "/docs",
        }


# Export as 'app' for ASGI servers
app = application


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host=settings.host,
        port=settings.port,
        reload=settings.reload,
        log_level=settings.log_level,
    )
