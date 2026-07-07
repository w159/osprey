#!/usr/bin/env python3
"""import_config.py — Read-only cross-agent MCP importer.

Reads the live MCP config from each installed agent home, parses each into
the canonical IR, computes the UNION of servers (by id), and reports:
  - The proposed canonical mcp/mcp.json (Claude-native shape) to stdout / --json
  - A per-server presence matrix (which agents currently have each server id)
  - Any conflicts (same id defined differently across agents)

This script NEVER writes to mcp/mcp.json or any live home.
Use --write-registry (future wave) to apply the proposed union.

Usage:
  python3 import_config.py [--home <path>] [--all] [--json]

Flags:
  --all         Read from all known agent homes (default).
  --home <path> Read only from the live file at <path> (inferred format from path).
  --json        Emit JSON report to stdout instead of human-readable output.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]  # workspace root
sys.path.insert(0, str(ROOT / "scripts"))

import agent_assets as aa  # noqa: E402

# ---------------------------------------------------------------------------
# Agent home descriptors (same order as detect.py / MCP_INSTALL)
# ---------------------------------------------------------------------------

_HOMES: list[tuple[str, Path, str, str]] = [
    # (target_id, mcp_path, format, source_agent_key)
    (
        "claude",
        Path.home() / ".claude" / "mcp" / "mcp.json",
        "json",
        "claude",
    ),
    (
        "codex",
        Path.home() / ".codex" / "config.toml",
        "toml",
        "codex",
    ),
    (
        "copilot",
        Path.home() / ".copilot" / "mcp-config.json",
        "json",
        "copilot",
    ),
    (
        "opencode",
        Path.home() / ".config" / "opencode" / "opencode.jsonc",
        "jsonc",
        "opencode",
    ),
    (
        "pi",
        Path.home() / ".pi" / "agent" / "mcp.json",
        "json",
        "pi",
    ),
    (
        "vscode",
        Path.home() / "Library" / "Application Support" / "Code" / "User" / "mcp.json",
        "json",
        "vscode",
    ),
]


def _strip_jsonc_comments(text: str) -> str:
    """Strip // and /* */ comments from JSONC (best-effort)."""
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


def _parse_toml_simple(text: str) -> dict:
    """Parse just the [mcp_servers.*] tables from a TOML config.toml.

    Returns a dict shaped like {mcp_servers: {id: {key: val, ...}, ...}}.
    Handles nested subtables (e.g. mcp_servers.foo.tools.bar) by merging
    tool approval entries into a nested dict.
    """
    mcp_servers: dict[str, dict] = {}
    current_obj: dict | None = None

    for raw_line in text.split("\n"):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue

        # Table header
        m = re.match(r"^\[([^\]]+)\]$", line)
        if m:
            table_path = [p.strip() for p in m.group(1).split(".")]
            if table_path[0] == "mcp_servers" and len(table_path) >= 2:
                srv_id = table_path[1]
                if srv_id not in mcp_servers:
                    mcp_servers[srv_id] = {}
                current_obj = mcp_servers[srv_id]
                # Navigate into subtables (tools.*, http_headers)
                for part in table_path[2:]:
                    if current_obj is not None:
                        current_obj.setdefault(part, {})
                        current_obj = current_obj[part]
            else:
                current_obj = None
            continue

        if current_obj is None:
            continue

        # Key-value pair
        kv = re.match(r"^([A-Za-z0-9_.-]+)\s*=\s*(.+)$", line)
        if not kv:
            continue
        key = kv.group(1)
        raw_val = kv.group(2).strip()

        # Parse value types
        if raw_val.startswith('"') and raw_val.endswith('"'):
            val: object = raw_val[1:-1]
        elif raw_val.startswith("["):
            # Inline array — collect until closing ]
            val = _parse_toml_inline_array(raw_val)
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


def _parse_toml_inline_array(text: str) -> list:
    """Parse a simple TOML inline array like ["a", "b", "c"]."""
    inner = text.strip().lstrip("[").rstrip("]").strip()
    if not inner:
        return []
    items = []
    for part in inner.split(","):
        part = part.strip()
        if part.startswith('"') and part.endswith('"'):
            items.append(part[1:-1])
        elif part:
            items.append(part)
    return items


def _read_and_parse(
    _target_id: str, mcp_path: Path, fmt: str, source_key: str
) -> tuple[list[dict], str | None]:
    """Read the live file and parse into IR list. Returns (servers, error_str)."""
    if not mcp_path.is_file():
        return [], None  # not installed — skip silently

    try:
        text = mcp_path.read_text(encoding="utf-8")
    except OSError as exc:
        return [], f"read error: {exc}"

    try:
        if fmt == "toml":
            obj = _parse_toml_simple(text)
        elif fmt == "jsonc":
            clean = _strip_jsonc_comments(text)
            obj = json.loads(clean)
        else:
            obj = json.loads(text)

        servers = aa._parse_native_mcp(obj, source_key)
        return servers, None
    except (json.JSONDecodeError, aa.AgentAssetError, Exception) as exc:  # noqa: BLE001
        return [], f"parse error: {exc}"


def _ir_to_claude_entry(ir: dict) -> dict:
    """Convert an IR dict to a Claude-native mcpServers entry."""
    entry: dict = {}
    if ir.get("description"):
        entry["description"] = ir["description"]
    if ir.get("transport") == "stdio":
        if ir.get("command"):
            entry["command"] = ir["command"]
        if ir.get("args"):
            entry["args"] = ir["args"]
        if ir.get("env"):
            entry["env"] = ir["env"]
    else:
        remote = ir.get("remote") or {}
        if remote.get("url"):
            entry["url"] = remote["url"]
        if remote.get("headers"):
            entry["headers"] = remote["headers"]
        if remote.get("oauth"):
            entry["oauth"] = remote["oauth"]
    if not ir.get("enabled", True):
        entry["enabled"] = False
    return entry


def _ir_completeness(ir: dict) -> int:
    """Score an IR dict by completeness (higher = more complete/preferred for conflicts)."""
    score = 0
    remote = ir.get("remote") or {}
    if ir.get("command"):
        score += 2
    if ir.get("args"):
        score += 1
    if ir.get("env"):
        score += 1
    if remote.get("url"):
        score += 2
    if remote.get("bearerTokenEnvVar"):
        score += 1
    if ir.get("description"):
        score += 1
    return score


def compute_union(
    homes: list[tuple[str, Path, str, str]],
) -> tuple[dict, dict, list[dict]]:
    """Parse all live homes and compute the union.

    Returns:
      - union_servers: {id: IR dict} — most complete definition wins conflicts
      - presence: {id: [target_id, ...]} — which agents have each server
      - conflicts: [{id, agents: [(target, ir), ...], chosen: target}]
    """
    # Collect per-target server lists
    all_by_target: dict[str, list[dict]] = {}
    for target_id, mcp_path, fmt, source_key in homes:
        servers, err = _read_and_parse(target_id, mcp_path, fmt, source_key)
        if err:
            sys.stderr.write(f"[warn] {target_id}: {err}\n")
        all_by_target[target_id] = servers

    # Build union: id -> list of (target, ir)
    seen: dict[str, list[tuple[str, dict]]] = {}
    for target_id, servers in all_by_target.items():
        for ir in servers:
            sid = ir["id"]
            seen.setdefault(sid, []).append((target_id, ir))

    presence: dict[str, list[str]] = {
        sid: [t for t, _ in entries] for sid, entries in seen.items()
    }

    union_servers: dict[str, dict] = {}
    conflicts: list[dict] = []

    for sid, entries in seen.items():
        if len(entries) == 1:
            union_servers[sid] = entries[0][1]
        else:
            # Check if all definitions agree (same command/url)
            def _sig(ir: dict) -> tuple:
                r = ir.get("remote") or {}
                return (ir.get("command"), tuple(ir.get("args") or []), r.get("url"))

            sigs = [_sig(ir) for _, ir in entries]
            if len(set(sigs)) == 1:
                # Agree on the essential shape — pick most complete
                best_target, best_ir = max(
                    entries, key=lambda t: _ir_completeness(t[1])
                )
                union_servers[sid] = best_ir
            else:
                # Genuine conflict — pick most complete, flag it
                best_target, best_ir = max(
                    entries, key=lambda t: _ir_completeness(t[1])
                )
                union_servers[sid] = best_ir
                conflicts.append(
                    {
                        "id": sid,
                        "agents": [
                            {
                                "target": t,
                                "command": ir.get("command"),
                                "url": (ir.get("remote") or {}).get("url"),
                            }
                            for t, ir in entries
                        ],
                        "chosen": best_target,
                        "reason": "most complete definition selected",
                    }
                )

    return union_servers, presence, conflicts


def build_proposed_mcp_json(union_servers: dict) -> dict:
    """Render the proposed canonical mcp/mcp.json in Claude-native shape."""
    mcp_servers: dict[str, dict] = {}
    for sid, ir in sorted(union_servers.items()):
        mcp_servers[sid] = _ir_to_claude_entry(ir)
    return {
        "$schema": "https://raw.githubusercontent.com/modelcontextprotocol/specification/main/schema/mcp.schema.json",
        "mcpServers": mcp_servers,
    }


def _print_report(
    union_servers: dict,
    presence: dict,
    conflicts: list[dict],
    proposed: dict,
) -> None:
    print("=== PROPOSED UNION (mcp/mcp.json canonical) ===")
    print(json.dumps(proposed, indent=2))
    print()

    print("=== PRESENCE MATRIX ===")
    all_targets = ["claude", "codex", "copilot", "opencode", "pi", "vscode"]
    header = f"{'SERVER ID':<30} " + " ".join(f"{t:<10}" for t in all_targets)
    print(header)
    print("-" * len(header))
    for sid in sorted(presence.keys()):
        agents_with = set(presence[sid])
        row = f"{sid:<30} " + " ".join(
            f"{'yes':<10}" if t in agents_with else f"{'no':<10}" for t in all_targets
        )
        print(row)
    print()

    if conflicts:
        print("=== CONFLICTS ===")
        for c in conflicts:
            print(
                f"  {c['id']}: conflict across {[a['target'] for a in c['agents']]} → chose '{c['chosen']}'"
            )
            for a in c["agents"]:
                cmd = a.get("command") or a.get("url") or "(unknown)"
                print(f"    [{a['target']}] {cmd}")
        print()
    else:
        print("No conflicts detected.")
        print()

    print("NOTE: This is a dry-run report. Nothing was written.")


def main(argv: list[str] | None = None) -> int:
    if argv is None:
        argv = sys.argv[1:]

    emit_json = "--json" in argv
    home_filter: str | None = None
    if "--home" in argv:
        idx = argv.index("--home")
        if idx + 1 < len(argv):
            home_filter = argv[idx + 1]

    homes = _HOMES
    if home_filter:
        # Find the matching home by path prefix
        homes = [h for h in _HOMES if home_filter in str(h[1])]
        if not homes:
            sys.stderr.write(
                f"[error] --home '{home_filter}' did not match any known agent home.\n"
            )
            return 1

    union_servers, presence, conflicts = compute_union(homes)
    proposed = build_proposed_mcp_json(union_servers)

    if emit_json:
        print(
            json.dumps(
                {
                    "proposed_mcp_json": proposed,
                    "presence": presence,
                    "conflicts": conflicts,
                },
                indent=2,
            )
        )
    else:
        _print_report(union_servers, presence, conflicts, proposed)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
