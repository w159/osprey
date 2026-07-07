"""Round-trip tests: IR -> native -> _parse_native_mcp -> IR' == IR modulo LOSSY_ALLOWLIST."""

from __future__ import annotations

import tomllib

import agent_assets as aa

# ---------------------------------------------------------------------------
# Declared lossy-field allowlist (§3 "do not round-trip" fields).
# Any NEW silent drop that is NOT listed here will cause the test to fail.
# ---------------------------------------------------------------------------
LOSSY_ALLOWLIST: frozenset[str] = frozenset(
    {
        # toolAllow: Codex doesn't store this field; re-derived as default ["*"] on import.
        "toolAllow",
        # toolApproval: per-tool approval_mode lives in a nested subtable in codex;
        # the round-trip parser intentionally strips tool subtables (they're not server-level).
        "toolApproval",
        # description: codex does not emit description into the server table.
        "description",
        # timeoutSec: codex splits into startup_timeout_sec / tool_timeout_sec;
        # the round-trip parser collapses to whichever is present (heuristic).
        "timeoutSec",
        # required / enabled: codex omits them when True (default); parser defaults to True.
        # No actual data loss for the common case; flagged here for transparency.
        "required",
        "enabled",
        # targets.exclude: codex has no equivalent; excluded servers are simply absent.
        "targets",
    }
)

# ---------------------------------------------------------------------------
# Canonical IR fixture: one stdio server
# ---------------------------------------------------------------------------

STDIO_IR: dict = {
    "id": "roundtrip-stdio",
    "description": "Round-trip stdio server",
    "transport": "stdio",
    "command": "npx",
    "args": ["-y", "some-mcp-pkg"],
    "env": {},
    "remote": None,
    "timeoutSec": None,
    "toolAllow": ["*"],
    "toolApproval": {},
    "required": True,
    "enabled": True,
    "targets": {"exclude": []},
}

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _ir_eq_modulo_lossy(original: dict, roundtripped: dict) -> tuple[bool, list[str]]:
    """Compare two IR dicts; ignore keys in LOSSY_ALLOWLIST.

    Returns (equal, list_of_unexpected_differences).
    """
    diffs: list[str] = []
    for key, orig_val in original.items():
        if key in LOSSY_ALLOWLIST:
            continue
        rt_val = roundtripped.get(key)
        if orig_val != rt_val:
            diffs.append(f"{key}: expected {orig_val!r}, got {rt_val!r}")
    return len(diffs) == 0, diffs


# ---------------------------------------------------------------------------
# Codex round-trip: IR -> TOML -> _parse_native_mcp(codex) -> IR'
# ---------------------------------------------------------------------------


class TestCodexRoundTrip:
    def _emit_and_parse(self, servers: list[dict]) -> list[dict]:
        toml_text, _ = aa._render_codex_mcp_toml(servers)
        parsed_toml = tomllib.loads(toml_text)
        return aa._parse_native_mcp(parsed_toml, "codex")

    def test_stdio_id_preserved(self):
        result = self._emit_and_parse([STDIO_IR])
        assert len(result) == 1
        assert result[0]["id"] == STDIO_IR["id"]

    def test_stdio_command_preserved(self):
        result = self._emit_and_parse([STDIO_IR])
        assert result[0]["command"] == STDIO_IR["command"]

    def test_stdio_args_preserved(self):
        result = self._emit_and_parse([STDIO_IR])
        assert result[0]["args"] == STDIO_IR["args"]

    def test_stdio_transport_preserved(self):
        result = self._emit_and_parse([STDIO_IR])
        assert result[0]["transport"] == "stdio"

    def test_stdio_full_modulo_lossy(self):
        result = self._emit_and_parse([STDIO_IR])
        assert len(result) == 1
        equal, diffs = _ir_eq_modulo_lossy(STDIO_IR, result[0])
        assert equal, f"Unexpected IR differences after codex round-trip: {diffs}"

    def test_all_lossy_fields_are_declared(self):
        """Any field that diverges in the round-trip must appear in LOSSY_ALLOWLIST.

        This test fails when a NEW field is silently dropped without being declared.
        """
        result = self._emit_and_parse([STDIO_IR])
        assert len(result) == 1
        rt = result[0]
        undeclared_diffs: list[str] = []
        for key, orig_val in STDIO_IR.items():
            if key in LOSSY_ALLOWLIST:
                continue
            rt_val = rt.get(key)
            if orig_val != rt_val:
                undeclared_diffs.append(f"{key}: {orig_val!r} -> {rt_val!r}")
        assert not undeclared_diffs, (
            f"Fields changed in round-trip but NOT in LOSSY_ALLOWLIST "
            f"(add them or fix the emitter): {undeclared_diffs}"
        )

    def test_remote_round_trip(self):
        remote_ir: dict = {
            "id": "roundtrip-remote",
            "description": "Round-trip remote server",
            "transport": "http",
            "command": None,
            "args": [],
            "env": {},
            "remote": {
                "url": "https://example.com/mcp",
                "headers": {},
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
        result = self._emit_and_parse([remote_ir])
        assert len(result) == 1
        rt = result[0]
        assert rt["transport"] == "http"
        assert rt["remote"]["url"] == "https://example.com/mcp"
        assert rt["remote"]["bearerTokenEnvVar"] == "EXAMPLE_TOKEN"


# ---------------------------------------------------------------------------
# Pi round-trip: IR -> pi JSON -> _parse_native_mcp(pi) -> IR'
# ---------------------------------------------------------------------------


class TestPiRoundTrip:
    def _emit_and_parse(self, servers: list[dict]) -> list[dict]:
        obj, _ = aa._render_pi_mcp(servers)
        return aa._parse_native_mcp(obj, "pi")

    def test_stdio_id_preserved(self):
        result = self._emit_and_parse([STDIO_IR])
        assert len(result) == 1
        assert result[0]["id"] == STDIO_IR["id"]

    def test_stdio_command_preserved(self):
        result = self._emit_and_parse([STDIO_IR])
        assert result[0]["command"] == STDIO_IR["command"]

    def test_stdio_args_preserved(self):
        result = self._emit_and_parse([STDIO_IR])
        assert result[0]["args"] == STDIO_IR["args"]

    def test_stdio_full_modulo_lossy(self):
        result = self._emit_and_parse([STDIO_IR])
        assert len(result) == 1
        equal, diffs = _ir_eq_modulo_lossy(STDIO_IR, result[0])
        assert equal, f"Unexpected IR differences after pi round-trip: {diffs}"

    def test_all_lossy_fields_are_declared(self):
        result = self._emit_and_parse([STDIO_IR])
        assert len(result) == 1
        rt = result[0]
        undeclared_diffs: list[str] = []
        for key, orig_val in STDIO_IR.items():
            if key in LOSSY_ALLOWLIST:
                continue
            rt_val = rt.get(key)
            if orig_val != rt_val:
                undeclared_diffs.append(f"{key}: {orig_val!r} -> {rt_val!r}")
        assert not undeclared_diffs, (
            f"Fields changed in pi round-trip but NOT in LOSSY_ALLOWLIST: {undeclared_diffs}"
        )

    def test_remote_dropped(self):
        remote_ir: dict = {
            **STDIO_IR,
            "id": "remote-only",
            "transport": "http",
            "command": None,
            "remote": {
                "url": "https://example.com/mcp",
                "headers": {},
                "bearerTokenEnvVar": None,
                "oauth": None,
            },
        }
        result = self._emit_and_parse([remote_ir])
        # Remote server is dropped by pi emitter; round-trip produces empty list
        assert len(result) == 0
