#!/usr/bin/env python3
"""sync_mcp.py — Dry-run cross-agent MCP sync (apply with --apply).

Loads mcp/mcp.json (canonical source), runs the six emitters to produce
per-agent fragments in dist/, then calls _merge_mcp_install to compute
(or apply) the per-home diff.

Dry-run is the default — nothing is written to any live home without --apply.
Only the universal managed set {context7, serena, claude-mem} is synced by
default.  Pass --force to allow overwriting existing server entries (default
is add-only: existing entries in a target are never replaced).

Usage:
  python3 sync_mcp.py [--home <target>] [--all] [--apply] [--force] [--json]

Flags:
  --all           Sync all agents (default).
  --home <target> Sync only the named target (claude|codex|copilot|opencode|pi|vscode).
  --apply         Apply the merge to live homes (backup first). Default is dry-run.
  --force         Overwrite existing server entries instead of add-only (default: add-only).
  --json          Emit JSON report to stdout.
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]  # workspace root
sys.path.insert(0, str(ROOT / "scripts"))

import agent_assets as aa  # noqa: E402

_KNOWN_TARGETS = {"claude", "codex", "copilot", "opencode", "pi", "vscode"}

# The universal set of server ids managed by this tool.  Only these are
# synced; all other server ids in live agent configs are left untouched.
_UNIVERSAL_IDS: set[str] = {"context7", "serena", "claude-mem"}


def _run_emitters(dist_root: Path) -> dict:
    """Build all MCP fragments into dist_root. Returns the PORT_MANIFEST dict."""
    _, manifest = aa.build_mcp(ROOT, dist_root)
    return manifest


def _filter_install_table(home_filter: str | None) -> list:
    """Return the subset of MCP_INSTALL matching home_filter, or all entries."""
    if home_filter is None:
        return list(aa.MCP_INSTALL)
    return [row for row in aa.MCP_INSTALL if row[0].split("/")[0] == home_filter]


def _print_diff_report(
    results: list[dict], dry_run: bool, add_only: bool = True
) -> None:
    mode = "DRY-RUN" if dry_run else "APPLIED"
    print(f"=== MCP SYNC [{mode}] ===")
    print()
    for r in results:
        target = r.get("target", "?")
        live = r.get("live_path", "?")
        skip = r.get("skipped_reason")
        print(f"  [{target}]  {live}")
        if skip:
            print(f"    skipped: {skip}")
        else:
            added = r.get("added") or []
            updated = r.get("updated") or []
            preserved = r.get("preserved") or []
            backup = r.get("backup", "")
            if added:
                print(
                    f"    would add:    {added}"
                    if dry_run
                    else f"    added:    {added}"
                )
            if updated:
                if add_only:
                    # In add-only mode existing managed servers are never overwritten;
                    # report them honestly as preserved rather than "would update".
                    print(f"    already present (skipped): {updated}")
                else:
                    print(
                        f"    would update: {updated}"
                        if dry_run
                        else f"    updated: {updated}"
                    )
            if preserved:
                print(f"    preserved (user servers): {preserved}")
            print(f"    backup: {backup}")
        print()
    if dry_run:
        print("Nothing was written. Pass --apply to execute.")
    else:
        print("Merge complete. Live files updated.")


def run_sync(
    home_filter: str | None = None, *, apply: bool = False, force: bool = False
) -> tuple[list[dict], dict]:
    """Build MCP fragments and compute (or apply) the per-home merge.

    Returns ``(results, manifest)``. Dry-run unless ``apply`` is True; add-only
    (never overwrite existing entries) unless ``force`` is True. This is the
    single source of truth for the sync; both ``main`` and ``port.py`` call it.

    Raises:
      ValueError          — unknown ``home_filter`` or no matching install rows.
      aa.AgentAssetError  — the MCP fragment build failed.
    """
    if home_filter is not None and home_filter not in _KNOWN_TARGETS:
        raise ValueError(
            f"Unknown home target '{home_filter}'. Known: {sorted(_KNOWN_TARGETS)}"
        )

    dry_run = not apply
    add_only = not force

    # Always build into a temp dir so we never clobber real dist/.
    with tempfile.TemporaryDirectory(prefix="sync_mcp_dist_") as tmp:
        dist_root = Path(tmp)
        manifest = _run_emitters(dist_root)

        install_rows = _filter_install_table(home_filter)
        if not install_rows:
            raise ValueError(
                f"home '{home_filter}' did not match any target in MCP_INSTALL."
            )

        # Temporarily scope MCP_INSTALL to the requested target(s).
        original = aa.MCP_INSTALL
        if home_filter:
            aa.MCP_INSTALL = install_rows  # type: ignore[attr-defined]
        try:
            results = aa._merge_mcp_install(
                dist_root,
                dry_run=dry_run,
                managed_ids=_UNIVERSAL_IDS,
                add_only=add_only,
            )
        finally:
            aa.MCP_INSTALL = original  # type: ignore[attr-defined]

    return results, manifest


def main(argv: list[str] | None = None) -> int:
    if argv is None:
        argv = sys.argv[1:]

    apply = "--apply" in argv
    emit_json = "--json" in argv
    force = "--force" in argv
    dry_run = not apply
    add_only = not force

    home_filter: str | None = None
    if "--home" in argv:
        idx = argv.index("--home")
        if idx + 1 < len(argv):
            home_filter = argv[idx + 1]

    try:
        results, manifest = run_sync(home_filter, apply=apply, force=force)
    except ValueError as exc:
        sys.stderr.write(f"[error] {exc}\n")
        return 1
    except aa.AgentAssetError as exc:
        sys.stderr.write(f"[error] build_mcp failed: {exc}\n")
        return 1

    if emit_json:
        print(
            json.dumps(
                {"dry_run": dry_run, "manifest": manifest, "results": results},
                indent=2,
            )
        )
    else:
        _print_diff_report(results, dry_run, add_only=add_only)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
