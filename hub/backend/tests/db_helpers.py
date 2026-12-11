"""Direct-to-database row builders for domain-level tests.

These bypass the HTTP layer so tests of services and background tasks can set
up exactly the rows they need.
"""

import uuid
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select

from app.db.models import Execution, Schedule, Server, User, Workflow
from app.domain.servers.auth_tokens import set_server_auth_token
from app.domain.workflows.store import WorkflowFileStore
from tests.conftest import TestSessionLocal, make_workflow_content


async def user_id_for(username: str | None) -> UUID | None:
    """The id of an existing user with this name, as the routes would record."""
    if username is None:
        return None
    async with TestSessionLocal() as db:
        result = await db.execute(select(User.id).where(User.username == username))
        return result.scalar_one_or_none()


async def make_server(
    name: str = "srv",
    *,
    status: str = "online",
    auth_token: str | None = "per-server-secret",
) -> Server:
    """Insert a server row."""
    async with TestSessionLocal() as db:
        server = Server(
            name=name,
            endpoint_url=f"http://{name}.invalid:25811",
            status=status,
            created_by="test",
        )
        set_server_auth_token(server, auth_token)
        db.add(server)
        await db.commit()
        return server


async def make_workflow(
    store: WorkflowFileStore, name: str = "wf", *, uploaded_by: str = "test"
) -> Workflow:
    """Insert a workflow row and write its file into ``store``."""
    workflow_id = uuid.uuid4()
    content = make_workflow_content(name=name)
    checksum = store.save(workflow_id, content)
    async with TestSessionLocal() as db:
        workflow = Workflow(
            id=workflow_id,
            name=name,
            workflow_id=str(uuid.uuid4()),
            file_path=f"{workflow_id}.swwf",
            checksum=checksum,
            uploaded_by=uploaded_by,
            uploaded_by_id=await user_id_for(uploaded_by),
        )
        db.add(workflow)
        await db.commit()
        return workflow


async def make_schedule(
    workflow_id: UUID,
    *,
    created_by: str | None = "test",
    cron_expression: str = "* * * * *",
    enabled: bool = True,
    target_server_id: UUID | None = None,
) -> Schedule:
    """Insert a schedule row."""
    async with TestSessionLocal() as db:
        schedule = Schedule(
            workflow_id=workflow_id,
            cron_expression=cron_expression,
            timezone="UTC",
            enabled=enabled,
            created_by=created_by,
            created_by_id=await user_id_for(created_by),
            target_server_id=target_server_id,
        )
        db.add(schedule)
        await db.commit()
        return schedule


async def make_execution(
    workflow_id: UUID,
    server_id: UUID,
    *,
    status: str = "queued",
    trigger_type: str = "manual",
    triggered_by: str | None = "testuser",
    schedule_id: UUID | None = None,
    queued_at: datetime | None = None,
) -> Execution:
    """Insert an execution row.

    The owner is the user named by ``triggered_by``, or for a scheduled run
    the schedule's owner, as the routes and scheduler record it.
    """
    owner_id = await user_id_for(triggered_by)
    if trigger_type == "scheduled" and schedule_id is not None:
        async with TestSessionLocal() as db:
            owner_id = await db.scalar(
                select(Schedule.created_by_id).where(Schedule.id == schedule_id)
            )
    async with TestSessionLocal() as db:
        execution = Execution(
            workflow_id=workflow_id,
            server_id=server_id,
            trigger_type=trigger_type,
            triggered_by=triggered_by,
            triggered_by_id=owner_id,
            schedule_id=schedule_id,
            status=status,
            queued_at=queued_at or datetime.now(UTC),
        )
        db.add(execution)
        await db.commit()
        return execution


async def reload_execution(execution_id: UUID) -> Execution:
    """Fetch a fresh copy of an execution row."""
    async with TestSessionLocal() as db:
        execution = await db.get(Execution, execution_id)
        assert execution is not None
        return execution
