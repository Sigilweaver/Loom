"""Server groups decide which Servers a user may run work on.

A Server with no group is open to every user. A Server assigned to groups is
limited to their members. Admins and the owner may use every Server. The rule
holds for the Server list, for capability tokens, for manual and scheduled
runs, whether the Server is named or picked automatically.
"""

from uuid import UUID

import pytest
from sqlalchemy import select

import tests.db_helpers as db_helpers
from app.db.models import Execution, Group, ServerGroup, UserGroup
from app.domain.executions.models import TriggerExecutionInput, TriggerType
from app.domain.executions.service import (
    ExecutionService,
    NoAvailableServerError,
    ServerAccessError,
)
from app.domain.servers.access import can_use_server
from app.domain.workflows.store import WorkflowFileStore
from tests.conftest import (
    TestSessionLocal,
    create_user_direct,
    ensure_owner_exists,
    make_workflow_content,
    new_client,
)


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _group(name: str, *, members: list[UUID] = (), servers: list[UUID] = ()) -> UUID:
    async with TestSessionLocal() as db:
        group = Group(name=name, created_by="test")
        db.add(group)
        await db.flush()
        for user_id in members:
            db.add(UserGroup(user_id=user_id, group_id=group.id))
        for server_id in servers:
            db.add(ServerGroup(server_id=server_id, group_id=group.id, assigned_by="test"))
        await db.commit()
        return group.id


async def _upload(token: str) -> str:
    async with new_client() as client:
        response = await client.post(
            "/api/v1/workflows",
            headers=_headers(token),
            files={"file": ("wf.swwf", make_workflow_content(), "application/octet-stream")},
            data={"folder_path": "/", "tags": ""},
        )
    assert response.status_code == 201, response.text
    return response.json()["id"]


@pytest.fixture
async def people(setup_database):
    """An owner, an admin, a member of group "lab" and a user outside it."""
    await ensure_owner_exists()
    admin, admin_token = await create_user_direct("admin", "admin")
    member, member_token = await create_user_direct("member", "user")
    outsider, outsider_token = await create_user_direct("outsider", "user")
    open_server = await db_helpers.make_server("open")
    lab_server = await db_helpers.make_server("lab")
    await _group("lab", members=[member.id], servers=[lab_server.id])
    return {
        "admin": (admin, admin_token),
        "member": (member, member_token),
        "outsider": (outsider, outsider_token),
        "open": open_server,
        "lab": lab_server,
    }


class TestRule:
    async def test_ungrouped_server_is_open_to_every_user(self, people):
        outsider, _ = people["outsider"]
        async with TestSessionLocal() as db:
            assert await can_use_server(db, people["open"].id, outsider.id, "user")

    async def test_grouped_server_needs_membership(self, people):
        member, _ = people["member"]
        outsider, _ = people["outsider"]
        async with TestSessionLocal() as db:
            assert await can_use_server(db, people["lab"].id, member.id, "user")
            assert not await can_use_server(db, people["lab"].id, outsider.id, "user")
            # Auditors are not exempt: they read everything but run like users.
            assert not await can_use_server(db, people["lab"].id, outsider.id, "auditor")

    async def test_admin_and_owner_use_every_server(self, people):
        admin, _ = people["admin"]
        async with TestSessionLocal() as db:
            assert await can_use_server(db, people["lab"].id, admin.id, "admin")
            assert await can_use_server(db, people["lab"].id, admin.id, "owner")

    async def test_no_user_gets_only_ungrouped_servers(self, people):
        async with TestSessionLocal() as db:
            assert await can_use_server(db, people["open"].id, None, None)
            assert not await can_use_server(db, people["lab"].id, None, None)


class TestServerList:
    async def test_user_sees_open_servers_and_their_groups(self, people):
        _, member_token = people["member"]
        _, outsider_token = people["outsider"]
        async with new_client() as client:
            member_list = await client.get("/api/v1/servers", headers=_headers(member_token))
            outsider_list = await client.get(
                "/api/v1/servers", headers=_headers(outsider_token)
            )
        assert sorted(s["name"] for s in member_list.json()["servers"]) == ["lab", "open"]
        assert [s["name"] for s in outsider_list.json()["servers"]] == ["open"]


class TestCapabilityTokens:
    async def test_named_server_outside_users_groups_is_refused(self, people, token_issuer):
        _, outsider_token = people["outsider"]
        async with new_client() as client:
            response = await client.post(
                "/api/v1/capabilities/token",
                headers=_headers(outsider_token),
                json={"server_id": str(people["lab"].id)},
            )
        assert response.status_code == 403

    async def test_member_gets_a_token_for_their_groups_server(self, people, token_issuer):
        _, member_token = people["member"]
        async with new_client() as client:
            response = await client.post(
                "/api/v1/capabilities/token",
                headers=_headers(member_token),
                json={"server_id": str(people["lab"].id)},
            )
        assert response.status_code == 200, response.text
        assert response.json()["server_endpoint"] == people["lab"].endpoint_url

    async def test_automatic_choice_skips_servers_the_user_may_not_use(
        self, people, token_issuer
    ):
        _, outsider_token = people["outsider"]
        async with new_client() as client:
            for _ in range(5):
                response = await client.post(
                    "/api/v1/capabilities/token", headers=_headers(outsider_token), json={}
                )
                assert response.status_code == 200, response.text
                assert response.json()["server_endpoint"] == people["open"].endpoint_url

    async def test_automatic_choice_with_no_usable_server_is_unavailable(
        self, people, token_issuer
    ):
        _, outsider_token = people["outsider"]
        async with TestSessionLocal() as db:
            open_server = await db.get(type(people["open"]), people["open"].id)
            open_server.status = "offline"
            await db.commit()
        async with new_client() as client:
            response = await client.post(
                "/api/v1/capabilities/token", headers=_headers(outsider_token), json={}
            )
        assert response.status_code == 503


class TestRuns:
    async def test_manual_run_on_a_server_outside_users_groups_is_refused(self, people):
        _, outsider_token = people["outsider"]
        workflow_id = await _upload(outsider_token)
        async with new_client() as client:
            response = await client.post(
                "/api/v1/executions",
                headers=_headers(outsider_token),
                json={"workflow_id": workflow_id, "server_id": str(people["lab"].id)},
            )
        assert response.status_code == 403
        async with TestSessionLocal() as db:
            assert (await db.execute(select(Execution))).first() is None

    async def test_schedule_targeting_a_server_outside_owners_groups_is_refused(
        self, people
    ):
        _, outsider_token = people["outsider"]
        workflow_id = await _upload(outsider_token)
        async with new_client() as client:
            response = await client.post(
                "/api/v1/schedules",
                headers=_headers(outsider_token),
                json={
                    "workflow_id": workflow_id,
                    "cron_expression": "0 * * * *",
                    "target_server_id": str(people["lab"].id),
                },
            )
        assert response.status_code == 403, response.text

    async def test_scheduled_run_follows_the_owners_groups(self, people, temp_storage):
        """A schedule whose owner left the group can no longer run on its Server."""
        outsider, _ = people["outsider"]
        workflow = await db_helpers.make_workflow(
            WorkflowFileStore(temp_storage), uploaded_by="outsider"
        )
        trigger = {
            "input": TriggerExecutionInput(
                workflow_id=workflow.id, server_id=people["lab"].id
            ),
            "triggered_by": "scheduler",
            "trigger_type": TriggerType.SCHEDULED,
            "triggered_by_id": outsider.id,
        }
        async with TestSessionLocal() as db:
            with pytest.raises(ServerAccessError):
                await ExecutionService(db).trigger_execution(**trigger)

    async def test_automatic_run_picks_only_usable_servers(self, people, temp_storage):
        member, _ = people["member"]
        outsider, _ = people["outsider"]
        workflow = await db_helpers.make_workflow(
            WorkflowFileStore(temp_storage), uploaded_by="outsider"
        )
        async with TestSessionLocal() as db:
            open_server = await db.get(type(people["open"]), people["open"].id)
            open_server.status = "offline"
            await db.commit()

        def trigger(user_id: UUID) -> dict:
            return {
                "input": TriggerExecutionInput(workflow_id=workflow.id),
                "triggered_by": "x",
                "triggered_by_id": user_id,
            }

        async with TestSessionLocal() as db:
            with pytest.raises(NoAvailableServerError):
                await ExecutionService(db).trigger_execution(**trigger(outsider.id))
        async with TestSessionLocal() as db:
            info = await ExecutionService(db).trigger_execution(**trigger(member.id))
        assert info.server_id == people["lab"].id
