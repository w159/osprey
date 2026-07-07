"""Shared pytest fixtures for the agent-assets test suite.

Injects three paths onto sys.path:
  - scripts/                          — agent_assets, doctor, setup, usage_audit, port, detect, sync_mcp, import_config
  - skills/orchestrate/scripts/       — install_hooks (stays here; not moved)
  - skills/orchestrate/hooks/         — prompt_optimizer, format_after_edit, bash_guard, completion_gate
Exposes the repo root, the parsed registry, and the modules under test.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "skills" / "orchestrate" / "scripts"))
sys.path.insert(0, str(ROOT / "skills" / "orchestrate" / "hooks"))

import agent_assets  # type: ignore[import-not-found]  # noqa: E402  (path injected above)
import doctor  # type: ignore[import-not-found]  # noqa: E402  (path injected above)
import setup as setup_mod  # type: ignore[import-not-found]  # noqa: E402  (path injected above)
import install_hooks  # type: ignore[import-not-found]  # noqa: E402  (path injected above)
import prompt_optimizer  # type: ignore[import-not-found]  # noqa: E402  (path injected above)
import format_after_edit  # type: ignore[import-not-found]  # noqa: E402  (path injected above)
import bash_guard  # type: ignore[import-not-found]  # noqa: E402  (path injected above)
import completion_gate  # type: ignore[import-not-found]  # noqa: E402  (path injected above)


@pytest.fixture(scope="session")
def root() -> Path:
    return ROOT


@pytest.fixture(scope="session")
def registry() -> dict:
    return json.loads((ROOT / "registry" / "active.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def aa():
    return agent_assets


@pytest.fixture(scope="session")
def doc():
    return doctor


@pytest.fixture(scope="session")
def setup():
    return setup_mod


@pytest.fixture(scope="session")
def installer():
    return install_hooks


@pytest.fixture(scope="session")
def optimizer():
    return prompt_optimizer


@pytest.fixture(scope="session")
def formatter():
    return format_after_edit


@pytest.fixture(scope="session")
def guard():
    return bash_guard


@pytest.fixture(scope="session")
def gate():
    return completion_gate


# --- codebase-brain --------------------------------------------------------
# Its install_hooks.py shares a name with orchestrate's, so load these by path
# under prefixed module names instead of polluting sys.path.


def _load_by_path(mod_name: str, path: Path):
    spec = importlib.util.spec_from_file_location(mod_name, path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_CB = ROOT / "skills" / "codebase-brain"


@pytest.fixture(scope="session")
def cb_loader():
    return _load_by_path("cb_load_brain", _CB / "hooks" / "load_brain.py")


@pytest.fixture(scope="session")
def cb_gate():
    return _load_by_path("cb_validate_gate", _CB / "hooks" / "validate_gate.py")


@pytest.fixture(scope="session")
def cb_installer():
    return _load_by_path("cb_install_hooks", _CB / "scripts" / "install_hooks.py")
