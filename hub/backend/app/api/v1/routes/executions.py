"""Execution management routes.

Provides endpoints for triggering and tracking workflow executions.
"""

import asyncio
import json
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import CurrentUser, RequireUser
from app.db.database import get_db
from app.db.models import ExecutionRecord, Workflow
from app.domain.artifacts import (
    ArtifactCorruptedError,
    ArtifactNotFoundError,
    ArtifactService,
    get_artifact_store,
)
from app.domain.auth.roles import Role, get_role_level
from app.domain.auth.sessions import SessionInfo
from app.domain.executions import (
    ExecutionInfo,
    ExecutionNotFoundError,
    ExecutionService,
    ExecutionServiceError,
    NoAvailableServerError,
    ServerAccessError,
    ServerNotFoundError,
    TriggerExecutionInput,
    TriggerType,
    WorkflowNotFoundError,
)
from app.domain.executions.broker import GLOBAL_TOPIC, execution_broker
from app.domain.executions.compare import RunComparison, RunFacts, compare_runs
from app.domain.executions.run_log import failed_tool_id, list_steps
from app.domain.executions.schemas import (
    ExecutionLogEntryResponse,
    ExecutionLogsResponse,
    ExecutionRecordResponse,
    ExecutionRecordSummary,
)

router = APIRouter(prefix="/executions", tags=["executions"])


async def require_own_workflow(db: AsyncSession, workflow_id: UUID, user_id: UUID) -> None:
    """Users run and schedule only workflows they uploaded (see roles.md).

    A missing workflow is left to the service, which reports 404.
    """
    row = (
        await db.execute(select(Workflow.uploaded_by_id).where(Workflow.id == workflow_id))
    ).first()
    if row is not None and row.uploaded_by_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only run or schedule workflows you uploaded",
        )

# Execution statuses after which no further events will be emitted.
_TERMINAL_STATUSES = frozenset({"completed", "failed", "cancelled"})

# Idle interval before emitting an SSE comment to keep the connection (and any
# intermediary proxies) from timing the stream out.
_SSE_HEARTBEAT_SECONDS = 15.0


def _sse_event(data: str, event: str | None = None) -> str:
    """Format a Server-Sent Events frame."""
    lines: list[str] = []
    if event is not None:
        lines.append(f"event: {event}")
    for line in data.split("\n"):
        lines.append(f"data: {line}")
    return "\n".join(lines) + "\n\n"


def _to_iso_utc(dt: datetime) -> str:
    """Convert datetime to ISO format with UTC timezone suffix."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.isoformat()


class ExecutionTrigger(BaseModel):
    """Request to trigger an execution."""

    workflow_id: UUID
    server_id: UUID | None = None  # None = auto-select (round-robin)


class ExecutionResponse(BaseModel):
    """Execution details."""

    id: UUID
    workflow_id: UUID
    workflow_name: str
    server_id: UUID
    server_name: str
    trigger_type: str  # manual, scheduled, api
    triggered_by: str | None
    schedule_id: UUID | None
    status: str  # queued, running, completed, failed, cancelled
    queued_at: str
    started_at: str | None
    completed_at: str | None
    success: bool | None
    error_message: str | None
    duration_seconds: float | None


class ExecutionListResponse(BaseModel):
    """List of executions."""

    executions: list[ExecutionResponse]
    total: int


class ExecutionComparisonResponse(BaseModel):
    """Two runs side by side and how the second differs from the first."""

    a: ExecutionResponse
    b: ExecutionResponse
    comparison: RunComparison


class ArtifactResponse(BaseModel):
    """Metadata for a stored execution output artifact."""

    id: UUID
    execution_id: UUID
    name: str
    media_type: str
    sha256: str
    size_bytes: int
    row_count: int | None
    created_at: str


class ArtifactListResponse(BaseModel):
    """List of artifacts for an execution."""

    artifacts: list[ArtifactResponse]
    total: int


def _info_to_response(info: ExecutionInfo) -> ExecutionResponse:
    """Convert ExecutionInfo to API response."""
    return ExecutionResponse(
        id=info.id,
        workflow_id=info.workflow_id,
        workflow_name=info.workflow_name,
        server_id=info.server_id,
        server_name=info.server_name,
        trigger_type=info.trigger_type.value,
        triggered_by=info.triggered_by,
        schedule_id=info.schedule_id,
        status=info.status.value,
        queued_at=_to_iso_utc(info.queued_at),
        started_at=_to_iso_utc(info.started_at) if info.started_at else None,
        completed_at=_to_iso_utc(info.completed_at) if info.completed_at else None,
        success=info.success,
        error_message=info.error_message,
        duration_seconds=info.duration_seconds,
    )


def _get_service(db: AsyncSession) -> ExecutionService:
    """Create ExecutionService instance."""
    return ExecutionService(db)


# =============================================================================
# Execution List/Search
# =============================================================================


@router.get("", response_model=ExecutionListResponse)
async def list_executions(
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
    workflow_id: UUID | None = Query(None),
    server_id: UUID | None = Query(None),
    status: str | None = Query(None),
    triggered_by: str | None = Query(None),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    since: datetime | None = Query(None, description="Queued at or after this time"),
    until: datetime | None = Query(None, description="Queued at or before this time"),
    search: str | None = Query(
        None,
        max_length=200,
        description="Text matched against workflow, server and triggered-by names",
    ),
    sort: Literal[
        "queued_at", "started_at", "workflow_name", "status", "duration"
    ] = Query("queued_at", description="Sort key"),
    order: Literal["asc", "desc"] = Query("desc", description="Sort direction"),
) -> ExecutionListResponse:
    """List executions with filtering.

    For regular users: Returns only their own executions.
    For auditor+: Returns all executions (can filter by triggered_by).

    Query parameters:
    - workflow_id: Filter by workflow
    - server_id: Filter by server
    - status: Filter by status (queued, running, completed, failed, cancelled)
    - triggered_by: Filter by triggering username (auditor+ only)
    - limit: Maximum results (default 50, max 200)
    - offset: Pagination offset
    - since / until: Bounds on the time the execution was queued
    - search: Case-insensitive match on workflow, server or triggered-by name
    - sort / order: Sort key and direction (default newest first)
    """
    service = _get_service(db)
    list_options: dict[str, Any] = {
        "since": since,
        "until": until,
        "search": search,
        "sort": sort,
        "order": order,
    }

    # Regular users can only see their own executions
    auditor_level = get_role_level(Role.AUDITOR)
    user_level = get_role_level(user.role)

    if user_level > auditor_level:
        # Regular user - force filter to own executions, scheduled runs of
        # their own schedules included
        executions, total = await service.list_executions(
            workflow_id=workflow_id,
            server_id=server_id,
            status=status,
            triggered_by_id=user.user_id,
            limit=limit,
            offset=offset,
            **list_options,
        )
    else:
        # Auditor+ - can see all, optionally filter by the triggered-by label
        executions, total = await service.list_executions(
            workflow_id=workflow_id,
            server_id=server_id,
            status=status,
            triggered_by=triggered_by,
            limit=limit,
            offset=offset,
            **list_options,
        )
    return ExecutionListResponse(
        executions=[_info_to_response(e) for e in executions],
        total=total,
    )


# =============================================================================
# Live Execution Streaming (Server-Sent Events)
# =============================================================================


@router.get("/stream")
async def stream_executions(
    request: Request,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Stream live execution status updates as Server-Sent Events.

    Powers the dashboard's live view without polling on a single-node Hub.
    Regular users only receive events for their own executions; auditor+ see
    all. Each ``update`` event carries the same shape as the REST execution
    response. The stream stays open indefinitely, emitting heartbeat comments
    while idle, and ends when the client disconnects.
    """
    is_auditor = get_role_level(user.role) <= get_role_level(Role.AUDITOR)
    # Events carry ids as JSON strings.
    own_id = str(user.user_id)
    # Return the request's connection to the pool: the stream itself never
    # touches the database and can stay open for hours.
    await db.close()

    async def event_stream() -> AsyncGenerator[str, None]:
        with execution_broker.subscribe(GLOBAL_TOPIC) as queue:
            while True:
                if await request.is_disconnected():
                    break
                try:
                    event = await asyncio.wait_for(
                        queue.get(), timeout=_SSE_HEARTBEAT_SECONDS
                    )
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
                    continue
                if not is_auditor and event.get("triggered_by_id") != own_id:
                    continue
                yield _sse_event(json.dumps(event), event="update")

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/{execution_id}/stream")
async def stream_execution(
    execution_id: UUID,
    request: Request,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Stream a single execution's status updates as Server-Sent Events.

    Accessible to auditor+ or the user who triggered the execution. Emits the
    current state immediately on connect, then live deltas, and closes once the
    execution reaches a terminal status.
    """
    await _require_execution_access(execution_id, user, db)
    await db.close()
    service = _get_service(db)

    async def snapshot() -> dict[str, Any] | None:
        # Each read closes the session again, so an open stream does not hold
        # a pooled connection between reads.
        try:
            info = await service.get_execution(execution_id)
        except ExecutionNotFoundError:
            return None
        finally:
            await db.close()
        return _info_to_response(info).model_dump(mode="json")

    async def event_stream() -> AsyncGenerator[str, None]:
        # Subscribe before reading the snapshot so no transition is missed in
        # the window between the snapshot and the first delivered event.
        with execution_broker.subscribe(str(execution_id)) as queue:
            current = await snapshot()
            if current is None:
                return
            yield _sse_event(json.dumps(current), event="update")
            if current["status"] in _TERMINAL_STATUSES:
                return

            while True:
                if await request.is_disconnected():
                    break
                try:
                    event = await asyncio.wait_for(
                        queue.get(), timeout=_SSE_HEARTBEAT_SECONDS
                    )
                except asyncio.TimeoutError:
                    # The run may be owned by another Hub process, whose
                    # events this process's broker never sees: re-read it.
                    latest = await snapshot()
                    if latest is None:
                        break
                    if latest["status"] != current["status"]:
                        current = latest
                        yield _sse_event(json.dumps(latest), event="update")
                        if latest["status"] in _TERMINAL_STATUSES:
                            break
                    else:
                        yield ": ping\n\n"
                    continue
                current = event
                yield _sse_event(json.dumps(event), event="update")
                if event.get("status") in _TERMINAL_STATUSES:
                    break

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("", response_model=ExecutionResponse, status_code=status.HTTP_201_CREATED)
async def trigger_execution(
    request: ExecutionTrigger,
    user: SessionInfo = RequireUser,
    db: AsyncSession = Depends(get_db),
) -> ExecutionResponse:
    """Trigger a workflow execution. Requires user role.

    Queues an execution and starts it asynchronously on the selected server.
    If no server_id is provided, an online server is selected automatically.
    """
    await require_own_workflow(db, request.workflow_id, user.user_id)
    service = _get_service(db)

    try:
        input = TriggerExecutionInput(
            workflow_id=request.workflow_id,
            server_id=request.server_id,
        )
        info = await service.trigger_execution(
            input=input,
            triggered_by=user.username,
            trigger_type=TriggerType.MANUAL,
            triggered_by_id=user.user_id,
        )
        return _info_to_response(info)

    except NoAvailableServerError as e:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(e),
        )
    except ServerAccessError as e:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=str(e),
        )
    except WorkflowNotFoundError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e),
        )
    except ServerNotFoundError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e),
        )
    except ExecutionServiceError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        )


@router.get("/compare", response_model=ExecutionComparisonResponse)
async def compare_executions(
    user: CurrentUser,
    a: UUID = Query(..., description="The run to compare from"),
    b: UUID = Query(..., description="The run to compare with"),
    db: AsyncSession = Depends(get_db),
) -> ExecutionComparisonResponse:
    """Compare two runs: status, duration, rows per output, steps and errors.

    Accessible when the caller may read both runs (auditor+, or the user
    who triggered each one).
    """
    if a == b:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Pick two different runs to compare",
        )
    first = await _require_execution_access(a, user, db)
    second = await _require_execution_access(b, user, db)
    artifacts = ArtifactService(db)

    async def facts(info: ExecutionInfo) -> RunFacts:
        stored = await artifacts.list_artifacts(info.id)
        return RunFacts(
            info=info,
            steps=await list_steps(db, info.id),
            artifacts=[(artifact.name, artifact.row_count) for artifact in stored],
        )

    return ExecutionComparisonResponse(
        a=_info_to_response(first),
        b=_info_to_response(second),
        comparison=compare_runs(await facts(first), await facts(second)),
    )


@router.get("/{execution_id}", response_model=ExecutionResponse)
async def get_execution(
    execution_id: UUID,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> ExecutionResponse:
    """Get execution details by ID.

    Accessible to auditor+ or the user who triggered the execution.
    """
    info = await _require_execution_access(execution_id, user, db)
    return _info_to_response(info)


@router.post("/{execution_id}/cancel", response_model=ExecutionResponse)
async def cancel_execution(
    execution_id: UUID,
    user: SessionInfo = RequireUser,
    db: AsyncSession = Depends(get_db),
) -> ExecutionResponse:
    """Cancel a queued or running execution. Requires user role.

    Users can only cancel their own executions.
    """
    service = _get_service(db)

    # Check ownership first
    try:
        existing = await service.get_execution(execution_id)
    except ExecutionNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Execution not found",
        )

    if existing.triggered_by_id != user.user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Cannot cancel executions triggered by other users",
        )

    try:
        info = await service.cancel_execution(execution_id)
        return _info_to_response(info)
    except ExecutionServiceError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        )


# =============================================================================
# Execution Record Endpoints (Rich Details)
# =============================================================================


def _record_to_response(record: ExecutionRecord) -> ExecutionRecordResponse:
    """Convert ExecutionRecord model to full response."""
    return ExecutionRecordResponse(
        id=record.id,
        execution_id=record.execution_id,
        status=record.status,
        success=record.success,
        started_at=record.started_at,
        completed_at=record.completed_at,
        duration_ms=record.duration_ms,
        output_rows=record.output_rows,
        output_columns=record.output_columns,
        output_bytes=record.output_bytes,
        error_type=record.error_type,
        connection_ids=[str(c) for c in record.connection_ids]
        if record.connection_ids
        else [],
        details=record.details,
    )


def _record_to_summary(record: ExecutionRecord) -> ExecutionRecordSummary:
    """Convert ExecutionRecord model to summary (without full details)."""
    return ExecutionRecordSummary(
        id=record.id,
        execution_id=record.execution_id,
        status=record.status,
        success=record.success,
        started_at=record.started_at,
        duration_ms=record.duration_ms,
        output_rows=record.output_rows,
        error_type=record.error_type,
    )


@router.get("/{execution_id}/record", response_model=ExecutionRecordResponse)
async def get_execution_record(
    execution_id: UUID,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> ExecutionRecordResponse:
    """Get full execution record including rich details.

    Accessible to auditor+ or the user who triggered the execution.
    """
    await _require_execution_access(execution_id, user, db)
    result = await db.execute(
        select(ExecutionRecord).where(ExecutionRecord.execution_id == execution_id)
    )
    record = result.scalar_one_or_none()

    if not record:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Execution record not found",
        )

    return _record_to_response(record)


@router.get("/{execution_id}/code")
async def get_execution_code(
    execution_id: UUID,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Get generated code for an execution.

    Accessible to auditor+ or the user who triggered the execution.
    """
    await _require_execution_access(execution_id, user, db)
    result = await db.execute(
        select(ExecutionRecord).where(ExecutionRecord.execution_id == execution_id)
    )
    record = result.scalar_one_or_none()

    if not record:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Execution record not found",
        )

    return {"generated_code": record.details.get("generated_code")}


@router.get("/{execution_id}/plans")
async def get_execution_plans(
    execution_id: UUID,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Get query plans for an execution.

    Accessible to auditor+ or the user who triggered the execution.
    """
    await _require_execution_access(execution_id, user, db)
    result = await db.execute(
        select(ExecutionRecord).where(ExecutionRecord.execution_id == execution_id)
    )
    record = result.scalar_one_or_none()

    if not record:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Execution record not found",
        )

    return {"plans": record.details.get("plans", {})}


@router.get("/{execution_id}/connections")
async def get_execution_connections(
    execution_id: UUID,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Get connection operations for an execution.

    Accessible to auditor+ or the user who triggered the execution.
    """
    await _require_execution_access(execution_id, user, db)
    result = await db.execute(
        select(ExecutionRecord).where(ExecutionRecord.execution_id == execution_id)
    )
    record = result.scalar_one_or_none()

    if not record:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Execution record not found",
        )

    return {"connections": record.details.get("connections", [])}


def _legacy_entry(index: int, entry: Any, fallback_time: datetime) -> ExecutionLogEntryResponse:
    """A log line from an older execution record, in the current shape."""
    if isinstance(entry, dict):
        message = entry.get("message") or entry.get("msg") or entry.get("text")
        level = str(entry.get("level") or "info").lower()
        return ExecutionLogEntryResponse(
            id=index,
            timestamp=fallback_time,
            level=level if level in ("info", "warning", "error") else "info",
            step="server",
            message=str(message) if message is not None else json.dumps(entry),
            tool_id=str(entry["tool_id"]) if entry.get("tool_id") else None,
            details={},
        )
    return ExecutionLogEntryResponse(
        id=index,
        timestamp=fallback_time,
        level="info",
        step="server",
        message=str(entry),
        tool_id=None,
        details={},
    )


@router.get("/{execution_id}/logs", response_model=ExecutionLogsResponse)
async def get_execution_logs(
    execution_id: UUID,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> ExecutionLogsResponse:
    """Get the step log for an execution, oldest entry first.

    The Hub records each step of a run (queued, picked up, sent to the
    Server, finished or failed, outputs stored). Executions from before step
    logging fall back to an older execution record's log, if one exists; with
    neither, the answer is 404.

    Accessible to auditor+ or the user who triggered the execution.
    """
    info = await _require_execution_access(execution_id, user, db)
    entries = await list_steps(db, execution_id)
    if entries:
        return ExecutionLogsResponse(
            logs=[
                ExecutionLogEntryResponse(
                    id=e.id,
                    timestamp=e.timestamp,
                    level=e.level,
                    step=e.step,
                    message=e.message,
                    tool_id=e.tool_id,
                    details=e.details or {},
                )
                for e in entries
            ],
            source="hub",
            failed_tool_id=failed_tool_id(entries),
        )

    result = await db.execute(
        select(ExecutionRecord).where(ExecutionRecord.execution_id == execution_id)
    )
    record = result.scalar_one_or_none()
    legacy = record.details.get("logs") if record is not None else None
    if not isinstance(legacy, list):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No log was recorded for this execution",
        )
    fallback_time = info.started_at or info.queued_at
    return ExecutionLogsResponse(
        logs=[_legacy_entry(i + 1, e, fallback_time) for i, e in enumerate(legacy)],
        source="record",
        failed_tool_id=None,
    )


# =============================================================================
# Execution Artifact Endpoints (output storage + retrieval)
# =============================================================================


def _artifact_to_response(artifact: Any) -> ArtifactResponse:
    """Convert an ExecutionArtifact model to its API response."""
    return ArtifactResponse(
        id=artifact.id,
        execution_id=artifact.execution_id,
        name=artifact.name,
        media_type=artifact.media_type,
        sha256=artifact.sha256,
        size_bytes=artifact.size_bytes,
        row_count=artifact.row_count,
        created_at=_to_iso_utc(artifact.created_at),
    )


async def _require_execution_access(
    execution_id: UUID, user: SessionInfo, db: AsyncSession
) -> ExecutionInfo:
    """Allow auditor+ or the execution's owner; otherwise raise.

    Returns the execution so callers need not load it again. Raises 404 if
    the execution does not exist and 403 if it exists but was triggered by
    someone else (the same split the cancel route uses).
    """
    service = _get_service(db)
    try:
        execution = await service.get_execution(execution_id)
    except ExecutionNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Execution not found",
        )

    if get_role_level(user.role) <= get_role_level(Role.AUDITOR):
        return execution
    if execution.triggered_by_id == user.user_id:
        return execution
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Cannot access executions triggered by other users",
    )


@router.get("/{execution_id}/artifacts", response_model=ArtifactListResponse)
async def list_execution_artifacts(
    execution_id: UUID,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> ArtifactListResponse:
    """List stored output artifacts for an execution.

    Accessible to auditor+ or the user who triggered the execution.
    """
    await _require_execution_access(execution_id, user, db)

    artifacts = await ArtifactService(db).list_artifacts(execution_id)
    return ArtifactListResponse(
        artifacts=[_artifact_to_response(a) for a in artifacts],
        total=len(artifacts),
    )


@router.get("/{execution_id}/artifacts/{artifact_id}")
async def download_execution_artifact(
    execution_id: UUID,
    artifact_id: UUID,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Stream a single output artifact, verifying its checksum.

    Accessible to auditor+ or the user who triggered the execution. The blob
    is checksum-verified before streaming; a corrupted blob yields 500.
    """
    await _require_execution_access(execution_id, user, db)

    service = ArtifactService(db)
    artifact = await service.get_artifact(execution_id, artifact_id)
    if artifact is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Artifact not found",
        )

    store = get_artifact_store()
    try:
        stream = store.open_stream(artifact.sha256, verify=True)
    except ArtifactNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Artifact data is missing from storage",
        )
    except ArtifactCorruptedError:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Artifact data failed checksum verification",
        )

    headers = {
        "Content-Disposition": f'attachment; filename="{artifact.name}"',
        "Content-Length": str(artifact.size_bytes),
        "X-Checksum-SHA256": artifact.sha256,
    }
    return StreamingResponse(
        stream,
        media_type=artifact.media_type,
        headers=headers,
    )
