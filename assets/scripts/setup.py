#!/usr/bin/env python3
"""Set up / repair a coding agent's symlinks into this workspace (the source of truth).

For agents/ and skills/, creates a REAL directory in the agent home and symlinks
ONLY the registry-active assets into it — one symlink per active asset pointing at
the workspace source file. This prevents token bloat from loading all ~370 agents
and ~380 skills every session when only ~17 agents + ~11 skills are active.

For commands/ a wholesale directory symlink is kept (only ~5 files, not a bloat risk).

Any existing REAL directory is backed up to a timestamped `.backup-<ts>` sibling
before being replaced. A wholesale symlink into the workspace is backed up to
`<class>.wholesale-backup-<ts>` (so it can be restored) and replaced with a real
directory containing only active asset symlinks.

Idempotent and GATED: prints a plan by default and only mutates the filesystem
with --apply.

Usage:
  python3 setup.py --list                    # known agent homes + current status
  python3 setup.py --home ~/.claude          # plan (dry-run) for one home
  python3 setup.py --home ~/.claude --apply  # apply
  python3 setup.py --all --apply             # set up every known home
"""

from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
from pathlib import Path

# Known agent homes and the subdirs they load from the workspace.
KNOWN_HOMES = {
    "claude": (Path.home() / ".claude", ["agents", "commands", "skills"]),
    "codex": (Path.home() / ".codex", ["agents", "commands", "skills"]),
    "pi": (Path.home() / ".pi" / "agent", ["agents", "commands", "skills"]),
}

# Asset classes that get SELECTIVE symlinking (one link per active asset).
# Everything else (e.g. commands) keeps a wholesale dir symlink.
_SELECTIVE_CLASSES = {"agents", "skills"}

# Rough per-asset token cost estimates (order-of-magnitude, used for dry-run summaries).
_TOKEN_COST = {"agents": 80, "skills": 110}


def find_root(start: Path) -> Path:
    p = start.resolve()
    for _ in range(8):
        if (p / "registry" / "active.json").is_file():
            return p
        if p.parent == p:
            break
        p = p.parent
    return start.resolve()


def load_registry(root: Path) -> dict:
    """Load and return the parsed registry/active.json from the workspace root."""
    reg_path = root / "registry" / "active.json"
    try:
        return json.loads(reg_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"cannot load registry: {exc}") from exc


def _active_agents(registry: dict) -> list[dict]:
    """Return list of {id, source} dicts for active agents."""
    return [{"id": a["id"], "source": a["source"]} for a in registry.get("agents", [])]


def _active_skills(registry: dict) -> list[dict]:
    """Return list of {id, source} dicts for active skills."""
    return [{"id": s["id"], "source": s["source"]} for s in registry.get("skills", [])]


# ---------------------------------------------------------------------------
# Wholesale-dir symlinking (used for commands/)
# ---------------------------------------------------------------------------


def plan_link(root: Path, link: Path, sub: str) -> dict:
    """Classify what would happen for one home/sub wholesale link."""
    target = root / sub
    action = {"link": str(link), "target": str(target), "sub": sub}
    if not target.is_dir():
        action["action"] = "skip"
        action["reason"] = f"workspace has no {sub}/ to link to"
    elif link.is_symlink():
        if os.path.realpath(link) == os.path.realpath(target):
            action["action"] = "ok"
            action["reason"] = "already linked to workspace"
        else:
            action["action"] = "relink"
            action["reason"] = f"symlink points elsewhere ({os.path.realpath(link)})"
    elif link.is_dir():
        action["action"] = "backup+link"
        action["reason"] = "real directory present (will be backed up)"
    elif link.exists():
        action["action"] = "backup+link"
        action["reason"] = "non-dir file present (will be backed up)"
    else:
        action["action"] = "link"
        action["reason"] = "nothing there yet"
    return action


def apply_link(action: dict, ts: str) -> str:
    link = Path(action["link"])
    target = Path(action["target"])
    a = action["action"]
    if a in ("ok", "skip"):
        return f"{a}: {link}"
    link.parent.mkdir(parents=True, exist_ok=True)
    if a == "relink":
        link.unlink()
        link.symlink_to(target)
        return f"relinked: {link} -> {target}"
    if a == "backup+link":
        backup = link.with_name(f"{link.name}.backup-{ts}")
        link.rename(backup)
        link.symlink_to(target)
        return f"backed up -> {backup.name}; linked: {link} -> {target}"
    if a == "link":
        link.symlink_to(target)
        return f"linked: {link} -> {target}"
    return f"no-op: {link}"


# ---------------------------------------------------------------------------
# Selective symlinking (used for agents/ and skills/)
# ---------------------------------------------------------------------------


def _workspace_root_real(root: Path) -> str:
    """Canonical realpath of the workspace root (for wholesale-link detection)."""
    return os.path.realpath(root)


def _is_wholesale_symlink_into_workspace(link: Path, root: Path, sub: str) -> bool:
    """Return True if `link` is a symlink whose target is <workspace>/<sub>."""
    if not link.is_symlink():
        return False
    return os.path.realpath(link) == os.path.realpath(root / sub)


def plan_selective(root: Path, home: Path, sub: str, active_items: list[dict]) -> dict:
    """
    Plan selective symlinking for agents/ or skills/.

    Returns a plan dict with:
      action: "ok" | "convert_wholesale" | "setup_selective" | "skip" | "update"
      link_dir: str — the home/<sub> path
      active_ids: list of {id, source} active in registry
      exposed_count: int — current number exposed (if detectable)
      to_add: list of ids to symlink
      to_remove: list of ids whose symlinks to remove (stale)
      wholesale_backup: str | None — where wholesale link will be backed up
      reason: str
    """
    link_dir = home / sub
    ws_sub = root / sub

    plan: dict = {
        "action": "skip",
        "sub": sub,
        "link_dir": str(link_dir),
        "active_ids": active_items,
        "exposed_count": 0,
        "to_add": [],
        "to_remove": [],
        "wholesale_backup": None,
        "reason": "",
    }

    if not ws_sub.is_dir():
        plan["reason"] = f"workspace has no {sub}/"
        return plan

    # Determine the filename for each active asset.
    # agents -> <id>.md; skills -> <id> (directory)
    def asset_filename(item: dict) -> str:
        src = item["source"]
        # Use the basename of the source path as the link name.
        return Path(src).name

    if _is_wholesale_symlink_into_workspace(link_dir, root, sub):
        # Current state: wholesale symlink -> needs conversion to selective dir.
        # Count total exposed items.
        if sub == "agents":
            exposed = list(ws_sub.glob("*.md"))
        else:
            exposed = [p for p in ws_sub.iterdir() if p.is_dir()]
        plan["exposed_count"] = len(exposed)
        plan["action"] = "convert_wholesale"
        plan["to_add"] = list(active_items)
        plan["to_remove"] = []
        plan["reason"] = (
            f"wholesale symlink ({len(exposed)} exposed) -> convert to selective dir "
            f"({len(active_items)} active)"
        )
        return plan

    if link_dir.is_symlink():
        # Symlink pointing elsewhere — treat like wholesale but report differently.
        plan["action"] = "convert_wholesale"
        plan["to_add"] = list(active_items)
        plan["reason"] = (
            f"symlink points outside workspace ({os.path.realpath(link_dir)}), will replace"
        )
        return plan

    if not link_dir.exists():
        # No dir yet — create and populate.
        plan["action"] = "setup_selective"
        plan["to_add"] = list(active_items)
        plan["reason"] = f"no {sub}/ present, will create selective dir"
        return plan

    if not link_dir.is_dir():
        # Something odd (a file?) — back it up.
        plan["action"] = "convert_wholesale"
        plan["to_add"] = list(active_items)
        plan["reason"] = f"{sub} is not a directory, will replace"
        return plan

    # It's a real directory — compute diff: which active assets are missing and which
    # stale symlinks should be removed.
    existing_links: dict[str, Path] = {}
    for p in link_dir.iterdir():
        if p.is_symlink():
            existing_links[p.name] = p

    # Build the expected filename -> source mapping for active assets.
    expected: dict[str, dict] = {}
    for item in active_items:
        fname = asset_filename(item)
        expected[fname] = item

    to_add = []
    for fname, item in expected.items():
        link_path = link_dir / fname
        ws_target = root / item["source"]
        if not link_path.exists():
            to_add.append(item)
        elif link_path.is_symlink():
            if os.path.realpath(link_path) != os.path.realpath(ws_target):
                to_add.append(item)  # wrong target -> re-link

    # Stale: existing symlinks pointing into workspace that are NOT expected.
    to_remove = []
    ws_real = _workspace_root_real(root)
    for fname, p in existing_links.items():
        real_target = os.path.realpath(p)
        if real_target.startswith(ws_real) and fname not in expected:
            to_remove.append(fname)

    plan["exposed_count"] = len(list(link_dir.iterdir()))
    if not to_add and not to_remove:
        plan["action"] = "ok"
        plan["reason"] = f"selective dir up-to-date ({len(active_items)} active links)"
    else:
        plan["action"] = "update"
        plan["reason"] = (
            f"selective dir needs update: +{len(to_add)} links, -{len(to_remove)} stale"
        )
    plan["to_add"] = to_add
    plan["to_remove"] = to_remove
    return plan


def apply_selective(plan: dict, root: Path, ts: str) -> list[str]:
    """Apply a selective-symlinking plan. Returns list of action strings."""
    msgs: list[str] = []
    link_dir = Path(plan["link_dir"])
    sub = plan["sub"]
    action = plan["action"]

    if action in ("ok", "skip"):
        msgs.append(f"{action}: {link_dir}")
        return msgs

    # If currently a wholesale symlink (or other symlink), back it up, then replace
    # with a real directory.
    if link_dir.is_symlink():
        backup = link_dir.with_name(f"{link_dir.name}.wholesale-backup-{ts}")
        os.rename(link_dir, backup)
        msgs.append(f"backed up wholesale symlink -> {backup.name}")
        link_dir.mkdir(parents=True, exist_ok=True)
        msgs.append(f"created selective dir: {link_dir}")
    elif not link_dir.exists():
        link_dir.mkdir(parents=True, exist_ok=True)
        msgs.append(f"created selective dir: {link_dir}")
    # else: already a real dir, just update it

    # Add missing / wrong-target symlinks.
    for item in plan["to_add"]:
        src = item["source"]
        ws_target = root / src
        fname = Path(src).name
        link_path = link_dir / fname
        if link_path.is_symlink():
            link_path.unlink()
        elif link_path.exists():
            # Non-symlink file — back it up rather than clobbering.
            backup = link_dir / f"{fname}.backup-{ts}"
            link_path.rename(backup)
            msgs.append(f"backed up non-symlink {fname} -> {fname}.backup-{ts}")
        link_path.symlink_to(ws_target)
        msgs.append(f"linked {sub}/{fname} -> {ws_target}")

    # Remove stale workspace-pointing symlinks not in active set.
    for fname in plan["to_remove"]:
        stale = link_dir / fname
        if stale.is_symlink():
            stale.unlink()
            msgs.append(f"removed stale {sub}/{fname}")

    return msgs


# ---------------------------------------------------------------------------
# Dry-run summary helpers
# ---------------------------------------------------------------------------


def _format_selective_summary(sub: str, plan: dict) -> str:
    """Format a single dry-run summary line for a selective-class subdir."""
    action = plan["action"]
    exposed = plan["exposed_count"]
    active = len(plan["active_ids"])
    hidden = exposed - active if exposed >= active else 0
    cost_est = _TOKEN_COST.get(sub, 0)
    savings_est = hidden * cost_est

    if action == "ok":
        return f"  OK: {sub}  selective dir up-to-date ({active} active links)"
    if action == "skip":
        return f"  SKIP: {sub}  ({plan['reason']})"
    if action == "convert_wholesale":
        return (
            f"  CONVERT_WHOLESALE: {sub}  "
            f"{exposed} exposed -> {active} active ({hidden} hidden)  "
            f"[est. ~{savings_est} tokens saved/session]"
        )
    if action in ("setup_selective", "update"):
        tag = action.upper()
        return f"  {tag}: {sub}  {plan['reason']}"
    return f"  {action.upper()}: {sub}  ({plan['reason']})"


# ---------------------------------------------------------------------------
# Home resolution
# ---------------------------------------------------------------------------


def resolve_homes(args) -> list[tuple[str, Path, list[str]]]:
    out = []
    if args.all:
        for name, (home, subs) in KNOWN_HOMES.items():
            out.append((name, home, subs))
    elif args.home:
        home = Path(args.home).expanduser()
        subs = next(
            (s for (h, s) in KNOWN_HOMES.values() if h == home),
            ["agents", "commands", "skills"],
        )
        name = next((n for n, (h, _s) in KNOWN_HOMES.items() if h == home), home.name)
        out.append((name, home, subs))
    return out


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main() -> int:
    ap = argparse.ArgumentParser(
        description="Set up / repair coding-agent symlinks into the workspace."
    )
    ap.add_argument("--root", type=Path, default=None)
    ap.add_argument("--home", type=str, help="an agent home dir, e.g. ~/.claude")
    ap.add_argument(
        "--all", action="store_true", help="every known home (claude, codex, pi)"
    )
    ap.add_argument("--list", action="store_true", help="list known homes and status")
    ap.add_argument(
        "--apply",
        action="store_true",
        help="actually create the symlinks (default: dry-run)",
    )
    args = ap.parse_args()

    root = find_root(args.root if args.root else Path.cwd())

    if args.list or not (args.home or args.all):
        print(f"workspace: {root}\nknown homes:")
        for name, (home, subs) in KNOWN_HOMES.items():
            present = "present" if home.exists() else "absent"
            print(f"  {name:7} {home}  [{present}]  subdirs: {', '.join(subs)}")
        if not (args.home or args.all):
            print("\nrun with --home <dir> or --all to plan, add --apply to execute.")
        return 0

    try:
        registry = load_registry(root)
    except RuntimeError as exc:
        print(f"ERROR: {exc}")
        return 1

    active_agents = _active_agents(registry)
    active_skills = _active_skills(registry)

    ts = _dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    any_change = False

    for name, home, subs in resolve_homes(args):
        print(f"\n[{name}] {home}")
        for sub in subs:
            if sub in _SELECTIVE_CLASSES:
                # Registry-driven selective symlinking.
                active_items = active_agents if sub == "agents" else active_skills
                plan = plan_selective(root, home, sub, active_items)
                if args.apply:
                    msgs = apply_selective(plan, root, ts)
                    for m in msgs:
                        print(f"  {m}")
                else:
                    print(_format_selective_summary(sub, plan))
                if plan["action"] not in ("ok", "skip"):
                    any_change = True
            else:
                # Wholesale dir symlink for commands/ (small, not a bloat risk).
                action = plan_link(root, home / sub, sub)
                if args.apply:
                    print("  " + apply_link(action, ts))
                else:
                    tag = action["action"].upper()
                    print(f"  {tag}: {sub}  ({action['reason']})")
                if action["action"] not in ("ok", "skip"):
                    any_change = True

    if not args.apply and any_change:
        print("\n(dry-run) re-run with --apply to make these changes.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
