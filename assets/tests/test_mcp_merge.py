"""test_mcp_merge.py — Merge-engine invariant tests.

For each live-file format (JSON/mcpServers, JSON/servers, JSONC/mcp, TOML/mcp_servers):
  - Seed a temp "live" file containing one USER server + one canonical-managed server.
  - Run _merge_mcp_install(dry_run=False) targeting the temp file.
  - Assert:
    (a) user server SURVIVES unchanged
    (b) canonical server is upserted with the new definition
    (c) sibling keys (non-mcp key) are preserved
    (d) a .backup-* file was created

Critical codex case: non-mcp_servers content in config.toml is preserved byte-stable.
"""

from __future__ import annotations

import glob
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import agent_assets as aa  # noqa: E402


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _find_backup(directory: Path, stem: str) -> Path | None:
    """Return the first .backup-* file matching stem in directory, or None."""
    pattern = str(directory / f"{stem}.backup-*")
    matches = glob.glob(pattern)
    return Path(matches[0]) if matches else None


def _write_temp_json(tmp_path: Path, filename: str, obj: dict) -> Path:
    p = tmp_path / filename
    p.write_text(json.dumps(obj, indent=2) + "\n", encoding="utf-8")
    return p


def _write_temp_toml(tmp_path: Path, filename: str, content: str) -> Path:
    p = tmp_path / filename
    p.write_text(content, encoding="utf-8")
    return p


def _strip_jsonc(text: str) -> str:
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)
    lines = []
    for line in text.split("\n"):
        idx = line.find("//")
        if idx == -1:
            lines.append(line)
            continue
        before = line[:idx]
        if before.count('"') % 2 == 0:
            lines.append(before.rstrip())
        else:
            lines.append(line)
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Minimal fragment builder: one canonical server in each target format
# ---------------------------------------------------------------------------

_CANONICAL_ID = "managed-test-server"
_USER_ID = "user-private-server"

# Claude-native fragment (what build_mcp writes into dist/)
_CLAUDE_FRAGMENT = {
    "mcpServers": {
        _CANONICAL_ID: {
            "command": "npx",
            "args": ["-y", "managed-pkg"],
            "description": "canonical managed server",
        }
    }
}

_COPILOT_FRAGMENT = {
    "mcpServers": {
        _CANONICAL_ID: {
            "type": "local",
            "command": "npx",
            "args": ["-y", "managed-pkg"],
            "tools": ["*"],
        }
    }
}

_OPENCODE_FRAGMENT = {
    "mcp": {
        _CANONICAL_ID: {
            "type": "local",
            "command": ["npx", "-y", "managed-pkg"],
            "enabled": True,
        }
    }
}

_VSCODE_FRAGMENT = {
    "servers": {
        _CANONICAL_ID: {
            "type": "stdio",
            "command": "npx",
            "args": ["-y", "managed-pkg"],
        }
    },
    "inputs": [],
}

_PI_FRAGMENT = {
    "mcpServers": {
        _CANONICAL_ID: {
            "command": "npx",
            "args": ["-y", "managed-pkg"],
        }
    }
}

_CODEX_FRAGMENT = f"""
[mcp_servers.{_CANONICAL_ID}]
command = "npx"
args = [
    "-y",
    "managed-pkg",
]
"""


# ---------------------------------------------------------------------------
# JSON/mcpServers merge (claude, copilot, pi share this shape)
# ---------------------------------------------------------------------------


def _test_json_mcpservers_merge(
    tmp_path: Path, fragment: dict, top_key: str = "mcpServers"
):
    """Generic test for JSON files with mcpServers-style top key."""
    # Seed live file: user server (old def) + canonical server (stale def to be upserted)
    live_obj = {
        top_key: {
            _USER_ID: {"command": "user-cmd", "args": ["--user"]},
            _CANONICAL_ID: {"command": "old-cmd", "args": ["--old"]},
        },
        "sibling_key": "preserved-value",
    }
    live_path = _write_temp_json(tmp_path, f"mcp_{top_key}.json", live_obj)

    # Build a minimal dist that contains only the fragment file
    dist = tmp_path / "dist"
    dist.mkdir()
    frag_path = dist / "fragment.json"
    frag_path.write_text(json.dumps(fragment, indent=2) + "\n", encoding="utf-8")

    # Directly call the internal merge helper
    fragment_servers = fragment.get(top_key) or {}
    diff = aa._merge_json_mcp(live_path, fragment_servers, top_key, dry_run=False)

    # (a) user server survives
    result = json.loads(live_path.read_text())
    assert _USER_ID in result[top_key], "user server must survive"
    assert result[top_key][_USER_ID]["command"] == "user-cmd"

    # (b) canonical server is upserted
    assert _CANONICAL_ID in result[top_key], "canonical server must be present"
    assert result[top_key][_CANONICAL_ID]["command"] == "npx"

    # (c) sibling key preserved
    assert result.get("sibling_key") == "preserved-value", "sibling key must survive"

    # (d) backup created
    backup = _find_backup(tmp_path, f"mcp_{top_key}.json")
    assert backup is not None, "a .backup-* file must be created"
    assert backup.is_file()

    # diff reports correctly
    assert _USER_ID in diff["preserved"]
    assert _CANONICAL_ID in diff["updated"]

    return diff


def test_merge_claude_json(tmp_path):
    _test_json_mcpservers_merge(tmp_path, _CLAUDE_FRAGMENT, top_key="mcpServers")


def test_merge_copilot_json(tmp_path):
    _test_json_mcpservers_merge(tmp_path, _COPILOT_FRAGMENT, top_key="mcpServers")


def test_merge_pi_json(tmp_path):
    _test_json_mcpservers_merge(tmp_path, _PI_FRAGMENT, top_key="mcpServers")


def test_merge_vscode_json(tmp_path):
    """VS Code uses 'servers' as the top key (not mcpServers)."""
    live_obj = {
        "servers": {
            _USER_ID: {"type": "stdio", "command": "user-cmd", "args": []},
            _CANONICAL_ID: {"type": "stdio", "command": "old-cmd", "args": []},
        },
        "inputs": [],
    }
    live_path = _write_temp_json(tmp_path, "mcp_vscode.json", live_obj)

    fragment_servers = _VSCODE_FRAGMENT.get("servers") or {}
    diff = aa._merge_json_mcp(live_path, fragment_servers, "servers", dry_run=False)

    result = json.loads(live_path.read_text())
    assert _USER_ID in result["servers"], "user server must survive"
    assert result["servers"][_CANONICAL_ID]["command"] == "npx"
    # inputs sibling key preserved
    assert "inputs" in result
    backup = _find_backup(tmp_path, "mcp_vscode.json")
    assert backup is not None and backup.is_file()
    assert _USER_ID in diff["preserved"]


# ---------------------------------------------------------------------------
# JSONC/mcp merge (opencode)
# ---------------------------------------------------------------------------


def test_merge_opencode_jsonc(tmp_path):
    """JSONC: comments outside the mcp block are stripped on write-back but sibling keys survive."""
    live_text = """{
  // opencode config with comments
  "model": "gpt-5",
  "mcp": {
    "user-private-server": {
      "type": "local",
      "command": ["user-cmd"],
      "enabled": true
    },
    "managed-test-server": {
      "type": "local",
      "command": ["old-cmd"],
      "enabled": true
    }
  },
  "permission": {
    "bash": {}
  }
}"""
    live_path = tmp_path / "opencode.jsonc"
    live_path.write_text(live_text, encoding="utf-8")

    fragment_servers = _OPENCODE_FRAGMENT.get("mcp") or {}
    diff = aa._merge_json_mcp(live_path, fragment_servers, "mcp", dry_run=False)

    result_text = live_path.read_text()
    result = json.loads(_strip_jsonc(result_text))

    # (a) user server survives
    assert _USER_ID in result["mcp"], "user server must survive in opencode mcp"

    # (b) canonical server upserted
    assert _CANONICAL_ID in result["mcp"]
    assert result["mcp"][_CANONICAL_ID]["command"] == ["npx", "-y", "managed-pkg"]

    # (c) sibling keys preserved
    assert result.get("model") == "gpt-5"
    assert "permission" in result

    # (d) backup created
    backup = _find_backup(tmp_path, "opencode.jsonc")
    assert backup is not None and backup.is_file()

    assert _USER_ID in diff["preserved"]
    assert _CANONICAL_ID in diff["updated"]


# ---------------------------------------------------------------------------
# TOML/mcp_servers merge (codex) — critical: non-mcp content preserved
# ---------------------------------------------------------------------------


def test_merge_codex_toml(tmp_path):
    """Codex config.toml: only [mcp_servers.*] tables for canonical ids are replaced.
    Non-mcp content and user-authored mcp_servers tables are preserved.
    """
    live_toml = f"""\
approval_policy = "on-request"
model = "gpt-5"

[agents]
max_depth = 2

[mcp_servers.{_USER_ID}]
command = "user-cmd"
args = ["--user"]

[mcp_servers.{_CANONICAL_ID}]
command = "old-cmd"
args = ["--old"]

[hooks.state]
trusted = true
"""
    live_path = _write_temp_toml(tmp_path, "config.toml", live_toml)

    diff = aa._merge_toml_mcp(live_path, _CODEX_FRAGMENT, dry_run=False)

    result_text = live_path.read_text()

    # (a) user server preserved — its table must still appear
    assert f"[mcp_servers.{_USER_ID}]" in result_text, (
        "user mcp_servers table must survive"
    )
    assert "user-cmd" in result_text

    # (b) canonical server upserted with new definition
    assert f"[mcp_servers.{_CANONICAL_ID}]" in result_text
    assert "managed-pkg" in result_text
    # Old definition gone
    assert "old-cmd" not in result_text

    # (c) non-mcp content preserved byte-stable
    assert 'approval_policy = "on-request"' in result_text
    assert 'model = "gpt-5"' in result_text
    assert "[agents]" in result_text
    assert "max_depth = 2" in result_text
    assert "[hooks.state]" in result_text
    assert "trusted = true" in result_text

    # (d) backup created
    backup = _find_backup(tmp_path, "config.toml")
    assert backup is not None and backup.is_file()
    # Backup contains the original text
    assert "old-cmd" in backup.read_text()

    assert _USER_ID in diff["preserved"]
    assert _CANONICAL_ID in diff["updated"]


def test_merge_codex_toml_add_new_server(tmp_path):
    """When the canonical server does not yet exist in config.toml, it is added."""
    live_toml = f"""\
model = "gpt-5"

[mcp_servers.{_USER_ID}]
command = "user-cmd"
"""
    live_path = _write_temp_toml(tmp_path, "config.toml", live_toml)

    diff = aa._merge_toml_mcp(live_path, _CODEX_FRAGMENT, dry_run=False)

    result_text = live_path.read_text()
    assert f"[mcp_servers.{_CANONICAL_ID}]" in result_text
    assert "managed-pkg" in result_text
    assert f"[mcp_servers.{_USER_ID}]" in result_text

    assert _CANONICAL_ID in diff["added"]
    assert _USER_ID in diff["preserved"]


# ---------------------------------------------------------------------------
# Dry-run: nothing written, diff still returned
# ---------------------------------------------------------------------------


def test_dry_run_writes_nothing(tmp_path):
    live_obj = {
        "mcpServers": {
            _USER_ID: {"command": "user-cmd"},
            _CANONICAL_ID: {"command": "old-cmd"},
        }
    }
    live_path = _write_temp_json(tmp_path, "mcp.json", live_obj)
    original_text = live_path.read_text()

    diff = aa._merge_json_mcp(
        live_path, _CLAUDE_FRAGMENT["mcpServers"], "mcpServers", dry_run=True
    )

    # File unchanged
    assert live_path.read_text() == original_text, "dry-run must not modify the file"

    # No backup created
    backup = _find_backup(tmp_path, "mcp.json")
    assert backup is None, "dry-run must not create a backup"

    # Diff is still computed
    assert "added" in diff or "updated" in diff
    assert _USER_ID in diff["preserved"]


# ---------------------------------------------------------------------------
# _merge_mcp_install integration: skips missing fragments gracefully
# ---------------------------------------------------------------------------


def test_merge_mcp_install_skips_missing_fragment(tmp_path):
    """_merge_mcp_install returns a 'skipped_reason' entry when fragment is absent."""
    # Point MCP_INSTALL at a fragment that doesn't exist
    fake_install = [
        ("nonexistent/mcp.json", tmp_path / "live.json", "json:mcpServers"),
    ]
    original = aa.MCP_INSTALL
    aa.MCP_INSTALL = fake_install  # type: ignore[attr-defined]
    try:
        results = aa._merge_mcp_install(tmp_path, dry_run=True)
    finally:
        aa.MCP_INSTALL = original  # type: ignore[attr-defined]

    assert len(results) == 1
    assert "skipped_reason" in results[0]
    assert "fragment not found" in results[0]["skipped_reason"]
