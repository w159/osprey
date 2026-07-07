"""Fail-loud guard tests: unknown transport or unknown targets.exclude raise AgentAssetError."""

from __future__ import annotations

import pytest

import agent_assets as aa
from agent_assets import AgentAssetError


def _make_claude_obj(srv_id: str, **overrides) -> dict:
    """Build a minimal claude-native mcpServers object for testing."""
    entry: dict = {"command": "npx", "args": ["-y", "some-pkg"]}
    entry.update(overrides)
    return {"mcpServers": {srv_id: entry}}


# ---------------------------------------------------------------------------
# Transport guard
# ---------------------------------------------------------------------------


class TestTransportGuard:
    def test_unknown_transport_raises(self):
        """A server whose resolved transport is not in _KNOWN_TRANSPORTS must raise."""
        # Inject a bad transport by giving a URL (=> transport="http") then patching
        # the _KNOWN_TRANSPORTS freeze at call time is not possible directly, so we
        # use the claude parse path where transport is re-derived from command/url.
        # "grpc" cannot arise from re-derivation (only "stdio"/"http"), so we test
        # via a monkeypatched _KNOWN_TRANSPORTS that excludes "http".
        original = aa._KNOWN_TRANSPORTS
        try:
            aa._KNOWN_TRANSPORTS = frozenset({"stdio", "sse", "ws"})  # exclude "http"
            obj = _make_claude_obj(
                "grpc-server", command=None, url="https://example.com/mcp"
            )
            with pytest.raises(AgentAssetError, match="unknown transport"):
                aa._parse_native_mcp(obj, "claude")
        finally:
            aa._KNOWN_TRANSPORTS = original

    def test_valid_transport_does_not_raise(self):
        """A server with a known transport (stdio) parses without error."""
        obj = _make_claude_obj("ok-server")
        servers = aa._parse_native_mcp(obj, "claude")
        assert len(servers) == 1
        assert servers[0]["id"] == "ok-server"


# ---------------------------------------------------------------------------
# targets.exclude guard
# ---------------------------------------------------------------------------


class TestTargetsExcludeGuard:
    def test_unknown_target_in_exclude_raises(self):
        """A server with an unknown entry in targets.exclude must raise AgentAssetError."""
        obj = _make_claude_obj(
            "bad-target-server",
            targets={"exclude": ["nope"]},
        )
        with pytest.raises(AgentAssetError, match="unknown target"):
            aa._parse_native_mcp(obj, "claude")

    def test_known_targets_in_exclude_do_not_raise(self):
        """All known targets in targets.exclude parse without error."""
        obj = _make_claude_obj(
            "ok-exclude-server",
            targets={"exclude": ["codex", "copilot"]},
        )
        servers = aa._parse_native_mcp(obj, "claude")
        assert servers[0]["targets"]["exclude"] == ["codex", "copilot"]


# ---------------------------------------------------------------------------
# Canonical source still parses fine
# ---------------------------------------------------------------------------


class TestCanonicalSourceParses:
    def test_canonical_mcp_json_parses_without_error(self):
        """The live mcp/mcp.json in the workspace parses with no AgentAssetError."""
        from pathlib import Path

        root = Path(__file__).resolve().parents[1]
        raw = aa.load_mcp_source(root)
        # Empty dict (file absent) is fine; a populated one must also be fine.
        servers = aa._parse_native_mcp(raw, "claude")
        assert isinstance(servers, list)
