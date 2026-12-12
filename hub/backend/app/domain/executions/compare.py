"""Side-by-side comparison of two executions.

Built from what the Hub records for each run: its status and timings, its
persisted step log and its stored output artifacts.
"""

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.db.models import ExecutionLogEntry
from app.domain.executions.models import ExecutionInfo
from app.domain.executions.run_log import failed_tool_id


class _Response(BaseModel):
    """Every field is always sent, so the API schema marks them all required."""

    model_config = ConfigDict(json_schema_serialization_defaults_required=True)


@dataclass
class RunFacts:
    """Everything the comparison reads about one run."""

    info: ExecutionInfo
    steps: Sequence[ExecutionLogEntry]
    # (name, row_count) of each stored output artifact.
    artifacts: Sequence[tuple[str, int | None]] = field(default_factory=list)


class OutputRows(_Response):
    """Rows one output produced in each run."""

    output: str
    a: int | None
    b: int | None
    delta: int | None


class StepComparison(_Response):
    """One step of the run log, lined up across both runs."""

    step: str
    tool_id: str | None
    a_level: str | None = None
    a_message: str | None = None
    b_level: str | None = None
    b_message: str | None = None
    status: Literal["same", "different", "only_a", "only_b"]


class ErrorComparison(_Response):
    a: str | None
    b: str | None
    a_failed_tool_id: str | None
    b_failed_tool_id: str | None
    same: bool


class RunComparison(_Response):
    same_workflow: bool
    status_changed: bool
    duration_delta_seconds: float | None
    rows: list[OutputRows] = Field(default_factory=list)
    steps: list[StepComparison] = Field(default_factory=list)
    errors: ErrorComparison
    # Warnings the Server reported about tool settings, per run.
    a_warnings: int = 0
    b_warnings: int = 0


def output_rows(facts: RunFacts) -> dict[str, int]:
    """Rows per output: from the completion step, else the stored artifacts.

    Artifacts are named after their file (``output-<socket>.csv``), so they
    are only used when no completion step names the outputs.
    """
    rows: dict[str, int] = {}
    for entry in reversed(facts.steps):
        if entry.step != "completed":
            continue
        outputs = (entry.details or {}).get("outputs")
        if isinstance(outputs, dict):
            for name, count in outputs.items():
                if isinstance(count, int) and not isinstance(count, bool):
                    rows[str(name)] = count
        break
    if rows:
        return rows
    # Runs from before the step log: fall back to the stored artifacts.
    for name, count in facts.artifacts:
        if count is not None:
            rows[name] = count
    return rows


_StepKey = tuple[str, str | None, int]


def _keyed(steps: Sequence[ExecutionLogEntry]) -> list[tuple[_StepKey, ExecutionLogEntry]]:
    seen: Counter[tuple[str, str | None]] = Counter()
    keyed: list[tuple[_StepKey, ExecutionLogEntry]] = []
    for entry in steps:
        base = (entry.step, entry.tool_id)
        keyed.append(((entry.step, entry.tool_id, seen[base]), entry))
        seen[base] += 1
    return keyed


def compare_steps(
    a: Sequence[ExecutionLogEntry], b: Sequence[ExecutionLogEntry]
) -> list[StepComparison]:
    """Line up both step logs by step and tool, in the order they happened."""
    b_keyed = dict(_keyed(b))
    rows: list[StepComparison] = []
    matched: set[_StepKey] = set()
    for key, left in _keyed(a):
        right = b_keyed.get(key)
        if right is None:
            rows.append(
                StepComparison(
                    step=left.step,
                    tool_id=left.tool_id,
                    a_level=left.level,
                    a_message=left.message,
                    status="only_a",
                )
            )
            continue
        matched.add(key)
        same = left.message == right.message and left.level == right.level
        rows.append(
            StepComparison(
                step=left.step,
                tool_id=left.tool_id,
                a_level=left.level,
                a_message=left.message,
                b_level=right.level,
                b_message=right.message,
                status="same" if same else "different",
            )
        )
    for key, right in _keyed(b):
        if key in matched:
            continue
        rows.append(
            StepComparison(
                step=right.step,
                tool_id=right.tool_id,
                b_level=right.level,
                b_message=right.message,
                status="only_b",
            )
        )
    return rows


def compare_runs(a: RunFacts, b: RunFacts) -> RunComparison:
    """How run ``b`` differs from run ``a``."""
    a_rows = output_rows(a)
    b_rows = output_rows(b)
    rows = []
    for name in sorted(a_rows.keys() | b_rows.keys()):
        left, right = a_rows.get(name), b_rows.get(name)
        rows.append(
            OutputRows(
                output=name,
                a=left,
                b=right,
                delta=right - left if left is not None and right is not None else None,
            )
        )
    duration_delta = (
        round(b.info.duration_seconds - a.info.duration_seconds, 3)
        if a.info.duration_seconds is not None and b.info.duration_seconds is not None
        else None
    )
    a_failed = failed_tool_id(a.steps)
    b_failed = failed_tool_id(b.steps)
    return RunComparison(
        same_workflow=a.info.workflow_id == b.info.workflow_id,
        status_changed=a.info.status != b.info.status,
        duration_delta_seconds=duration_delta,
        rows=rows,
        steps=compare_steps(a.steps, b.steps),
        errors=ErrorComparison(
            a=a.info.error_message,
            b=b.info.error_message,
            a_failed_tool_id=a_failed,
            b_failed_tool_id=b_failed,
            same=a.info.error_message == b.info.error_message and a_failed == b_failed,
        ),
        a_warnings=sum(1 for e in a.steps if e.step == "config_warning"),
        b_warnings=sum(1 for e in b.steps if e.step == "config_warning"),
    )
