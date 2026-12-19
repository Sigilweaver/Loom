"""Heavy Polars work runs off the event loop.

A run's blocking steps (caching a blocking tool's output, eager reads, safety
counts, eager sampling and pivoting) must not hold up the Server: Stop, the
run's time limit, health checks and other requests keep answering while they
run. The slow steps here are stand-ins that wait on an event, so the tests are
quick and leave no real work running behind them.
"""

import asyncio
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import polars as pl
import pytest
import sigilyx

from app.config import settings
from app.domain.datasources.excel import INSPECT_SAMPLE_ROWS, ExcelDataSource
from app.domain.datasources.yxdb import YxdbDataSource
from app.domain.execution.cache import BlockingToolCache
from app.domain.execution.cancellation import (
    CancelToken,
    RunCancelledError,
    current_token,
    run_blocking,
    run_registry,
    run_scope,
)
from app.domain.execution.executor import WorkflowExecutor
from app.domain.execution.safety import check_pivot_safety
from app.domain.models.workflow import Socket, Tool, Wire, WireEndpoint, Workflow, WorkflowMeta
from app.main import app
from app.utils.errors import ExecutionTimeoutError

# How long a stand-in for slow work would take if nothing stopped it. Every
# test must finish well before this.
SLOW_S = 5.0
# A stop or time limit must take effect within this.
PROMPT_S = 1.0


# ---------------------------------------------------------------------------
# Stand-ins for slow work
# ---------------------------------------------------------------------------


class SlowSinkQuery:
    """Polars' background handle for a streaming sink that takes a long time.

    Like a real sink it ignores ``cancel()``: Polars cannot interrupt a file
    being streamed out. It creates its file when it starts and finishes when
    ``release`` is set (or after SLOW_S).
    """

    def __init__(self, path: Path, release: threading.Event) -> None:
        self.path = path
        self.release = release
        self.cancel_calls = 0
        path.write_bytes(b"partial")

    def fetch(self) -> pl.DataFrame | None:
        if self.release.is_set():
            return pl.DataFrame()
        return None

    def fetch_blocking(self) -> pl.DataFrame:
        self.release.wait(SLOW_S)
        return pl.DataFrame()

    def cancel(self) -> None:
        self.cancel_calls += 1


class SlowSink:
    """What ``LazyFrame.sink_parquet(..., lazy=True)`` returns, made slow."""

    def __init__(self, path: Path, release: threading.Event, started: threading.Event) -> None:
        self.path = Path(path)
        self.release = release
        self.started = started
        self.query: SlowSinkQuery | None = None

    def collect(self, *, background: bool = False) -> SlowSinkQuery:
        assert background, "the cache write must run in the background"
        self.query = SlowSinkQuery(self.path, self.release)
        self.started.set()
        return self.query


@pytest.fixture
def slow_cache_write(monkeypatch: pytest.MonkeyPatch) -> Iterator[dict[str, Any]]:
    """Make every cache write a streaming sink that runs until released."""
    release = threading.Event()
    started = threading.Event()
    sinks: list[SlowSink] = []

    def sink_parquet(self: pl.LazyFrame, path: Any, *args: Any, **kwargs: Any) -> SlowSink:
        assert kwargs.get("lazy") is True
        sink = SlowSink(path, release, started)
        sinks.append(sink)
        return sink

    monkeypatch.setattr(pl.LazyFrame, "sink_parquet", sink_parquet)
    yield {"release": release, "started": started, "sinks": sinks}
    release.set()


@pytest.fixture
def refuse_first_sink(monkeypatch: pytest.MonkeyPatch) -> None:
    """Refuse the cache's streaming write, as for a plan that cannot stream.

    Only the first sink is refused: DataFrame.write_parquet may use one too.
    """
    real_sink = pl.LazyFrame.sink_parquet
    calls = 0

    def sink_parquet(self: pl.LazyFrame, *args: Any, **kwargs: Any) -> Any:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise pl.exceptions.InvalidOperationError("sink not supported for this plan")
        return real_sink(self, *args, **kwargs)

    monkeypatch.setattr(pl.LazyFrame, "sink_parquet", sink_parquet)


@pytest.fixture
def cache_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "cache"
    monkeypatch.setattr(settings, "cache_enabled", True)
    monkeypatch.setattr(settings, "cache_path", str(path))
    return path


def _wait_until(predicate: Any, timeout: float = SLOW_S) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return False


async def _cancel_after(token: CancelToken, started: threading.Event) -> None:
    while not started.is_set():
        await asyncio.sleep(0.005)
    await asyncio.sleep(0.02)
    token.cancel()


def _input_then_sort(source: Path, workflow_id: str) -> Workflow:
    return Workflow(
        meta=WorkflowMeta(
            name="offload",
            description="",
            author="t",
            workflowId=workflow_id,
            created="2025-01-01",
        ),
        tools=[
            Tool(
                id="in1",
                type="Input",
                x=0,
                y=0,
                config={"type": "csv", "source": str(source), "csvMode": "scan"},
                sockets=[Socket(id="output", direction="output")],
            ),
            Tool(
                id="sort1",
                type="Sort",
                x=100,
                y=0,
                config={"sortColumns": []},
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


# ---------------------------------------------------------------------------
# run_blocking
# ---------------------------------------------------------------------------


class TestRunBlocking:
    async def test_returns_the_result(self):
        assert await run_blocking(sum, [1, 2, 3]) == 6
        assert await run_blocking(int, "ff", base=16) == 255

    async def test_raises_the_call_s_error(self):
        with pytest.raises(ValueError):
            await run_blocking(int, "not a number")

    async def test_the_call_sees_the_current_run(self):
        token = CancelToken()
        with run_scope(token):
            assert await run_blocking(current_token) is token

    async def test_a_stopped_run_does_not_start_the_call(self):
        calls: list[int] = []
        token = CancelToken()
        token.cancel()
        with run_scope(token), pytest.raises(RunCancelledError):
            await run_blocking(calls.append, 1)
        assert calls == []

    async def test_a_stop_returns_at_once_while_the_call_runs(self):
        release = threading.Event()
        started = threading.Event()

        def slow() -> str:
            started.set()
            release.wait(SLOW_S)
            return "done"

        token = CancelToken()
        try:
            with run_scope(token):
                stopper = asyncio.create_task(_cancel_after(token, started))
                t0 = time.monotonic()
                with pytest.raises(RunCancelledError):
                    await run_blocking(slow)
                assert time.monotonic() - t0 < PROMPT_S
                await stopper
        finally:
            release.set()

    async def test_the_time_limit_fires_while_the_call_runs(self):
        release = threading.Event()
        try:
            t0 = time.monotonic()
            with pytest.raises(TimeoutError):
                async with asyncio.timeout(0.05):
                    await run_blocking(release.wait, SLOW_S)
            assert time.monotonic() - t0 < PROMPT_S
        finally:
            release.set()

    async def test_the_event_loop_keeps_running(self):
        release = threading.Event()
        ticks = 0

        async def tick() -> None:
            nonlocal ticks
            for _ in range(5):
                ticks += 1
                await asyncio.sleep(0.005)
            release.set()

        ticker = asyncio.create_task(tick())
        assert await run_blocking(release.wait, SLOW_S) is True
        await ticker
        assert ticks == 5


# ---------------------------------------------------------------------------
# Cache writes
# ---------------------------------------------------------------------------


class TestCacheWrite:
    async def test_streams_the_frame_to_its_cache_file(self, tmp_path: Path):
        cache = BlockingToolCache(tmp_path, "wf")
        frame = pl.DataFrame({"a": [3, 1, 2], "b": ["x", "y", "z"]})
        await cache.put("sort-1", "output", "k1", frame.lazy().sort("a"))
        cached = cache.get("sort-1", "output", "k1")
        assert cached is not None
        assert cached.collect().equals(frame.sort("a"))
        assert list(tmp_path.glob("wf/*.tmp")) == []

    async def test_falls_back_to_collect_when_the_plan_cannot_stream(
        self, tmp_path: Path, refuse_first_sink: None
    ):
        cache = BlockingToolCache(tmp_path, "wf")
        frame = pl.DataFrame({"a": [1, 2]})
        await cache.put("sort-1", "output", "k1", frame.lazy())
        cached = cache.get("sort-1", "output", "k1")
        assert cached is not None and cached.collect().equals(frame)
        assert list(tmp_path.glob("wf/*.tmp")) == []

    async def test_a_genuine_plan_error_still_raises(self, tmp_path: Path):
        cache = BlockingToolCache(tmp_path, "wf")
        with pytest.raises(pl.exceptions.ColumnNotFoundError):
            await cache.put("sort-1", "output", "k1", pl.LazyFrame({"a": [1]}).select("missing"))
        assert list(tmp_path.glob("wf/*")) == []

    async def test_a_stop_ends_the_write_and_discards_its_file(
        self, tmp_path: Path, slow_cache_write: dict[str, Any]
    ):
        cache = BlockingToolCache(tmp_path, "wf")
        token = CancelToken()
        with run_scope(token):
            stopper = asyncio.create_task(_cancel_after(token, slow_cache_write["started"]))
            t0 = time.monotonic()
            with pytest.raises(RunCancelledError):
                await cache.put("sort-1", "output", "k1", pl.LazyFrame({"a": [1]}))
            assert time.monotonic() - t0 < PROMPT_S
            await stopper
        assert not cache.exists("sort-1", "output", "k1")

        # The sink cannot be interrupted, so it finishes in the background;
        # its temporary file is removed once it has.
        slow_cache_write["release"].set()
        assert _wait_until(lambda: list(tmp_path.glob("wf/*.tmp")) == [])
        assert not cache.exists("sort-1", "output", "k1")

    async def test_the_time_limit_ends_the_write(
        self, tmp_path: Path, slow_cache_write: dict[str, Any]
    ):
        cache = BlockingToolCache(tmp_path, "wf")
        t0 = time.monotonic()
        with pytest.raises(TimeoutError):
            async with asyncio.timeout(0.1):
                await cache.put("sort-1", "output", "k1", pl.LazyFrame({"a": [1]}))
        assert time.monotonic() - t0 < PROMPT_S
        slow_cache_write["release"].set()
        assert _wait_until(lambda: list(tmp_path.glob("wf/*.tmp")) == [])
        assert not cache.exists("sort-1", "output", "k1")

    async def test_a_write_abandoned_during_the_fallback_leaves_no_file(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, refuse_first_sink: None
    ):
        release = threading.Event()
        started = threading.Event()
        real_write = pl.DataFrame.write_parquet

        def slow_write(self: pl.DataFrame, file: Any, *args: Any, **kwargs: Any) -> None:
            started.set()
            release.wait(SLOW_S)
            real_write(self, file, *args, **kwargs)

        monkeypatch.setattr(pl.DataFrame, "write_parquet", slow_write)
        cache = BlockingToolCache(tmp_path, "wf")
        token = CancelToken()
        try:
            with run_scope(token):
                stopper = asyncio.create_task(_cancel_after(token, started))
                with pytest.raises(RunCancelledError):
                    await cache.put("sort-1", "output", "k1", pl.LazyFrame({"a": [1]}))
                await stopper
        finally:
            release.set()
        assert _wait_until(lambda: list(tmp_path.glob("wf/*")) == [])


# ---------------------------------------------------------------------------
# Whole runs
# ---------------------------------------------------------------------------


class TestRunsStayResponsive:
    async def test_the_time_limit_fires_during_a_blocking_cache_write(
        self,
        sample_csv: Path,
        cache_dir: Path,
        slow_cache_write: dict[str, Any],
        monkeypatch: pytest.MonkeyPatch,
    ):
        from app.domain.execution import executor as executor_mod

        monkeypatch.setattr(executor_mod.settings, "max_execution_time_seconds", 0.3)
        t0 = time.monotonic()
        with pytest.raises(ExecutionTimeoutError):
            await WorkflowExecutor().execute_workflow(
                _input_then_sort(sample_csv, "offload-timeout"), force_refresh=True
            )
        assert time.monotonic() - t0 < 0.3 + PROMPT_S
        assert slow_cache_write["started"].is_set(), "the run reached the cache write"

    async def test_a_stop_ends_a_run_during_a_blocking_cache_write(
        self, sample_csv: Path, cache_dir: Path, slow_cache_write: dict[str, Any]
    ):
        token = CancelToken()
        with run_scope(token):
            stopper = asyncio.create_task(_cancel_after(token, slow_cache_write["started"]))
            t0 = time.monotonic()
            with pytest.raises(RunCancelledError):
                await WorkflowExecutor().execute_workflow(
                    _input_then_sort(sample_csv, "offload-stop"), force_refresh=True
                )
            assert time.monotonic() - t0 < PROMPT_S
            await stopper

    async def test_a_stop_ends_a_run_during_an_eager_read(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ):
        source = tmp_path / "data.json"
        source.write_text('[{"a": 1}]')
        release = threading.Event()
        started = threading.Event()
        real_read = pl.read_json

        def slow_read(*args: Any, **kwargs: Any) -> pl.DataFrame:
            started.set()
            release.wait(SLOW_S)
            return real_read(*args, **kwargs)

        monkeypatch.setattr(pl, "read_json", slow_read)
        workflow = Workflow(
            meta=WorkflowMeta(
                name="eager", description="", author="t", workflowId="offload-eager",
                created="2025-01-01",
            ),
            tools=[
                Tool(
                    id="in1",
                    type="Input",
                    x=0,
                    y=0,
                    config={"type": "json", "source": str(source)},
                    sockets=[Socket(id="output", direction="output")],
                )
            ],
            wires=[],
        )
        token = CancelToken()
        try:
            with run_scope(token):
                stopper = asyncio.create_task(_cancel_after(token, started))
                t0 = time.monotonic()
                with pytest.raises(RunCancelledError):
                    await WorkflowExecutor().execute_workflow(workflow)
                assert time.monotonic() - t0 < PROMPT_S
                await stopper
        finally:
            release.set()

    async def test_stop_and_health_answer_during_a_blocking_cache_write(
        self, sample_csv: Path, cache_dir: Path, slow_cache_write: dict[str, Any]
    ):
        body = {
            "workflow": _input_then_sort(sample_csv, "offload-route").model_dump(
                mode="json", by_alias=True
            ),
            "run_id": "offload-route-1",
            "force_refresh": True,
        }
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            execute = asyncio.create_task(client.post("/api/workflow/execute", json=body))
            while not slow_cache_write["started"].is_set():
                assert not execute.done(), (await execute).text
                await asyncio.sleep(0.005)

            # The run is now inside the cache write; the Server still answers.
            health = await asyncio.wait_for(client.get("/api/health/"), PROMPT_S)
            assert health.status_code == 200
            stop = await asyncio.wait_for(
                client.post("/api/workflow/execute/cancel", json={"run_id": "offload-route-1"}),
                PROMPT_S,
            )
            assert stop.status_code == 200 and stop.json() == {"cancelled": True}
            response = await asyncio.wait_for(execute, PROMPT_S)
        assert response.status_code == 409
        assert response.json()["detail"] == "Run stopped"
        assert run_registry.active_count() == 0


# ---------------------------------------------------------------------------
# Safety checks
# ---------------------------------------------------------------------------


class TestSafetyChecks:
    async def test_a_stop_is_not_taken_for_a_failed_check(self):
        # The checks fail open on errors, but a stop must still stop the run.
        token = CancelToken()
        token.cancel()
        with run_scope(token), pytest.raises(RunCancelledError):
            await check_pivot_safety(pl.LazyFrame({"k": [1, 2]}), "k")


# ---------------------------------------------------------------------------
# Data source previews and inspection read only what they need
# ---------------------------------------------------------------------------


class TestBoundedReads:
    async def test_excel_inspect_infers_from_a_bounded_sample(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ):
        source = tmp_path / "book.xlsx"
        pl.DataFrame({"a": [1, 2, 3], "b": ["x", "y", "z"]}).write_excel(source)
        seen: list[dict[str, Any]] = []
        real_read = pl.read_excel

        def spy(*args: Any, **kwargs: Any) -> Any:
            seen.append(kwargs)
            return real_read(*args, **kwargs)

        monkeypatch.setattr(pl, "read_excel", spy)
        schema = await ExcelDataSource().inspect(str(source), {})
        assert [c.name for c in schema.columns] == ["a", "b"]
        assert seen[-1]["read_options"] == {"n_rows": INSPECT_SAMPLE_ROWS}
        assert seen[-1]["infer_schema_length"] == INSPECT_SAMPLE_ROWS

        await ExcelDataSource().inspect(str(source), {"infer_schema_length": 50_000})
        assert seen[-1]["read_options"] == {"n_rows": 50_000}
        assert seen[-1]["infer_schema_length"] == 50_000

    async def test_yxdb_preview_reads_only_the_rows_it_needs(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ):
        source = tmp_path / "data.yxdb"
        sigilyx.write_yxdb(
            str(source), pl.DataFrame({"n": list(range(1000)), "s": [f"r{i}" for i in range(1000)]})
        )

        def no_full_read(*args: Any, **kwargs: Any) -> Any:
            raise AssertionError("preview must not read the whole file")

        monkeypatch.setattr(sigilyx, "read_yxdb", no_full_read)
        preview = await YxdbDataSource().preview(str(source), {}, max_rows=5, offset=10)
        assert [row["n"] for row in preview.data] == [10, 11, 12, 13, 14]
        assert preview.returned_rows == 5
        assert preview.total_rows == 1000

        narrow = await YxdbDataSource().preview(str(source), {}, max_rows=2, columns=["s"])
        assert narrow.data == [{"s": "r0"}, {"s": "r1"}]

        tail = await YxdbDataSource().preview(str(source), {}, max_rows=10, offset=995)
        assert [row["n"] for row in tail.data] == [995, 996, 997, 998, 999]
