"""Date range, search and sort options on the execution list."""

from datetime import UTC, datetime, timedelta

from app.config import settings
from app.db.models import Execution
from app.domain.workflows.store import WorkflowFileStore
from tests.conftest import TestSessionLocal, new_client
from tests.db_helpers import make_execution, make_server, make_workflow

BASE = datetime(2026, 3, 2, 12, 0, tzinfo=UTC)


async def _set_times(
    execution: Execution,
    started: datetime,
    completed: datetime,
    duration_seconds: float | None = None,
) -> None:
    async with TestSessionLocal() as db:
        row = await db.get(Execution, execution.id)
        assert row is not None
        row.started_at = started
        row.completed_at = completed
        row.duration_seconds = duration_seconds
        await db.commit()


async def _seed() -> dict[str, Execution]:
    store = WorkflowFileStore(settings.workflow_storage_path)
    alpha = await make_workflow(store, "Alpha nightly")
    beta = await make_workflow(store, "beta_report")
    server = await make_server("north")
    rows = {
        "old": await make_execution(
            alpha.id, server.id, status="completed", queued_at=BASE - timedelta(days=3)
        ),
        "mid": await make_execution(
            beta.id, server.id, status="failed", queued_at=BASE - timedelta(days=1)
        ),
        "new": await make_execution(
            alpha.id,
            server.id,
            status="completed",
            triggered_by="scheduler",
            trigger_type="scheduled",
            queued_at=BASE,
        ),
    }
    await _set_times(
        rows["old"], BASE - timedelta(days=3), BASE - timedelta(days=3, seconds=-90), 90.0
    )
    await _set_times(
        rows["mid"], BASE - timedelta(days=1), BASE - timedelta(days=1, seconds=-5), None
    )
    await _set_times(rows["new"], BASE, BASE + timedelta(seconds=30), 30.0)
    return rows


async def _list(headers: dict[str, str], **params: str) -> dict:
    async with new_client() as client:
        response = await client.get("/api/v1/executions", headers=headers, params=params)
    assert response.status_code == 200, response.text
    return response.json()


def _ids(data: dict) -> list[str]:
    return [item["id"] for item in data["executions"]]


async def test_date_range_bounds_queued_time(setup_database, auditor_headers):
    rows = await _seed()
    data = await _list(
        auditor_headers,
        since=(BASE - timedelta(days=2)).isoformat(),
        until=(BASE - timedelta(hours=1)).isoformat(),
    )
    assert _ids(data) == [str(rows["mid"].id)]
    assert data["total"] == 1


async def test_search_matches_workflow_server_and_trigger(setup_database, auditor_headers):
    rows = await _seed()

    by_workflow = await _list(auditor_headers, search="ALPHA")
    assert set(_ids(by_workflow)) == {str(rows["old"].id), str(rows["new"].id)}
    assert by_workflow["total"] == 2

    by_server = await _list(auditor_headers, search="nort")
    assert by_server["total"] == 3

    by_trigger = await _list(auditor_headers, search="schedul")
    assert _ids(by_trigger) == [str(rows["new"].id)]


async def test_search_treats_wildcards_literally(setup_database, auditor_headers):
    rows = await _seed()
    data = await _list(auditor_headers, search="beta_")
    assert _ids(data) == [str(rows["mid"].id)]
    assert (await _list(auditor_headers, search="%"))["total"] == 0


async def test_sort_by_duration_and_name(setup_database, auditor_headers):
    rows = await _seed()

    longest_first = await _list(auditor_headers, sort="duration", order="desc")
    assert _ids(longest_first) == [str(rows["old"].id), str(rows["new"].id), str(rows["mid"].id)]

    shortest_first = await _list(auditor_headers, sort="duration", order="asc")
    assert _ids(shortest_first) == [str(rows["new"].id), str(rows["old"].id), str(rows["mid"].id)]

    by_name = await _list(auditor_headers, sort="workflow_name", order="asc")
    assert _ids(by_name) == [str(rows["new"].id), str(rows["old"].id), str(rows["mid"].id)]

    oldest_first = await _list(auditor_headers, sort="queued_at", order="asc")
    assert _ids(oldest_first) == [str(rows["old"].id), str(rows["mid"].id), str(rows["new"].id)]


async def test_default_order_is_newest_first(setup_database, auditor_headers):
    rows = await _seed()
    data = await _list(auditor_headers)
    assert _ids(data) == [str(rows["new"].id), str(rows["mid"].id), str(rows["old"].id)]


async def test_unknown_sort_key_is_rejected(setup_database, auditor_headers):
    async with new_client() as client:
        response = await client.get(
            "/api/v1/executions", headers=auditor_headers, params={"sort": "id; drop"}
        )
    assert response.status_code == 422


async def test_regular_user_search_stays_within_own_runs(setup_database, user_headers):
    # The user fixture is "testuser", who owns the two manual runs; the
    # scheduler's run of the same workflow stays out of their search.
    rows = await _seed()
    data = await _list(user_headers, search="alpha")
    assert _ids(data) == [str(rows["old"].id)]
