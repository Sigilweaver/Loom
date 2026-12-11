"""Studio's sample workflows run on the Server and give the results their
descriptions promise. The samples are Studio files (studio/src/data/samples),
offered from the empty canvas, so a change to a tool that breaks one shows up
here rather than in a new user's first minute."""

import json
from pathlib import Path
from typing import Any

import polars as pl
import pytest

from app.domain.execution.executor import WorkflowExecutor
from app.domain.models.workflow import Socket, Tool, Wire, WireEndpoint, Workflow

SAMPLES = Path(__file__).resolve().parents[2] / "studio" / "src" / "data" / "samples"


@pytest.fixture(autouse=True)
def _no_archive(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.config import settings

    monkeypatch.setattr(settings, "archive_enabled", False)


def _load(name: str) -> Workflow:
    return Workflow.model_validate(json.loads((SAMPLES / name).read_text()))


async def _run(workflow: Workflow, tool_id: str, socket: str, tmp_path: Path) -> pl.DataFrame:
    """Write one socket's result to a CSV through an Output tool and read it back."""
    out = tmp_path / f"{tool_id}-{socket}.csv"
    workflow.tools.append(
        Tool(
            id="sample_out",
            type="Output",
            x=0,
            y=0,
            config={"type": "csv", "destination": str(out), "csvMode": "sink"},
            sockets=[Socket(id="input", direction="input")],
        )
    )
    workflow.wires.append(
        Wire(
            from_=WireEndpoint(tool=tool_id, socket=socket),
            to=WireEndpoint(tool="sample_out", socket="input"),
        )
    )
    await WorkflowExecutor().execute_workflow(workflow)
    return pl.read_csv(out, try_parse_dates=True)


def test_every_sample_file_is_listed_here():
    assert sorted(p.name for p in SAMPLES.glob("*.json")) == sorted(EXPECTED)


async def test_sales_by_region(tmp_path: Path):
    df = await _run(_load("sales-by-region.json"), "ranked", "output", tmp_path)
    assert df.columns == ["region", "units", "revenue"]
    assert df["revenue"].to_list() == sorted(df["revenue"].to_list(), reverse=True)
    assert dict(zip(df["region"], df["units"], strict=True)) == {
        "North": 16,
        "South": 9,
        "East": 24,
        "West": 8,
    }
    assert dict(zip(df["region"], df["revenue"], strict=True)) == {
        "North": 12 * 24.5 + 4 * 89,
        "South": 7 * 24.5 + 2 * 240,
        "East": 9 * 89 + 15 * 24.5,
        "West": 3 * 240 + 5 * 89,
    }


async def test_tidy_contacts(tmp_path: Path):
    workflow = _load("tidy-contacts.json")
    unique = await _run(workflow, "one_per_email", "output-unique", tmp_path)
    assert unique.rows() == [
        ("Ada Lovelace", "ada@example.com", "London"),
        ("Grace Hopper", "grace@example.com", "New York"),
        ("Alan Turing", "alan@example.com", "Manchester"),
        ("Katherine Johnson", "katherine@example.com", None),
    ]
    duplicates = await _run(
        _load("tidy-contacts.json"), "one_per_email", "output-duplicate", tmp_path
    )
    assert duplicates["email"].to_list() == ["ada@example.com"]


async def test_orders_and_customers(tmp_path: Path):
    spend = await _run(_load("orders-and-customers.json"), "spend", "output", tmp_path)
    totals = {row["name"]: (row["total"], row["orders"]) for row in spend.to_dicts()}
    assert totals == {"Ada": (pytest.approx(65.15), 2), "Grace": (120.0, 1)}
    unmatched = await _run(_load("orders-and-customers.json"), "match", "output-right", tmp_path)
    assert unmatched["order_id"].to_list() == [104]


EXPECTED: dict[str, Any] = {
    "sales-by-region.json": test_sales_by_region,
    "tidy-contacts.json": test_tidy_contacts,
    "orders-and-customers.json": test_orders_and_customers,
}
