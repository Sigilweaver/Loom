"""Send failure webhooks for finished runs, in the background.

The run's own record is already committed when this is called, and nothing
here can change it: a webhook that cannot be sent is written to the delivery
log and the Hub log, and the run stays as it is.

For each failed run the Hub-wide webhook (if on) and the run's schedule
webhook (if the run came from a schedule and that webhook is on) are sent.
When both point at the same URL it is sent once, as the schedule's.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
import weakref
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import Execution, ScheduleWebhook, Server, Workflow
from app.domain.executions.run_log import failed_tool_id, list_steps
from app.domain.notifications import delivery
from app.domain.notifications.service import (
    EVENT_FAILED,
    SecretUnreadableError,
    decrypt_secret,
    get_global,
)

logger = logging.getLogger(__name__)

_tasks: set[asyncio.Task[None]] = set()


@dataclass(frozen=True)
class _Target:
    scope: str
    url: str
    secret_encrypted: str | None
    schedule_id: uuid.UUID | None


def _resolve_session_maker() -> async_sessionmaker[AsyncSession]:
    # Looked up at call time so tests can patch the module attribute.
    from app.db import database

    return database.async_session_maker


def schedule_failure_notifications(
    execution_ids: Iterable[uuid.UUID],
    session_maker: async_sessionmaker[AsyncSession] | None = None,
) -> None:
    """Start sending failure webhooks for these runs without waiting."""
    ids = list(dict.fromkeys(execution_ids))
    if not ids:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        logger.error(
            "No event loop to send failure webhooks for execution(s) %s",
            ", ".join(str(i) for i in ids),
        )
        return
    task = loop.create_task(notify_failed_runs(ids, session_maker or _resolve_session_maker()))
    _tasks.add(task)
    task.add_done_callback(_finished)


def _finished(task: asyncio.Task[None]) -> None:
    _tasks.discard(task)
    if task.cancelled():
        logger.warning("Failure webhook sending was cancelled before it finished")
        return
    exc = task.exception()
    if exc is not None:
        logger.error("Failure webhook sending stopped with an error", exc_info=exc)


async def drain() -> None:
    """Wait until every webhook started so far has been sent (used by tests)."""
    while _tasks:
        await asyncio.gather(*list(_tasks), return_exceptions=True)


async def shutdown(grace_seconds: float) -> None:
    """On Hub shutdown, let webhooks in flight finish, then cancel the rest."""
    if not _tasks:
        return
    pending = list(_tasks)
    _done, still = await asyncio.wait(pending, timeout=grace_seconds)
    for task in still:
        task.cancel()
    if still:
        logger.warning("Cancelled %d failure webhook(s) still sending at shutdown", len(still))
        await asyncio.gather(*still, return_exceptions=True)


def _iso(value: Any) -> str | None:
    return value.isoformat() if value is not None else None


async def _payload(
    db: AsyncSession, execution: Execution, workflow: str, server: str
) -> dict[str, Any]:
    entries = await list_steps(db, execution.id)
    return {
        "execution": {
            "id": str(execution.id),
            "workflow_id": str(execution.workflow_id),
            "workflow_name": workflow,
            "server_name": server,
            "trigger_type": execution.trigger_type,
            "triggered_by": execution.triggered_by,
            "schedule_id": str(execution.schedule_id) if execution.schedule_id else None,
            "status": execution.status,
            "queued_at": _iso(execution.queued_at),
            "started_at": _iso(execution.started_at),
            "completed_at": _iso(execution.completed_at),
            "duration_seconds": execution.duration_seconds,
            "error_message": execution.error_message,
            "failed_tool_id": failed_tool_id(entries),
        }
    }


async def _deliver(target: _Target, body: bytes) -> delivery.DeliveryResult:
    try:
        secret = decrypt_secret(target.secret_encrypted)
    except SecretUnreadableError as exc:
        logger.error("Not sending %s webhook: %s", target.scope, exc)
        return delivery.DeliveryResult("failed", None, str(exc), 0, 0)
    return await delivery.send(target.url, secret, EVENT_FAILED, body)


# At most this many webhook requests are in flight at once across the Hub, so a
# burst of failed runs cannot flood the targets or the event loop.
MAX_CONCURRENT_DELIVERIES = 8
_send_slots: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = (
    weakref.WeakKeyDictionary()
)


def _slots() -> asyncio.Semaphore:
    # One semaphore per event loop: a semaphore must not be shared across loops.
    loop = asyncio.get_running_loop()
    slots = _send_slots.get(loop)
    if slots is None:
        slots = _send_slots[loop] = asyncio.Semaphore(MAX_CONCURRENT_DELIVERIES)
    return slots


@dataclass(frozen=True)
class _Job:
    execution_id: uuid.UUID
    targets: list[_Target]
    body: bytes


async def _deliver_limited(target: _Target, body: bytes) -> delivery.DeliveryResult:
    async with _slots():
        return await _deliver(target, body)


async def _collect_jobs(
    execution_ids: list[uuid.UUID], session_maker: async_sessionmaker[AsyncSession]
) -> list[_Job]:
    """Read what each failed run needs sent. The session is closed on return."""
    async with session_maker() as db:
        settings_row = await get_global(db)
        global_target: _Target | None = None
        if settings_row and settings_row.webhook_enabled and settings_row.webhook_url:
            global_target = _Target(
                "global",
                settings_row.webhook_url,
                settings_row.webhook_secret_encrypted,
                None,
            )
        rows = (
            await db.execute(
                select(Execution, Workflow.name, Server.name)
                .join(Workflow, Workflow.id == Execution.workflow_id)
                .join(Server, Server.id == Execution.server_id)
                .where(Execution.id.in_(execution_ids), Execution.status == "failed")
            )
        ).all()
        schedule_ids = {r[0].schedule_id for r in rows if r[0].schedule_id is not None}
        schedule_hooks: dict[uuid.UUID, ScheduleWebhook] = {}
        if schedule_ids:
            hooks = await db.execute(
                select(ScheduleWebhook).where(
                    ScheduleWebhook.schedule_id.in_(schedule_ids),
                    ScheduleWebhook.enabled.is_(True),
                )
            )
            schedule_hooks = {h.schedule_id: h for h in hooks.scalars()}
        if global_target is None and not schedule_hooks:
            return []

        jobs: list[_Job] = []
        for execution, workflow_name, server_name in rows:
            targets: list[_Target] = []
            hook = schedule_hooks.get(execution.schedule_id) if execution.schedule_id else None
            if hook is not None:
                targets.append(
                    _Target("schedule", hook.url, hook.secret_encrypted, hook.schedule_id)
                )
            if global_target is not None and all(t.url != global_target.url for t in targets):
                targets.append(global_target)
            if not targets:
                continue
            body = delivery.encode_payload(
                EVENT_FAILED, await _payload(db, execution, workflow_name, server_name)
            )
            jobs.append(_Job(execution.id, targets, body))
        return jobs


async def notify_failed_runs(
    execution_ids: list[uuid.UUID], session_maker: async_sessionmaker[AsyncSession]
) -> None:
    """Send the failure webhooks for these runs and log each delivery.

    No database connection is held while requests are in flight: the runs are
    read in one short session and the delivery log is written in another.
    """
    try:
        jobs = await _collect_jobs(execution_ids, session_maker)
        if not jobs:
            return
        results = await asyncio.gather(
            *(
                asyncio.gather(*(_deliver_limited(t, job.body) for t in job.targets))
                for job in jobs
            )
        )
        async with session_maker() as db:
            for job, job_results in zip(jobs, results, strict=True):
                for target, result in zip(job.targets, job_results, strict=True):
                    if result.status != "delivered":
                        logger.warning(
                            "Failure webhook (%s) for execution %s was not delivered: %s",
                            target.scope,
                            job.execution_id,
                            result.error,
                        )
                    db.add(
                        delivery.delivery_row(
                            scope=target.scope,
                            url=target.url,
                            event=EVENT_FAILED,
                            result=result,
                            schedule_id=target.schedule_id,
                            execution_id=job.execution_id,
                        )
                    )
            await db.commit()
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.exception(
            "Could not send failure webhooks for execution(s) %s",
            ", ".join(str(i) for i in execution_ids),
        )
