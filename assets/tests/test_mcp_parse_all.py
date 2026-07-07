"""test_mcp_parse_all.py — Round-trip each of the 6 live MCP formats through
_parse_native_mcp on the captured fixtures (tests/fixtures/mcp/) and assert
correct IR shape: transport, command/args, remote url, stripped provenance keys.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "mcp"
sys.path.insert(0, str(ROOT / "scripts"))

import agent_assets as aa  # noqa: E402

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _parse_toml_simple(text: str) -> dict:
    """Minimal TOML parser for [mcp_servers.*] tables (mirrors import_config.py)."""
    mcp_servers: dict[str, dict] = {}
    current_obj: dict | None = None

    for raw_line in text.split("\n"):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        m = re.match(r"^\[([^\]]+)\]$", line)
        if m:
            table_path = [p.strip() for p in m.group(1).split(".")]
            current_obj = None
            if table_path[0] == "mcp_servers" and len(table_path) >= 2:
                srv_id = table_path[1]
                node = mcp_servers.setdefault(srv_id, {})
                for part in table_path[2:]:
                    node = node.setdefault(part, {})
                current_obj = node
            continue
        if current_obj is None:
            continue
        kv = re.match(r"^([A-Za-z0-9_.-]+)\s*=\s*(.+)$", line)
        if not kv:
            continue
        key, raw_val = kv.group(1), kv.group(2).strip()
        if raw_val.startswith('"') and raw_val.endswith('"'):
            val: object = raw_val[1:-1]
        elif raw_val.startswith("["):
            inner = raw_val.lstrip("[").rstrip("]").strip()
            val = (
                [p.strip().strip('"') for p in inner.split(",") if p.strip()]
                if inner
                else []
            )
        elif raw_val.lower() == "true":
            val = True
        elif raw_val.lower() == "false":
            val = False
        else:
            try:
                val = int(raw_val)
            except ValueError:
                try:
                    val = float(raw_val)
                except ValueError:
                    val = raw_val
        current_obj[key] = val

    return {"mcp_servers": mcp_servers}


# ---------------------------------------------------------------------------
# claude
# ---------------------------------------------------------------------------


def test_parse_claude_stdio():
    obj = json.loads((FIXTURES / "claude.json").read_text())
    servers = aa._parse_native_mcp(obj, "claude")
    assert len(servers) >= 2
    by_id = {s["id"]: s for s in servers}

    ctx = by_id["context7"]
    assert ctx["transport"] == "stdio"
    assert ctx["command"] == "npx"
    assert "-y" in ctx["args"]
    assert ctx["remote"] is None
    # IR must have all required keys
    for key in (
        "id",
        "description",
        "transport",
        "command",
        "args",
        "env",
        "remote",
        "timeoutSec",
        "toolAllow",
        "toolApproval",
        "required",
        "enabled",
        "targets",
    ):
        assert key in ctx, f"missing key '{key}' in claude IR"


def test_parse_claude_strips_settings_key():
    obj = json.loads((FIXTURES / "claude.json").read_text())
    servers = aa._parse_native_mcp(obj, "claude")
    # 'settings' is a sibling key of mcpServers — it must not appear as a server id
    ids = [s["id"] for s in servers]
    assert "settings" not in ids


# ---------------------------------------------------------------------------
# codex
# ---------------------------------------------------------------------------


def test_parse_codex_stdio():
    obj = _parse_toml_simple((FIXTURES / "codex.toml").read_text())
    servers = aa._parse_native_mcp(obj, "codex")
    by_id = {s["id"]: s for s in servers}

    assert "context7" in by_id
    ctx = by_id["context7"]
    assert ctx["transport"] == "stdio"
    assert ctx["command"] == "npx"
    assert ctx["remote"] is None


def test_parse_codex_remote():
    obj = _parse_toml_simple((FIXTURES / "codex.toml").read_text())
    servers = aa._parse_native_mcp(obj, "codex")
    by_id = {s["id"]: s for s in servers}

    # openaiDeveloperDocs is a remote (streamable_http) server in the fixture
    assert "openaiDeveloperDocs" in by_id
    oad = by_id["openaiDeveloperDocs"]
    assert oad["transport"] == "http"
    assert oad["command"] is None
    assert oad["remote"] is not None
    assert oad["remote"]["url"] == "https://developers.openai.com/mcp"


def test_parse_codex_remote_with_headers():
    obj = _parse_toml_simple((FIXTURES / "codex.toml").read_text())
    servers = aa._parse_native_mcp(obj, "codex")
    by_id = {s["id"]: s for s in servers}

    # stitch is a remote server with http_headers — must parse as http, command=None
    assert "stitch" in by_id
    stitch = by_id["stitch"]
    assert stitch["transport"] == "http"
    assert stitch["command"] is None
    assert stitch["remote"] is not None
    assert stitch["remote"]["url"] == "https://stitch.googleapis.com/mcp"


def test_parse_codex_skips_tool_subtables():
    obj = _parse_toml_simple((FIXTURES / "codex.toml").read_text())
    servers = aa._parse_native_mcp(obj, "codex")
    ids = [s["id"] for s in servers]
    # Tool sub-entries like "context7.tools.resolve-library-id" must NOT appear as server ids
    assert all("." not in sid for sid in ids)


# ---------------------------------------------------------------------------
# copilot
# ---------------------------------------------------------------------------


def test_parse_copilot_stdio():
    obj = json.loads((FIXTURES / "copilot.json").read_text())
    servers = aa._parse_native_mcp(obj, "copilot")
    by_id = {s["id"]: s for s in servers}

    assert "serena" in by_id
    srv = by_id["serena"]
    assert srv["transport"] == "stdio"
    assert srv["command"] == "uvx"
    assert "--from" in srv["args"]
    assert srv["remote"] is None


def test_parse_copilot_strips_provenance_keys():
    obj = json.loads((FIXTURES / "copilot.json").read_text())
    servers = aa._parse_native_mcp(obj, "copilot")
    for srv in servers:
        # source and sourcePath are copilot-internal; must not appear in IR
        assert "source" not in srv
        assert "sourcePath" not in srv


def test_parse_copilot_preserves_tools():
    obj = json.loads((FIXTURES / "copilot.json").read_text())
    servers = aa._parse_native_mcp(obj, "copilot")
    by_id = {s["id"]: s for s in servers}
    assert by_id["serena"]["toolAllow"] == ["*"]


# ---------------------------------------------------------------------------
# opencode
# ---------------------------------------------------------------------------


def test_parse_opencode_stdio_splits_argv():
    obj = json.loads((FIXTURES / "opencode.json").read_text())
    servers = aa._parse_native_mcp(obj, "opencode")
    by_id = {s["id"]: s for s in servers}

    assert "context7" in by_id
    ctx = by_id["context7"]
    assert ctx["transport"] == "stdio"
    # opencode merges command+args into one argv array; parser must split
    assert ctx["command"] == "npx"
    assert "-y" in ctx["args"]
    assert ctx["remote"] is None


def test_parse_opencode_serena_argv():
    obj = json.loads((FIXTURES / "opencode.json").read_text())
    servers = aa._parse_native_mcp(obj, "opencode")
    by_id = {s["id"]: s for s in servers}

    srv = by_id["serena"]
    assert srv["command"] == "uvx"
    assert "--from" in srv["args"]
    assert "start-mcp-server" in srv["args"]


# ---------------------------------------------------------------------------
# pi
# ---------------------------------------------------------------------------


def test_parse_pi_stdio():
    obj = json.loads((FIXTURES / "pi.json").read_text())
    servers = aa._parse_native_mcp(obj, "pi")
    by_id = {s["id"]: s for s in servers}

    assert "context7" in by_id
    ctx = by_id["context7"]
    assert ctx["transport"] == "stdio"
    assert ctx["command"] == "npx"
    assert ctx["remote"] is None


def test_parse_pi_strips_provenance_keys():
    obj = json.loads((FIXTURES / "pi.json").read_text())
    servers = aa._parse_native_mcp(obj, "pi")
    for srv in servers:
        # _piClaudeMarketplace and directTools are pi-internal; must not appear in IR
        assert "_piClaudeMarketplace" not in srv
        assert "directTools" not in srv


def test_parse_pi_no_remote_servers():
    """Pi parser produces only stdio servers (pi is stdio-only)."""
    obj = json.loads((FIXTURES / "pi.json").read_text())
    servers = aa._parse_native_mcp(obj, "pi")
    for srv in servers:
        assert srv["transport"] == "stdio"
        assert srv["remote"] is None


# ---------------------------------------------------------------------------
# vscode
# ---------------------------------------------------------------------------


def test_parse_vscode_stdio():
    obj = json.loads((FIXTURES / "vscode.json").read_text())
    servers = aa._parse_native_mcp(obj, "vscode")
    by_id = {s["id"]: s for s in servers}

    assert "microsoft/markitdown" in by_id
    srv = by_id["microsoft/markitdown"]
    assert srv["transport"] == "stdio"
    assert srv["command"] == "uvx"
    assert srv["remote"] is None


def test_parse_vscode_inputs_not_a_server():
    """The 'inputs' key in VS Code mcp.json must not appear as a server id."""
    obj = json.loads((FIXTURES / "vscode.json").read_text())
    servers = aa._parse_native_mcp(obj, "vscode")
    ids = [s["id"] for s in servers]
    assert "inputs" not in ids


# ---------------------------------------------------------------------------
# Unsupported source_agent raises loudly
# ---------------------------------------------------------------------------


def test_parse_unsupported_agent_raises():
    with pytest.raises(aa.AgentAssetError, match="unsupported source_agent"):
        aa._parse_native_mcp({}, "unknown-agent")
