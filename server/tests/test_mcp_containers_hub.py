"""loom-mcp containers, layout, schema inspection, profiling, Hub mode, resources and prompts.

Hub tests use httpx.MockTransport; nothing here talks to a real Hub or an LLM.
"""

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest

pytest.importorskip("mcp")

from mcp import Client

from app.domain.agent_bridge import editing, layout
from app.domain.agent_bridge.live import LiveBridge, get_bridge
from app.main import app
from app.mcp.backends import FileBackend, LiveBackend
from app.mcp.hub import HubClient, HubConfigError, HubError, read_token, validate_hub_url
from app.mcp.server import build_server

HUB_READ_TOOLS = {
    "hub_list_workflows",
    "hub_get_workflow",
    "hub_list_versions",
    "hub_list_schedules",
    "hub_list_executions",
    "hub_get_execution",
    "hub_get_execution_logs",
}
TOKEN = "lh_secret_token_value_123"
WF_ID = "11111111-2222-4333-8444-555555555555"
EX_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"


async def call(client: Client, tool: str, /, **arguments: Any) -> dict[str, Any]:
    result = await client.call_tool(tool, arguments)
    assert not result.is_error, result.content
    assert result.structured_content is not None
    return result.structured_content


async def call_error(client: Client, tool: str, /, **arguments: Any) -> str:
    result = await client.call_tool(tool, arguments)
    assert result.is_error, result.structured_content
    return " ".join(getattr(part, "text", "") for part in result.content)


def chain_workflow(csv: Path) -> dict[str, Any]:
    """source -> select (renames name, drops city) -> formula (adds double_age)."""
    wf = editing.new_workflow("People")
    editing.add_tool(
        wf, "Input", {"category": "file", "type": "csv", "source": str(csv)}, tool_id="source"
    )
    editing.add_tool(
        wf,
        "Select",
        {
            "columnConfigs": [
                {"name": "id"},
                {"name": "name", "rename": "full_name"},
                {"name": "age"},
                {"name": "city", "selected": False},
            ]
        },
        tool_id="select",
    )
    editing.add_tool(
        wf,
        "Formula",
        {"operations": [{"column_name": "double_age", "expression": 'pl.col("age") * 2'}]},
        tool_id="formula",
    )
    editing.connect_tools(wf, "source", "select")
    editing.connect_tools(wf, "select", "formula")
    return wf


@pytest.fixture
def flows(tmp_path: Path, sample_csv: Path) -> Path:
    root = tmp_path / "flows"
    root.mkdir()
    (root / "people.swwf").write_text(json.dumps(chain_workflow(sample_csv)))
    return root


@asynccontextmanager
async def client_for(server: Any) -> AsyncIterator[Client]:
    async with Client(server) as client:
        yield client


def on_disk(root: Path) -> dict[str, Any]:
    data: dict[str, Any] = json.loads((root / "people.swwf").read_text())
    return data


# ---------------------------------------------------------------------------
# Containers (editing helpers)
# ---------------------------------------------------------------------------


def test_container_lifecycle(sample_csv: Path):
    wf = chain_workflow(sample_csv)
    first = editing.create_container(wf, ["source", "select"], title="Load", color="teal")
    assert first["title"] == "Load" and first["color"] == "teal"
    assert first["toolIds"] == ["source", "select"]
    assert first["width"] >= editing.CONTAINER_MIN_WIDTH

    # A tool belongs to one container: grouping it again moves it.
    second = editing.create_container(wf, ["select", "formula"])
    assert editing.find_container(wf, first["id"])["toolIds"] == ["source"]
    assert second["title"] and second["color"] in editing.CONTAINER_COLORS

    summary = editing.summarize_workflow(wf)
    assert {c["id"] for c in summary["containers"]} == {first["id"], second["id"]}
    assert next(t for t in summary["tools"] if t["id"] == "formula")["container"] == second["id"]

    editing.update_container(wf, second["id"], muted=True, remove_tool_ids=["select"])
    assert editing.muted_tool_ids(wf) == {"formula"}

    with pytest.raises(editing.EditError):
        editing.create_container(wf, ["nope"])
    with pytest.raises(editing.EditError):
        editing.update_container(wf, first["id"], color="chartreuse")

    # Removing a tool drops it from its container; ungrouping frees the rest.
    editing.remove_tool(wf, "formula")
    assert editing.find_container(wf, second["id"])["toolIds"] == []
    assert editing.ungroup_container(wf, first["id"]) == ["source"]
    with pytest.raises(editing.EditError):
        editing.find_container(wf, first["id"])


def test_exclude_muted_tools(sample_csv: Path):
    wf = chain_workflow(sample_csv)
    editing.create_container(wf, ["formula"], muted=True)
    pruned, count = editing.exclude_muted_tools(wf)
    assert count == 1
    assert [t["id"] for t in pruned["tools"]] == ["source", "select"]
    assert all("formula" not in (w["from"]["tool"], w["to"]["tool"]) for w in pruned["wires"])
    assert len(wf["tools"]) == 3  # the original is untouched


# ---------------------------------------------------------------------------
# Auto layout
# ---------------------------------------------------------------------------


def _positions(wf: dict[str, Any]) -> dict[str, tuple[float, float]]:
    return {t["id"]: (t["x"], t["y"]) for t in wf["tools"]}


def test_auto_layout_follows_the_data_flow(sample_csv: Path):
    wf = chain_workflow(sample_csv)
    for tool in wf["tools"]:
        tool["x"], tool["y"] = 900, 900
    container = editing.create_container(wf, ["select", "formula"])

    result = layout.auto_layout(wf)
    pos = _positions(wf)
    assert pos["source"][0] < pos["select"][0] < pos["formula"][0]
    assert pos["source"][1] == pos["select"][1] == pos["formula"][1]
    assert result["containersRefitted"] == [container["id"]]
    refit = editing.find_container(wf, container["id"])
    assert refit["x"] < pos["select"][0] and refit["x"] + refit["width"] > pos["formula"][0]

    layout.auto_layout(wf, direction="TB")
    pos = _positions(wf)
    assert pos["source"][1] < pos["select"][1] < pos["formula"][1]

    with pytest.raises(editing.EditError):
        layout.auto_layout(wf, direction="diagonal")  # type: ignore[arg-type]


def test_auto_layout_selection_only_moves_those_tools(sample_csv: Path):
    wf = chain_workflow(sample_csv)
    before = _positions(wf)
    result = layout.auto_layout(wf, tool_ids=["select", "formula"])
    after = _positions(wf)
    assert after["source"] == before["source"]
    assert {p["id"] for p in result["positions"]} == {"select", "formula"}
    with pytest.raises(editing.EditError):
        layout.auto_layout(wf, tool_ids=["ghost"])


def test_auto_layout_places_every_tool_on_a_loop():
    def wire(src: str, dst: str) -> dict[str, Any]:
        return {"from": {"tool": src, "socket": "output"}, "to": {"tool": dst, "socket": "input"}}

    wf: dict[str, Any] = {
        "tools": [{"id": t, "x": 0, "y": 0} for t in ("a", "b", "c")],
        "wires": [wire("a", "b"), wire("b", "c"), wire("c", "b")],
    }
    result = layout.auto_layout(wf)
    pos = _positions(wf)
    # b gets a depth from a but never reaches in-degree 0; it must still be placed.
    assert {p["id"] for p in result["positions"]} == {"a", "b", "c"}
    assert len(set(pos.values())) == 3
    assert pos["a"][0] < pos["b"][0] and pos["a"][0] < pos["c"][0]


@pytest.mark.parametrize("spacing", [0, -1, float("nan"), float("inf")])
def test_auto_layout_rejects_bad_spacing(sample_csv: Path, spacing: float):
    wf = chain_workflow(sample_csv)
    with pytest.raises(editing.EditError):
        layout.auto_layout(wf, horizontal_spacing=spacing)


# ---------------------------------------------------------------------------
# MCP tools in file mode
# ---------------------------------------------------------------------------


async def test_container_and_layout_tools_in_file_mode(flows: Path):
    async with client_for(build_server(FileBackend([flows]))) as client:
        made = await call(
            client,
            "create_container",
            workflow_id="people.swwf",
            tool_ids=["select", "formula"],
            title="Clean up",
            color="amber",
        )
        cid = made["result"]["containerId"]
        assert on_disk(flows)["meta"]["containers"][0]["title"] == "Clean up"

        await call(
            client,
            "update_container",
            workflow_id="people.swwf",
            container_id=cid,
            title="Tidy",
            add_tool_ids=["source"],
            collapsed=True,
        )
        stored = on_disk(flows)["meta"]["containers"][0]
        assert stored["title"] == "Tidy" and stored["collapsed"] is True
        assert set(stored["toolIds"]) == {"source", "select", "formula"}

        current = await call(client, "get_workflow", workflow_id="people.swwf")
        assert current["summary"]["containers"][0]["id"] == cid

        laid = await call(client, "auto_layout_workflow", workflow_id="people.swwf")
        assert len(laid["result"]["positions"]) == 3

        assert "color must be one of" in await call_error(
            client,
            "update_container",
            workflow_id="people.swwf",
            container_id=cid,
            color="chartreuse",
        )

        freed = await call(client, "ungroup_container", workflow_id="people.swwf", container_id=cid)
        assert set(freed["result"]["toolIds"]) == {"source", "select", "formula"}
        assert "containers" not in on_disk(flows)["meta"]


async def test_apply_edits_with_container_ops(flows: Path):
    async with client_for(build_server(FileBackend([flows]))) as client:
        edited = await call(
            client,
            "apply_edits",
            workflow_id="people.swwf",
            edits=[
                {"op": "add_tool", "ref": "sorted", "type": "Sort"},
                {"op": "connect", "fromTool": "formula", "toTool": "$sorted"},
                {"op": "create_container", "ref": "grp", "toolIds": ["formula", "$sorted"]},
                {"op": "update_container", "containerId": "$grp", "color": "purple"},
                {"op": "auto_layout"},
            ],
        )
    containers = on_disk(flows)["meta"]["containers"]
    assert len(containers) == 1 and containers[0]["color"] == "purple"
    assert containers[0]["id"] == edited["result"][2]["containerId"]
    assert edited["result"][-1] == {"op": "auto_layout", "moved": 4}


async def test_inspect_and_profile_in_file_mode(flows: Path):
    async with client_for(build_server(FileBackend([flows]), read_only=True)) as client:
        select = await call(
            client, "inspect_tool_schema", workflow_id="people.swwf", tool_id="select"
        )
        assert [c["name"] for c in select["inputs"]["input"][0]["columns"]] == [
            "id",
            "name",
            "age",
            "city",
        ]
        assert [c["name"] for c in select["outputs"]["output"]] == ["id", "full_name", "age"]
        diff = select["diff"]
        assert diff["renamed"] == [
            {
                "from": "name",
                "to": "full_name",
                "dtype": diff["renamed"][0]["dtype"],
                "likely": False,
            }
        ]
        assert [c["name"] for c in diff["removed"]] == ["city"]

        formula = await call(
            client, "inspect_tool_schema", workflow_id="people.swwf", tool_id="formula"
        )
        assert [c["name"] for c in formula["diff"]["added"]] == ["double_age"]

        source = await call(
            client, "inspect_tool_schema", workflow_id="people.swwf", tool_id="source"
        )
        assert "diff" not in source and source["outputs"]["output"]

        profile = await call(
            client,
            "profile_tool_output",
            workflow_id="people.swwf",
            tool_id="formula",
            columns=["age", "double_age", "ghost"],
            limit=3,
        )
        assert profile["rowsProfiled"] == 3 and profile["moreRows"] is True
        assert profile["missingColumns"] == ["ghost"]
        by_name = {c["name"]: c for c in profile["columns"]}
        assert by_name["double_age"]["min"] == 2 * by_name["age"]["min"]
        assert by_name["age"]["null_count"] == 0

        assert "No tool with id" in await call_error(
            client, "inspect_tool_schema", workflow_id="people.swwf", tool_id="ghost"
        )


async def test_run_skips_muted_containers(flows: Path, tmp_path: Path):
    kept, muted = tmp_path / "kept.csv", tmp_path / "muted.csv"
    wf = on_disk(flows)
    editing.add_tool(wf, "Output", {"type": "csv", "destination": str(kept)}, tool_id="out1")
    editing.add_tool(wf, "Output", {"type": "csv", "destination": str(muted)}, tool_id="out2")
    editing.connect_tools(wf, "formula", "out1")
    editing.connect_tools(wf, "formula", "out2")
    editing.create_container(wf, ["out2"], muted=True)
    (flows / "people.swwf").write_text(json.dumps(wf))

    async with client_for(build_server(FileBackend([flows], allow_run=True))) as client:
        ran = await call(client, "run_workflow", workflow_id="people.swwf")
    assert ran["mutedToolsSkipped"] == 1
    assert kept.exists() and not muted.exists()


# ---------------------------------------------------------------------------
# Live mode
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


async def test_live_mode_containers_inspection_and_profile(
    live_bridge: LiveBridge, sample_csv: Path
):
    live_bridge.enable("http://127.0.0.1:8000")
    live_bridge.publish("tab-1", "People", chain_workflow(sample_csv))

    async with client_for(build_server(live_backend(live_bridge))) as client:
        made = await call(client, "create_container", tool_ids=["source"], title="Inputs")
        doc = live_bridge.get("tab-1")
        assert doc.workflow["meta"]["containers"][0]["id"] == made["result"]["containerId"]

        await call(client, "auto_layout_workflow", direction="TB")

        schema = await call(client, "inspect_tool_schema", tool_id="select")
        assert [c["name"] for c in schema["outputs"]["output"]] == ["id", "full_name", "age"]

        profile = await call(client, "profile_tool_output", tool_id="source", columns=["age"])
        assert profile["columns"][0]["name"] == "age"
        assert profile["rowsProfiled"] == 5

        assert "ghost" in await call_error(client, "inspect_tool_schema", tool_id="ghost")


# ---------------------------------------------------------------------------
# Hub mode
# ---------------------------------------------------------------------------


def test_hub_url_validation():
    assert validate_hub_url("https://hub.example.com/", resolve=False) == "https://hub.example.com"
    assert validate_hub_url("http://localhost:8080") == "http://localhost:8080"
    assert validate_hub_url("http://127.0.0.1:8080") == "http://127.0.0.1:8080"
    assert validate_hub_url("https://10.0.0.5") == "https://10.0.0.5"
    for bad in (
        "ftp://hub.example.com",
        "https://user:pw@hub.example.com",
        "https://hub.example.com/api?x=1",
        "http://10.0.0.5",  # token in clear text off this machine
        "http://169.254.169.254",
        "https://169.254.169.254",
        "https://[fe80::1]",
        "https://0.0.0.0",
        "https://224.0.0.1",
        "https://[::ffff:169.254.169.254]",
        "not a url",
    ):
        with pytest.raises(HubConfigError):
            validate_hub_url(bad, resolve=False)


def test_hub_token_comes_from_the_environment():
    assert read_token({"LOOM_HUB_TOKEN": f"  {TOKEN} "}) == TOKEN
    with pytest.raises(HubConfigError, match="LOOM_HUB_TOKEN"):
        read_token({})


class FakeHub:
    """A tiny Hub API on httpx.MockTransport that records the requests."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.headers.get("authorization") != f"Bearer {TOKEN}":
            return httpx.Response(401, json={"detail": "bad token"})
        path = request.url.path.removeprefix("/api/v1")
        method = request.method
        if (method, path) == ("GET", "/auth/me"):
            return httpx.Response(200, json={"username": "nathan", "role": "admin"})
        if (method, path) == ("GET", "/workflows"):
            return httpx.Response(
                200,
                json={"total": 1, "workflows": [{"id": WF_ID, "name": "Nightly", "secret": "x"}]},
            )
        if (method, path) == ("GET", f"/workflows/{WF_ID}"):
            return httpx.Response(200, json={"id": WF_ID, "name": "Nightly"})
        if (method, path) == ("GET", f"/workflows/{WF_ID}/content"):
            return httpx.Response(200, json=editing.new_workflow("Nightly"))
        if (method, path) == ("GET", f"/workflows/{WF_ID}/revisions"):
            return httpx.Response(200, json=[{"revision": 2}, {"revision": 1}])
        if (method, path) == ("GET", "/schedules"):
            return httpx.Response(200, json={"schedules": [{"workflow_id": WF_ID}], "total": 1})
        if (method, path) == ("GET", "/executions"):
            return httpx.Response(200, json={"executions": [{"id": EX_ID}], "total": 1})
        if (method, path) == ("GET", f"/executions/{EX_ID}"):
            return httpx.Response(200, json={"id": EX_ID, "status": "failed"})
        if (method, path) == ("GET", f"/executions/{EX_ID}/logs"):
            return httpx.Response(200, json={"logs": [{"message": "boom"}]})
        if (method, path) == ("POST", "/executions"):
            return httpx.Response(201, json={"id": EX_ID, "status": "queued"})
        if path == "/redirect":
            return httpx.Response(302, headers={"location": "http://169.254.169.254/"})
        return httpx.Response(404, json={"detail": "Not found"})


def hub_client(fake: FakeHub, *, allow_run: bool = False, token: str = TOKEN) -> HubClient:
    return HubClient(
        "https://hub.example.com", token, allow_run=allow_run, transport=httpx.MockTransport(fake)
    )


async def test_hub_tools_read_the_hub(flows: Path):
    fake = FakeHub()
    hub = hub_client(fake)
    async with client_for(build_server(FileBackend([flows]), hub=hub)) as client:
        names = {tool.name for tool in (await client.list_tools()).tools}
        assert HUB_READ_TOOLS <= names and "hub_trigger_run" not in names

        status = await call(client, "loom_status")
        assert status["hub"]["user"] == "nathan" and status["hub"]["runAllowed"] is False

        listed = await call(client, "hub_list_workflows", search="night")
        assert listed["workflows"][0]["id"] == WF_ID and "secret" not in listed["workflows"][0]
        assert fake.requests[-1].url.params["search"] == "night"

        full = await call(client, "hub_get_workflow", workflow_id=WF_ID, include_content=True)
        assert full["summary"]["name"] == "Nightly" and "content" in full

        versions = await call(client, "hub_list_versions", workflow_id=WF_ID)
        assert len(versions["revisions"]) == 2
        await call(client, "hub_list_schedules", workflow_id=WF_ID, enabled=True)
        await call(client, "hub_list_executions", status="failed")
        run = await call(client, "hub_get_execution", execution_id=EX_ID, include_logs=True)
        assert run["execution"]["status"] == "failed" and run["logs"][0]["message"] == "boom"
        logs = await call(client, "hub_get_execution_logs", execution_id=EX_ID)
        assert logs["logs"]

        # Ids are checked before anything is sent, so they cannot reach other paths.
        sent = len(fake.requests)
        assert "UUID" in await call_error(client, "hub_get_workflow", workflow_id="../users")
        assert "status must be" in await call_error(client, "hub_list_executions", status="x")
        assert len(fake.requests) == sent
    await hub.close()


async def test_hub_runs_need_allow_run_and_are_gone_when_read_only(flows: Path):
    fake = FakeHub()
    hub = hub_client(fake, allow_run=True)
    async with client_for(build_server(FileBackend([flows]), hub=hub)) as client:
        queued = await call(client, "hub_trigger_run", workflow_id=WF_ID)
        assert queued["status"] == "queued"
        body = json.loads(fake.requests[-1].content)
        assert body == {"workflow_id": WF_ID}
        assert (await call(client, "loom_status"))["hub"]["runAllowed"] is True

    async with client_for(build_server(FileBackend([flows]), read_only=True, hub=hub)) as client:
        names = {tool.name for tool in (await client.list_tools()).tools}
        assert "hub_trigger_run" not in names and HUB_READ_TOOLS <= names
        assert (await call(client, "loom_status"))["hub"]["runAllowed"] is False

    with pytest.raises(HubError, match="--allow-run"):
        await hub_client(fake).trigger_run(WF_ID, None)
    await hub.close()


async def test_hub_never_leaks_the_token(flows: Path):
    fake = FakeHub()
    hub = hub_client(fake, token="wrong-" + TOKEN)
    async with client_for(build_server(FileBackend([flows]), hub=hub)) as client:
        status = await call(client, "loom_status")
        assert status["hub"]["connected"] is False
        message = await call_error(client, "hub_list_workflows")
        assert "LOOM_HUB_TOKEN" in message
        assert TOKEN not in json.dumps(status) and TOKEN not in message
    assert TOKEN not in repr(hub) and TOKEN not in str(vars(hub).get("base_url"))
    await hub.close()


async def test_hub_redirects_are_not_followed():
    fake = FakeHub()
    hub = hub_client(fake)
    with pytest.raises(HubError, match="redirect"):
        await hub._request("GET", "/redirect")
    assert [r.url.host for r in fake.requests] == ["hub.example.com"]
    await hub.close()


async def test_hub_unreachable_is_reported_cleanly():
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    hub = HubClient("https://hub.example.com", TOKEN, transport=httpx.MockTransport(refuse))
    with pytest.raises(HubError, match="Could not reach the Hub"):
        await hub.status()
    await hub.close()


# ---------------------------------------------------------------------------
# Resources and prompts
# ---------------------------------------------------------------------------


async def test_resources(flows: Path):
    async with client_for(build_server(FileBackend([flows]), read_only=True)) as client:
        uris = {str(r.uri) for r in (await client.list_resources()).resources}
        assert {"loom://workflows", "loom://tool-types"} <= uris

        workflows = await client.read_resource("loom://workflows")
        data = json.loads(workflows.contents[0].text)  # type: ignore[union-attr]
        assert data["mode"] == "files" and data["workflows"][0]["id"] == "people.swwf"

        types = await client.read_resource("loom://tool-types")
        catalog = json.loads(types.contents[0].text)  # type: ignore[union-attr]
        assert any(t["type"] == "Join" for t in catalog["tools"])


async def test_prompts(flows: Path):
    async with client_for(build_server(FileBackend([flows]))) as client:
        names = {p.name for p in (await client.list_prompts()).prompts}
        assert names == {"build-pipeline", "debug-workflow", "optimize-workflow"}
        built = await client.get_prompt("build-pipeline", {"goal": "dedupe customers"})
        text = built.messages[0].content.text  # type: ignore[union-attr]
        assert "dedupe customers" in text and "inspect_tool_schema" in text
        assert "editing tools" in text

    hub = hub_client(FakeHub())
    async with client_for(build_server(FileBackend([flows]), read_only=True, hub=hub)) as client:
        debug = await client.get_prompt("debug-workflow", {"problem": "no rows"})
        text = debug.messages[0].content.text  # type: ignore[union-attr]
        assert "no rows" in text and "hub_get_execution" in text
        assert "read-only" in text
    await hub.close()


def test_cli_hub_url_errors_never_show_the_token(monkeypatch: pytest.MonkeyPatch):
    from app.mcp.__main__ import main

    monkeypatch.delenv("LOOM_HUB_TOKEN", raising=False)
    with pytest.raises(SystemExit, match="LOOM_HUB_TOKEN"):
        main(["--hub-url", "http://127.0.0.1:9"])

    monkeypatch.setenv("LOOM_HUB_TOKEN", TOKEN)
    with pytest.raises(SystemExit) as refused:
        main(["--hub-url", "http://169.254.169.254"])
    assert "cannot be a Hub" in str(refused.value) and TOKEN not in str(refused.value)
