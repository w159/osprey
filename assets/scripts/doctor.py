#!/usr/bin/env python3
"""Cross-agent setup doctor for the agentic-tools workspace (READ-ONLY).

Health-checks every coding agent that symlinks into this workspace
(Claude Code, Codex, Pi, ...): registry validity, runtime-valid agent
frontmatter, symlink integrity, dangling links, and cruft. Never mutates.

Usage:
    python3 doctor.py [--root DIR] [--json]

Exit 0 when there are no error-severity findings (warnings allowed), else 1.
Self-contained: standard library only, so it stays portable if this skill is
installed on its own.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
from dataclasses import asdict, dataclass
from pathlib import Path

# Agent homes that, by convention, symlink {agents,commands,skills} into this workspace.
AGENT_HOMES = {
    "claude": (Path.home() / ".claude", ["agents", "commands", "skills"]),
    "codex": (Path.home() / ".codex", ["agents", "commands", "skills"]),
    "pi": (Path.home() / ".pi" / "agent", ["agents", "commands", "skills"]),
}

_VENDOR_PARTS = {"archive", "agency-agents", "node_modules", ".git", "dist"}


@dataclass
class Finding:
    severity: str  # "error" | "warning" | "ok"
    area: str
    message: str


def parse_frontmatter(text: str) -> dict:
    """Minimal YAML-frontmatter reader: top-level `key: value` pairs only."""
    if not text.startswith("---\n"):
        return {}
    end = text.find("\n---", 4)
    if end == -1:
        return {}
    meta: dict = {}
    for line in text[4:end].splitlines():
        if not line.strip() or ":" not in line or line[0] in " \t":
            continue
        key, value = line.split(":", 1)
        meta[key.strip()] = value.strip()
    return meta


def find_root(start: Path) -> Path:
    """Walk up from `start` until registry/active.json is found."""
    p = start.resolve()
    for _ in range(8):
        if (p / "registry" / "active.json").is_file():
            return p
        if p.parent == p:
            break
        p = p.parent
    return start.resolve()


def check_registry(root: Path) -> list[Finding]:
    out: list[Finding] = []
    reg_path = root / "registry" / "active.json"
    if not reg_path.is_file():
        return [Finding("error", "registry", f"missing {reg_path}")]
    try:
        reg = json.loads(reg_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [Finding("error", "registry", f"invalid JSON: {exc}")]

    for a in reg.get("agents", []):
        src = root / a.get("source", "")
        if not src.is_file():
            out.append(
                Finding(
                    "error",
                    "registry",
                    f"agent '{a.get('id')}' source missing: {a.get('source')}",
                )
            )
            continue
        meta = parse_frontmatter(src.read_text(encoding="utf-8"))
        name = meta.get("name", "")
        if name != a["id"]:
            out.append(
                Finding(
                    "error",
                    "agents",
                    f"{a['id']}: frontmatter name '{name}' != id (breaks symlink loading)",
                )
            )
        elif not re.fullmatch(r"[a-z0-9-]+", name):
            out.append(
                Finding(
                    "error",
                    "agents",
                    f"{a['id']}: name '{name}' must be lowercase-hyphen",
                )
            )
        # An agent is "scoped" if it either allowlists tools (`tools`) or
        # denylists them (`disallowedTools`). Both are first-class subagent
        # frontmatter fields; a denylist is the right choice for read-capable
        # agents that must keep MCP/Skill access while being blocked from
        # writing, so it is NOT "inheriting all tools".
        if not (meta.get("tools") or meta.get("disallowedTools")):
            out.append(
                Finding(
                    "warning",
                    "agents",
                    f"{a['id']}: no 'tools'/'disallowedTools' field (inherits all tools)",
                )
            )
        if not meta.get("model"):
            out.append(Finding("warning", "agents", f"{a['id']}: no 'model' field"))

    for s in reg.get("skills", []):
        skill_md = root / s.get("source", "") / "SKILL.md"
        if not skill_md.is_file():
            out.append(
                Finding(
                    "error",
                    "skills",
                    f"skill '{s.get('id')}' missing SKILL.md: {s.get('source')}",
                )
            )
            continue
        meta = parse_frontmatter(skill_md.read_text(encoding="utf-8"))
        if not (meta.get("name") and meta.get("description")):
            out.append(
                Finding(
                    "error",
                    "skills",
                    f"{s.get('id')}: SKILL.md needs name + description",
                )
            )

    for pl in reg.get("plugins", []):
        if not (root / pl.get("source", "")).is_dir():
            out.append(
                Finding(
                    "error",
                    "plugins",
                    f"plugin '{pl.get('id')}' dir missing: {pl.get('source')}",
                )
            )

    if not any(f.severity == "error" for f in out):
        out.append(
            Finding(
                "ok",
                "registry",
                f"{len(reg.get('agents', []))} agents, {len(reg.get('skills', []))} skills, "
                f"{len(reg.get('plugins', []))} plugins resolve",
            )
        )
    return out


def check_symlinks(root: Path) -> list[Finding]:
    out: list[Finding] = []
    for tool, (home, subdirs) in AGENT_HOMES.items():
        if not home.exists():
            out.append(
                Finding(
                    "warning",
                    "symlinks",
                    f"{tool}: home {home} not present (agent not installed?)",
                )
            )
            continue
        for sub in subdirs:
            link = home / sub
            target = root / sub
            if link.is_symlink() and not link.exists():
                out.append(
                    Finding("error", "symlinks", f"{tool}: {sub} is a BROKEN symlink")
                )
            elif link.is_symlink():
                if os.path.realpath(link) == os.path.realpath(target):
                    out.append(Finding("ok", "symlinks", f"{tool}: {sub} -> workspace"))
                else:
                    out.append(
                        Finding(
                            "warning",
                            "symlinks",
                            f"{tool}: {sub} -> {os.path.realpath(link)} (not this workspace)",
                        )
                    )
            elif link.is_dir() and sub in _SELECTIVE_CLASSES:
                # A real dir is the INTENDED state for selectively-symlinked
                # classes (agents/, skills/): the dir holds one symlink per
                # active asset pointing into the workspace. Only flag it as
                # drift if it is a real dir WITHOUT any workspace-pointing
                # links (i.e. genuinely detached from the source of truth).
                ws_real = os.path.realpath(target) if target.exists() else ""
                n_links = sum(
                    1
                    for p in link.iterdir()
                    if p.is_symlink()
                    and ws_real
                    and os.path.realpath(p).startswith(ws_real)
                )
                if n_links:
                    out.append(
                        Finding(
                            "ok",
                            "symlinks",
                            f"{tool}: {sub} -> selective dir ({n_links} active links)",
                        )
                    )
                else:
                    out.append(
                        Finding(
                            "warning",
                            "symlinks",
                            f"{tool}: {sub} is a real dir with no workspace links (drift)",
                        )
                    )
            elif link.exists():
                out.append(
                    Finding(
                        "warning",
                        "symlinks",
                        f"{tool}: {sub} is a real dir, not a symlink (drift)",
                    )
                )
            else:
                out.append(
                    Finding(
                        "warning",
                        "symlinks",
                        f"{tool}: {sub} not linked (setup would link -> {target})",
                    )
                )
    return out


def check_broken_symlinks(root: Path) -> list[Finding]:
    out: list[Finding] = []
    for sub in ("agents", "skills", "commands"):
        d = root / sub
        if not d.is_dir():
            continue
        for p in sorted(d.iterdir()):
            if p.is_symlink() and not p.exists():
                out.append(
                    Finding(
                        "error",
                        "broken-links",
                        f"{sub}/{p.name} -> {os.readlink(p)} (dangling)",
                    )
                )
    if not any(f.severity == "error" for f in out):
        out.append(
            Finding(
                "ok",
                "broken-links",
                "no dangling symlinks in agents/ skills/ commands/",
            )
        )
    return out


# Rough per-asset token cost estimates (order-of-magnitude) for bloat reporting.
_BLOAT_TOKEN_COST = {"agents": 80, "skills": 110}

# Asset classes that should use selective symlinking (not wholesale dirs).
_SELECTIVE_CLASSES = ("agents", "skills")


def check_runtime_bloat(root: Path) -> list[Finding]:
    """Detect homes where agents/ or skills/ exposes far more assets than are active.

    Two failure modes detected:
      (a) A wholesale symlink into the workspace library — all assets loaded every session.
      (b) A real dir whose item count exceeds the registry-active count.

    Emits an error finding for each bloated class, naming the exposed count, active
    count, and an estimated per-session token cost (order-of-magnitude estimate).
    """
    out: list[Finding] = []

    # Load active counts from registry.
    reg_path = root / "registry" / "active.json"
    try:
        import json as _json

        reg = _json.loads(reg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        # Registry problems are reported by check_registry; skip here.
        return out

    active_counts = {
        "agents": len(reg.get("agents", [])),
        "skills": len(reg.get("skills", [])),
    }

    for tool, (home, _) in AGENT_HOMES.items():
        if not home.exists():
            continue
        for sub in _SELECTIVE_CLASSES:
            link = home / sub
            ws_sub = root / sub
            active = active_counts.get(sub, 0)
            cost_per = _BLOAT_TOKEN_COST.get(sub, 0)

            if link.is_symlink():
                # Case (a): any symlink (wholesale or otherwise) — count workspace items.
                if os.path.realpath(link) == os.path.realpath(ws_sub):
                    # Wholesale symlink into workspace.
                    if sub == "agents":
                        exposed = (
                            len(list(ws_sub.glob("*.md"))) if ws_sub.is_dir() else 0
                        )
                    else:
                        exposed = (
                            len([p for p in ws_sub.iterdir() if p.is_dir()])
                            if ws_sub.is_dir()
                            else 0
                        )
                    hidden = max(0, exposed - active)
                    est_tokens = hidden * cost_per
                    out.append(
                        Finding(
                            "warning",
                            "runtime-bloat",
                            f"{tool}/{sub}: wholesale symlink -> workspace ({exposed} exposed, "
                            f"{active} active, {hidden} hidden) "
                            f"[est. ~{est_tokens} wasted tokens/session]  "
                            f"run: python3 setup.py --home {home} --apply",
                        )
                    )
                # Symlink pointing elsewhere is out of scope for bloat — check_symlinks covers it.

            elif link.is_dir():
                # Case (b): real dir — count ONLY workspace-sourced symlinks. An
                # agent's own internal entries (e.g. codex's `.system/`) are not
                # workspace bloat and must not inflate the count.
                ws_real = os.path.realpath(ws_sub) if ws_sub.exists() else ""
                ws_links = (
                    [
                        p
                        for p in link.iterdir()
                        if p.is_symlink() and os.path.realpath(p).startswith(ws_real)
                    ]
                    if ws_real
                    else []
                )
                exposed = len(ws_links)
                if exposed > active:
                    hidden = exposed - active
                    est_tokens = hidden * cost_per
                    out.append(
                        Finding(
                            "warning",
                            "runtime-bloat",
                            f"{tool}/{sub}: {exposed} workspace links but only {active} active "
                            f"({hidden} extra) [est. ~{est_tokens} extra tokens/session]",
                        )
                    )

    if not out:
        out.append(
            Finding(
                "ok",
                "runtime-bloat",
                "all homes use selective symlinking (no token bloat)",
            )
        )
    return out


def _git_tracked_ds_store(root: Path) -> int | None:
    """Count git-tracked .DS_Store files, or None if `root` is not a git repo.

    On macOS + iCloud, .DS_Store files are regenerated constantly on disk, so an
    on-disk scan is perpetually noisy even though those files are already
    git-ignored and harmless. The real repo-hygiene problem is a .DS_Store that
    is actually *tracked*, so prefer that signal when git is available.
    """
    try:
        res = subprocess.run(
            ["git", "-C", str(root), "ls-files", "-z", "*.DS_Store"],
            capture_output=True,
            text=True,
            timeout=10,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if res.returncode != 0:
        return None
    return len([p for p in res.stdout.split("\0") if p])


def check_cruft(root: Path) -> list[Finding]:
    out: list[Finding] = []
    tracked = _git_tracked_ds_store(root)
    if tracked is None:
        # Not a git repo (or git unavailable) — fall back to a best-effort
        # on-disk scan, excluding vendor trees.
        on_disk = [
            p
            for p in root.rglob(".DS_Store")
            if not any(part in _VENDOR_PARTS for part in p.relative_to(root).parts)
        ]
        if on_disk:
            out.append(
                Finding(
                    "warning",
                    "cruft",
                    f"{len(on_disk)} .DS_Store file(s) on disk (not a git repo)",
                )
            )
    elif tracked:
        out.append(
            Finding(
                "warning",
                "cruft",
                f"{tracked} git-tracked .DS_Store file(s) (should be git-ignored)",
            )
        )
    if (root / "agents").is_dir():
        stray = list((root / "agents").glob("*.toml"))
        if stray:
            out.append(
                Finding(
                    "warning",
                    "cruft",
                    f"{len(stray)} generated .toml in agents/ (belong in dist/)",
                )
            )
    if not out:
        out.append(Finding("ok", "cruft", "no stray cruft in tracked trees"))
    return out


def run_all(root: Path) -> list[Finding]:
    return (
        check_registry(root)
        + check_symlinks(root)
        + check_broken_symlinks(root)
        + check_runtime_bloat(root)
        + check_cruft(root)
    )


def main() -> int:
    ap = argparse.ArgumentParser(description="Cross-agent setup doctor (read-only).")
    ap.add_argument(
        "--root",
        type=Path,
        default=None,
        help="workspace root (auto-detected if omitted)",
    )
    ap.add_argument("--json", action="store_true", help="emit findings as JSON")
    args = ap.parse_args()

    root = find_root(args.root if args.root else Path.cwd())
    findings = run_all(root)

    if args.json:
        print(json.dumps([asdict(f) for f in findings], indent=2))
    else:
        icons = {"error": "✘", "warning": "⚠", "ok": "✔"}
        print(f"agent-doctor — {root}")
        for f in findings:
            print(f"  {icons.get(f.severity, '?')} [{f.area}] {f.message}")
        errs = sum(1 for f in findings if f.severity == "error")
        warns = sum(1 for f in findings if f.severity == "warning")
        print(f"\n{errs} error(s), {warns} warning(s)")

    return 1 if any(f.severity == "error" for f in findings) else 0


if __name__ == "__main__":
    raise SystemExit(main())
