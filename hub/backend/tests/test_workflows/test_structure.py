"""Containers in workflow content and the structured revision diff."""

import json

import pytest

from app.domain.workflows.structure_diff import (
    MAX_VALUE_CHARS,
    UnreadableWorkflowError,
    config_changes,
    load_document,
    structural_diff,
)
from tests.conftest import new_client


def _doc(tools=None, wires=None, containers=None, **meta) -> dict:
    document_meta = {"name": "Sales", "workflowId": "wf-1", **meta}
    if containers is not None:
        document_meta["containers"] = containers
    return {"version": "2.0", "meta": document_meta, "tools": tools or [], "wires": wires or []}


def _tool(tool_id, tool_type="Filter", x=0, y=0, **extra):
    return {"id": tool_id, "type": tool_type, "x": x, "y": y, "config": {}, **extra}


def _wire(a, b, out="output", into="input"):
    return {"from": {"tool": a, "socket": out}, "to": {"tool": b, "socket": into}}


BASE = _doc(
    tools=[
        _tool("in", "Input", config={"path": "a.csv", "options": {"header": True}}),
        _tool("f", "Filter", x=200, config={"expression": "x > 1"}),
        _tool("out", "Output", x=400),
    ],
    wires=[_wire("in", "f"), _wire("f", "out", out="true")],
    containers=[{"id": "c1", "title": "Load", "toolIds": ["in"]}],
)


class TestStructuralDiff:
    def test_identical_documents_have_no_changes(self):
        diff = structural_diff(BASE, json.loads(json.dumps(BASE)))
        assert diff.summary.model_dump() == {key: 0 for key in diff.summary.model_dump()}
        assert diff.tools_modified == []

    def test_tools_added_removed_and_modified(self):
        new = _doc(
            tools=[
                _tool(
                    "in",
                    "Input",
                    config={"path": "b.csv", "options": {"header": True, "sep": ";"}},
                ),
                _tool("f", "Filter", x=250, config={"expression": "x > 1"}),
                _tool("sort", "Sort", x=400, comment="by date"),
            ],
            wires=[_wire("in", "f"), _wire("f", "sort", out="true")],
            containers=[{"id": "c1", "title": "Load data", "toolIds": ["in", "f"]}],
            description="Now sorted",
        )
        diff = structural_diff(BASE, new)

        assert [t.id for t in diff.tools_added] == ["sort"]
        assert diff.tools_added[0].comment == "by date"
        assert [t.id for t in diff.tools_removed] == ["out"]
        by_id = {t.id: t for t in diff.tools_modified}
        assert {c.path: (c.change, c.before, c.after) for c in by_id["in"].config_changes} == {
            "path": ("changed", "a.csv", "b.csv"),
            "options.sep": ("added", None, ";"),
        }
        assert by_id["f"].moved and not by_id["f"].config_changes
        assert diff.summary.tools_modified == 1
        assert diff.summary.tools_moved_only == 1
        assert [(w.from_tool, w.to_tool) for w in diff.connections_added] == [("f", "sort")]
        assert [(w.from_tool, w.to_tool) for w in diff.connections_removed] == [("f", "out")]
        [box] = diff.containers_modified
        assert box.tools_added == ["f"]
        assert [(c.path, c.before, c.after) for c in box.changes] == [
            ("title", "Load", "Load data")
        ]
        assert [(c.path, c.change) for c in diff.metadata_changes] == [("description", "added")]

    def test_type_and_engine_changes_are_named(self):
        new = _doc(tools=[_tool("f", "Formula", engine="polars")])
        old = _doc(tools=[_tool("f", "Filter")])
        [change] = structural_diff(old, new).tools_modified
        assert {c.path: c.change for c in change.changes} == {"type": "changed", "engine": "added"}

    def test_unreadable_entries_are_counted(self):
        new = _doc(tools=[_tool("a"), {"type": "NoId"}, "junk", _tool("a")], wires=[{"from": 1}])
        diff = structural_diff(_doc(tools=[_tool("a")]), new)
        assert diff.skipped == 4
        assert diff.tools_added == []

    def test_large_values_are_summarised(self):
        big = "x" * (MAX_VALUE_CHARS + 10)
        [change] = config_changes({"sql": "select 1"}, {"sql": big})
        assert change.after.startswith("(large value")
        assert change.before == "select 1"

    def test_lists_compare_whole(self):
        [change] = config_changes({"cols": ["a", "b"]}, {"cols": ["a", "c"]})
        assert (change.path, change.before, change.after) == ("cols", ["a", "b"], ["a", "c"])

    def test_load_document_rejects_non_objects(self):
        with pytest.raises(UnreadableWorkflowError):
            load_document(b"[1, 2]")
        with pytest.raises(UnreadableWorkflowError):
            load_document(b"\xff")


async def _upload(client, headers, document) -> str:
    response = await client.post(
        "/api/v1/workflows",
        headers=headers,
        files={"file": ("w.swwf", json.dumps(document).encode(), "application/octet-stream")},
        data={"folder_path": "/", "tags": ""},
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def _replace(client, headers, workflow_id, document) -> None:
    response = await client.put(
        f"/api/v1/workflows/{workflow_id}",
        headers=headers,
        files={"file": ("w.swwf", json.dumps(document).encode(), "application/octet-stream")},
        data={"message": "edit"},
    )
    assert response.status_code == 200, response.text


async def _revisions(client, headers, workflow_id) -> list[str]:
    response = await client.get(f"/api/v1/workflows/{workflow_id}/revisions", headers=headers)
    assert response.status_code == 200
    revisions = sorted(response.json()["revisions"], key=lambda r: r["revision_number"])
    return [r["id"] for r in revisions]


class TestStructuredDiffRoute:
    async def test_owner_gets_the_structured_diff(self, user_headers):
        changed = json.loads(json.dumps(BASE))
        changed["tools"][1]["config"]["expression"] = "x > 2"
        async with new_client() as client:
            workflow_id = await _upload(client, user_headers, BASE)
            await _replace(client, user_headers, workflow_id, changed)
            first, second = await _revisions(client, user_headers, workflow_id)
            response = await client.get(
                f"/api/v1/workflows/{workflow_id}/structured-diff",
                params={"from": first, "to": second},
                headers=user_headers,
            )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["from_revision"]["revision_number"] == 1
        assert body["to_revision"]["revision_number"] == 2
        [tool] = body["diff"]["tools_modified"]
        assert tool["id"] == "f"
        assert tool["config_changes"] == [
            {"path": "expression", "change": "changed", "before": "x > 1", "after": "x > 2"}
        ]

    async def test_unknown_revision_is_404(self, user_headers):
        async with new_client() as client:
            workflow_id = await _upload(client, user_headers, BASE)
            [first] = await _revisions(client, user_headers, workflow_id)
            response = await client.get(
                f"/api/v1/workflows/{workflow_id}/structured-diff",
                params={"from": first, "to": "00000000-0000-0000-0000-000000000000"},
                headers=user_headers,
            )
        assert response.status_code == 404

    async def test_other_users_cannot_diff(self, user_headers, second_user_headers):
        async with new_client() as client:
            workflow_id = await _upload(client, user_headers, BASE)
            [first] = await _revisions(client, user_headers, workflow_id)
            response = await client.get(
                f"/api/v1/workflows/{workflow_id}/structured-diff",
                params={"from": first, "to": first},
                headers=second_user_headers,
            )
        assert response.status_code == 403

    async def test_auditor_can_diff(self, user_headers, auditor_headers):
        async with new_client() as client:
            workflow_id = await _upload(client, user_headers, BASE)
            [first] = await _revisions(client, user_headers, workflow_id)
            response = await client.get(
                f"/api/v1/workflows/{workflow_id}/structured-diff",
                params={"from": first, "to": first},
                headers=auditor_headers,
            )
        assert response.status_code == 200
        assert response.json()["diff"]["summary"]["tools_added"] == 0


class TestContentContainers:
    async def test_content_includes_containers(self, user_headers):
        async with new_client() as client:
            workflow_id = await _upload(client, user_headers, BASE)
            response = await client.get(
                f"/api/v1/workflows/{workflow_id}/content", headers=user_headers
            )
        assert response.status_code == 200
        assert response.json()["meta"]["containers"] == BASE["meta"]["containers"]

    async def test_malformed_containers_are_ignored(self, user_headers):
        document = _doc(tools=[_tool("a")], containers=["junk", {"id": "c"}])
        async with new_client() as client:
            workflow_id = await _upload(client, user_headers, document)
            response = await client.get(
                f"/api/v1/workflows/{workflow_id}/content", headers=user_headers
            )
        assert response.json()["meta"]["containers"] == [{"id": "c"}]

    async def test_files_without_containers_still_parse(self, user_headers):
        document = _doc(tools=[_tool("a")])
        document["meta"]["containers"] = "not a list"
        async with new_client() as client:
            workflow_id = await _upload(client, user_headers, document)
            response = await client.get(
                f"/api/v1/workflows/{workflow_id}/content", headers=user_headers
            )
        assert response.json()["meta"]["containers"] == []
