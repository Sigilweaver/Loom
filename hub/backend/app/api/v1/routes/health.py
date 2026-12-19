"""Health and readiness checks.

``/health`` answers as long as the process runs (liveness). ``/health/ready``
also checks that the database answers and that its schema is at the newest
migration (readiness), so a load balancer or orchestrator sends traffic only
to a Hub that can serve it. Both are public and say nothing about the data.
"""

import asyncio
import logging

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app import __version__
from app.db.database import get_db
from app.db.revisions import applied_revisions, schema_state

logger = logging.getLogger(__name__)

router = APIRouter()

DATABASE_TIMEOUT_SECONDS = 5.0


class ReadinessChecks(BaseModel):
    database: str
    migrations: str


class ReadinessResponse(BaseModel):
    status: str
    version: str
    checks: ReadinessChecks


@router.get("/health")
async def health_check() -> dict[str, str]:
    """Health check endpoint for load balancers and monitoring"""
    return {
        "status": "healthy",
        "version": __version__,
    }


async def _schema_state(db: AsyncSession) -> tuple[str, str]:
    """(database, migrations) check results."""
    try:
        await asyncio.wait_for(db.execute(text("SELECT 1")), DATABASE_TIMEOUT_SECONDS)
    except (SQLAlchemyError, OSError, TimeoutError) as exc:
        logger.warning("Readiness: database check failed: %s", exc)
        return "unavailable", "unknown"
    try:
        applied = await applied_revisions(db)
    except SQLAlchemyError as exc:
        logger.warning("Readiness: migration check failed: %s", exc)
        return "ok", "unknown"
    # "ahead" means a newer build migrated the database, as after a rollback.
    return "ok", schema_state(applied)


@router.get(
    "/health/ready",
    response_model=ReadinessResponse,
    responses={503: {"model": ReadinessResponse, "description": "Hub cannot serve requests"}},
)
async def readiness_check(
    response: Response, db: AsyncSession = Depends(get_db)
) -> ReadinessResponse:
    """Readiness: the database answers and its schema is current."""
    database, migrations = await _schema_state(db)
    ready = database == "ok" and migrations == "ok"
    if not ready:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    return ReadinessResponse(
        status="ready" if ready else "not_ready",
        version=__version__,
        checks=ReadinessChecks(database=database, migrations=migrations),
    )
