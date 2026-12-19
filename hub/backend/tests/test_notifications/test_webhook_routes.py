"""Webhook settings endpoints: permissions, validation, tests and the log."""

import pytest
from sqlalchemy import select

from app.config import settings
from app.db.models import AuditEvent, NotificationSettings
from app.domain.workflows.store import WorkflowFileStore
from tests import db_helpers
from tests.conftest import (
    TestSessionLocal,
    create_user_direct,
    ensure_owner_exists,
    new_client,
)
from tests.test_notifications.helpers import FakeTarget, install

SECRET = "a-signing-secret-of-24ch"


@pytest.fixture
def target(monkeypatch):
    monkeypatch.setattr(settings, "webhook_allowed_private_hosts", [])
    return install(monkeypatch, FakeTarget())


async def _call(method: str, path: str, headers: dict, **kwargs):
    async with new_client() as client:
        return await client.request(method, f"/api/v1{path}", headers=headers, **kwargs)


class TestGlobalWebhook:
    async def test_off_by_default(self, admin_headers, target):
        response = await _call("GET", "/notifications/webhook", admin_headers)
        assert response.status_code == 200
        assert response.json() == {
            "enabled": False,
            "url": None,
            "has_secret": False,
            "can_manage": True,
            "updated_by": None,
            "updated_at": None,
        }

    @pytest.mark.parametrize("role", ["user", "auditor"])
    async def test_only_admins_and_owners(self, role, setup_database, target):
        await ensure_owner_exists()
        _, token = await create_user_direct(f"a-{role}", role)
        headers = {"Authorization": f"Bearer {token}"}
        assert (await _call("GET", "/notifications/webhook", headers)).status_code == 403
        response = await _call(
            "PUT", "/notifications/webhook", headers, json={"enabled": False, "url": None}
        )
        assert response.status_code == 403
        assert (await _call("POST", "/notifications/webhook/test", headers)).status_code == 403
        assert (
            await _call("GET", "/notifications/webhook/deliveries", headers)
        ).status_code == 403

    async def test_save_keeps_the_secret_hidden(self, owner_headers, target):
        response = await _call(
            "PUT",
            "/notifications/webhook",
            owner_headers,
            json={"enabled": True, "url": "https://hooks.example.com/loom", "secret": SECRET},
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["enabled"] is True
        assert body["has_secret"] is True
        assert SECRET not in response.text

        async with TestSessionLocal() as db:
            row = await db.get(NotificationSettings, 1)
            assert row is not None
            assert row.webhook_secret_encrypted and SECRET not in row.webhook_secret_encrypted
            events = (
                await db.execute(
                    select(AuditEvent).where(
                        AuditEvent.event_type == "notifications.webhook_updated"
                    )
                )
            ).scalars().all()
        assert len(events) == 1
        assert SECRET not in str(events[0].details)

        # Saving again without a secret keeps it; clear_secret removes it.
        kept = await _call(
            "PUT",
            "/notifications/webhook",
            owner_headers,
            json={"enabled": False, "url": "https://hooks.example.com/loom"},
        )
        assert kept.json()["has_secret"] is True
        cleared = await _call(
            "PUT",
            "/notifications/webhook",
            owner_headers,
            json={"enabled": False, "url": "https://hooks.example.com/loom", "clear_secret": True},
        )
        assert cleared.json()["has_secret"] is False

    @pytest.mark.parametrize(
        ("body", "message"),
        [
            ({"enabled": True, "url": ""}, "Enter a webhook URL"),
            ({"enabled": True, "url": "http://169.254.169.254/"}, "private or internal"),
            ({"enabled": False, "url": "http://localhost/"}, "internal services"),
            ({"enabled": True, "url": "https://internal.example.com/"}, "private or internal"),
            ({"enabled": True, "url": "https://hooks.example.com/", "secret": "short"}, "at least"),
        ],
    )
    async def test_refuses_unsafe_or_incomplete_settings(
        self, admin_headers, target, body, message
    ):
        target.dns["internal.example.com"] = ["192.168.0.10"]
        response = await _call("PUT", "/notifications/webhook", admin_headers, json=body)
        assert response.status_code == 400
        assert message in response.json()["detail"]

    async def test_test_sends_even_while_off_and_is_logged(self, admin_headers, target):
        await _call(
            "PUT",
            "/notifications/webhook",
            admin_headers,
            json={"enabled": False, "url": "https://hooks.example.com/loom?token=abc"},
        )
        response = await _call("POST", "/notifications/webhook/test", admin_headers)
        assert response.status_code == 200, response.text
        delivery = response.json()
        assert delivery["status"] == "delivered"
        assert delivery["event"] == "webhook.test"
        assert delivery["scope"] == "global"
        # The log never shows the query string or the path.
        assert delivery["target"] == "https://hooks.example.com/\u2026 [path 3c84da2e]"
        assert target.requests[0].headers["x-loom-event"] == "webhook.test"

        log = await _call("GET", "/notifications/webhook/deliveries", admin_headers)
        assert [d["id"] for d in log.json()["deliveries"]] == [delivery["id"]]

    async def test_test_needs_a_saved_url(self, admin_headers, target):
        response = await _call("POST", "/notifications/webhook/test", admin_headers)
        assert response.status_code == 400
        assert "Save a webhook URL" in response.json()["detail"]

    async def test_failed_test_is_reported_not_raised(self, admin_headers, target):
        target.responses = [500, 500]
        await _call(
            "PUT",
            "/notifications/webhook",
            admin_headers,
            json={"enabled": False, "url": "https://hooks.example.com/"},
        )
        response = await _call("POST", "/notifications/webhook/test", admin_headers)
        assert response.status_code == 200
        assert response.json()["status"] == "failed"
        assert response.json()["http_status"] == 500
        assert response.json()["attempts"] == 2


async def _schedule_for(owner: str):
    store = WorkflowFileStore(settings.workflow_storage_path)
    workflow = await db_helpers.make_workflow(store, uploaded_by=owner)
    return await db_helpers.make_schedule(workflow.id, created_by=owner)


class TestScheduleWebhook:
    async def test_owner_manages_and_others_are_limited(
        self, user_headers, second_user_headers, auditor_headers, admin_headers, target
    ):
        schedule = await _schedule_for("testuser")
        path = f"/schedules/{schedule.id}/webhook"

        empty = await _call("GET", path, user_headers)
        assert empty.status_code == 200
        assert empty.json()["enabled"] is False
        assert empty.json()["url"] is None

        saved = await _call(
            "PUT",
            path,
            user_headers,
            json={"enabled": True, "url": "https://hooks.example.com/s?key=k", "secret": SECRET},
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["url"] == "https://hooks.example.com/s?key=k"

        # Another user can neither read nor change it.
        assert (await _call("GET", path, second_user_headers)).status_code == 403
        assert (
            await _call("PUT", path, second_user_headers, json={"enabled": False, "url": "x"})
        ).status_code == 403
        assert (await _call("POST", f"{path}/test", second_user_headers)).status_code == 403

        # An auditor can look, without the path or query string, but not change it.
        seen = await _call("GET", path, auditor_headers)
        assert seen.status_code == 200
        assert seen.json()["url"] == "https://hooks.example.com/\u2026 [path 8e295f31]"
        assert seen.json()["can_manage"] is False
        assert (
            await _call("PUT", path, auditor_headers, json={"enabled": False, "url": "x"})
        ).status_code == 403
        assert (await _call("DELETE", path, auditor_headers)).status_code == 403

        tested = await _call("POST", f"{path}/test", user_headers)
        assert tested.json()["status"] == "delivered"
        assert tested.json()["schedule_id"] == str(schedule.id)
        log = await _call("GET", f"{path}/deliveries", auditor_headers)
        assert len(log.json()["deliveries"]) == 1

        # An admin can remove it.
        assert (await _call("DELETE", path, admin_headers)).status_code == 204
        assert (await _call("GET", path, user_headers)).json()["url"] is None
        assert (await _call("DELETE", path, admin_headers)).status_code == 404

    async def test_schedule_webhook_needs_a_url(self, user_headers, target):
        schedule = await _schedule_for("testuser")
        response = await _call(
            "PUT", f"/schedules/{schedule.id}/webhook", user_headers, json={"enabled": False}
        )
        assert response.status_code == 400

    async def test_unknown_schedule(self, user_headers, target):
        response = await _call(
            "GET", "/schedules/00000000-0000-0000-0000-000000000000/webhook", user_headers
        )
        assert response.status_code == 404
