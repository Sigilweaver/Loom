"""Failed runs send the webhooks that are on; nothing else changes."""

import json

import pytest
from sqlalchemy import select

from app.config import settings
from app.db.models import NotificationSettings, ScheduleWebhook, WebhookDelivery
from app.domain.notifications.dispatch import drain, notify_failed_runs
from app.domain.notifications.service import encrypt_secret
from app.domain.servers.client import ServerError
from app.domain.workflows.store import WorkflowFileStore
from tests import db_helpers
from tests.conftest import TestSessionLocal, create_user_direct
from tests.dispatch_helpers import fake_server, make_dispatcher, real_issuer, run_all
from tests.test_notifications.helpers import FakeTarget, install

SECRET = "schedule-secret-0123456789"


@pytest.fixture
async def env(setup_database, temp_storage, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "artifact_storage_path", str(tmp_path / "artifacts"))
    monkeypatch.setattr(settings, "webhook_allowed_private_hosts", [])
    await create_user_direct("runner", "user")
    target = install(monkeypatch, FakeTarget())
    target.dns["other.example.com"] = ["93.184.216.35"]
    with real_issuer(), fake_server() as server:
        server.result = ServerError(
            message="Execution failed (400): Tool error", status_code=400, tool_id="filter-7"
        )
        yield target, server


async def _global(url: str, enabled: bool = True) -> None:
    async with TestSessionLocal() as db:
        db.add(NotificationSettings(id=1, webhook_enabled=enabled, webhook_url=url))
        await db.commit()


async def _scheduled_run(hook_url: str | None = None, enabled: bool = True):
    store = WorkflowFileStore(settings.workflow_storage_path)
    workflow = await db_helpers.make_workflow(store, name="nightly", uploaded_by="runner")
    server = await db_helpers.make_server()
    schedule = await db_helpers.make_schedule(workflow.id, created_by="runner")
    if hook_url:
        async with TestSessionLocal() as db:
            db.add(
                ScheduleWebhook(
                    schedule_id=schedule.id,
                    enabled=enabled,
                    url=hook_url,
                    secret_encrypted=encrypt_secret(SECRET),
                )
            )
            await db.commit()
    execution = await db_helpers.make_execution(
        workflow.id,
        server.id,
        trigger_type="scheduled",
        triggered_by="runner",
        schedule_id=schedule.id,
    )
    return schedule, execution


async def _deliveries() -> list[WebhookDelivery]:
    async with TestSessionLocal() as db:
        return list(
            (await db.execute(select(WebhookDelivery).order_by(WebhookDelivery.id))).scalars()
        )


async def test_nothing_is_sent_while_webhooks_are_off(env):
    target, _ = env
    await _global("https://hooks.example.com/", enabled=False)
    await _scheduled_run("https://other.example.com/", enabled=False)
    await run_all(make_dispatcher())
    await drain()
    assert target.requests == []
    assert await _deliveries() == []


async def test_failed_run_sends_global_and_schedule_webhooks(env):
    target, _ = env
    await _global("https://hooks.example.com/all")
    schedule, execution = await _scheduled_run("https://other.example.com/mine")
    await run_all(make_dispatcher())
    await drain()

    hosts = sorted(r.headers["host"] for r in target.requests)
    assert hosts == ["hooks.example.com", "other.example.com"]
    payload = json.loads(target.requests[0].content)
    assert payload["event"] == "execution.failed"
    run = payload["execution"]
    assert run["id"] == str(execution.id)
    assert run["status"] == "failed"
    assert run["workflow_name"] == "nightly"
    assert run["schedule_id"] == str(schedule.id)
    assert run["failed_tool_id"] == "filter-7"

    signed = [r for r in target.requests if r.headers["host"] == "other.example.com"][0]
    assert signed.headers["x-loom-signature"].startswith("sha256=")
    unsigned = [r for r in target.requests if r.headers["host"] == "hooks.example.com"][0]
    assert "x-loom-signature" not in unsigned.headers

    rows = await _deliveries()
    assert sorted(r.scope for r in rows) == ["global", "schedule"]
    assert all(r.status == "delivered" and r.execution_id == execution.id for r in rows)


async def test_same_url_is_sent_once(env):
    target, _ = env
    await _global("https://hooks.example.com/same")
    await _scheduled_run("https://hooks.example.com/same")
    await run_all(make_dispatcher())
    await drain()
    assert len(target.requests) == 1
    assert [r.scope for r in await _deliveries()] == ["schedule"]


async def test_unreachable_target_does_not_change_the_run(env):
    target, _ = env
    target.responses = [500, 500]
    await _global("https://hooks.example.com/")
    _, execution = await _scheduled_run()
    await run_all(make_dispatcher())
    await drain()
    reloaded = await db_helpers.reload_execution(execution.id)
    assert reloaded.status == "failed"
    [row] = await _deliveries()
    assert row.status == "failed"
    assert row.http_status == 500


async def test_target_that_turned_private_is_blocked_at_delivery(env):
    target, _ = env
    await _global("https://hooks.example.com/")
    target.dns["hooks.example.com"] = ["127.0.0.1"]
    await _scheduled_run()
    await run_all(make_dispatcher())
    await drain()
    assert target.requests == []
    [row] = await _deliveries()
    assert row.status == "blocked"


async def test_successful_runs_send_nothing(env):
    target, server = env
    server.result = {"duration": 1.0}
    await _global("https://hooks.example.com/")
    await _scheduled_run()
    await run_all(make_dispatcher())
    await drain()
    assert target.requests == []


async def test_unreadable_secret_is_logged_not_sent_unsigned(env):
    target, _ = env
    _, execution = await _scheduled_run("https://other.example.com/")
    async with TestSessionLocal() as db:
        hook = await db.get(ScheduleWebhook, execution.schedule_id)
        assert hook is not None
        hook.secret_encrypted = "not-a-fernet-token"
        await db.commit()
    async with TestSessionLocal() as db:
        row = await db.get(type(execution), execution.id)
        assert row is not None
        row.status = "failed"
        await db.commit()
    await notify_failed_runs([execution.id], TestSessionLocal)
    assert target.requests == []
    [delivery] = await _deliveries()
    assert delivery.status == "failed"
    assert "could not be read" in (delivery.error or "")
