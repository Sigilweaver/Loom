"""The PyInstaller entry point (`python -m app.main`): where it listens."""

import runpy

import pytest
import uvicorn

from app.config import Settings, settings


def test_port_comes_from_the_environment(monkeypatch):
    monkeypatch.setenv("PORT", "31337")
    assert Settings().port == 31337


# app.main is already imported; runpy runs it again as __main__ on purpose.
@pytest.mark.filterwarnings("ignore:'app.main' found in sys.modules:RuntimeWarning")
def test_entry_point_listens_on_loopback_at_the_configured_port(monkeypatch):
    # The desktop app passes PORT when 25811 is taken; the entry point must
    # honour it and must stay on loopback whatever HOST says.
    calls = []
    monkeypatch.setattr(uvicorn, "run", lambda app, **kwargs: calls.append(kwargs))
    monkeypatch.setattr(settings, "port", 31337)
    monkeypatch.setenv("HOST", "0.0.0.0")
    runpy.run_module("app.main", run_name="__main__")
    assert len(calls) == 1
    assert calls[0]["host"] == "127.0.0.1"
    assert calls[0]["port"] == 31337
