"""Tests for MCP emitters: shape + parseability + fixture structure match."""

from __future__ import annotations

import json
import tomllib
from pathlib import Path

import pytest

import agent_assets as aa

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "mcp"

# ---------------------------------------------------------------------------
# Representative IR list: one stdio + one remote server
# ---------------------------------------------------------------------------

STDIO_SERVER: dict = {
    "id": "test-stdio",
    "description": "A stdio test server",
    "transport": "stdio",
    "command": "npx",
    "args": ["-y", "test-mcp-pkg"],
    "env": {"TEST_VAR": "value1"},
    "remote": None,
    "timeoutSec": None,
    "toolAllow": ["*"],
    "toolApproval": {},
    "required": True,
    "enabled": True,
    "targets": {"exclude": []},
}

REMOTE_SERVER: dict = {
    "id": "test-remote",
    "description": "A remote http test server",
    "transport": "http",
    "command": None,
    "args": [],
    "env": {},
    "remote": {
        "url": "https://example.com/mcp",
        "headers": {"X-Custom": "header-value"},
        "bearerTokenEnvVar": "EXAMPLE_TOKEN",
        "oauth": None,
    },
    "timeoutSec": None,
    "toolAllow": ["*"],
    "toolApproval": {},
    "required": False,
    "enabled": True,
    "targets": {"exclude": []},
}

SERVERS = [STDIO_SERVER, REMOTE_SERVER]


# ---------------------------------------------------------------------------
# Codex TOML emitter
# ---------------------------------------------------------------------------


class TestCodexEmitter:
    def test_parses_as_toml(self):
        text, _ = aa._render_codex_mcp_toml(SERVERS)
        parsed = tomllib.loads(text)
        assert "mcp_servers" in parsed

    def test_stdio_has_no_type_key(self):
        text, _ = aa._render_codex_mcp_toml(SERVERS)
        parsed = tomllib.loads(text)
        srv = parsed["mcp_servers"]["test-stdio"]
        # The spec says NO "type" key in codex
        assert "type" not in srv

    def test_stdio_shape(self):
        text, _ = aa._render_codex_mcp_toml([STDIO_SERVER])
        parsed = tomllib.loads(text)
        srv = parsed["mcp_servers"]["test-stdio"]
        assert srv["command"] == "npx"
        assert srv["args"] == ["-y", "test-mcp-pkg"]

    def test_remote_has_no_type_key(self):
        text, _ = aa._render_codex_mcp_toml([REMOTE_SERVER])
        parsed = tomllib.loads(text)
        srv = parsed["mcp_servers"]["test-remote"]
        assert "type" not in srv
        assert srv["url"] == "https://example.com/mcp"
        assert srv["transport"] == "streamable_http"
        assert srv["bearer_token_env_var"] == "EXAMPLE_TOKEN"

    def test_fixture_structure_matches(self):
        """The emitter applied to mcp/mcp.json produces an object with the same
        top-level structure as the captured codex fixture (mcp_servers key)."""
        fixture_toml = FIXTURES / "codex.toml"
        fixture = tomllib.loads(fixture_toml.read_text(encoding="utf-8"))

        raw = aa.load_mcp_source(ROOT)
        servers = aa._parse_native_mcp(raw, "claude")
        text, _ = aa._render_codex_mcp_toml(servers)
        generated = tomllib.loads(text)

        # Both must have the mcp_servers top-level key
        assert "mcp_servers" in generated
        assert "mcp_servers" in fixture
        # Each generated server must be a dict with the same field names and value types
        # as the matching fixture server (where both are present).
        gen_servers = generated["mcp_servers"]
        fix_servers = fixture["mcp_servers"]
        for srv_id, gen_srv in gen_servers.items():
            assert isinstance(gen_srv, dict), (
                f"{srv_id}: expected dict, got {type(gen_srv)}"
            )
            if srv_id in fix_servers:
                fix_srv = fix_servers[srv_id]
                for field, gen_val in gen_srv.items():
                    if field in fix_srv:
                        assert type(gen_val) is type(fix_srv[field]), (
                            f"{srv_id}.{field}: generated type {type(gen_val).__name__}"
                            f" != fixture type {type(fix_srv[field]).__name__}"
                        )

    def test_exclude_target_skips_server(self):
        excluded = {**STDIO_SERVER, "targets": {"exclude": ["codex"]}}
        text, _ = aa._render_codex_mcp_toml([excluded])
        parsed = tomllib.loads(text) if text.strip() else {}
        assert "mcp_servers" not in parsed or "test-stdio" not in parsed.get(
            "mcp_servers", {}
        )


# ---------------------------------------------------------------------------
# Copilot JSON emitter
# ---------------------------------------------------------------------------


class TestCopilotEmitter:
    def test_parses_as_json(self):
        obj, _ = aa._render_copilot_mcp(SERVERS)
        text = json.dumps(obj)
        parsed = json.loads(text)
        assert "mcpServers" in parsed

    def test_stdio_type_local(self):
        obj, _ = aa._render_copilot_mcp([STDIO_SERVER])
        srv = obj["mcpServers"]["test-stdio"]
        assert srv["type"] == "local"
        assert srv["command"] == "npx"
        assert srv["args"] == ["-y", "test-mcp-pkg"]
        assert "tools" in srv

    def test_remote_type_http(self):
        obj, _ = aa._render_copilot_mcp([REMOTE_SERVER])
        srv = obj["mcpServers"]["test-remote"]
        assert srv["type"] == "http"
        assert srv["url"] == "https://example.com/mcp"

    def test_fixture_structure_matches(self):
        fixture = json.loads((FIXTURES / "copilot.json").read_text(encoding="utf-8"))
        raw = aa.load_mcp_source(ROOT)
        servers = aa._parse_native_mcp(raw, "claude")
        generated, _ = aa._render_copilot_mcp(servers)

        assert "mcpServers" in generated
        assert "mcpServers" in fixture
        gen_servers = generated["mcpServers"]
        fix_servers = fixture["mcpServers"]
        for srv_id, gen_srv in gen_servers.items():
            # Every generated server must have type and command/url
            assert "type" in gen_srv, f"{srv_id}: missing 'type'"
            assert isinstance(gen_srv["type"], str), f"{srv_id}.type must be str"
            if gen_srv["type"] == "local":
                assert "command" in gen_srv, f"{srv_id}: local server missing 'command'"
                assert isinstance(gen_srv["command"], str), (
                    f"{srv_id}.command must be str"
                )
            else:
                assert "url" in gen_srv, f"{srv_id}: remote server missing 'url'"
                assert isinstance(gen_srv["url"], str), f"{srv_id}.url must be str"
            # Field names and types must match fixture server where both present
            if srv_id in fix_servers:
                fix_srv = fix_servers[srv_id]
                for field, gen_val in gen_srv.items():
                    if field in fix_srv:
                        assert type(gen_val) is type(fix_srv[field]), (
                            f"{srv_id}.{field}: generated type {type(gen_val).__name__}"
                            f" != fixture type {type(fix_srv[field]).__name__}"
                        )

    def test_exclude_target_skips_server(self):
        excluded = {**STDIO_SERVER, "targets": {"exclude": ["copilot"]}}
        obj, _ = aa._render_copilot_mcp([excluded])
        assert "test-stdio" not in obj["mcpServers"]


# ---------------------------------------------------------------------------
# OpenCode JSON emitter
# ---------------------------------------------------------------------------


class TestOpenCodeEmitter:
    def test_parses_as_json(self):
        obj, _ = aa._render_opencode_mcp(SERVERS)
        text = json.dumps(obj)
        parsed = json.loads(text)
        assert "mcp" in parsed

    def test_stdio_merged_argv(self):
        obj, _ = aa._render_opencode_mcp([STDIO_SERVER])
        srv = obj["mcp"]["test-stdio"]
        assert srv["type"] == "local"
        # command must be a list with cmd+args merged
        assert isinstance(srv["command"], list)
        assert srv["command"][0] == "npx"
        assert srv["command"][1:] == ["-y", "test-mcp-pkg"]
        assert srv.get("enabled") is True

    def test_env_renamed_to_environment(self):
        obj, _ = aa._render_opencode_mcp([STDIO_SERVER])
        srv = obj["mcp"]["test-stdio"]
        # env key must NOT appear; environment must appear instead
        assert "env" not in srv
        assert "environment" in srv
        assert srv["environment"]["TEST_VAR"] == "value1"

    def test_remote_type_remote(self):
        obj, _ = aa._render_opencode_mcp([REMOTE_SERVER])
        srv = obj["mcp"]["test-remote"]
        assert srv["type"] == "remote"
        assert srv["url"] == "https://example.com/mcp"
        assert srv["enabled"] is True

    def test_fixture_structure_matches(self):
        fixture = json.loads((FIXTURES / "opencode.json").read_text(encoding="utf-8"))
        raw = aa.load_mcp_source(ROOT)
        servers = aa._parse_native_mcp(raw, "claude")
        generated, _ = aa._render_opencode_mcp(servers)

        assert "mcp" in generated
        assert "mcp" in fixture
        gen_servers = generated["mcp"]
        fix_servers = fixture["mcp"]
        for srv_id, gen_srv in gen_servers.items():
            assert "type" in gen_srv, f"{srv_id}: missing 'type'"
            assert isinstance(gen_srv["type"], str), f"{srv_id}.type must be str"
            # local entries: command must be a merged list; remote entries: url required
            if gen_srv["type"] == "local":
                assert "command" in gen_srv, f"{srv_id}: local server missing 'command'"
                assert isinstance(gen_srv["command"], list), (
                    f"{srv_id}.command must be list"
                )
            else:
                assert "url" in gen_srv, f"{srv_id}: remote server missing 'url'"
                assert isinstance(gen_srv["url"], str), f"{srv_id}.url must be str"
            # Field names and value types must match fixture where both present
            if srv_id in fix_servers:
                fix_srv = fix_servers[srv_id]
                for field, gen_val in gen_srv.items():
                    if field in fix_srv:
                        assert type(gen_val) is type(fix_srv[field]), (
                            f"{srv_id}.{field}: generated type {type(gen_val).__name__}"
                            f" != fixture type {type(fix_srv[field]).__name__}"
                        )

    def test_exclude_target_skips_server(self):
        excluded = {**STDIO_SERVER, "targets": {"exclude": ["opencode"]}}
        obj, _ = aa._render_opencode_mcp([excluded])
        assert "test-stdio" not in obj["mcp"]


# ---------------------------------------------------------------------------
# Pi JSON emitter
# ---------------------------------------------------------------------------


class TestPiEmitter:
    def test_parses_as_json(self):
        obj, _ = aa._render_pi_mcp(SERVERS)
        text = json.dumps(obj)
        parsed = json.loads(text)
        assert "mcpServers" in parsed

    def test_remote_server_dropped(self):
        obj, problems = aa._render_pi_mcp([REMOTE_SERVER])
        assert "test-remote" not in obj["mcpServers"]
        codes = [p.code for p in problems]
        assert "dropped_remote_server" in codes

    def test_stdio_shape(self):
        obj, _ = aa._render_pi_mcp([STDIO_SERVER])
        srv = obj["mcpServers"]["test-stdio"]
        assert srv["command"] == "npx"
        assert srv["args"] == ["-y", "test-mcp-pkg"]
        # type must NOT appear (pi is near-identical to claude; no type field)
        assert "type" not in srv

    def test_fixture_structure_matches(self):
        fixture = json.loads((FIXTURES / "pi.json").read_text(encoding="utf-8"))
        raw = aa.load_mcp_source(ROOT)
        servers = aa._parse_native_mcp(raw, "claude")
        generated, _ = aa._render_pi_mcp(servers)

        assert "mcpServers" in generated
        assert "mcpServers" in fixture
        gen_servers = generated["mcpServers"]
        fix_servers = fixture["mcpServers"]
        for srv_id, gen_srv in gen_servers.items():
            assert "command" in gen_srv, f"{srv_id}: missing 'command'"
            assert isinstance(gen_srv["command"], str), f"{srv_id}.command must be str"
            assert "args" in gen_srv, f"{srv_id}: missing 'args'"
            assert isinstance(gen_srv["args"], list), f"{srv_id}.args must be list"
            assert "type" not in gen_srv, f"{srv_id}: pi output must not have 'type'"
            # Field types must match fixture where both present
            if srv_id in fix_servers:
                fix_srv = fix_servers[srv_id]
                for field, gen_val in gen_srv.items():
                    if field in fix_srv:
                        assert type(gen_val) is type(fix_srv[field]), (
                            f"{srv_id}.{field}: generated type {type(gen_val).__name__}"
                            f" != fixture type {type(fix_srv[field]).__name__}"
                        )

    def test_exclude_target_skips_server(self):
        excluded = {**STDIO_SERVER, "targets": {"exclude": ["pi"]}}
        obj, _ = aa._render_pi_mcp([excluded])
        assert "test-stdio" not in obj["mcpServers"]


# ---------------------------------------------------------------------------
# VS Code JSON emitter
# ---------------------------------------------------------------------------


class TestVSCodeEmitter:
    def test_parses_as_json(self):
        obj, _ = aa._render_vscode_mcp(SERVERS)
        text = json.dumps(obj)
        parsed = json.loads(text)
        assert "servers" in parsed

    def test_top_level_key_is_servers_not_mcp_servers(self):
        obj, _ = aa._render_vscode_mcp(SERVERS)
        assert "servers" in obj
        assert "mcpServers" not in obj

    def test_stdio_type_stdio(self):
        obj, _ = aa._render_vscode_mcp([STDIO_SERVER])
        srv = obj["servers"]["test-stdio"]
        assert srv["type"] == "stdio"
        assert srv["command"] == "npx"
        assert srv["args"] == ["-y", "test-mcp-pkg"]

    def test_remote_type_http(self):
        obj, _ = aa._render_vscode_mcp([REMOTE_SERVER])
        srv = obj["servers"]["test-remote"]
        assert srv["type"] == "http"
        assert srv["url"] == "https://example.com/mcp"

    def test_fixture_structure_matches(self):
        fixture = json.loads((FIXTURES / "vscode.json").read_text(encoding="utf-8"))
        raw = aa.load_mcp_source(ROOT)
        servers = aa._parse_native_mcp(raw, "claude")
        generated, _ = aa._render_vscode_mcp(servers)

        assert "servers" in generated
        assert "servers" in fixture
        gen_servers = generated["servers"]
        fix_servers = fixture["servers"]
        for srv_id, gen_srv in gen_servers.items():
            assert "type" in gen_srv, f"{srv_id}: missing 'type'"
            assert isinstance(gen_srv["type"], str), f"{srv_id}.type must be str"
            if gen_srv["type"] == "stdio":
                assert "command" in gen_srv, f"{srv_id}: stdio server missing 'command'"
                assert isinstance(gen_srv["command"], str), (
                    f"{srv_id}.command must be str"
                )
                assert "args" in gen_srv, f"{srv_id}: stdio server missing 'args'"
                assert isinstance(gen_srv["args"], list), f"{srv_id}.args must be list"
            else:
                assert "url" in gen_srv, f"{srv_id}: http server missing 'url'"
                assert isinstance(gen_srv["url"], str), f"{srv_id}.url must be str"
            # Field types must match fixture where both present
            if srv_id in fix_servers:
                fix_srv = fix_servers[srv_id]
                for field, gen_val in gen_srv.items():
                    if field in fix_srv:
                        assert type(gen_val) is type(fix_srv[field]), (
                            f"{srv_id}.{field}: generated type {type(gen_val).__name__}"
                            f" != fixture type {type(fix_srv[field]).__name__}"
                        )

    def test_exclude_target_skips_server(self):
        excluded = {**STDIO_SERVER, "targets": {"exclude": ["vscode"]}}
        obj, _ = aa._render_vscode_mcp([excluded])
        assert "test-stdio" not in obj["servers"]
