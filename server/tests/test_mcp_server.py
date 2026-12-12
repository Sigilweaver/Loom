"""The Loom MCP server, driven by an in-process MCP client against both backends."""

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest

pytest.importorskip("mcp")

from mcp import Client

from app.domain.agent_bridge import editing
from app.domain.agent_bridge.live import LiveBridge, get_bridge
from app.main import app
from app.mcp.__main__ import parse_args
from app.mcp.backends import FileBackend, LiveBackend
from app.mcp.server import build_server

READ_TOOLS = {
    "loom_status",
    "list_workflows",
    "get_workflow",
    "list_tool_types",
    "get_tool_type",
    "validate_workflow",
    "preview_tool_output",
    "inspect_tool_schema",
    "profile_tool_output",
}
EDIT_TOOLS = {
    "add_tool",
    "update_tool_config",
    "set_tool_comment",
    "remove_tool",
    "connect_tools",
    "disconnect_tools",
    "apply_edits",
    "create_container",
    "update_container",
    "ungroup_container",
    "auto_layout_workflow",
    "run_workflow",
}


async def call(client: Client, tool: str, /, **arguments: Any) -> dict[str, Any]:
    result = await client.call_tool(tool, arguments)
    assert not result.is_error, result.content
    assert result.structured_content is not None
    return result.structured_content


async def call_error(client: Client, tool: str, /, **arguments: Any) -> str:
    result = await client.call_tool(tool, arguments)
    assert result.is_error, result.structured_content
    return " ".join(getattr(part, "text", "") for part in result.content)


def people_workflow(csv: Path) -> dict[str, Any]:
    wf = editing.new_workflow("People")
    editing.add_tool(
        wf,
        "Input",
        {"category": "file", "type": "csv", "source": str(csv)},
        tool_id="source",
    )
    return wf


# ---------------------------------------------------------------------------
# File mode
# ---------------------------------------------------------------------------


@pytest.fixture
def workflow_dir(tmp_path: Path, sample_csv: Path) -> Path:
    root = tmp_path / "flows"
    root.mkdir()
    (root / "people.swwf").write_text(json.dumps(people_workflow(sample_csv)))
    (root / ".hidden").mkdir()
    (root / ".hidden" / "skip.swwf").write_text("{}")
    return root


@asynccontextmanager
async def file_client(root: Path) -> AsyncIterator[Client]:
    """A client for a file-mode server. (Not a fixture: the MCP client's task
    group must open and close in the same task as the test.)"""
    async with Client(build_server(FileBackend([root]))) as client:
        yield client


async def test_file_mode_offers_every_tool(workflow_dir: Path):
    async with file_client(workflow_dir) as client:
        names = {tool.name for tool in (await client.list_tools()).tools}
        assert names == READ_TOOLS | EDIT_TOOLS | {"create_workflow"}


async def test_read_only_offers_no_edits(workflow_dir: Path):
    async with Client(build_server(FileBackend([workflow_dir]), read_only=True)) as client:
        names = {tool.name for tool in (await client.list_tools()).tools}
    assert names == READ_TOOLS


async def test_tool_reference(workflow_dir: Path):
    async with file_client(workflow_dir) as client:
        types = await call(client, "list_tool_types")
        assert any(t["type"] == "Join" for t in types["toolTypes"])
        join = await call(client, "get_tool_type", tool_type="join")
        assert join["type"] == "Join"
        assert "Unknown tool type" in await call_error(client, "get_tool_type", tool_type="X")


async def test_build_preview_and_run_a_workflow(workflow_dir: Path, tmp_path: Path):
    async with file_client(workflow_dir) as client:
        listed = await call(client, "list_workflows")
        assert [w["id"] for w in listed["workflows"]] == ["people.swwf"]

        edited = await call(
            client,
            "apply_edits",
            workflow_id="people.swwf",
            note="adults to csv",
            edits=[
                {
                    "op": "add_tool",
                    "ref": "adults",
                    "type": "Filter",
                    "config": {"conditions": [{"column": "age", "operator": "gte", "value": "30"}]},
                },
                {"op": "connect", "fromTool": "source", "toTool": "$adults"},
                {
                    "op": "add_tool",
                    "ref": "out",
                    "type": "Output",
                    "config": {"type": "csv", "destination": str(tmp_path / "adults.csv")},
                },
                {"op": "connect", "fromTool": "$adults", "toTool": "$out"},
                {"op": "set_comment", "toolId": "$adults", "comment": "30 and over"},
            ],
        )
        assert edited["validation"]["valid"], edited["validation"]
        filter_id = edited["result"][0]["toolId"]

        on_disk = json.loads((workflow_dir / "people.swwf").read_text())
        assert len(on_disk["tools"]) == 3 and len(on_disk["wires"]) == 2

        preview = await call(
            client, "preview_tool_output", workflow_id="people.swwf", tool_id=filter_id
        )
        assert preview["data"] and all(row["age"] >= 30 for row in preview["data"])

        assert "--allow-run" in await call_error(client, "run_workflow", workflow_id="people.swwf")
        assert not (tmp_path / "adults.csv").exists()


async def test_run_needs_allow_run(workflow_dir: Path, tmp_path: Path):
    out = tmp_path / "all.csv"
    async with Client(build_server(FileBackend([workflow_dir], allow_run=True))) as client:
        added = await call(
            client,
            "add_tool",
            workflow_id="people.swwf",
            tool_type="Output",
            config={"type": "csv", "destination": str(out)},
            connect_from="source",
        )
        assert added["result"]["wire"]["from"] == {"tool": "source", "socket": "output"}
        await call(client, "run_workflow", workflow_id="people.swwf")
    assert out.exists()


async def test_batch_edits_are_all_or_nothing(workflow_dir: Path):
    async with file_client(workflow_dir) as client:
        before = (workflow_dir / "people.swwf").read_text()
        message = await call_error(
            client,
            "apply_edits",
            workflow_id="people.swwf",
            edits=[
                {"op": "add_tool", "type": "Select", "ref": "s"},
                {"op": "connect", "fromTool": "$s", "toTool": "nowhere"},
            ],
        )
        assert "nowhere" in message
        assert (workflow_dir / "people.swwf").read_text() == before


async def test_paths_outside_the_folders_are_refused(workflow_dir: Path, tmp_path: Path):
    async with file_client(workflow_dir) as client:
        outside = tmp_path / "secret.swwf"
        outside.write_text("{}")
        for workflow_id in ("../secret.swwf", str(outside)):
            message = await call_error(client, "get_workflow", workflow_id=workflow_id)
            assert "not inside the allowed folders" in message
        assert "end in .swwf" in await call_error(client, "get_workflow", workflow_id="x.json")


async def test_create_workflow(workflow_dir: Path):
    async with file_client(workflow_dir) as client:
        created = await call(client, "create_workflow", path="new/sales.swwf", name="Sales")
        assert created["id"] == "new/sales.swwf"
        assert (
            json.loads((workflow_dir / "new" / "sales.swwf").read_text())["meta"]["name"] == "Sales"
        )
        assert "already exists" in await call_error(
            client, "create_workflow", path="new/sales.swwf", name="Again"
        )


async def test_file_edit_conflict_is_detected(workflow_dir: Path):
    backend = FileBackend([workflow_dir])
    handle = await backend.get_workflow("people.swwf")
    path = workflow_dir / "people.swwf"
    path.write_text(path.read_text())
    import os

    os.utime(path, ns=(handle.revision + 10**9, handle.revision + 10**9))
    from app.mcp.backends import ConflictError

    with pytest.raises(ConflictError):
        await backend.save_workflow(handle, handle.workflow, None)


async def test_stdio_entrypoint(workflow_dir: Path):
    """`python -m app.mcp` speaks MCP on stdio and keeps logs off stdout."""
    import sys

    from mcp.client.stdio import StdioServerParameters

    params = StdioServerParameters(
        command=sys.executable,
        args=["-m", "app.mcp", "--workflow-root", str(workflow_dir), "--read-only"],
        cwd=str(Path(__file__).resolve().parents[1]),
    )
    async with Client(params) as client:
        names = {tool.name for tool in (await client.list_tools()).tools}
        assert names == READ_TOOLS
        listed = await call(client, "list_workflows")
    assert [w["id"] for w in listed["workflows"]] == ["people.swwf"]


def test_cli_flags():
    assert parse_args([]).workflow_root == []
    args = parse_args(["--workflow-root", "/a", "--workflow-root", "/b", "--allow-run"])
    assert [str(p) for p in args.workflow_root] == ["/a", "/b"] and args.allow_run
    with pytest.raises(SystemExit):
        parse_args(["--allow-run"])
    hub = parse_args(["--hub-url", "https://hub.example.com", "--allow-run"])
    assert hub.hub_url == "https://hub.example.com" and hub.allow_run


# ---------------------------------------------------------------------------
# Live mode (Studio through the Server)
# ---------------------------------------------------------------------------


@pytest.fixture
def live_bridge(tmp_path: Path) -> Any:
    bridge = get_bridge()
    bridge.disable()
    bridge.connection_file = tmp_path / "agent-bridge.json"
    yield bridge
    bridge.disable()
    bridge.connection_file = None


def live_backend(bridge: LiveBridge) -> LiveBackend:
    assert bridge.connection_file is not None
    return LiveBackend(bridge.connection_file, transport=httpx.ASGITransport(app=app))


async def test_live_mode_explains_how_to_turn_it_on(live_bridge: LiveBridge):
    async with Client(build_server(live_backend(live_bridge))) as client:
        status = await call(client, "loom_status")
        assert status["connected"] is False
        assert "External agent access" in status["message"]
        assert "External agent access" in await call_error(client, "get_workflow")


async def test_live_mode_edits_the_open_workflow(live_bridge: LiveBridge, sample_csv: Path):
    live_bridge.enable("http://127.0.0.1:8000")
    revision = live_bridge.publish("tab-1", "People", people_workflow(sample_csv))

    async with Client(build_server(live_backend(live_bridge))) as client:
        status = await call(client, "loom_status")
        assert status == {"mode": "live", "connected": True, "runAllowed": False, "readOnly": False}

        current = await call(client, "get_workflow")
        assert current["id"] == "tab-1" and current["revision"] == revision

        # Studio edits in between: the agent's change is reapplied on top.
        changed = json.loads(json.dumps(current["workflow"]))
        changed["meta"]["description"] = "Studio edit"
        live_bridge.publish("tab-1", "People", changed)

        added = await call(client, "add_tool", tool_type="Sort", connect_from="source")
        assert added["validation"]["valid"] is True or added["validation"]["errors"] == []

        doc = live_bridge.get("tab-1")
        assert doc.updated_by == "agent"
        assert doc.workflow["meta"]["description"] == "Studio edit"
        assert any(t["type"] == "Sort" for t in doc.workflow["tools"])

        preview = await call(client, "preview_tool_output", tool_id="source", limit=2)
        assert len(preview["data"]) == 2

        assert "Let agents run" in await call_error(client, "run_workflow")


async def test_live_mode_rejects_a_stale_token(live_bridge: LiveBridge, sample_csv: Path):
    live_bridge.enable("http://127.0.0.1:8000")
    live_bridge.publish("tab-1", "People", people_workflow(sample_csv))
    assert live_bridge.connection_file is not None
    data = json.loads(live_bridge.connection_file.read_text())
    data["token"] = "stolen-or-stale"
    live_bridge.connection_file.write_text(json.dumps(data))
    async with Client(build_server(live_backend(live_bridge))) as client:
        assert "token" in (await call_error(client, "get_workflow")).lower()


async def test_file_mode_list_workflows_skips_external_symlinks(tmp_path: Path):
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    outside = tmp_path / "outside.swwf"
    outside.write_text(json.dumps(editing.new_workflow("Secret")))
    (allowed / "escape.swwf").symlink_to(outside)
    inside = allowed / "ok.swwf"
    inside.write_text(json.dumps(editing.new_workflow("Allowed")))

    backend = FileBackend([allowed])
    listed = await backend.list_workflows()
    assert [item["id"] for item in listed] == ["ok.swwf"]
