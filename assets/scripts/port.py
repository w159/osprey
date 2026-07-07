#!/usr/bin/env python3
"""port.py — Interactive cross-agent MCP port (detect -> diff -> pick -> apply).

A menu-driven front-end that ties together the read-only scanners and the gated
merge so porting your toolset across agents is a guided, reversible flow:

  1. DETECT  — which of the 6 agents are installed, where their MCP config lives,
               and how many servers each currently has.            (read-only)
  2. DIFF    — the dry-run sync plan: exactly what would be added to each home,
               what is already present, and what user servers are preserved.  (read-only)
  3. PICK    — you choose which homes to apply to (all / one / none).
  4. APPLY   — the merge runs add-only by default and backs up every live file
               first. Existing entries are never overwritten unless you opt into
               --force. Nothing is written until this step.

Composition (single source of truth, no logic duplicated):
  - detect.detect_all()      -> capability table
  - import_config            -> live union / presence matrix (the "what's out there")
  - sync_mcp.run_sync()      -> dry-run + apply merge (backup, add-only)

Fail-safe: dry-run is the default everywhere; an apply requires an explicit
target plus confirmation; any error is reported without leaving a home
half-written (the merge writes each file atomically with a timestamped backup).

Usage:
  python3 port.py                      # interactive menu (TTY)
  python3 port.py --detect [--json]    # capability table only (read-only)
  python3 port.py --diff [--home X] [--json]   # dry-run sync plan (read-only)
  python3 port.py --apply --home X [--force]   # apply to one home (backup first)
  python3 port.py --apply --all --yes [--force]  # apply to all, skip prompt
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))

import detect  # noqa: E402
import sync_mcp  # noqa: E402

_KNOWN_TARGETS = sorted(sync_mcp._KNOWN_TARGETS)


# ---------------------------------------------------------------------------
# Step 1 — DETECT
# ---------------------------------------------------------------------------


def detect_rows() -> list[dict]:
    """Read-only per-agent capability rows (delegates to detect.detect_all)."""
    return detect.detect_all()


def installed_targets(rows: list[dict] | None = None) -> list[str]:
    """The subset of known targets that are actually installed."""
    rows = rows if rows is not None else detect_rows()
    return [r["target"] for r in rows if r.get("installed")]


# ---------------------------------------------------------------------------
# Step 2/4 — DIFF (dry-run) and APPLY, via the shared sync_mcp.run_sync
# ---------------------------------------------------------------------------


def sync_plan(home_filter: str | None = None, *, force: bool = False) -> list[dict]:
    """Return the dry-run merge results for one home (or all). Never writes."""
    results, _ = sync_mcp.run_sync(home_filter, apply=False, force=force)
    return results


def sync_apply(home_filter: str | None = None, *, force: bool = False) -> list[dict]:
    """Apply the merge to one home (or all). Backs up each live file first."""
    results, _ = sync_mcp.run_sync(home_filter, apply=True, force=force)
    return results


def _summarize(result: dict, *, add_only: bool) -> str:
    """One-line human summary of a single home's merge result."""
    target = result.get("target", "?")
    if result.get("skipped_reason"):
        return f"  [{target}] skipped: {result['skipped_reason']}"
    added = result.get("added") or []
    updated = result.get("updated") or []
    preserved = result.get("preserved") or []
    bits = []
    if added:
        bits.append(f"+{len(added)} {sorted(added)}")
    if updated:
        bits.append(
            f"={len(updated)} already-present"
            if add_only
            else f"~{len(updated)} would-update {sorted(updated)}"
        )
    if preserved:
        bits.append(f"{len(preserved)} user-preserved")
    return f"  [{target}] " + ("; ".join(bits) if bits else "nothing to do")


# ---------------------------------------------------------------------------
# Non-interactive renderers
# ---------------------------------------------------------------------------


def _print_detect(rows: list[dict]) -> None:
    print("=== DETECT — cross-agent MCP capability ===")
    header = f"{'AGENT':<10} {'INSTALLED':<10} {'SERVERS':<8} MCP FILE"
    print(header)
    print("-" * len(header))
    for r in rows:
        inst = "yes" if r["installed"] else "no"
        cnt = r["server_count"] if r["server_count"] is not None else "-"
        print(f"{r['target']:<10} {inst:<10} {str(cnt):<8} {r['mcp_file']}")


def _print_plan(results: list[dict], *, add_only: bool) -> None:
    print("=== DIFF — dry-run sync plan (nothing written) ===")
    for r in results:
        print(_summarize(r, add_only=add_only))
    print("\nRe-run with --apply --home <agent> (or --all) to execute.")


# ---------------------------------------------------------------------------
# Step 3 — interactive menu
# ---------------------------------------------------------------------------


def _prompt(msg: str) -> str:
    try:
        return input(msg).strip()
    except (EOFError, KeyboardInterrupt):
        print()
        return ""


def interactive(force: bool = False) -> int:
    """Guided detect -> diff -> pick -> apply loop. TTY only."""
    rows = detect_rows()
    _print_detect(rows)
    live = installed_targets(rows)
    if not live:
        print("\nNo installed agents detected. Nothing to port.")
        return 0

    print("\n=== DIFF — what would be synced (dry-run) ===")
    plan = sync_plan(None, force=force)
    for r in plan:
        print(_summarize(r, add_only=not force))

    print(
        "\nPick a target to APPLY (add-only, backup first):\n"
        f"  [a] all installed: {', '.join(live)}\n"
        + "".join(f"  [{i + 1}] {t}\n" for i, t in enumerate(live))
        + "  [q] quit (write nothing)"
    )
    choice = _prompt("> ").lower()

    if choice in ("", "q", "quit"):
        print("Nothing was written.")
        return 0

    if choice in ("a", "all"):
        targets = live
    elif choice.isdigit() and 1 <= int(choice) <= len(live):
        targets = [live[int(choice) - 1]]
    else:
        print(f"Unrecognized choice '{choice}'. Nothing was written.")
        return 1

    confirm = _prompt(
        f"Apply to {', '.join(targets)}? Backs up each file. [y/N] "
    ).lower()
    if confirm not in ("y", "yes"):
        print("Cancelled. Nothing was written.")
        return 0

    for t in targets:
        try:
            results = sync_apply(t, force=force)
        except Exception as exc:  # noqa: BLE001 — fail-safe: report, keep going
            print(f"  [{t}] ERROR (no changes written to this home): {exc}")
            continue
        for r in results:
            print(_summarize(r, add_only=not force))
    print("\nDone. Backups written alongside each modified file.")
    return 0


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    if argv is None:
        argv = sys.argv[1:]

    ap = argparse.ArgumentParser(
        description="Interactive cross-agent MCP port (detect -> diff -> pick -> apply)."
    )
    ap.add_argument(
        "--detect", action="store_true", help="print capability table (read-only)"
    )
    ap.add_argument(
        "--diff", action="store_true", help="print dry-run sync plan (read-only)"
    )
    ap.add_argument(
        "--apply", action="store_true", help="apply the merge (backs up first)"
    )
    ap.add_argument("--home", type=str, default=None, help="limit to one agent")
    ap.add_argument("--all", action="store_true", help="all installed agents")
    ap.add_argument(
        "--force",
        action="store_true",
        help="overwrite existing entries (default: add-only)",
    )
    ap.add_argument(
        "--yes", action="store_true", help="skip the apply confirmation prompt"
    )
    ap.add_argument(
        "--json",
        action="store_true",
        help="machine-readable output for --detect/--diff",
    )
    args = ap.parse_args(argv)

    if args.home and args.home not in _KNOWN_TARGETS:
        sys.stderr.write(
            f"[error] unknown --home '{args.home}'. Known: {_KNOWN_TARGETS}\n"
        )
        return 1

    # --- read-only modes -----------------------------------------------------
    if args.detect:
        rows = detect_rows()
        if args.json:
            import json

            print(json.dumps(rows, indent=2))
        else:
            _print_detect(rows)
        return 0

    if args.diff or (not args.apply and (args.home or args.all)):
        try:
            results = sync_plan(args.home, force=args.force)
        except ValueError as exc:
            sys.stderr.write(f"[error] {exc}\n")
            return 1
        if args.json:
            import json

            print(json.dumps(results, indent=2))
        else:
            _print_plan(results, add_only=not args.force)
        return 0

    # --- apply (gated) -------------------------------------------------------
    if args.apply:
        if not (args.home or args.all):
            sys.stderr.write("[error] --apply requires --home <agent> or --all.\n")
            return 1
        if not args.yes:
            target_desc = args.home or "ALL installed agents"
            reply = _prompt(
                f"Apply MCP sync to {target_desc}? Backs up first. [y/N] "
            ).lower()
            if reply not in ("y", "yes"):
                print("Cancelled. Nothing was written.")
                return 0
        home_filter = None if args.all else args.home
        try:
            results = sync_apply(home_filter, force=args.force)
        except ValueError as exc:
            sys.stderr.write(f"[error] {exc}\n")
            return 1
        for r in results:
            print(_summarize(r, add_only=not args.force))
        print("Done. Backups written alongside each modified file.")
        return 0

    # --- default: interactive menu (or detect table if non-TTY) -------------
    if sys.stdin.isatty():
        return interactive(force=args.force)
    _print_detect(detect_rows())
    print("\n(non-interactive) use --detect / --diff / --apply. See --help.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
