#!/usr/bin/env python3
"""Usage audit for the agentic-tools workspace.

Read-only analyzer that streams Claude Code (and optionally Codex / Copilot)
session transcripts and counts actual skill, slash-command, subagent, and MCP
server usage.  Cross-references the counts against registry/active.json and the
workspace skills/ + agents/ directories to surface:

  * STALE active  — in registry but never used (candidates to deactivate)
  * MISSING active — used but NOT in registry (candidates to activate)
  * PROPOSED active set — ready-to-paste JSON for registry agents[]/skills[]

Usage:
    python3 usage_audit.py                         # human table, all sources
    python3 usage_audit.py --source claude         # Claude transcripts only
    python3 usage_audit.py --json                  # machine-readable output
    python3 usage_audit.py --threshold 2           # require 2+ distinct sessions
    python3 usage_audit.py --always-keep orchestrate,graphify
    python3 usage_audit.py --exclude-current 9b1b62f8

Exit 0 always (read-only, informational).
Self-contained: standard library only.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path


# ---------------------------------------------------------------------------
# MCP server name normalisation
# ---------------------------------------------------------------------------

_MCP_SERVER_PATTERNS: list[tuple[re.Pattern, str]] = [
    (re.compile(r"^mcp__serena__"), "serena"),
    (re.compile(r"^mcp__plugin_context-mode_context-mode__"), "context-mode"),
    (re.compile(r"^mcp__plugin_context7_context7__"), "context7"),
    (re.compile(r"^mcp__plugin_claude-mem_mcp-search__"), "claude-mem"),
    (re.compile(r"^mcp__plugin_claude-mem_"), "claude-mem"),
    (re.compile(r"^mcp__io_github_upstash_context7__"), "context7"),
    (re.compile(r"^mcp__claude_ai_Microsoft_Learn__"), "microsoft-learn"),
    (re.compile(r"^mcp__microsoft-docs__"), "microsoft-docs"),
    (re.compile(r"^mcp__claude_ai_Sentry__"), "sentry"),
    (re.compile(r"^mcp__codex__"), "codex"),
    (re.compile(r"^mcp__magic__"), "magic"),
    (re.compile(r"^mcp__sequentialthinking__"), "sequentialthinking"),
]

_SLASH_CMD_RE = re.compile(r"<command-name>/?([^<]+)</command-name>")


def _normalise_mcp(name: str) -> str:
    """Collapse a full mcp__ tool name to its server identifier."""
    for pat, server in _MCP_SERVER_PATTERNS:
        if pat.match(name):
            return server
    # Fallback: take the second segment after mcp__
    parts = name.split("__")
    if len(parts) >= 2:
        return parts[1]
    return name


# ---------------------------------------------------------------------------
# Per-event counters (one entry per distinct (name, session_file))
# ---------------------------------------------------------------------------


class _Counter:
    """Tracks invocations, session files, and last-used date for one asset."""

    __slots__ = ("total", "sessions", "projects", "last_ts")

    def __init__(self) -> None:
        self.total: int = 0
        self.sessions: set[str] = set()
        self.projects: set[str] = set()
        self.last_ts: str = ""

    def record(self, session_file: str, project: str, ts: str) -> None:
        self.total += 1
        self.sessions.add(session_file)
        self.projects.add(project)
        if ts and ts > self.last_ts:
            self.last_ts = ts


# ---------------------------------------------------------------------------
# Transcript parsing
# ---------------------------------------------------------------------------


def _project_from_path(p: Path) -> str:
    """Return a short project identifier from the session file path."""
    parts = p.parts
    # ~/.claude/projects/<project-dir>/<session>.jsonl
    if len(parts) >= 2:
        return parts[-2]
    return str(p.parent)


def _parse_jsonl_file(
    path: Path,
    exclude: str,
    skills: dict[str, _Counter],
    commands: dict[str, _Counter],
    agents: dict[str, _Counter],
    mcps: dict[str, _Counter],
) -> None:
    """Stream one JSONL file and update counters in-place.  Fail-safe on bad lines."""
    if exclude and exclude in str(path):
        return

    session_file = path.name
    project = _project_from_path(path)

    try:
        fh = path.open(encoding="utf-8", errors="replace")
    except OSError:
        return

    with fh:
        for raw in fh:
            raw = raw.strip()
            if not raw:
                continue
            try:
                obj = json.loads(raw)
            except (json.JSONDecodeError, ValueError):
                continue

            ts = obj.get("timestamp", "")

            # ----------------------------------------------------------------
            # User messages: look for slash-command tags
            # ----------------------------------------------------------------
            msg = obj.get("message", {})
            if not isinstance(msg, dict):
                continue
            role = msg.get("role", "")
            content = msg.get("content", "")

            if role == "user":
                text: str = content if isinstance(content, str) else ""
                if not text and isinstance(content, list):
                    for part in content:
                        if isinstance(part, dict) and part.get("type") == "text":
                            text += part.get("text", "")
                for m in _SLASH_CMD_RE.finditer(text):
                    cmd = m.group(1).lstrip("/").strip()
                    if cmd:
                        commands[cmd].record(session_file, project, ts)
                continue  # user messages have no tool_use blocks

            # ----------------------------------------------------------------
            # Assistant messages: iterate content blocks
            # ----------------------------------------------------------------
            if role != "assistant":
                continue
            if not isinstance(content, list):
                continue

            for block in content:
                if not isinstance(block, dict) or block.get("type") != "tool_use":
                    continue
                name: str = block.get("name", "")
                inp: dict = block.get("input", {}) or {}

                # Skill invocations
                if name in ("Skill", "skill"):
                    skill_name = inp.get("skill", "")
                    if skill_name:
                        skills[skill_name].record(session_file, project, ts)

                # Subagent dispatch
                elif name in ("Task", "Agent"):
                    stype = inp.get("subagent_type", inp.get("agent", ""))
                    if stype:
                        agents[stype].record(session_file, project, ts)

                # MCP tools
                elif name.startswith("mcp__"):
                    server = _normalise_mcp(name)
                    mcps[server].record(session_file, project, ts)


def _find_claude_transcripts() -> list[Path]:
    base = Path.home() / ".claude" / "projects"
    if not base.is_dir():
        return []
    return sorted(base.rglob("*.jsonl"))


def _find_codex_transcripts() -> list[Path]:
    candidates = [
        Path.home() / ".codex" / "sessions",
        Path.home() / ".codex" / "history",
        Path.home() / ".codex" / "memories",
    ]
    found: list[Path] = []
    for c in candidates:
        if c.is_dir():
            found.extend(c.rglob("*.jsonl"))
            found.extend(c.rglob("*.json"))
    return found


def _find_copilot_transcripts() -> list[Path]:
    base = Path.home() / ".copilot" / "session-state"
    if not base.is_dir():
        return []
    return sorted(base.rglob("*.jsonl")) + sorted(base.rglob("*.json"))


# ---------------------------------------------------------------------------
# Workspace and registry loading
# ---------------------------------------------------------------------------


def _find_workspace_root(start: Path) -> Path:
    p = start.resolve()
    for _ in range(8):
        if (p / "registry" / "active.json").is_file():
            return p
        if p.parent == p:
            break
        p = p.parent
    return start.resolve()


def _load_registry(root: Path) -> dict:
    reg_path = root / "registry" / "active.json"
    try:
        return json.loads(reg_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"[WARN] cannot load registry: {exc}", file=sys.stderr)
        return {}


def _workspace_skill_ids(root: Path) -> set[str]:
    skills_dir = root / "skills"
    if not skills_dir.is_dir():
        return set()
    return {
        d.name
        for d in skills_dir.iterdir()
        if d.is_dir() and not d.name.startswith(".")
    }


def _workspace_agent_ids(root: Path) -> set[str]:
    agents_dir = root / "agents"
    if not agents_dir.is_dir():
        return set()
    ids: set[str] = set()
    for md in agents_dir.rglob("*.md"):
        stem = md.stem
        # Strip trailing .agent suffix if present (e.g. foo.agent.md -> foo.agent, use foo)
        if stem.endswith(".agent"):
            stem = stem[: -len(".agent")]
        ids.add(stem)
    return ids


# ---------------------------------------------------------------------------
# Cross-reference logic
# ---------------------------------------------------------------------------


def _cross_reference(
    skill_counts: dict[str, _Counter],
    agent_counts: dict[str, _Counter],
    registry: dict,
    ws_skills: set[str],
    ws_agents: set[str],
    threshold: int,
    always_keep: set[str],
) -> dict:
    """Return stale, missing, and proposed sets."""

    # Registry active sets
    reg_skills = {s["id"] for s in registry.get("skills", [])}
    reg_agents = {a["id"] for a in registry.get("agents", [])}

    # Used workspace skills (distinct sessions >= threshold)
    used_ws_skills = {
        name
        for name, ctr in skill_counts.items()
        if name in ws_skills and len(ctr.sessions) >= threshold
    }
    used_ws_agents = {
        name
        for name, ctr in agent_counts.items()
        if name in ws_agents and len(ctr.sessions) >= threshold
    }

    # STALE: in registry active but 0 sessions seen
    stale_skills = reg_skills - {
        name for name, ctr in skill_counts.items() if len(ctr.sessions) >= 1
    }
    stale_agents = reg_agents - {
        name for name, ctr in agent_counts.items() if len(ctr.sessions) >= 1
    }

    # MISSING: workspace skill/agent used but not in registry active
    missing_skills = (used_ws_skills | (always_keep & ws_skills)) - reg_skills
    missing_agents = (used_ws_agents | (always_keep & ws_agents)) - reg_agents

    # PROPOSED: used ws assets >= threshold UNION always-keep workspace assets
    proposed_skills = (used_ws_skills | (always_keep & ws_skills)) - stale_skills
    proposed_agents = (used_ws_agents | (always_keep & ws_agents)) - stale_agents

    # Also keep reg_active assets that ARE used (not stale)
    proposed_skills |= reg_skills - stale_skills
    proposed_agents |= reg_agents - stale_agents

    return {
        "stale_skills": sorted(stale_skills),
        "stale_agents": sorted(stale_agents),
        "missing_skills": sorted(missing_skills),
        "missing_agents": sorted(missing_agents),
        "proposed_skills": sorted(proposed_skills),
        "proposed_agents": sorted(proposed_agents),
    }


# ---------------------------------------------------------------------------
# Output helpers
# ---------------------------------------------------------------------------


def _fmt_date(ts: str) -> str:
    if not ts:
        return "—"
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00")).strftime("%Y-%m-%d")
    except ValueError:
        return ts[:10] if len(ts) >= 10 else ts


def _print_table(
    title: str,
    data: dict[str, _Counter],
    ws_set: set[str],
    top: int = 30,
) -> None:
    rows = sorted(data.items(), key=lambda kv: len(kv[1].sessions), reverse=True)
    print(f"\n{'=' * 68}")
    print(f"  {title}")
    print(f"{'=' * 68}")
    print(f"  {'NAME':<38} {'SESSIONS':>8} {'TOTAL':>7}  {'LAST USED':<12}  TYPE")
    print(f"  {'-' * 38} {'-' * 8} {'-' * 7}  {'-' * 12}  ----")
    for name, ctr in rows[:top]:
        kind = "workspace" if name in ws_set else "plugin/builtin"
        print(
            f"  {name:<38} {len(ctr.sessions):>8} {ctr.total:>7}  {_fmt_date(ctr.last_ts):<12}  {kind}"
        )
    if len(rows) > top:
        print(f"  ... {len(rows) - top} more (use --top N to see)")


def _print_simple_table(title: str, data: dict[str, _Counter], top: int = 20) -> None:
    rows = sorted(data.items(), key=lambda kv: len(kv[1].sessions), reverse=True)
    print(f"\n{'=' * 68}")
    print(f"  {title}")
    print(f"{'=' * 68}")
    print(f"  {'NAME':<42} {'SESSIONS':>8} {'TOTAL':>7}  {'LAST USED':<12}")
    print(f"  {'-' * 42} {'-' * 8} {'-' * 7}  {'-' * 12}")
    for name, ctr in rows[:top]:
        print(
            f"  {name:<42} {len(ctr.sessions):>8} {ctr.total:>7}  {_fmt_date(ctr.last_ts):<12}"
        )
    if len(rows) > top:
        print(f"  ... {len(rows) - top} more")


def _print_cross_ref(xref: dict) -> None:
    print(f"\n{'=' * 68}")
    print("  CROSS-REFERENCE: STALE / MISSING / PROPOSED")
    print(f"{'=' * 68}")

    print(
        f"\n  STALE ACTIVE SKILLS ({len(xref['stale_skills'])})  [in registry, 0 sessions]"
    )
    for s in xref["stale_skills"]:
        print(f"    - {s}")

    print(
        f"\n  STALE ACTIVE AGENTS ({len(xref['stale_agents'])})  [in registry, 0 sessions]"
    )
    for a in xref["stale_agents"]:
        print(f"    - {a}")

    print(
        f"\n  MISSING ACTIVE SKILLS ({len(xref['missing_skills'])})  [used but not in registry]"
    )
    for s in xref["missing_skills"]:
        print(f"    + {s}")

    print(
        f"\n  MISSING ACTIVE AGENTS ({len(xref['missing_agents'])})  [used but not in registry]"
    )
    for a in xref["missing_agents"]:
        print(f"    + {a}")

    print(f"\n  PROPOSED ACTIVE SKILLS ({len(xref['proposed_skills'])})")
    print(f"    {json.dumps(xref['proposed_skills'], indent=2)}")

    print(f"\n  PROPOSED ACTIVE AGENTS ({len(xref['proposed_agents'])})")
    print(f"    {json.dumps(xref['proposed_agents'], indent=2)}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def _make_counters() -> dict[str, _Counter]:
    return defaultdict(_Counter)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Audit actual skill/agent/MCP usage across session transcripts.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    parser.add_argument(
        "--source",
        choices=["claude", "codex", "copilot", "all"],
        default="all",
        help="Which transcript source(s) to scan (default: all).",
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=None,
        help="Workspace root (default: auto-detect from CWD).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="json_out",
        help="Emit structured JSON instead of human tables.",
    )
    parser.add_argument(
        "--threshold",
        type=int,
        default=1,
        help="Min distinct sessions for a workspace asset to count as 'used' (default: 1).",
    )
    parser.add_argument(
        "--always-keep",
        type=str,
        default="orchestrate,graphify,prompt-optimizer,codebase-brain",
        help=(
            "Comma-separated skill/agent ids to keep in the proposed set "
            "regardless of usage count (default: orchestrate,graphify,prompt-optimizer,codebase-brain)."
        ),
    )
    parser.add_argument(
        "--exclude-current",
        type=str,
        default="",
        help=(
            "Session id or file-path substring to exclude from counts.  "
            "Pass the current session id so this run's heavy scanning activity "
            "does not skew the results."
        ),
    )
    parser.add_argument(
        "--top",
        type=int,
        default=30,
        help="Max rows per table (default: 30).",
    )
    args = parser.parse_args(argv)

    # ---- workspace root + registry ----------------------------------------
    root = args.root or _find_workspace_root(Path.cwd())
    registry = _load_registry(root)
    ws_skills = _workspace_skill_ids(root)
    ws_agents = _workspace_agent_ids(root)
    always_keep: set[str] = {
        s.strip() for s in args.always_keep.split(",") if s.strip()
    }

    # ---- collect transcript files -----------------------------------------
    files: list[Path] = []
    if args.source in ("claude", "all"):
        claude_files = _find_claude_transcripts()
        files.extend(claude_files)
    if args.source in ("codex", "all"):
        files.extend(_find_codex_transcripts())
    if args.source in ("copilot", "all"):
        files.extend(_find_copilot_transcripts())

    if not args.json_out:
        print(f"Scanning {len(files)} transcript file(s) …", file=sys.stderr)

    # ---- parse ------------------------------------------------------------
    skill_counts: dict[str, _Counter] = _make_counters()
    cmd_counts: dict[str, _Counter] = _make_counters()
    agent_counts: dict[str, _Counter] = _make_counters()
    mcp_counts: dict[str, _Counter] = _make_counters()

    for path in files:
        _parse_jsonl_file(
            path,
            args.exclude_current,
            skill_counts,
            cmd_counts,
            agent_counts,
            mcp_counts,
        )

    # ---- cross-reference --------------------------------------------------
    xref = _cross_reference(
        skill_counts,
        agent_counts,
        registry,
        ws_skills,
        ws_agents,
        args.threshold,
        always_keep,
    )

    # ---- output -----------------------------------------------------------
    if args.json_out:

        def _serialise(d: dict[str, _Counter]) -> list[dict]:
            return [
                {
                    "name": name,
                    "total_invocations": ctr.total,
                    "distinct_sessions": len(ctr.sessions),
                    "distinct_projects": len(ctr.projects),
                    "last_used": _fmt_date(ctr.last_ts),
                }
                for name, ctr in sorted(
                    d.items(), key=lambda kv: len(kv[1].sessions), reverse=True
                )
            ]

        out = {
            "skills": _serialise(skill_counts),
            "commands": _serialise(cmd_counts),
            "agents": _serialise(agent_counts),
            "mcp_servers": _serialise(mcp_counts),
            "cross_reference": xref,
            "proposed": {
                "skills": xref["proposed_skills"],
                "agents": xref["proposed_agents"],
            },
        }
        print(json.dumps(out, indent=2))
    else:
        print(f"\nagentic-tools usage audit — root: {root}")
        print(
            f"Files scanned: {len(files)}  |  exclude-current: '{args.exclude_current or '(none)'}'"
        )
        _print_table(
            "SKILLS (Skill tool invocations)", skill_counts, ws_skills, top=args.top
        )
        _print_simple_table(
            "SLASH COMMANDS (<command-name> tags)", cmd_counts, top=args.top
        )
        _print_simple_table(
            "SUBAGENTS (Task/Agent tool dispatch)", agent_counts, top=args.top
        )
        _print_simple_table("MCP SERVERS (mcp__ tool usage)", mcp_counts, top=args.top)
        _print_cross_ref(xref)

    return 0


if __name__ == "__main__":
    sys.exit(main())
