"""Stopping a running workflow.

A run that Studio wants to be able to stop carries a ``run_id``. While it
runs, the registry here maps that id to a :class:`CancelToken` and to a digest
of the credential the run was started with. ``POST /workflow/execute/cancel``
sets the token when the caller presents the same credential.

The executor checks the token before each tool. Every Polars query a run
collects (the result, the Output tools' writes, the cache writes of blocking
tools, safety checks and eager sampling or pivoting) goes through
:func:`collect_cancellable`, which runs the query in the background and keeps
the event loop free. Blocking calls Polars has no background mode for (eager
Excel, ODS, JSON and database reads) go through :func:`run_blocking`, which
runs them on a worker thread of its own pool. A cancelled token interrupts an
in-memory query at once. Polars cannot interrupt a streaming sink (a file being written), so
an Output write that has started finishes first and the run stops right after
it. A cache write is only a temporary file, so the run stops at once and the
file is discarded when Polars finishes it.
"""

from __future__ import annotations

import asyncio
import contextvars
import functools
import hashlib
import hmac
import logging
import re
import threading
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any, ParamSpec, TypeVar

import polars as pl

from app.config import settings
from app.utils.errors import ExecutionError, LoomError

logger = logging.getLogger(__name__)

RUN_STOPPED = "Run stopped"
# Machine-readable marker clients use to tell a stop from a failure.
RUN_STOPPED_ERROR_TYPE = "run_stopped"

# Studio sends a UUID; allow a little more so other clients can use their own
# ids, but keep it short and free of anything that needs escaping in logs.
_RUN_ID_PATTERN = re.compile(r"[A-Za-z0-9_-]{8,64}")

# Polling interval bounds while a background query runs.
_FIRST_POLL_S = 0.001
_MAX_POLL_S = 0.05

_P = ParamSpec("_P")
_T = TypeVar("_T")


class RunCancelledError(ExecutionError):
    """The run was stopped on request. Not a failure of any tool."""

    def __init__(self, message: str = RUN_STOPPED) -> None:
        super().__init__(message)


class RunIdInUseError(LoomError):
    """Another active run already uses this run id."""


@dataclass
class CancelToken:
    """Set once when a stop is requested; read from any thread."""

    _event: threading.Event = field(default_factory=threading.Event)

    def cancel(self) -> None:
        self._event.set()

    @property
    def cancelled(self) -> bool:
        return self._event.is_set()

    def raise_if_cancelled(self) -> None:
        if self.cancelled:
            raise RunCancelledError()


_current_token: ContextVar[CancelToken | None] = ContextVar("loom_cancel_token", default=None)


def current_token() -> CancelToken | None:
    """The token of the run this code is part of, if any."""
    return _current_token.get()


def check_cancelled() -> None:
    """Raise :class:`RunCancelledError` if the current run was stopped."""
    token = _current_token.get()
    if token is not None:
        token.raise_if_cancelled()


def valid_run_id(run_id: str) -> bool:
    return _RUN_ID_PATTERN.fullmatch(run_id) is not None


def credential_digest(authorization: str | None) -> bytes:
    """A digest of the Authorization header, so the registry never holds the
    credential itself. An absent header has its own digest."""
    return hashlib.sha256((authorization or "").encode("utf-8")).digest()


@dataclass
class _ActiveRun:
    token: CancelToken
    owner: bytes


class RunRegistry:
    """Runs that can be stopped, by run id. In-memory and per process."""

    def __init__(self) -> None:
        self._runs: dict[str, _ActiveRun] = {}
        self._lock = threading.Lock()

    @contextmanager
    def register(self, run_id: str, owner: bytes) -> Iterator[CancelToken]:
        """Hold ``run_id`` for the duration of the block.

        Raises:
            RunIdInUseError: if another active run already holds the id.
        """
        token = CancelToken()
        with self._lock:
            if run_id in self._runs:
                raise RunIdInUseError("A run with this id is already active")
            self._runs[run_id] = _ActiveRun(token=token, owner=owner)
        try:
            yield token
        finally:
            with self._lock:
                active = self._runs.get(run_id)
                if active is not None and active.token is token:
                    del self._runs[run_id]

    def cancel(self, run_id: str, owner: bytes) -> bool:
        """Stop ``run_id`` if it is active and ``owner`` started it.

        Returns False, without saying which, when there is no such run or the
        caller did not start it, so the answer reveals nothing about other
        people's runs.
        """
        with self._lock:
            active = self._runs.get(run_id)
        if active is None or not hmac.compare_digest(active.owner, owner):
            return False
        active.token.cancel()
        return True

    def active_count(self) -> int:
        with self._lock:
            return len(self._runs)


run_registry = RunRegistry()


@contextmanager
def run_scope(token: CancelToken) -> Iterator[CancelToken]:
    """Make ``token`` the current run's token for code inside the block,
    including tasks it starts (they copy the context)."""
    reset = _current_token.set(token)
    try:
        yield token
    finally:
        _current_token.reset(reset)


def _drain_in_background(query: Any, on_done: Callable[[], None] | None = None) -> None:
    """Keep ``query`` alive until Polars has delivered its outcome.

    Polars' worker thread sends the result (or the interruption) to the
    query handle when it ends, and it aborts the whole process if the handle
    has already been dropped. So a query we stop waiting for is handed to a
    thread that waits for it, then lets it go. ``on_done`` runs after that,
    for clean-up such as removing a file the query was writing.
    """

    def drain() -> None:
        try:
            query.fetch_blocking()
        except Exception:  # the outcome no longer matters
            pass
        if on_done is not None:
            try:
                on_done()
            except Exception:  # best effort
                pass

    threading.Thread(target=drain, name="loom-query-drain", daemon=True).start()


async def collect_cancellable(
    lf: pl.LazyFrame,
    *,
    interruptible: bool = True,
    on_abandon: Callable[[], None] | None = None,
) -> pl.DataFrame:
    """Collect ``lf`` without blocking the event loop, honouring a stop.

    The query runs on Polars' own thread pool. When the current run's token
    is cancelled, an interruptible query is interrupted and
    :class:`RunCancelledError` is raised at once. A query that Polars cannot
    interrupt (pass ``interruptible=False`` for sinks that write files the
    user keeps) is left to finish, then the error is raised, so no file is
    left half written.

    If the awaiting task is itself cancelled (the run's time budget ran out),
    the query is interrupted where Polars allows it and the cancellation
    propagates.

    When the caller stops waiting before the query has ended, ``on_abandon``
    runs once the query has ended in the background; a sink to a temporary
    file uses it to remove the file. It does not run when the query's outcome
    was delivered here.
    """
    token = _current_token.get()
    if token is not None:
        token.raise_if_cancelled()

    query = lf.collect(background=True)
    delivered = False
    delay = _FIRST_POLL_S
    stop_requested = False
    try:
        while True:
            try:
                df = query.fetch()
            except pl.exceptions.ComputeError as exc:
                delivered = True
                if stop_requested or (token is not None and token.cancelled):
                    raise RunCancelledError() from exc
                raise
            except BaseException:
                delivered = True
                raise
            if df is not None:
                delivered = True
                # A stop that came while the query was finishing still stops
                # the run: the result is complete (a sink's file is whole), but
                # the caller asked to stop and must not go on to the next tool.
                if stop_requested or (token is not None and token.cancelled):
                    raise RunCancelledError()
                return df
            if not stop_requested and token is not None and token.cancelled:
                stop_requested = True
                if interruptible:
                    query.cancel()
                    raise RunCancelledError()
            await asyncio.sleep(delay)
            delay = min(delay * 2, _MAX_POLL_S)
    except asyncio.CancelledError:
        query.cancel()
        raise
    finally:
        if not delivered:
            _drain_in_background(query, on_abandon)


class _BlockingPool:
    """The worker threads :func:`run_blocking` runs calls on.

    A pool of its own, apart from the event loop's default executor, so calls
    whose runs were stopped cannot take the threads asyncio and libraries use,
    and so shutdown does not wait for them. Created on first use, sized from
    ``BLOCKING_WORKER_THREADS``.
    """

    def __init__(self) -> None:
        self._executor: ThreadPoolExecutor | None = None
        self._size = 0
        self._lock = threading.Lock()
        # Calls whose caller stopped waiting but which are still running.
        self._abandoned = 0
        self._warned = False

    def executor(self) -> ThreadPoolExecutor:
        with self._lock:
            if self._executor is None:
                self._size = settings.blocking_worker_threads
                self._executor = ThreadPoolExecutor(
                    max_workers=self._size, thread_name_prefix="loom-blocking"
                )
            return self._executor

    def abandoned(self) -> int:
        with self._lock:
            return self._abandoned

    def mark_abandoned(self, work: Future[Any]) -> None:
        """Count ``work`` as abandoned until it ends, and warn when such
        calls hold half the pool or more."""
        with self._lock:
            self._abandoned += 1
            count, size = self._abandoned, self._size
            warn = not self._warned and count * 2 >= size
            if warn:
                self._warned = True
        if warn:
            logger.warning(
                "%d blocking calls from stopped runs are still running "
                "(BLOCKING_WORKER_THREADS=%d). New Excel, ODS, JSON and database "
                "reads wait for a free worker until they end.",
                count,
                size,
            )
        # Runs on the worker thread when the call ends (or here, if it already
        # has), so the count stays right even after the event loop is gone.
        work.add_done_callback(self._release)

    def _release(self, _work: Future[Any]) -> None:
        with self._lock:
            self._abandoned -= 1
            if self._abandoned * 4 < self._size:
                self._warned = False

    def shutdown(self) -> None:
        """Stop the pool without waiting for running calls. Queued calls are
        dropped; a later call starts a new pool."""
        with self._lock:
            executor, self._executor = self._executor, None
        if executor is not None:
            executor.shutdown(wait=False, cancel_futures=True)


_blocking_pool = _BlockingPool()


def shutdown_blocking_pool() -> None:
    """Shut down :func:`run_blocking`'s worker threads without waiting.

    Called when the Server shuts down. Python still waits for a worker that
    is running a call before the process exits, so a call that never ends
    (a database that stopped answering) holds the exit until the process is
    killed; it no longer holds the event loop's own shutdown.
    """
    _blocking_pool.shutdown()


def _retrieve_outcome(future: asyncio.Future[Any]) -> None:
    """Mark an abandoned future's outcome as seen, so asyncio does not log it."""
    if not future.cancelled():
        future.exception()


async def run_blocking(fn: Callable[_P, _T], /, *args: _P.args, **kwargs: _P.kwargs) -> _T:
    """Run the blocking call ``fn(*args, **kwargs)`` on a worker thread.

    For eager reads that Polars cannot run in the background (Excel, ODS,
    JSON, database queries), connection tests and other CPU-heavy work. The
    event loop stays free while it runs. When the current run's token is
    cancelled, or the awaiting task is cancelled (the time budget ran out),
    this returns at once with :class:`RunCancelledError` or the cancellation.

    Python cannot stop a running thread, so the call finishes in the
    background, keeping its worker, and its result is discarded. A stopped
    database query keeps running on the database until it ends there. The
    workers are a pool of their own (``BLOCKING_WORKER_THREADS``); a warning
    is logged when abandoned calls hold half of it.
    """
    token = _current_token.get()
    if token is not None:
        token.raise_if_cancelled()

    call = functools.partial(contextvars.copy_context().run, fn, *args, **kwargs)
    work = _blocking_pool.executor().submit(call)
    future = asyncio.wrap_future(work)
    future.add_done_callback(_retrieve_outcome)

    finished = False
    try:
        delay = _FIRST_POLL_S
        while True:
            done, _ = await asyncio.wait({future}, timeout=delay)
            if done:
                finished = True
                result = future.result()
                if token is not None and token.cancelled:
                    raise RunCancelledError()
                return result
            if token is not None and token.cancelled:
                raise RunCancelledError()
            delay = min(delay * 2, _MAX_POLL_S)
    finally:
        # A call that has not started yet is dropped; one that is running is
        # left to finish in the background.
        if not finished and not work.cancel() and not work.done():
            _blocking_pool.mark_abandoned(work)
