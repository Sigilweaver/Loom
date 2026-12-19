"""Heavy Polars work runs off the event loop.

A run's blocking steps (caching a blocking tool's output, eager reads, safety
counts, eager sampling and pivoting) must not hold up the Server: Stop, the
run's time limit, health checks and other requests keep answering while they
run. The slow steps here are stand-ins that wait on an event, so the tests are
quick and leave no real work running behind them.
"""

import asyncio
import logging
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
    _blocking_pool,
    current_token,
    run_blocking,
    run_registry,
    run_scope,
    shutdown_blocking_pool,
)
from app.domain.execution.executor import WorkflowExecutor
from app.domain.execution.safety import check_pivot_safety
from app.domain.models.workflow import Socket, Tool, Wire, WireEndpoint, Workflow, WorkflowMeta
from app.domain.tools.expr_builder import PivotOperation, SampleOperation
from app.domain.tools.loaders.database import DatabaseLoader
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

    It ignores ``cancel()``, as a sink in the installed Polars does once it
    has started writing, so the tests cover a sink that keeps going after a
    stop. It creates its file when it starts and finishes when ``release`` is
    set (or after SLOW_S).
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
def refuse_to_build_sink(monkeypatch: pytest.MonkeyPatch) -> None:
    """Polars refuses to build the cache's streaming sink.

    The installed Polars builds a sink for every plan (what cannot stream runs
    in memory), so this stands in for a refusal while the sink is built, the
    one failure the cache falls back from. Only the first sink is refused:
    DataFrame.write_parquet may use one too.
    """
    real_sink = pl.LazyFrame.sink_parquet
    calls = 0

    def sink_parquet(self: pl.LazyFrame, *args: Any, **kwargs: Any) -> Any:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise pl.exceptions.InvalidOperationError("sink refused while building the plan")
        return real_sink(self, *args, **kwargs)

    monkeypatch.setattr(pl.LazyFrame, "sink_parquet", sink_parquet)


@pytest.fixture
def no_fallback_write(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Count the cache's collect-and-write fallbacks."""
    fallbacks: list[int] = []
    real = BlockingToolCache._write_in_background

    async def counting(df: pl.DataFrame, path: Path) -> None:
        fallbacks.append(1)
        await real(df, path)

    monkeypatch.setattr(BlockingToolCache, "_write_in_background", staticmethod(counting))
    return fallbacks


@pytest.fixture
def blocking_pool(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """A fresh run_blocking pool of two workers, with no abandoned calls
    left over from earlier tests."""
    assert _wait_until(lambda: _blocking_pool.abandoned() == 0)
    shutdown_blocking_pool()
    monkeypatch.setattr(settings, "blocking_worker_threads", 2)
    yield
    shutdown_blocking_pool()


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


def _input_then(
    source: Path, workflow_id: str, tool_type: str, config: dict[str, Any]
) -> Workflow:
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
                id="step1",
                type=tool_type,
                x=100,
                y=0,
                config=config,
                sockets=[
                    Socket(id="input", direction="input"),
                    Socket(id="output", direction="output"),
                ],
            ),
        ],
        wires=[
            Wire(
                from_=WireEndpoint(tool="in1", socket="output"),
                to=WireEndpoint(tool="step1", socket="input"),
            )
        ],
    )


def _input_then_sort(source: Path, workflow_id: str) -> Workflow:
    return _input_then(source, workflow_id, "Sort", {"sortColumns": []})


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


class TestRunBlockingPool:
    async def test_calls_run_on_the_pool_s_own_threads(self, blocking_pool: None):
        name = await run_blocking(lambda: threading.current_thread().name)
        assert name.startswith("loom-blocking")

    async def test_abandoned_calls_are_counted_and_warned_about(
        self, blocking_pool: None, caplog: pytest.LogCaptureFixture
    ):
        release = threading.Event()
        started = threading.Event()

        def slow() -> None:
            started.set()
            release.wait(SLOW_S)

        token = CancelToken()
        try:
            with run_scope(token), caplog.at_level(logging.WARNING):
                stopper = asyncio.create_task(_cancel_after(token, started))
                with pytest.raises(RunCancelledError):
                    await run_blocking(slow)
                await stopper
            # One of two workers is held by a call nobody waits for.
            assert _blocking_pool.abandoned() == 1
            assert "BLOCKING_WORKER_THREADS=2" in caplog.text
        finally:
            release.set()
        assert _wait_until(lambda: _blocking_pool.abandoned() == 0)

    async def test_a_queued_call_whose_run_stopped_never_starts(self, blocking_pool: None):
        release = threading.Event()
        busy = 0
        both_busy = threading.Event()
        lock = threading.Lock()

        def hold() -> None:
            nonlocal busy
            with lock:
                busy += 1
                if busy == 2:
                    both_busy.set()
            release.wait(SLOW_S)

        calls: list[int] = []
        holders = [asyncio.create_task(run_blocking(hold)) for _ in range(2)]
        try:
            while not both_busy.is_set():
                await asyncio.sleep(0.005)
            token = CancelToken()
            with run_scope(token):
                stopper = asyncio.create_task(_cancel_after(token, both_busy))
                with pytest.raises(RunCancelledError):
                    await run_blocking(calls.append, 1)
                await stopper
            assert _blocking_pool.abandoned() == 0
        finally:
            release.set()
            await asyncio.gather(*holders)
        # The pool is free again; the dropped call never ran.
        assert await run_blocking(calls.append, 2) is None
        assert calls == [2]

    async def test_shutdown_does_not_wait_for_running_calls(self, blocking_pool: None):
        release = threading.Event()
        try:
            with pytest.raises(TimeoutError):
                async with asyncio.timeout(0.05):
                    await run_blocking(release.wait, SLOW_S)
            t0 = time.monotonic()
            shutdown_blocking_pool()
            assert time.monotonic() - t0 < PROMPT_S
            # A later call starts a new pool.
            assert await run_blocking(sum, [1, 2]) == 3
        finally:
            release.set()

    async def test_the_server_shuts_the_pool_down(self, monkeypatch: pytest.MonkeyPatch):
        from app.domain.execution import cancellation

        calls: list[int] = []
        monkeypatch.setattr(cancellation, "shutdown_blocking_pool", lambda: calls.append(1))
        async with app.router.lifespan_context(app):
            assert calls == []
        assert calls == [1]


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
        self, tmp_path: Path, refuse_to_build_sink: None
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

    async def test_a_plan_that_cannot_stream_is_written_by_the_sink(
        self, tmp_path: Path, no_fallback_write: list[int]
    ):
        # A Python function cannot run in the streaming engine; Polars runs
        # that part in memory and the sink still writes the file.
        cache = BlockingToolCache(tmp_path, "wf")
        frame = pl.DataFrame({"k": ["a", "b", "a"], "v": [1, 2, 3]})
        lf = frame.lazy().map_batches(lambda df: df.sort("v", descending=True))
        await cache.put("sort-1", "output", "k1", lf)
        cached = cache.get("sort-1", "output", "k1")
        assert cached is not None
        assert cached.collect().equals(frame.sort("v", descending=True))
        assert no_fallback_write == []

    @pytest.mark.parametrize(
        ("build_plan", "error"),
        [
            # A strict cast fails while the plan runs.
            (
                lambda lf: lf.select(pl.col("s").cast(pl.Int64, strict=True)),
                pl.exceptions.InvalidOperationError,
            ),
            # A Python function returns a frame that breaks its declared schema.
            (
                lambda lf: lf.map_batches(lambda df: df.select("n"), schema={"s": pl.String}),
                pl.exceptions.ComputeError,
            ),
            (lambda lf: lf.select("missing"), pl.exceptions.ColumnNotFoundError),
            (
                lambda lf: lf.join(lf.with_columns(pl.col("n").cast(pl.String)), on="n"),
                pl.exceptions.SchemaError,
            ),
        ],
        ids=["invalid-operation", "compute", "column-not-found", "schema"],
    )
    async def test_an_error_while_the_plan_runs_is_not_retried(
        self,
        tmp_path: Path,
        no_fallback_write: list[int],
        build_plan: Any,
        error: type[Exception],
    ):
        runs: list[int] = []

        def counted(df: pl.DataFrame) -> pl.DataFrame:
            runs.append(1)
            return df

        source = pl.LazyFrame({"n": [1, 2], "s": ["1", "x"]}).map_batches(counted)
        cache = BlockingToolCache(tmp_path, "wf")
        with pytest.raises(error):
            await cache.put("sort-1", "output", "k1", build_plan(source))
        assert len(runs) <= 1, "the plan ran again after it failed"
        assert no_fallback_write == []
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
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, refuse_to_build_sink: None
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

    @pytest.mark.parametrize(
        ("tool_type", "config", "operation"),
        [
            (
                "Pivot",
                {"on": "city", "values": "age", "index": ["id"], "aggregateFunction": "first"},
                PivotOperation,
            ),
            ("Sample", {"mode": "Random", "n": 2, "seed": 1}, SampleOperation),
        ],
        ids=["pivot", "random-sample"],
    )
    async def test_a_stop_ends_a_run_during_an_eager_step(
        self,
        sample_csv: Path,
        cache_dir: Path,
        monkeypatch: pytest.MonkeyPatch,
        tool_type: str,
        config: dict[str, Any],
        operation: type,
    ):
        release = threading.Event()
        started = threading.Event()
        real_execute = operation.execute

        def slow_execute(self: Any, lf: pl.LazyFrame) -> pl.LazyFrame:
            started.set()
            release.wait(SLOW_S)
            return real_execute(self, lf)

        monkeypatch.setattr(operation, "execute", slow_execute)
        workflow = _input_then(sample_csv, f"offload-{tool_type.lower()}", tool_type, config)
        token = CancelToken()
        try:
            with run_scope(token):
                stopper = asyncio.create_task(_cancel_after(token, started))
                t0 = time.monotonic()
                with pytest.raises(RunCancelledError):
                    await WorkflowExecutor().execute_workflow(workflow, force_refresh=True)
                assert time.monotonic() - t0 < PROMPT_S
                await stopper
            assert started.is_set(), "the run reached the eager step"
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

    async def test_excel_inspect_with_null_infer_length_reads_the_whole_sheet(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ):
        # A sheet whose first INSPECT_SAMPLE_ROWS rows are whole numbers and
        # whose last row is a decimal: only whole-sheet inference sees it.
        values: list[float | int] = list(range(INSPECT_SAMPLE_ROWS + 5))
        source = tmp_path / "book.xlsx"
        pl.DataFrame({"a": [*values, 0.5]}, strict=False).write_excel(source)
        seen: list[dict[str, Any]] = []
        real_read = pl.read_excel

        def spy(*args: Any, **kwargs: Any) -> Any:
            seen.append(kwargs)
            return real_read(*args, **kwargs)

        monkeypatch.setattr(pl, "read_excel", spy)
        schema = await ExcelDataSource().inspect(str(source), {"infer_schema_length": None})
        assert "read_options" not in seen[-1]
        assert seen[-1]["infer_schema_length"] is None
        assert schema.columns[0].dtype.startswith("Float")

        sampled = await ExcelDataSource().inspect(str(source), {})
        assert seen[-1]["read_options"] == {"n_rows": INSPECT_SAMPLE_ROWS}
        assert sampled.columns[0].dtype.startswith("Int")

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


# ---------------------------------------------------------------------------
# Database queries
# ---------------------------------------------------------------------------


class TestDatabaseLoader:
    async def test_the_query_runs_on_the_pool_and_a_stop_returns_at_once(
        self, monkeypatch: pytest.MonkeyPatch, blocking_pool: None
    ):
        release = threading.Event()
        started = threading.Event()
        threads: list[str] = []

        def slow_query(**kwargs: Any) -> pl.DataFrame:
            threads.append(threading.current_thread().name)
            started.set()
            release.wait(SLOW_S)
            return pl.DataFrame({"x": [1]})

        monkeypatch.setattr(pl, "read_database_uri", slow_query)
        loader = DatabaseLoader("postgresql")
        config = {"source": "postgresql://u:p@db.example:5432/d", "query": "SELECT 1 AS x"}

        token = CancelToken()
        try:
            with run_scope(token):
                stopper = asyncio.create_task(_cancel_after(token, started))
                t0 = time.monotonic()
                with pytest.raises(RunCancelledError):
                    await loader.load(config)
                assert time.monotonic() - t0 < PROMPT_S
                await stopper
            assert threads and threads[0].startswith("loom-blocking")
        finally:
            release.set()

        # Without a stop, the query's rows come back.
        frame = await loader.load(config)
        assert frame.collect().to_dict(as_series=False) == {"x": [1]}
