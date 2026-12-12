"""Stopping a running workflow.

Covers the cancel token and run registry, the background collect that honours
a stop, the executor's checks between tools, the Output tool's writes, and the
``/workflow/execute`` + ``/workflow/execute/cancel`` routes.
"""

import asyncio
import gc
from pathlib import Path
from typing import Any

import httpx
import polars as pl
import pytest

from app.domain.execution import cancellation
from app.domain.execution.cancellation import (
    RUN_STOPPED_ERROR_TYPE,
    CancelToken,
    RunCancelledError,
    RunIdInUseError,
    RunRegistry,
    check_cancelled,
    collect_cancellable,
    credential_digest,
    current_token,
    run_registry,
    run_scope,
    valid_run_id,
)
from app.domain.execution.executor import WorkflowExecutor
from app.domain.models.workflow import Socket, Tool, Wire, WireEndpoint, Workflow, WorkflowMeta
from app.domain.tools.implementations.output import OutputTool
from app.main import app
from app.utils.errors import ToolError

# ---------------------------------------------------------------------------
# A stand-in for Polars' background query, so the polling logic can be tested
# without depending on how fast a real query runs.
# ---------------------------------------------------------------------------


class FakeQuery:
    def __init__(self, polls_before_done: int, *, honours_cancel: bool = True) -> None:
        self.polls_left = polls_before_done
        self.honours_cancel = honours_cancel
        self.cancel_calls = 0
        self.result = pl.DataFrame({"a": [1, 2, 3]})

    def fetch(self) -> pl.DataFrame | None:
        if self.cancel_calls and self.honours_cancel:
            raise pl.exceptions.ComputeError("query interrupted")
        if self.polls_left > 0:
            self.polls_left -= 1
            return None
        return self.result

    def cancel(self) -> None:
        self.cancel_calls += 1


class FakeLazyFrame:
    def __init__(self, query: FakeQuery) -> None:
        self.query = query

    def collect(self, *, background: bool = False) -> FakeQuery:
        assert background, "collect_cancellable must run the query in the background"
        return self.query


async def _cancel_soon(token: CancelToken, delay: float = 0.01) -> None:
    await asyncio.sleep(delay)
    token.cancel()


class TestCollectCancellable:
    async def test_returns_the_same_frame_as_collect(self):
        lf = pl.LazyFrame({"a": [3, 1, 2]}).sort("a")
        assert (await collect_cancellable(lf)).equals(lf.collect())

    async def test_returns_the_frame_inside_a_run_that_is_not_stopped(self):
        lf = pl.LazyFrame({"a": [1, 2]})
        with run_scope(CancelToken()):
            assert (await collect_cancellable(lf)).equals(lf.collect())

    async def test_a_stopped_run_starts_no_query(self):
        query = FakeQuery(0)
        token = CancelToken()
        token.cancel()
        with run_scope(token), pytest.raises(RunCancelledError):
            await collect_cancellable(FakeLazyFrame(query))  # type: ignore[arg-type]
        assert query.polls_left == 0 and query.cancel_calls == 0

    async def test_a_stop_interrupts_the_query(self):
        query = FakeQuery(10_000)
        token = CancelToken()
        with run_scope(token):
            stopper = asyncio.create_task(_cancel_soon(token))
            with pytest.raises(RunCancelledError):
                await collect_cancellable(FakeLazyFrame(query))  # type: ignore[arg-type]
            await stopper
        assert query.cancel_calls == 1
        assert query.polls_left > 0, "the query was interrupted, not run to the end"

    @pytest.mark.parametrize("interruptible", [True, False])
    async def test_a_stop_while_the_query_finishes_still_stops_the_run(self, interruptible: bool):
        # The query is done by the next poll, and the stop lands in the sleep
        # before it: the run must still stop rather than carry on.
        query = FakeQuery(1, honours_cancel=False)
        token = CancelToken()
        with run_scope(token):
            stopper = asyncio.create_task(_cancel_soon(token, 0))
            with pytest.raises(RunCancelledError):
                await collect_cancellable(
                    FakeLazyFrame(query),  # type: ignore[arg-type]
                    interruptible=interruptible,
                )
            await stopper
        assert query.polls_left == 0

    async def test_a_write_that_cannot_be_interrupted_finishes_first(self):
        query = FakeQuery(30, honours_cancel=False)
        token = CancelToken()
        with run_scope(token):
            stopper = asyncio.create_task(_cancel_soon(token, 0))
            with pytest.raises(RunCancelledError):
                await collect_cancellable(
                    FakeLazyFrame(query),  # type: ignore[arg-type]
                    interruptible=False,
                )
            await stopper
        assert query.cancel_calls == 0
        assert query.polls_left == 0, "the write ran to the end before the run stopped"

    async def test_an_interrupted_query_reports_a_stop_not_an_error(self):
        # A real interruption surfaces as ComputeError("query interrupted").
        query = FakeQuery(10_000)
        token = CancelToken()
        lf = FakeLazyFrame(query)
        with run_scope(token):
            query.cancel()  # interrupted before the token is seen by the loop
            token.cancel()
            with pytest.raises(RunCancelledError):
                await collect_cancellable(lf, interruptible=False)  # type: ignore[arg-type]

    async def test_a_real_error_is_not_reported_as_a_stop(self):
        lf = pl.LazyFrame({"a": ["x"]}).select(pl.col("a").cast(pl.Int64, strict=True))
        with run_scope(CancelToken()), pytest.raises(pl.exceptions.InvalidOperationError):
            await collect_cancellable(lf)

    async def test_a_plan_error_is_raised_as_before(self):
        lf = pl.LazyFrame({"a": [1]}).select(pl.col("missing"))
        with pytest.raises(pl.exceptions.ColumnNotFoundError):
            await collect_cancellable(lf)

    async def test_a_cancelled_task_interrupts_the_query(self):
        # The run's time budget cancels the awaiting task.
        query = FakeQuery(10_000)
        task = asyncio.create_task(collect_cancellable(FakeLazyFrame(query)))  # type: ignore[arg-type]
        await asyncio.sleep(0.01)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert query.cancel_calls == 1

    async def test_the_event_loop_keeps_running_during_a_query(self):
        query = FakeQuery(50)
        ticks = 0

        async def tick() -> None:
            nonlocal ticks
            while query.polls_left:
                ticks += 1
                await asyncio.sleep(0)

        ticker = asyncio.create_task(tick())
        await collect_cancellable(FakeLazyFrame(query))  # type: ignore[arg-type]
        await ticker
        assert ticks > 0

    async def test_a_real_polars_query_is_interrupted(self):
        lf = (
            pl.LazyFrame({"a": range(10_000_000)})
            .with_columns(b=pl.col("a") * 7 % 1_000_003)
            .sort("b")
            .select(pl.col("a").cum_sum())
        )
        token = CancelToken()
        with run_scope(token):
            stopper = asyncio.create_task(_cancel_soon(token, 0.005))
            with pytest.raises(RunCancelledError):
                await collect_cancellable(lf)
            await stopper
        # Polars aborts the process if a query handle is dropped before the
        # query ends; the handle is kept until then. Give the query time to
        # end with no reference left here.
        gc.collect()
        await asyncio.sleep(1.0)
        gc.collect()

    async def test_a_real_polars_query_is_interrupted_when_time_runs_out(self):
        lf = (
            pl.LazyFrame({"a": range(10_000_000)})
            .with_columns(b=pl.col("a") * 7 % 1_000_003)
            .sort("b")
            .select(pl.col("a").cum_sum())
        )
        with pytest.raises(TimeoutError):
            async with asyncio.timeout(0.005):
                await collect_cancellable(lf)
        gc.collect()
        await asyncio.sleep(1.0)
        gc.collect()


class TestRegistry:
    def test_the_owner_can_stop_a_run(self):
        registry = RunRegistry()
        with registry.register("run-0001", b"owner") as token:
            assert registry.cancel("run-0001", b"owner") is True
            assert token.cancelled

    def test_someone_else_cannot_stop_a_run(self):
        registry = RunRegistry()
        with registry.register("run-0001", b"owner") as token:
            assert registry.cancel("run-0001", b"other") is False
            assert not token.cancelled

    def test_an_unknown_run_cannot_be_stopped(self):
        assert RunRegistry().cancel("run-0001", b"owner") is False

    def test_a_run_id_in_use_is_refused(self):
        registry = RunRegistry()
        with registry.register("run-0001", b"owner"):
            with pytest.raises(RunIdInUseError), registry.register("run-0001", b"owner"):
                pass
            # The refused attempt did not remove the run that holds the id.
            assert registry.active_count() == 1

    def test_a_finished_run_is_forgotten(self):
        registry = RunRegistry()
        with registry.register("run-0001", b"owner"):
            pass
        assert registry.active_count() == 0
        assert registry.cancel("run-0001", b"owner") is False

    def test_a_failed_run_is_forgotten(self):
        registry = RunRegistry()
        with pytest.raises(ValueError), registry.register("run-0001", b"owner"):
            raise ValueError("boom")
        assert registry.active_count() == 0

    def test_the_credential_itself_is_not_kept(self):
        digest = credential_digest("Bearer secret-token")
        assert b"secret-token" not in digest
        assert digest == credential_digest("Bearer secret-token")
        assert digest != credential_digest("Bearer other-token")
        assert credential_digest(None) == credential_digest("")

    @pytest.mark.parametrize(
        ("run_id", "ok"),
        [
            ("0f8fad5b-d9cb-469f-a165-70867728950e", True),
            ("run_0001", True),
            ("a" * 64, True),
            ("short", False),
            ("a" * 65, False),
            ("run 0001", False),
            ("run/../0001", False),
            ("run\n0001", False),
            ("run-0001\n", False),
            ("", False),
        ],
    )
    def test_run_ids(self, run_id: str, ok: bool):
        assert valid_run_id(run_id) is ok

    def test_check_cancelled_follows_the_current_run(self):
        check_cancelled()  # no run: nothing to stop
        token = CancelToken()
        with run_scope(token):
            assert current_token() is token
            check_cancelled()
            token.cancel()
            with pytest.raises(RunCancelledError):
                check_cancelled()
        assert current_token() is None


# ---------------------------------------------------------------------------
# Executor
# ---------------------------------------------------------------------------


def _chain(sample_csv: Path) -> Workflow:
    """Input -> Sort -> Sort, so there is a tool after the first one."""
    tools = [
        Tool(
            id="in1",
            type="Input",
            x=0,
            y=0,
            config={"type": "csv", "source": str(sample_csv), "csvMode": "scan"},
            sockets=[Socket(id="output", direction="output")],
        )
    ]
    wires = []
    previous = "in1"
    for n in (1, 2):
        tool_id = f"sort{n}"
        tools.append(
            Tool(
                id=tool_id,
                type="Sort",
                x=100 * n,
                y=0,
                config={"sortColumns": []},
                sockets=[
                    Socket(id="input", direction="input"),
                    Socket(id="output", direction="output"),
                ],
            )
        )
        wires.append(
            Wire(
                from_=WireEndpoint(tool=previous, socket="output"),
                to=WireEndpoint(tool=tool_id, socket="input"),
            )
        )
        previous = tool_id
    return Workflow(
        meta=WorkflowMeta(
            name="stop",
            description="",
            author="t",
            workflowId="stop-run",
            created="2025-01-01",
        ),
        tools=tools,
        wires=wires,
    )


class TestExecutorStops:
    @pytest.mark.parametrize("mode", ["sequential", "parallel"])
    async def test_no_tool_runs_after_a_stop(
        self, sample_csv: Path, monkeypatch: pytest.MonkeyPatch, mode: str
    ):
        from app.domain.execution import executor as executor_mod

        monkeypatch.setattr(executor_mod.settings, "execution_mode", mode)
        token = CancelToken()
        ran: list[str] = []
        original = WorkflowExecutor._execute_single_tool_tracked

        async def tracked(self: WorkflowExecutor, tool_id: str, plan: Any, cache: Any) -> Any:
            ran.append(tool_id)
            entry = await original(self, tool_id, plan, cache)
            if tool_id == "in1":
                token.cancel()
            return entry

        monkeypatch.setattr(WorkflowExecutor, "_execute_single_tool_tracked", tracked)
        executor = WorkflowExecutor()
        saved: list[dict[str, Any]] = []
        monkeypatch.setattr(
            executor, "_save_execution_log", lambda log, start: saved.append(dict(log))
        )
        with run_scope(token), pytest.raises(RunCancelledError):
            await executor.execute_workflow(_chain(sample_csv))
        assert ran == ["in1"]
        assert saved[-1]["status"] == "stopped"

    async def test_a_run_that_is_not_stopped_completes(self, sample_csv: Path):
        with run_scope(CancelToken()):
            result = await WorkflowExecutor().execute_workflow(_chain(sample_csv))
        assert result["tool_id"] == "sort2"
        assert result["outputs"]["output"]["row_count"] > 0

    async def test_a_stop_during_the_final_collect_stops_the_run(
        self, sample_csv: Path, monkeypatch: pytest.MonkeyPatch
    ):
        token = CancelToken()
        real = cancellation.collect_cancellable

        async def stop_then_collect(lf: pl.LazyFrame, **kw: Any) -> pl.DataFrame:
            token.cancel()
            return await real(lf, **kw)

        from app.domain.execution import executor as executor_mod

        monkeypatch.setattr(executor_mod, "collect_cancellable", stop_then_collect)
        with run_scope(token), pytest.raises(RunCancelledError):
            await WorkflowExecutor().execute_workflow(_chain(sample_csv))


# ---------------------------------------------------------------------------
# Output tool
# ---------------------------------------------------------------------------


class TestOutputStops:
    @pytest.mark.parametrize(
        "config",
        [
            {"type": "csv", "csvMode": "sink"},
            {"type": "csv", "csvMode": "write"},
            {"type": "parquet", "parquetMode": "sink"},
            {"type": "ipc", "ipcMode": "sink"},
            {"type": "json", "jsonMode": "sink", "ext": ".ndjson"},
            {"type": "json", "ext": ".json"},
        ],
    )
    async def test_a_stop_is_not_reported_as_a_write_failure(
        self, tmp_path: Path, config: dict[str, Any]
    ):
        ext = config.pop("ext", f".{config['type']}")
        destination = tmp_path / f"out{ext}"
        token = CancelToken()
        token.cancel()
        with run_scope(token), pytest.raises(RunCancelledError) as caught:
            await OutputTool().execute(
                {**config, "destination": str(destination)},
                {"input": pl.LazyFrame({"a": [1, 2]})},
            )
        assert not isinstance(caught.value, ToolError)
        assert not destination.exists()

    @pytest.mark.parametrize(
        ("config", "ext", "read"),
        [
            ({"type": "csv", "csvMode": "sink"}, ".csv", pl.read_csv),
            ({"type": "parquet", "parquetMode": "sink"}, ".parquet", pl.read_parquet),
            ({"type": "ipc", "ipcMode": "sink"}, ".arrow", pl.read_ipc),
            ({"type": "json", "jsonMode": "sink"}, ".ndjson", pl.read_ndjson),
        ],
    )
    async def test_a_streamed_write_still_writes_the_whole_file(
        self, tmp_path: Path, config: dict[str, Any], ext: str, read: Any
    ):
        destination = tmp_path / f"out{ext}"
        frame = pl.DataFrame({"a": list(range(1000)), "b": [f"row {i}" for i in range(1000)]})
        await OutputTool().execute(
            {**config, "destination": str(destination)}, {"input": frame.lazy()}
        )
        assert read(destination).equals(frame)

    async def test_a_stop_during_a_streamed_write_leaves_a_whole_file(self, tmp_path: Path):
        destination = tmp_path / "out.csv"
        frame = pl.DataFrame({"a": list(range(200_000))})
        token = CancelToken()
        with run_scope(token):
            stopper = asyncio.create_task(_cancel_soon(token, 0))
            with pytest.raises(RunCancelledError):
                await OutputTool().execute(
                    {"type": "csv", "csvMode": "sink", "destination": str(destination)},
                    {"input": frame.lazy()},
                )
            await stopper
        assert pl.read_csv(destination).equals(frame)


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


def _body(run_id: str | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {
        "workflow": {
            "meta": {
                "name": "w",
                "description": "",
                "author": "t",
                "workflowId": "stop-route",
                "created": "2025-01-01",
            },
            "tools": [],
            "wires": [],
        }
    }
    if run_id is not None:
        body["run_id"] = run_id
    return body


@pytest.fixture
def slow_run(monkeypatch: pytest.MonkeyPatch) -> asyncio.Event:
    """Replace the executor with a run that waits until stopped."""
    started = asyncio.Event()

    async def run(self: WorkflowExecutor, **kwargs: Any) -> Any:
        started.set()
        for _ in range(500):
            check_cancelled()
            await asyncio.sleep(0.01)
        return {"tool_id": "done", "outputs": {}}

    monkeypatch.setattr(WorkflowExecutor, "execute_workflow", run)
    return started


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


class TestRoutes:
    async def test_the_caller_can_stop_its_run(self, slow_run: asyncio.Event):
        headers = {"Authorization": "Bearer caller-a"}
        async with _client() as client:
            execute = asyncio.create_task(
                client.post("/api/workflow/execute", json=_body("run-route-1"), headers=headers)
            )
            await asyncio.wait_for(slow_run.wait(), 5)
            stop = await client.post(
                "/api/workflow/execute/cancel", json={"run_id": "run-route-1"}, headers=headers
            )
            response = await asyncio.wait_for(execute, 5)
        assert stop.status_code == 200 and stop.json() == {"cancelled": True}
        assert response.status_code == 409
        assert response.json() == {"detail": "Run stopped", "error_type": RUN_STOPPED_ERROR_TYPE}
        assert run_registry.active_count() == 0

    async def test_another_caller_cannot_stop_the_run(self, slow_run: asyncio.Event):
        async with _client() as client:
            execute = asyncio.create_task(
                client.post(
                    "/api/workflow/execute",
                    json=_body("run-route-2"),
                    headers={"Authorization": "Bearer caller-a"},
                )
            )
            await asyncio.wait_for(slow_run.wait(), 5)
            for headers in ({"Authorization": "Bearer caller-b"}, {}):
                stop = await client.post(
                    "/api/workflow/execute/cancel", json={"run_id": "run-route-2"}, headers=headers
                )
                assert stop.status_code == 404
                assert stop.json() == {"detail": "No such run"}
            # Let the run finish by stopping it as its owner.
            await client.post(
                "/api/workflow/execute/cancel",
                json={"run_id": "run-route-2"},
                headers={"Authorization": "Bearer caller-a"},
            )
            assert (await asyncio.wait_for(execute, 5)).status_code == 409

    async def test_a_run_id_in_use_is_refused(self, slow_run: asyncio.Event):
        async with _client() as client:
            first = asyncio.create_task(
                client.post("/api/workflow/execute", json=_body("run-route-3"))
            )
            await asyncio.wait_for(slow_run.wait(), 5)
            second = await client.post("/api/workflow/execute", json=_body("run-route-3"))
            await client.post("/api/workflow/execute/cancel", json={"run_id": "run-route-3"})
            await asyncio.wait_for(first, 5)
        assert second.status_code == 409
        assert second.json()["detail"] == "A run with this id is already active"
        assert "error_type" not in second.json()

    async def test_an_unknown_run_gives_404(self):
        async with _client() as client:
            for run_id in ("run-route-none", "bad id", "x" * 200):
                stop = await client.post("/api/workflow/execute/cancel", json={"run_id": run_id})
                assert stop.status_code == 404

    async def test_an_invalid_run_id_is_refused(self, slow_run: asyncio.Event):
        async with _client() as client:
            response = await client.post("/api/workflow/execute", json=_body("bad id"))
        assert response.status_code == 400
        assert not slow_run.is_set()

    async def test_a_run_without_an_id_still_runs(self, monkeypatch: pytest.MonkeyPatch):
        async def quick(self: WorkflowExecutor, **kwargs: Any) -> Any:
            assert current_token() is None
            return {"tool_id": "done", "outputs": {}}

        monkeypatch.setattr(WorkflowExecutor, "execute_workflow", quick)
        async with _client() as client:
            response = await client.post("/api/workflow/execute", json=_body())
        assert response.status_code == 200
        assert response.json() == {"tool_id": "done", "outputs": {}}
