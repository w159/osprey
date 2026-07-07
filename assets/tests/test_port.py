"""Tests for the interactive cross-agent MCP port (scripts/port.py).

These exercise port.py's orchestration logic — detection, dry-run planning,
CLI guards, and the apply path — WITHOUT ever writing to a real agent home.
The apply path is verified by monkeypatching the shared sync_mcp.run_sync so no
live file is touched; the merge itself is covered by the test_mcp_* suite.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
_PORT = ROOT / "scripts" / "port.py"


def _load_port():
    spec = importlib.util.spec_from_file_location("orc_port", _PORT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture(scope="module")
def port():
    return _load_port()


# --- detection -------------------------------------------------------------


def test_detect_rows_shape(port):
    rows = port.detect_rows()
    assert isinstance(rows, list) and rows
    for r in rows:
        assert {"target", "installed", "server_count", "mcp_file"} <= set(r)
    targets = {r["target"] for r in rows}
    assert targets == set(port._KNOWN_TARGETS)


def test_installed_targets_subset(port):
    rows = port.detect_rows()
    inst = port.installed_targets(rows)
    assert set(inst) <= set(port._KNOWN_TARGETS)
    assert all(any(r["target"] == t and r["installed"] for r in rows) for t in inst)


# --- dry-run planning writes nothing ---------------------------------------


def test_sync_plan_is_readonly(port):
    # Dry-run plan must succeed and return per-home result dicts.
    results = port.sync_plan(None)
    assert isinstance(results, list)
    for r in results:
        assert "target" in r


def test_sync_plan_unknown_home_raises(port):
    with pytest.raises(ValueError):
        port.sync_plan("bogus")


# --- summary formatting ----------------------------------------------------


def test_summarize_skipped(port):
    s = port._summarize(
        {"target": "claude", "skipped_reason": "no fragment"}, add_only=True
    )
    assert "claude" in s and "skipped" in s


def test_summarize_added_and_preserved(port):
    s = port._summarize(
        {"target": "codex", "added": ["serena"], "preserved": ["foo", "bar"]},
        add_only=True,
    )
    assert "+1" in s and "serena" in s and "user-preserved" in s


# --- CLI guards (no writes) ------------------------------------------------


def test_main_detect_ok(port, capsys):
    assert port.main(["--detect"]) == 0
    assert "DETECT" in capsys.readouterr().out


def test_main_diff_home_ok(port, capsys):
    assert port.main(["--diff", "--home", "codex"]) == 0
    assert "DIFF" in capsys.readouterr().out


def test_main_unknown_home_errors(port, capsys):
    assert port.main(["--diff", "--home", "bogus"]) == 1
    assert "unknown --home" in capsys.readouterr().err


def test_main_apply_requires_target(port, capsys):
    # --apply with neither --home nor --all must refuse and write nothing.
    assert port.main(["--apply", "--yes"]) == 1
    assert "requires --home" in capsys.readouterr().err


# --- apply path is gated + delegates correctly (hermetic) ------------------


def test_apply_delegates_with_apply_true(port, monkeypatch, capsys):
    calls = {}

    def fake_run_sync(home_filter=None, *, apply=False, force=False):
        calls["home"] = home_filter
        calls["apply"] = apply
        calls["force"] = force
        return ([{"target": home_filter or "all", "added": ["serena"]}], {})

    monkeypatch.setattr(port.sync_mcp, "run_sync", fake_run_sync)
    rc = port.main(["--apply", "--home", "codex", "--yes"])
    assert rc == 0
    assert calls == {"home": "codex", "apply": True, "force": False}
    assert "serena" in capsys.readouterr().out


def test_apply_confirmation_cancel_writes_nothing(port, monkeypatch, capsys):
    called = {"n": 0}

    def fake_run_sync(*a, **k):
        called["n"] += 1
        return ([], {})

    monkeypatch.setattr(port.sync_mcp, "run_sync", fake_run_sync)
    # No --yes; feed a "no" answer to the confirmation prompt.
    monkeypatch.setattr(port, "_prompt", lambda _msg: "n")
    rc = port.main(["--apply", "--home", "codex"])
    assert rc == 0
    assert called["n"] == 0, "run_sync must not be called when the user declines"
    assert "Cancelled" in capsys.readouterr().out
