"""Stopping a running workflow.

A run that Studio wants to be able to stop carries a ``run_id``. While it
runs, the registry here maps that id to a :class:`CancelToken` and to a digest
of the credential the run was started with. ``POST /workflow/execute/cancel``
sets the token when the caller presents the same credential.

The executor checks the token before each tool. The collect of the run's
result and the Output tools' writes go through :func:`collect_cancellable`,
which runs the Polars query in the background and keeps the event loop free.
(Caching, safety checks and loaders still collect synchronously; the check
before the next tool covers them.) A cancelled token
interrupts an in-memory query at once. Polars cannot interrupt a streaming
sink (a file being written), so a write that has started finishes first and
the run stops right after it.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import re
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any

import polars as pl

from app.utils.errors import ExecutionError, LoomError

RUN_STOPPED = "Run stopped"
# Machine-readable marker clients use to tell a stop from a failure.
RUN_STOPPED_ERROR_TYPE = "run_stopped"

# Studio sends a UUID; allow a little more so other clients can use their own
# ids, but keep it short and free of anything that needs escaping in logs.
_RUN_ID_PATTERN = re.compile(r"[A-Za-z0-9_-]{8,64}")

# Polling interval bounds while a background query runs.
_FIRST_POLL_S = 0.001
_MAX_POLL_S = 0.05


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


def _drain_in_background(query: Any) -> None:
    """Keep ``query`` alive until Polars has delivered its outcome.

    Polars' worker thread sends the result (or the interruption) to the
    query handle when it ends, and it aborts the whole process if the handle
    has already been dropped. So a query we stop waiting for is handed to a
    thread that waits for it, then lets it go.
    """

    def drain() -> None:
        try:
            query.fetch_blocking()
        except Exception:  # the outcome no longer matters
            pass

    threading.Thread(target=drain, name="loom-query-drain", daemon=True).start()


async def collect_cancellable(lf: pl.LazyFrame, *, interruptible: bool = True) -> pl.DataFrame:
    """Collect ``lf`` without blocking the event loop, honouring a stop.

    The query runs on Polars' own thread pool. When the current run's token
    is cancelled, an interruptible query is interrupted and
    :class:`RunCancelledError` is raised. A query that Polars cannot interrupt
    (pass ``interruptible=False`` for sinks that write files) is left to
    finish, then the error is raised, so no file is left half written.

    If the awaiting task is itself cancelled (the run's time budget ran out),
    the query is interrupted where Polars allows it and the cancellation
    propagates.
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
            _drain_in_background(query)
