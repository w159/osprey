#!/usr/bin/env python3
"""detect.py — Read-only capability report for cross-agent MCP sync.

For each of the 6 supported agents, reports:
  - whether it is installed (config file present and/or CLI on PATH)
  - its MCP file path + format
  - current server count (parsed from the live file)

Usage:
  python3 detect.py [--json]

Flags:
  --json    Emit JSON to stdout instead of the human-readable table.

This script never writes anything. It is always read-only (like doctor.py).
"""

from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

# ---------------------------------------------------------------------------
# Static capability facts (from matrix.md §1 + confirmed live paths)
# ---------------------------------------------------------------------------

ROOT = Path(__file__).resolve().parents[3]  # workspace root

# Each entry: (target_id, cli_binary, mcp_file_path, mcp_format, mcp_top_key, source_agent_key)
_AGENTS: list[tuple[str, str | None, Path, str, str, str]] = [
    (
        "claude",
        "claude",
        Path.home() / ".claude" / "mcp" / "mcp.json",
        "JSON",
        "mcpServers",
        "claude",
    ),
    (
        "codex",
        "codex",
        Path.home() / ".codex" / "config.toml",
        "TOML",
        "mcp_servers",
        "codex",
    ),
    (
        "copilot",
        "gh",
        Path.home() / ".copilot" / "mcp-config.json",
        "JSON",
        "mcpServers",
        "copilot",
    ),
    (
        "opencode",
        "opencode",
        Path.home() / ".config" / "opencode" / "opencode.jsonc",
        "JSONC",
        "mcp",
        "opencode",
    ),
    (
        "pi",
        "pi",
        Path.home() / ".pi" / "agent" / "mcp.json",
        "JSON",
        "mcpServers",
        "pi",
    ),
    (
        "vscode",
        "code",
        Path.home() / "Library" / "Application Support" / "Code" / "User" / "mcp.json",
        "JSON",
        "servers",
        "vscode",
    ),
]


def _strip_jsonc_comments(text: str) -> str:
    """Strip // and /* */ comments from JSONC (best-effort)."""
    import re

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


def _count_servers(mcp_path: Path, fmt: str, top_key: str) -> int | None:
    """Return the number of MCP servers in the live config file, or None if unreadable."""
    if not mcp_path.is_file():
        return None
    try:
        text = mcp_path.read_text(encoding="utf-8")
        if fmt == "TOML":
            import re

            # Count distinct top-level [mcp_servers.<id>] entries (not subtables)
            ids: set[str] = set()
            for m in re.finditer(r"^\[mcp_servers\.([^.\]]+)\]", text, re.MULTILINE):
                ids.add(m.group(1))
            return len(ids)
        else:
            clean = _strip_jsonc_comments(text) if fmt == "JSONC" else text
            obj = json.loads(clean)
            servers = obj.get(top_key) or {}
            return len(servers)
    except Exception:  # noqa: BLE001
        return None


def detect_all() -> list[dict]:
    """Return a list of per-agent capability dicts."""
    rows: list[dict] = []
    for target_id, cli, mcp_path, fmt, top_key, _src_key in _AGENTS:
        cli_present = shutil.which(cli) is not None if cli else False
        file_present = mcp_path.is_file()
        installed = cli_present or file_present
        server_count = _count_servers(mcp_path, fmt, top_key)
        rows.append(
            {
                "target": target_id,
                "installed": installed,
                "cli_found": cli_present,
                "mcp_file": str(mcp_path),
                "mcp_file_present": file_present,
                "mcp_format": fmt,
                "mcp_top_key": top_key,
                "server_count": server_count,
            }
        )
    return rows


def _print_table(rows: list[dict]) -> None:
    header = f"{'TARGET':<12} {'INSTALLED':<10} {'CLI':<6} {'MCP FILE':<8} {'FORMAT':<6} {'SERVERS':<8}"
    print(header)
    print("-" * len(header))
    for r in rows:
        installed = "yes" if r["installed"] else "no"
        cli = "yes" if r["cli_found"] else "no"
        file_ok = "yes" if r["mcp_file_present"] else "no"
        count = str(r["server_count"]) if r["server_count"] is not None else "-"
        print(
            f"{r['target']:<12} {installed:<10} {cli:<6} {file_ok:<8}"
            f" {r['mcp_format']:<6} {count:<8}"
        )
    print()
    for r in rows:
        print(f"  {r['target']}: {r['mcp_file']}")


def main(argv: list[str] | None = None) -> int:
    if argv is None:
        argv = sys.argv[1:]
    emit_json = "--json" in argv

    rows = detect_all()

    if emit_json:
        print(json.dumps(rows, indent=2))
    else:
        _print_table(rows)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
