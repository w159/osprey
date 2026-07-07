"""Tests for scripts/usage_audit.py.

Uses a tiny synthetic fixture (a temp dir with a few fake .jsonl lines) to
verify:
  - Skill tool_use blocks → skill_counts
  - <command-name> tags in user messages → cmd_counts
  - Task/Agent tool_use blocks → agent_counts
  - mcp__ tool_use blocks → mcp_counts (server normalisation)
  - Cross-reference: stale / missing / proposed sets
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

# Inject the scripts path (matches conftest.py convention)
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "skills" / "orchestrate" / "scripts"))

import usage_audit  # type: ignore[import-not-found]


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


def _make_tool_use_line(
    name: str,
    input_: dict,
    ts: str = "2026-01-01T00:00:00Z",
    session: str = "sess1.jsonl",
) -> str:
    return json.dumps(
        {
            "type": "assistant",
            "sessionId": session.replace(".jsonl", ""),
            "timestamp": ts,
            "message": {
                "role": "assistant",
                "content": [{"type": "tool_use", "name": name, "input": input_}],
            },
        }
    )


def _make_user_line(text: str, ts: str = "2026-01-01T00:00:00Z") -> str:
    return json.dumps(
        {
            "type": "user",
            "sessionId": "sess1",
            "timestamp": ts,
            "message": {
                "role": "user",
                "content": text,
            },
        }
    )


@pytest.fixture()
def fixture_dir(tmp_path: Path) -> Path:
    """Create a small synthetic transcript and return the directory."""
    # Session 1: skill invocation + slash command + mcp tool
    s1 = tmp_path / "sess1.jsonl"
    s1.write_text(
        "\n".join(
            [
                _make_tool_use_line("Skill", {"skill": "orchestrate"}),
                _make_user_line(
                    "<command-name>/graphify</command-name>\n<command-message>graphify</command-message>"
                ),
                _make_tool_use_line("mcp__serena__find_symbol", {}),
                _make_tool_use_line(
                    "mcp__plugin_context-mode_context-mode__ctx_execute", {}
                ),
            ]
        ),
        encoding="utf-8",
    )
    # Session 2: subagent dispatch + another skill (different session → distinct)
    s2 = tmp_path / "sess2.jsonl"
    s2.write_text(
        "\n".join(
            [
                _make_tool_use_line(
                    "Task", {"subagent_type": "general-purpose"}, session="sess2.jsonl"
                ),
                _make_tool_use_line(
                    "Skill", {"skill": "orchestrate"}, session="sess2.jsonl"
                ),
                _make_tool_use_line("Skill", {"skill": "tdd"}, session="sess2.jsonl"),
                # A bad JSON line — should be silently skipped
                "NOT VALID JSON{{{",
            ]
        ),
        encoding="utf-8",
    )
    return tmp_path


# ---------------------------------------------------------------------------
# Parsing tests
# ---------------------------------------------------------------------------


def test_skill_counts(fixture_dir: Path) -> None:
    skills = usage_audit._make_counters()
    cmds = usage_audit._make_counters()
    agents = usage_audit._make_counters()
    mcps = usage_audit._make_counters()

    for f in sorted(fixture_dir.glob("*.jsonl")):
        usage_audit._parse_jsonl_file(f, "", skills, cmds, agents, mcps)

    # orchestrate used in 2 distinct sessions
    assert skills["orchestrate"].total == 2
    assert len(skills["orchestrate"].sessions) == 2

    # tdd used in 1 session
    assert skills["tdd"].total == 1
    assert len(skills["tdd"].sessions) == 1


def test_command_counts(fixture_dir: Path) -> None:
    skills = usage_audit._make_counters()
    cmds = usage_audit._make_counters()
    agents = usage_audit._make_counters()
    mcps = usage_audit._make_counters()

    for f in sorted(fixture_dir.glob("*.jsonl")):
        usage_audit._parse_jsonl_file(f, "", skills, cmds, agents, mcps)

    assert "graphify" in cmds
    assert cmds["graphify"].total >= 1


def test_agent_counts(fixture_dir: Path) -> None:
    skills = usage_audit._make_counters()
    cmds = usage_audit._make_counters()
    agents = usage_audit._make_counters()
    mcps = usage_audit._make_counters()

    for f in sorted(fixture_dir.glob("*.jsonl")):
        usage_audit._parse_jsonl_file(f, "", skills, cmds, agents, mcps)

    assert "general-purpose" in agents
    assert agents["general-purpose"].total == 1


def test_mcp_server_normalisation(fixture_dir: Path) -> None:
    skills = usage_audit._make_counters()
    cmds = usage_audit._make_counters()
    agents = usage_audit._make_counters()
    mcps = usage_audit._make_counters()

    for f in sorted(fixture_dir.glob("*.jsonl")):
        usage_audit._parse_jsonl_file(f, "", skills, cmds, agents, mcps)

    # Both mcp tools should be collapsed to their server names
    assert "serena" in mcps
    assert "context-mode" in mcps


def test_bad_json_line_skipped(fixture_dir: Path) -> None:
    """The bad JSON line in sess2 must not raise — parser should continue."""
    skills = usage_audit._make_counters()
    cmds = usage_audit._make_counters()
    agents = usage_audit._make_counters()
    mcps = usage_audit._make_counters()

    # Should not raise
    for f in sorted(fixture_dir.glob("*.jsonl")):
        usage_audit._parse_jsonl_file(f, "", skills, cmds, agents, mcps)

    # If we got here without exception the bad line was skipped.
    assert True


def test_exclude_current_filters_session(fixture_dir: Path) -> None:
    """When --exclude-current matches a session filename, that file is skipped."""
    skills = usage_audit._make_counters()
    cmds = usage_audit._make_counters()
    agents = usage_audit._make_counters()
    mcps = usage_audit._make_counters()

    for f in sorted(fixture_dir.glob("*.jsonl")):
        usage_audit._parse_jsonl_file(f, "sess2", skills, cmds, agents, mcps)

    # tdd was only in sess2; with sess2 excluded it should not appear
    assert "tdd" not in skills
    # orchestrate was in sess1 so should still appear
    assert "orchestrate" in skills
    assert len(skills["orchestrate"].sessions) == 1


# ---------------------------------------------------------------------------
# Cross-reference tests
# ---------------------------------------------------------------------------


def test_cross_reference_stale_missing_proposed() -> None:
    """Synthetic registry + usage → correct stale / missing / proposed."""
    # Synthetic registry: skill A is active, skill B is active but never used
    registry = {
        "skills": [{"id": "skill-a"}, {"id": "skill-b-stale"}],
        "agents": [{"id": "agent-x"}, {"id": "agent-y-stale"}],
    }

    # Workspace contains skill-a, skill-b-stale, and skill-c (not in registry)
    ws_skills = {"skill-a", "skill-b-stale", "skill-c-new"}
    ws_agents = {"agent-x", "agent-y-stale", "agent-z-new"}
    always_keep: set[str] = {"skill-a"}

    # Usage: skill-a used (2 sessions), skill-c-new used (1 session)
    #        agent-x used (1 session), agent-z-new used (1 session)
    def _ctr(sessions: int) -> usage_audit._Counter:
        c = usage_audit._Counter()
        for i in range(sessions):
            c.record(f"s{i}.jsonl", f"proj{i}", f"2026-01-0{i + 1}T00:00:00Z")
        return c

    skill_counts: dict[str, usage_audit._Counter] = {
        "skill-a": _ctr(2),
        "skill-c-new": _ctr(1),
    }
    agent_counts: dict[str, usage_audit._Counter] = {
        "agent-x": _ctr(1),
        "agent-z-new": _ctr(1),
    }

    xref = usage_audit._cross_reference(
        skill_counts,
        agent_counts,
        registry,
        ws_skills,
        ws_agents,
        threshold=1,
        always_keep=always_keep,
    )

    # skill-b-stale: in registry, 0 sessions → stale
    assert "skill-b-stale" in xref["stale_skills"]
    # skill-a: in registry and used → NOT stale
    assert "skill-a" not in xref["stale_skills"]

    # agent-y-stale: in registry, 0 sessions → stale
    assert "agent-y-stale" in xref["stale_agents"]

    # skill-c-new: used workspace skill, not in registry → missing
    assert "skill-c-new" in xref["missing_skills"]
    # skill-a: already in registry → not missing
    assert "skill-a" not in xref["missing_skills"]

    # agent-z-new: used, not in registry → missing
    assert "agent-z-new" in xref["missing_agents"]

    # proposed includes used + always-keep
    assert "skill-a" in xref["proposed_skills"]
    assert "skill-c-new" in xref["proposed_skills"]
    # stale should NOT be in proposed (it has 0 sessions)
    assert "skill-b-stale" not in xref["proposed_skills"]
    assert "agent-y-stale" not in xref["proposed_agents"]


# ---------------------------------------------------------------------------
# MCP normalisation unit tests
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("mcp__serena__find_symbol", "serena"),
        ("mcp__plugin_context-mode_context-mode__ctx_execute", "context-mode"),
        ("mcp__plugin_context7_context7__query-docs", "context7"),
        ("mcp__plugin_claude-mem_mcp-search__search", "claude-mem"),
        ("mcp__io_github_upstash_context7__get-library-docs", "context7"),
        ("mcp__claude_ai_Sentry__search_issues", "sentry"),
        ("mcp__sequentialthinking__sequentialthinking", "sequentialthinking"),
        ("mcp__unknown_tool__action", "unknown_tool"),
    ],
)
def test_normalise_mcp(raw: str, expected: str) -> None:
    assert usage_audit._normalise_mcp(raw) == expected
