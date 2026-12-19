"""The Hub's step log for each execution.

The dispatcher records each step of a run (queued, claimed, sent to the
Server, finished, outputs stored) as an ``ExecutionLogEntry`` row. Steps that
change the execution row are written in the same transaction as that change,
so the log never claims a step that did not happen.

Writing the log is best-effort where it stands alone: a failure is logged and
never fails the run.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import ExecutionLogEntry

logger = logging.getLogger(__name__)

LogLevel = Literal["info", "warning", "error"]

# Longest message kept for one entry; longer Server errors are cut so a
# runaway traceback cannot bloat the table.
MAX_MESSAGE_LENGTH = 8000


@dataclass(frozen=True)
class LogStep:
    """One entry to append to an execution's log."""

    step: str
    message: str
    level: LogLevel = "info"
    tool_id: str | None = None
    details: dict[str, Any] = field(default_factory=dict)

    def to_row(self, execution_id: UUID) -> ExecutionLogEntry:
        message = self.message
        if len(message) > MAX_MESSAGE_LENGTH:
            message = message[: MAX_MESSAGE_LENGTH - 3] + "..."
        return ExecutionLogEntry(
            execution_id=execution_id,
            level=self.level,
            step=self.step,
            message=message,
            tool_id=self.tool_id[:255] if self.tool_id else None,
            details=dict(self.details),
        )


def add_steps(db: AsyncSession, execution_id: UUID, steps: list[LogStep]) -> None:
    """Stage entries on ``db``; the caller's commit writes them."""
    for step in steps:
        db.add(step.to_row(execution_id))


async def write_steps(
    sessions: async_sessionmaker[AsyncSession],
    execution_id: UUID,
    steps: list[LogStep],
) -> bool:
    """Append entries in their own transaction. Returns False on failure.

    For steps that do not change the execution row (outputs stored, a
    warning). A failure is logged with its traceback and the run carries on.
    """
    if not steps:
        return True
    try:
        async with sessions() as db:
            add_steps(db, execution_id, steps)
            await db.commit()
    except Exception:
        logger.exception(
            "Could not write %d log entr%s for execution %s",
            len(steps),
            "y" if len(steps) == 1 else "ies",
            execution_id,
        )
        return False
    return True


async def list_steps(db: AsyncSession, execution_id: UUID) -> list[ExecutionLogEntry]:
    """An execution's log entries, oldest first."""
    result = await db.execute(
        select(ExecutionLogEntry)
        .where(ExecutionLogEntry.execution_id == execution_id)
        .order_by(ExecutionLogEntry.id)
    )
    return list(result.scalars().all())


def failed_tool_id(entries: Sequence[ExecutionLogEntry]) -> str | None:
    """The tool the Server blamed for a failure, if any entry names one."""
    for entry in reversed(entries):
        if entry.level == "error" and entry.tool_id:
            return entry.tool_id
    return None
