"""Keep owned rows in step with their owner's account.

Workflows, schedules and executions belong to a user by id
(``uploaded_by_id``, ``created_by_id``, ``triggered_by_id``). Their username
columns are display labels only. These helpers update the labels when a user
is renamed and switch off schedules when their owner is deleted.
"""

from uuid import UUID

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Execution, Schedule, Workflow
from app.domain.executions.models import TriggerType


async def relabel_owned_rows(db: AsyncSession, user_id: UUID, username: str) -> None:
    """Show a renamed user's new name on everything they own.

    Scheduled executions keep their "scheduler" label.
    """
    await db.execute(
        update(Workflow).where(Workflow.uploaded_by_id == user_id).values(uploaded_by=username)
    )
    await db.execute(
        update(Schedule).where(Schedule.created_by_id == user_id).values(created_by=username)
    )
    await db.execute(
        update(Execution)
        .where(
            Execution.triggered_by_id == user_id,
            Execution.trigger_type != TriggerType.SCHEDULED.value,
        )
        .values(triggered_by=username)
    )


async def disable_owned_schedules(db: AsyncSession, user_id: UUID) -> None:
    """Switch off a user's schedules before the user is deleted.

    Scheduled runs execute as the schedule's owner, so once the owner is gone
    there is no one to run them as. The schedules stay, disabled and without
    an owner, for an admin to review or delete.
    """
    await db.execute(
        update(Schedule).where(Schedule.created_by_id == user_id).values(enabled=False)
    )
