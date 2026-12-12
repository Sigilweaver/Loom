"""Search and sort options on the audit event list."""

from app.domain.audit import AuditService
from tests.conftest import TestSessionLocal, new_client


async def _seed() -> None:
    async with TestSessionLocal() as db:
        service = AuditService(db)
        await service.log_event("user.login", "user", "zoe", client_ip="10.0.0.5")
        await service.log_event("execution.requested", "user", "Adam", client_ip="10.0.0.9")
        await service.log_event("schedule.created", "user", "mia_x")
        await db.commit()


async def _list(headers: dict[str, str], **params: str) -> list[dict]:
    async with new_client() as client:
        response = await client.get("/api/v1/audit/events", headers=headers, params=params)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["total"] == len(data["events"])
    return data["events"]


async def test_search_matches_type_actor_and_ip(setup_database, auditor_headers):
    await _seed()
    assert [e["actor_identity"] for e in await _list(auditor_headers, search="EXECUTION")] == [
        "Adam"
    ]
    assert [e["actor_identity"] for e in await _list(auditor_headers, search="zo")] == ["zoe"]
    assert [e["actor_identity"] for e in await _list(auditor_headers, search="10.0.0.9")] == [
        "Adam"
    ]
    assert [e["actor_identity"] for e in await _list(auditor_headers, search="mia_")] == ["mia_x"]
    assert await _list(auditor_headers, search="_x_") == []


async def test_sort_options(setup_database, auditor_headers):
    await _seed()
    seeded = {"zoe", "Adam", "mia_x"}

    def actors(events: list[dict]) -> list[str]:
        return [e["actor_identity"] for e in events if e["actor_identity"] in seeded]

    assert actors(await _list(auditor_headers)) == ["mia_x", "Adam", "zoe"]
    assert actors(await _list(auditor_headers, order="asc")) == ["zoe", "Adam", "mia_x"]
    assert actors(await _list(auditor_headers, sort="actor_identity", order="asc")) == [
        "Adam",
        "mia_x",
        "zoe",
    ]
    assert actors(await _list(auditor_headers, sort="event_type", order="asc")) == [
        "Adam",
        "mia_x",
        "zoe",
    ]


async def test_bad_sort_is_rejected(setup_database, auditor_headers):
    async with new_client() as client:
        response = await client.get(
            "/api/v1/audit/events", headers=auditor_headers, params={"sort": "event_hash"}
        )
    assert response.status_code == 422
