"""Schedule management service."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.db.models import Schedule, Server, Workflow
from app.domain.servers.access import can_use_server, user_role

from .models import CreateScheduleInput, ScheduleInfo, UpdateScheduleInput
from .scheduler import get_scheduler


class ScheduleNotFoundError(Exception):
    """Schedule not found."""

    pass


class WorkflowNotFoundError(Exception):
    """Workflow not found for schedule."""

    pass


class ServerNotFoundError(Exception):
    """Server not found for schedule."""

    pass


class ServerAccessError(Exception):
    """The schedule's owner may not run work on its target Server."""

    pass


class ScheduleService:
    """Service for managing schedules."""

    def __init__(self, db: AsyncSession):
        self.db = db

    async def _require_owner_access(self, server: Server, owner_id: UUID | None) -> None:
        """Refuse a target Server the schedule's owner may not run work on.

        Runs execute as the owner, so the owner's Server groups decide, also
        when an admin edits someone else's schedule.
        """
        role = await user_role(self.db, owner_id)
        if not await can_use_server(self.db, server.id, owner_id, role):
            raise ServerAccessError(
                f"Server {server.name} is limited to its groups, "
                "and the schedule's owner is not in any of them"
            )

    async def list_schedules(
        self,
        workflow_id: UUID | None = None,
        enabled: bool | None = None,
        created_by: str | None = None,
        created_by_id: UUID | None = None,
        skip: int = 0,
        limit: int = 50,
    ) -> tuple[list[ScheduleInfo], int]:
        """List schedules with optional filtering.

        Returns:
            Tuple of (schedules, total_count).
        """
        query = select(Schedule).options(
            selectinload(Schedule.workflow),
            selectinload(Schedule.target_server),
        )
        count_query = select(func.count(Schedule.id))

        if workflow_id:
            query = query.where(Schedule.workflow_id == workflow_id)
            count_query = count_query.where(Schedule.workflow_id == workflow_id)

        if enabled is not None:
            query = query.where(Schedule.enabled.is_(enabled))
            count_query = count_query.where(Schedule.enabled.is_(enabled))

        if created_by:
            query = query.where(Schedule.created_by == created_by)
            count_query = count_query.where(Schedule.created_by == created_by)

        if created_by_id is not None:
            query = query.where(Schedule.created_by_id == created_by_id)
            count_query = count_query.where(Schedule.created_by_id == created_by_id)

        # Get total count
        count_result = await self.db.execute(count_query)
        total = count_result.scalar() or 0

        # Get paginated results
        query = query.order_by(Schedule.created_at.desc())
        query = query.offset(skip).limit(limit)

        result = await self.db.execute(query)
        schedules = result.scalars().all()

        return [self._to_schedule_info(s) for s in schedules], total

    async def get_schedule(self, schedule_id: UUID) -> ScheduleInfo:
        """Get a schedule by ID.

        Raises:
            ScheduleNotFoundError: If schedule not found.
        """
        result = await self.db.execute(
            select(Schedule)
            .options(
                selectinload(Schedule.workflow),
                selectinload(Schedule.target_server),
            )
            .where(Schedule.id == schedule_id)
        )
        schedule = result.scalar_one_or_none()

        if not schedule:
            raise ScheduleNotFoundError(f"Schedule {schedule_id} not found")

        return self._to_schedule_info(schedule)

    async def create_schedule(
        self,
        input: CreateScheduleInput,
        created_by: str,
        created_by_id: UUID | None = None,
    ) -> ScheduleInfo:
        """Create a new schedule.

        created_by is the owner's username, kept as a display label;
        created_by_id is the owner, whom scheduled runs execute as.

        Raises:
            WorkflowNotFoundError: If workflow not found.
            ServerNotFoundError: If server not found.
        """
        # Verify workflow exists
        result = await self.db.execute(
            select(Workflow).where(Workflow.id == input.workflow_id)
        )
        workflow = result.scalar_one_or_none()
        if not workflow:
            raise WorkflowNotFoundError(f"Workflow {input.workflow_id} not found")

        # Verify server exists if specified
        if input.target_server_id:
            server = (
                await self.db.execute(select(Server).where(Server.id == input.target_server_id))
            ).scalar_one_or_none()
            if not server:
                raise ServerNotFoundError(f"Server {input.target_server_id} not found")
            await self._require_owner_access(server, created_by_id)

        schedule = Schedule(
            workflow_id=input.workflow_id,
            target_server_id=input.target_server_id,
            cron_expression=input.cron_expression,
            timezone=input.timezone,
            start_at=input.start_at,
            enabled=input.enabled,
            description=input.description,
            created_by=created_by,
            created_by_id=created_by_id,
        )

        self.db.add(schedule)
        await self.db.flush()

        now = (await self.db.execute(select(func.clock_timestamp()))).scalar_one()
        get_scheduler().add_schedule(schedule, now)

        await self.db.commit()

        # Reload with relationships
        return await self.get_schedule(schedule.id)

    async def update_schedule(
        self,
        schedule_id: UUID,
        input: UpdateScheduleInput,
    ) -> ScheduleInfo:
        """Update a schedule.

        Raises:
            ScheduleNotFoundError: If schedule not found.
            ServerNotFoundError: If new server not found.
        """
        result = await self.db.execute(
            select(Schedule)
            .where(Schedule.id == schedule_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        schedule = result.scalar_one_or_none()

        if not schedule:
            raise ScheduleNotFoundError(f"Schedule {schedule_id} not found")

        # Verify new server if specified
        if input.target_server_id is not None:
            if input.target_server_id:  # Not None and not empty
                server = (
                    await self.db.execute(
                        select(Server).where(Server.id == input.target_server_id)
                    )
                ).scalar_one_or_none()
                if not server:
                    raise ServerNotFoundError(
                        f"Server {input.target_server_id} not found"
                    )
                await self._require_owner_access(server, schedule.created_by_id)

        # Update fields
        update_data = input.model_dump(exclude_unset=True)
        for key, value in update_data.items():
            setattr(schedule, key, value)

        schedule.updated_at = datetime.now(UTC)

        now = (await self.db.execute(select(func.clock_timestamp()))).scalar_one()
        get_scheduler().add_schedule(schedule, now)

        await self.db.commit()

        # Reload with relationships
        return await self.get_schedule(schedule_id)

    async def delete_schedule(self, schedule_id: UUID) -> None:
        """Delete a schedule.

        Raises:
            ScheduleNotFoundError: If schedule not found.
        """
        result = await self.db.execute(
            select(Schedule)
            .where(Schedule.id == schedule_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        schedule = result.scalar_one_or_none()

        if not schedule:
            raise ScheduleNotFoundError(f"Schedule {schedule_id} not found")

        await self.db.delete(schedule)
        await self.db.commit()

    async def toggle_schedule(
        self,
        schedule_id: UUID,
        enabled: bool,
    ) -> ScheduleInfo:
        """Enable or disable a schedule.

        Raises:
            ScheduleNotFoundError: If schedule not found.
        """
        result = await self.db.execute(
            select(Schedule)
            .where(Schedule.id == schedule_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        schedule = result.scalar_one_or_none()

        if not schedule:
            raise ScheduleNotFoundError(f"Schedule {schedule_id} not found")

        schedule.enabled = enabled
        schedule.updated_at = datetime.now(UTC)

        now = (await self.db.execute(select(func.clock_timestamp()))).scalar_one()
        get_scheduler().add_schedule(schedule, now)

        await self.db.commit()

        return await self.get_schedule(schedule_id)

    def _to_schedule_info(self, schedule: Schedule) -> ScheduleInfo:
        """Convert database model to ScheduleInfo."""
        return ScheduleInfo(
            id=schedule.id,
            workflow_id=schedule.workflow_id,
            workflow_name=schedule.workflow.name if schedule.workflow else None,
            target_server_id=schedule.target_server_id,
            target_server_name=(
                schedule.target_server.name if schedule.target_server else None
            ),
            cron_expression=schedule.cron_expression,
            timezone=schedule.timezone,
            start_at=schedule.start_at,
            enabled=schedule.enabled,
            description=schedule.description,
            next_trigger_at=schedule.next_trigger_at,
            last_triggered_at=schedule.last_triggered_at,
            created_at=schedule.created_at,
            updated_at=schedule.updated_at,
            created_by=schedule.created_by,
            created_by_id=schedule.created_by_id,
        )
