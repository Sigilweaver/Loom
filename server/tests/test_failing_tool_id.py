"""A failed run names the tool that failed, so Studio can mark and select it.

Tool errors carry ``tool_id``: the executor fills it in for the tool it was
running, and the error responses of the workflow routes include it.
"""

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.domain.execution.executor import WorkflowExecutor
from app.domain.models.workflow import Socket, Tool, Wire, WireEndpoint, Workflow, WorkflowMeta
from app.domain.tools.implementations.sort import SortTool
from app.main import app
from app.utils.errors import ToolError, ToolRuntimeError, ValidationError


def _meta() -> WorkflowMeta:
    return WorkflowMeta(
        name="Failing tool",
        description="",
        author="test",
        workflowId="failing-tool",
        created="2025-08-01",
    )


def _input_sort(sample_csv: Path, sort_config: dict[str, Any]) -> Workflow:
    return Workflow(
        meta=_meta(),
        tools=[
            Tool(
                id="in1",
                type="Input",
                x=0,
                y=0,
                config={"type": "csv", "source": str(sample_csv), "csvMode": "scan"},
                sockets=[Socket(id="output", direction="output")],
            ),
            Tool(
                id="sort1",
                type="Sort",
                x=100,
                y=0,
                config=sort_config,
                sockets=[
                    Socket(id="input", direction="input"),
                    Socket(id="output", direction="output"),
                ],
            ),
        ],
        wires=[
            Wire(
                from_=WireEndpoint(tool="in1", socket="output"),
                to=WireEndpoint(tool="sort1", socket="input"),
            )
        ],
    )


class TestExecutorNamesTheTool:
    async def test_a_missing_column_names_the_tool_that_used_it(self, sample_csv: Path):
        # The plan is lazy: the error surfaces only when the result is collected
        workflow = _input_sort(
            sample_csv, {"sortColumns": [{"column": "no_such_column", "direction": "asc"}]}
        )
        with pytest.raises(ToolRuntimeError) as caught:
            await WorkflowExecutor().execute_workflow(workflow)
        assert caught.value.tool_id == "sort1"
        assert "no_such_column" in str(caught.value)

    async def test_the_upstream_tool_is_blamed_not_the_one_that_collected(self, sample_csv: Path):
        workflow = _input_sort(
            sample_csv, {"sortColumns": [{"column": "no_such_column", "direction": "asc"}]}
        )
        workflow.tools.append(
            Tool(
                id="sort2",
                type="Sort",
                x=200,
                y=0,
                config={"sortColumns": [{"column": "id", "direction": "desc"}]},
                sockets=[
                    Socket(id="input", direction="input"),
                    Socket(id="output", direction="output"),
                ],
            )
        )
        workflow.wires.append(
            Wire(
                from_=WireEndpoint(tool="sort1", socket="output"),
                to=WireEndpoint(tool="sort2", socket="input"),
            )
        )
        with pytest.raises(ToolRuntimeError) as caught:
            await WorkflowExecutor().execute_workflow(workflow)
        assert caught.value.tool_id == "sort1"

    async def test_a_tool_error_names_the_tool_that_raised_it(
        self, sample_csv: Path, monkeypatch: pytest.MonkeyPatch
    ):
        async def broken(self: SortTool, config: dict[str, Any], inputs: dict[str, Any]) -> Any:
            raise ToolError("Sort tool has no input connected")

        monkeypatch.setattr(SortTool, "execute", broken)
        workflow = _input_sort(sample_csv, {"sortColumns": []})
        with pytest.raises(ToolError) as caught:
            await WorkflowExecutor().execute_workflow(workflow)
        assert caught.value.tool_id == "sort1"

    async def test_a_runtime_failure_names_the_tool(
        self, sample_csv: Path, monkeypatch: pytest.MonkeyPatch
    ):
        async def broken(self: SortTool, config: dict[str, Any], inputs: dict[str, Any]) -> Any:
            raise ValueError("bad data")

        monkeypatch.setattr(SortTool, "execute", broken)
        workflow = _input_sort(sample_csv, {"sortColumns": []})
        with pytest.raises(ToolRuntimeError) as caught:
            await WorkflowExecutor().execute_workflow(workflow)
        assert caught.value.tool_id == "sort1"
        assert "bad data" in str(caught.value)

    async def test_an_id_the_tool_set_itself_is_kept(
        self, sample_csv: Path, monkeypatch: pytest.MonkeyPatch
    ):
        async def broken(self: SortTool, config: dict[str, Any], inputs: dict[str, Any]) -> Any:
            raise ToolError("upstream problem", tool_id="in1")

        monkeypatch.setattr(SortTool, "execute", broken)
        workflow = _input_sort(sample_csv, {"sortColumns": []})
        with pytest.raises(ToolError) as caught:
            await WorkflowExecutor().execute_workflow(workflow)
        assert caught.value.tool_id == "in1"

    async def test_an_invalid_config_names_the_first_invalid_tool(self, sample_csv: Path):
        workflow = _input_sort(
            sample_csv, {"sortColumns": [{"column": "a", "order": "descending"}]}
        )
        with pytest.raises(ValidationError) as caught:
            await WorkflowExecutor().execute_workflow(workflow)
        assert caught.value.tool_id == "sort1"
        assert "sort1 (Sort):" in str(caught.value)

    async def test_a_structural_problem_names_no_tool(self):
        workflow = Workflow(meta=_meta(), tools=[], wires=[])
        with pytest.raises(ValidationError) as caught:
            await WorkflowExecutor().execute_workflow(workflow)
        assert caught.value.tool_id is None


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


def _execute_body() -> dict[str, Any]:
    return {
        "workflow": {
            "meta": {
                "name": "w",
                "description": "",
                "author": "t",
                "workflowId": "failing-tool-route",
                "created": "2025-01-01",
            },
            "tools": [
                {
                    "id": "in1",
                    "type": "Input",
                    "x": 0,
                    "y": 0,
                    "config": {"category": "file", "type": "csv"},
                    "sockets": [{"id": "output", "direction": "output"}],
                }
            ],
            "wires": [],
        }
    }


class TestRoutesReturnTheToolId:
    def test_an_invalid_config_returns_the_tool_id(self, client: TestClient):
        response = client.post("/api/workflow/execute", json=_execute_body())
        assert response.status_code == 400
        assert response.json()["tool_id"] == "in1"

    @pytest.mark.parametrize(
        "error",
        [
            ToolError("boom", tool_id="t9"),
            ToolRuntimeError("boom", tool_id="t9"),
            ValidationError("boom", tool_id="t9"),
        ],
    )
    def test_a_tool_failure_returns_the_tool_id(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch, error: Exception
    ):
        async def fail(self: WorkflowExecutor, **kwargs: Any) -> Any:
            raise error

        monkeypatch.setattr(WorkflowExecutor, "execute_workflow", fail)
        response = client.post("/api/workflow/execute", json=_execute_body())
        assert response.status_code == 400
        assert response.json()["tool_id"] == "t9"
        assert "boom" in response.json()["detail"]

    def test_no_tool_id_when_the_error_names_none(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch
    ):
        async def fail(self: WorkflowExecutor, **kwargs: Any) -> Any:
            raise ValidationError("Workflow contains no tools")

        monkeypatch.setattr(WorkflowExecutor, "execute_workflow", fail)
        response = client.post("/api/workflow/execute", json=_execute_body())
        assert response.status_code == 400
        assert "tool_id" not in response.json()
