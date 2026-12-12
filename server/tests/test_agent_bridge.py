"""External Agent Access: the tool catalog, workflow edits, validation and the live bridge."""

import json
import os
import stat
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.domain.agent_bridge import catalog, editing
from app.domain.agent_bridge.live import (
    BridgeDisabledError,
    LiveBridge,
    RevisionConflictError,
    get_bridge,
    read_connection_file,
)
from app.domain.agent_bridge.validation import validate_workflow
from app.domain.tools.registry import ToolRegistry
from app.main import app
from app.middleware.auth import AuthMiddleware

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def csv_pipeline(csv_path: Path) -> tuple[dict[str, Any], str, str]:
    """Input (CSV) -> Filter(age >= 30). Returns (workflow, input id, filter id)."""
    wf = editing.new_workflow("People")
    source = editing.add_tool(
        wf, "Input", {"category": "file", "type": "csv", "source": str(csv_path)}
    )
    keep = editing.add_tool(
        wf,
        "Filter",
        {"conditions": [{"column": "age", "operator": "gte", "value": "30"}]},
    )
    editing.connect_tools(wf, source["id"], keep["id"])
    return wf, source["id"], keep["id"]


@pytest.fixture
def bridge(tmp_path: Path):
    live = get_bridge()
    live.disable()
    live.connection_file = tmp_path / "run" / "agent-bridge.json"
    yield live
    live.disable()
    live.connection_file = None


# ---------------------------------------------------------------------------
# Catalog
# ---------------------------------------------------------------------------


def test_catalog_covers_every_server_tool_type():
    """The catalog Studio generates names every tool the Server can run, and no others."""
    server_types = {k for k in ToolRegistry._tools if "::" not in k}
    assert set(catalog.tool_types()) == server_types


def test_catalog_entry_has_reference_material():
    entry = catalog.get_tool_entry("Filter")
    assert entry is not None
    assert {s["id"] for s in entry["sockets"]} == {"input", "output-true", "output-false"}
    assert entry["examples"], "Filter should carry worked examples"
    assert entry["serverConfigSchema"] is not None


def test_resolve_tool_type_accepts_names_case_insensitively():
    assert catalog.resolve_tool_type("filter") == "Filter"
    assert catalog.resolve_tool_type("Text Input") == "TextInput"
    assert catalog.resolve_tool_type("nope") is None


# ---------------------------------------------------------------------------
# Editing
# ---------------------------------------------------------------------------


def test_add_tool_uses_defaults_and_positions_new_tools():
    wf = editing.new_workflow()
    first = editing.add_tool(wf, "TextInput")
    second = editing.add_tool(wf, "Select")
    assert first["config"]["columns"][0]["name"] == "Column1"
    assert second["x"] > first["x"]
    with pytest.raises(editing.EditError, match="Unknown tool type"):
        editing.add_tool(wf, "Teleport")


def test_connect_tools_defaults_to_main_sockets(tmp_path: Path):
    wf = editing.new_workflow()
    left = editing.add_tool(wf, "TextInput")
    right = editing.add_tool(wf, "TextInput")
    join = editing.add_tool(wf, "Join")
    after = editing.add_tool(wf, "Select")
    editing.connect_tools(wf, left["id"], join["id"])
    editing.connect_tools(wf, right["id"], join["id"], to_socket="input-right")
    wire = editing.connect_tools(wf, join["id"], after["id"])
    assert wire["from"]["socket"] == "output-match"


def test_connect_tools_refuses_bad_wiring():
    wf = editing.new_workflow()
    a = editing.add_tool(wf, "TextInput")
    b = editing.add_tool(wf, "Union")
    c = editing.add_tool(wf, "Select")
    editing.connect_tools(wf, a["id"], b["id"])
    editing.connect_tools(wf, b["id"], c["id"])
    with pytest.raises(editing.EditError, match="already connected"):
        editing.connect_tools(wf, a["id"], b["id"])
    with pytest.raises(editing.EditError, match="already has a connection"):
        editing.connect_tools(wf, editing.add_tool(wf, "TextInput")["id"], c["id"])
    with pytest.raises(editing.EditError, match="loop"):
        editing.connect_tools(wf, c["id"], b["id"])
    with pytest.raises(editing.EditError, match="itself"):
        editing.connect_tools(wf, b["id"], b["id"])
    with pytest.raises(editing.EditError, match="no input"):
        editing.connect_tools(wf, b["id"], a["id"])


def test_remove_and_disconnect():
    wf = editing.new_workflow()
    a = editing.add_tool(wf, "TextInput")
    b = editing.add_tool(wf, "Select")
    editing.connect_tools(wf, a["id"], b["id"])
    assert editing.disconnect_tools(wf, a["id"], b["id"]) == 1
    with pytest.raises(editing.EditError):
        editing.disconnect_tools(wf, a["id"], b["id"])
    editing.connect_tools(wf, a["id"], b["id"])
    assert editing.remove_tool(wf, a["id"]) == 1
    assert wf["wires"] == []
    with pytest.raises(editing.EditError):
        editing.find_tool(wf, a["id"])


def test_update_config_merges_replaces_and_removes():
    wf = editing.new_workflow()
    tool = editing.add_tool(wf, "Filter")
    editing.update_tool_config(wf, tool["id"], {"mode": "Custom", "expression": "age > 1"})
    assert tool["config"]["combinator"] == "and"
    editing.update_tool_config(wf, tool["id"], {}, remove_keys=["expression"])
    assert "expression" not in tool["config"]
    editing.update_tool_config(wf, tool["id"], {"mode": "Basic"}, replace=True)
    assert tool["config"] == {"mode": "Basic"}


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------


async def test_validation_passes_a_good_workflow(sample_csv: Path):
    wf, _, _ = csv_pipeline(sample_csv)
    report = await validate_workflow(wf)
    assert report["valid"], report


async def test_validation_reports_problems_per_tool(sample_csv: Path):
    wf, _, filter_id = csv_pipeline(sample_csv)
    lonely = editing.add_tool(wf, "Select")
    wf["tools"].append({**editing.find_tool(wf, filter_id), "id": "ghost", "type": "Teleport"})
    report = await validate_workflow(wf)
    assert not report["valid"]
    assert any("Teleport" in e["message"] for e in report["errors"])
    assert any(w.get("toolId") == lonely["id"] for w in report["warnings"])


async def test_validation_explains_malformed_json():
    report = await validate_workflow({"tools": "nope"})
    assert not report["valid"]
    assert "Invalid workflow format" in report["errors"][0]["message"]


# ---------------------------------------------------------------------------
# Live bridge
# ---------------------------------------------------------------------------


def test_enable_writes_private_connection_file(tmp_path: Path):
    live = LiveBridge(connection_file=tmp_path / "dir" / "agent-bridge.json")
    live.enable("http://127.0.0.1:8000")
    data = read_connection_file(live.connection_file)
    assert data["url"] == "http://127.0.0.1:8000"
    assert data["token"] == live.token and len(live.token) > 30
    assert stat.S_IMODE(os.stat(live.connection_file).st_mode) == 0o600
    assert stat.S_IMODE(os.stat(live.connection_file.parent).st_mode) == 0o700
    live.disable()
    assert not live.connection_file.exists()


def test_bridge_refuses_work_while_off(tmp_path: Path):
    live = LiveBridge(connection_file=tmp_path / "agent-bridge.json")
    with pytest.raises(BridgeDisabledError):
        live.publish("tab-1", "W", {})
    assert not live.check_token("anything")


def test_agent_edit_conflicts_with_newer_studio_edit(tmp_path: Path, sample_csv: Path):
    live = LiveBridge(connection_file=tmp_path / "agent-bridge.json")
    live.enable("http://127.0.0.1:1")
    wf, _, _ = csv_pipeline(sample_csv)
    first = live.publish("tab-1", "People", wf)
    assert live.publish("tab-1", "People", wf) == first  # unchanged: same revision
    changed = json.loads(json.dumps(wf))
    changed["meta"]["description"] = "edited in Studio"
    second = live.publish("tab-1", "People", changed)
    assert second == first + 1
    with pytest.raises(RevisionConflictError):
        live.agent_update("tab-1", wf, base_revision=first, note=None)
    agent_rev = live.agent_update("tab-1", wf, base_revision=second, note="undo description")
    seen = live.changes_since("tab-1", second)
    assert seen is not None and seen.revision == agent_rev and seen.agent_note
    assert live.changes_since("tab-1", agent_rev) is None
    live.disable()


def test_only_one_document_is_active(tmp_path: Path):
    live = LiveBridge(connection_file=tmp_path / "agent-bridge.json")
    live.enable("http://127.0.0.1:1")
    live.publish("a", "A", editing.new_workflow("A"))
    live.publish("b", "B", editing.new_workflow("B"))
    assert live.get().doc_id == "b"
    assert [d["active"] for d in live.list_documents()].count(True) == 1
    live.disable()


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


def _enable(client: TestClient, allow_run: bool = False) -> str:
    response = client.put("/api/agent-bridge/state", json={"enabled": True, "allowRun": allow_run})
    assert response.status_code == 200, response.text
    return get_bridge().token


def test_agent_routes_need_the_bridge_on_and_the_token(bridge: LiveBridge):
    client = TestClient(app)
    assert client.get("/api/agent-bridge/agent/hello").status_code == 403
    token = _enable(client)
    assert client.get("/api/agent-bridge/agent/hello").status_code == 401
    bad = {"X-Loom-Agent-Token": "wrong"}
    assert client.get("/api/agent-bridge/agent/hello", headers=bad).status_code == 401
    good = {"X-Loom-Agent-Token": token}
    hello = client.get("/api/agent-bridge/agent/hello", headers=good)
    assert hello.json() == {"ok": True, "allowRun": False}
    assert read_connection_file(bridge.connection_file)["token"] == token

    client.put("/api/agent-bridge/state", json={"enabled": False})
    assert client.get("/api/agent-bridge/agent/hello", headers=good).status_code == 403
    assert bridge.connection_file is not None and not bridge.connection_file.exists()


def test_round_trip_studio_to_agent_and_back(bridge: LiveBridge, sample_csv: Path):
    client = TestClient(app)
    headers = {"X-Loom-Agent-Token": _enable(client)}
    wf, _, filter_id = csv_pipeline(sample_csv)
    published = client.put(
        "/api/agent-bridge/documents/tab-1", json={"name": "People", "workflow": wf}
    )
    revision = published.json()["revision"]

    doc = client.get("/api/agent-bridge/agent/documents/active", headers=headers).json()
    assert doc["id"] == "tab-1" and doc["revision"] == revision

    editing.set_tool_comment(doc["workflow"], filter_id, "Adults 30+")
    saved = client.put(
        "/api/agent-bridge/agent/documents/tab-1",
        headers=headers,
        json={"workflow": doc["workflow"], "baseRevision": revision, "note": "comment"},
    )
    assert saved.status_code == 200, saved.text
    stale = client.put(
        "/api/agent-bridge/agent/documents/tab-1",
        headers=headers,
        json={"workflow": doc["workflow"], "baseRevision": revision},
    )
    assert stale.status_code == 409

    changes = client.get(f"/api/agent-bridge/documents/tab-1/changes?since={revision}").json()
    assert changes["changed"] and changes["note"] == "comment"
    assert editing.find_tool(changes["workflow"], filter_id)["comment"] == "Adults 30+"


def test_agent_rejects_unparseable_workflow(bridge: LiveBridge, sample_csv: Path):
    client = TestClient(app)
    headers = {"X-Loom-Agent-Token": _enable(client)}
    wf, _, _ = csv_pipeline(sample_csv)
    rev = client.put("/api/agent-bridge/documents/t", json={"name": "W", "workflow": wf}).json()
    response = client.put(
        "/api/agent-bridge/agent/documents/t",
        headers=headers,
        json={"workflow": {"tools": 3}, "baseRevision": rev["revision"]},
    )
    assert response.status_code == 400


def test_agent_preview_and_run_gate(bridge: LiveBridge, sample_csv: Path, tmp_path: Path):
    client = TestClient(app)
    headers = {"X-Loom-Agent-Token": _enable(client)}
    wf, _, filter_id = csv_pipeline(sample_csv)
    out = editing.add_tool(
        wf, "Output", {"type": "csv", "destination": str(tmp_path / "adults.csv")}
    )
    editing.connect_tools(wf, filter_id, out["id"])
    client.put("/api/agent-bridge/documents/t", json={"name": "W", "workflow": wf})

    preview = client.post(
        "/api/agent-bridge/agent/documents/t/preview",
        headers=headers,
        json={"toolId": filter_id, "limit": 10},
    )
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["socket_id"] == "output-true"
    assert all(int(row["age"]) >= 30 for row in body["data"])
    assert not (tmp_path / "adults.csv").exists()

    run = client.post("/api/agent-bridge/agent/documents/t/run", headers=headers)
    assert run.status_code == 403
    assert not (tmp_path / "adults.csv").exists()

    _enable(client, allow_run=True)
    run = client.post("/api/agent-bridge/agent/documents/t/run", headers=headers)
    assert run.status_code == 200, run.text
    assert (tmp_path / "adults.csv").exists()


def test_agent_preview_reports_tool_errors(bridge: LiveBridge, tmp_path: Path):
    client = TestClient(app)
    headers = {"X-Loom-Agent-Token": _enable(client)}
    wf = editing.new_workflow()
    source = editing.add_tool(
        wf, "Input", {"category": "file", "type": "csv", "source": str(tmp_path / "missing.csv")}
    )
    client.put("/api/agent-bridge/documents/t", json={"name": "W", "workflow": wf})
    response = client.post(
        "/api/agent-bridge/agent/documents/t/preview",
        headers=headers,
        json={"toolId": source["id"]},
    )
    assert response.status_code in (400, 422), response.text


def test_bridge_is_refused_in_hub_mode(bridge: LiveBridge, monkeypatch: pytest.MonkeyPatch):
    from app.config import settings

    monkeypatch.setattr(settings, "auth_mode", "hub")
    client = TestClient(app)
    assert client.get("/api/agent-bridge/status").json()["available"] is False
    response = client.put("/api/agent-bridge/state", json={"enabled": True})
    assert response.status_code == 403
    assert not bridge.enabled


class _AuthOn:
    auth_mode = "static"
    session_token = "session-secret"
    auth_protect_docs = True
    auth_protect_health = True


def test_session_auth_still_guards_studio_routes_but_not_agent_routes():
    """Agent routes check the bridge token instead of the session token."""
    test_app = FastAPI()

    @test_app.get("/api/agent-bridge/agent/hello")
    def hello() -> dict[str, bool]:
        return {"ok": True}

    @test_app.put("/api/agent-bridge/state")
    def state() -> dict[str, bool]:
        return {"ok": True}

    test_app.add_middleware(AuthMiddleware, settings=_AuthOn())
    client = TestClient(test_app)
    assert client.get("/api/agent-bridge/agent/hello").status_code == 200
    assert client.put("/api/agent-bridge/state").status_code == 401
    authed = {"Authorization": "Bearer session-secret"}
    assert client.put("/api/agent-bridge/state", headers=authed).status_code == 200
    # A look-alike path outside the agent prefix stays protected.
    assert client.get("/api/agent-bridge/agentx").status_code == 401
    # Dot-segment traversal under the agent prefix must not bypass session auth.
    assert client.put("/api/agent-bridge/agent/../state").status_code == 401
    assert client.get("/api/agent-bridge/agent/../status").status_code == 401


def test_partial_summarize_update_preserves_sibling_fields():
    wf = editing.new_workflow()
    agg = editing.add_tool(
        wf,
        "Summarize",
        {
            "groupByColumns": ["dept"],
            "aggregations": [{"column": "salary", "operation": "Sum", "outputName": "total"}],
        },
    )
    editing.update_tool_config(
        wf,
        agg["id"],
        {"aggregations": [{"column": "salary", "operation": "Avg", "outputName": "avg_salary"}]},
    )
    actions = agg["config"]["actions"]
    assert [g["column"] for g in agg["config"]["groupByColumns"]] == ["dept"]
    assert any(a.get("action") == "GroupBy" and a.get("column") == "dept" for a in actions)
    assert any(a.get("action") == "Avg" and a.get("column") == "salary" for a in actions)

    editing.update_tool_config(wf, agg["id"], {"groupByColumns": ["dept", "team"]})
    assert [g["column"] for g in agg["config"]["groupByColumns"]] == ["dept", "team"]
    assert [
        (a["column"], a["operation"], a["outputName"]) for a in agg["config"]["aggregations"]
    ] == [("salary", "Avg", "avg_salary")]
    assert any(a.get("action") == "Avg" for a in agg["config"]["actions"])
