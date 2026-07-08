// `osprey sync [--apply] [--target <id...>]` — dry-run by default, like the
// reference setup.py. Prints a per-target plan; only mutates with --apply.

import pc from "picocolors";
import { KNOWN_TARGETS, type SyncPlan, type TargetId } from "../types.js";
import type { Workspace } from "../core/workspace.js";
import { loadRegistry } from "../core/workspace.js";
import { syncAll, syncTarget, enabledTargets } from "../core/sync.js";
import { loadState, saveState } from "../core/state.js";
import { headCommit, dirtyPaths, isRepo } from "../core/git.js";
import { installGuards } from "../core/guard.js";

const KIND_COLOR: Record<string, (s: string) => string> = {
  symlink: pc.green,
  copy: pc.green,
  write: pc.green,
  backup: pc.yellow,
  unlink: pc.red,
  "merge-mcp": pc.cyan,
  "merge-config": pc.cyan,
  mkdir: pc.dim,
  noop: pc.dim,
};

export function printPlans(plans: SyncPlan[], applied: boolean): void {
  for (const plan of plans) {
    console.log(pc.bold(`\n[${plan.targetId}]`));
    if (!plan.actions.length) {
      console.log(pc.dim("  up to date — nothing to do"));
    }
    for (const a of plan.actions) {
      const paint = KIND_COLOR[a.kind] ?? ((s: string) => s);
      console.log(`  ${paint(a.kind.padEnd(9))} ${a.target}  ${pc.dim(a.detail)}`);
    }
    for (const prob of plan.problems) {
      const paint =
        prob.severity === "error" ? pc.red : prob.severity === "warning" ? pc.yellow : pc.dim;
      console.log(`  ${paint(prob.severity.toUpperCase())} ${prob.code} ${prob.path}: ${prob.detail}`);
    }
  }
  console.log(
    applied
      ? pc.green("\n✓ applied")
      : pc.dim("\ndry-run — re-run with --apply to make these changes"),
  );
}

export function syncCommand(
  ws: Workspace,
  // `homeOverride` is not CLI-exposed — it exists so tests can exercise this
  // function's target-filter/validation logic without writing into real
  // agent homes (see core/sync.ts SyncOptions).
  opts: { apply?: boolean; target?: string[]; homeOverride?: string },
): number {
  const reg = loadRegistry(ws);
  const enabled = enabledTargets(ws);
  if (!enabled.length) {
    console.error("no targets enabled — run `osprey init` first");
    return 1;
  }
  let plans: SyncPlan[];
  if (opts.target?.length) {
    const unknown = opts.target.filter((t) => !KNOWN_TARGETS.includes(t as TargetId));
    if (unknown.length) {
      console.error(`unknown target(s): ${unknown.join(", ")} (known: ${KNOWN_TARGETS.join(", ")})`);
      return 1;
    }
    const notEnabled = opts.target.filter((t) => !enabled.includes(t as TargetId));
    if (notEnabled.length) {
      console.error(
        `target(s) not enabled in osprey.json: ${notEnabled.join(", ")} (enabled: ${enabled.join(", ")})`,
      );
      return 1;
    }
    plans = (opts.target as TargetId[]).map((id) =>
      syncTarget(ws, reg, id, { apply: Boolean(opts.apply), homeOverride: opts.homeOverride }),
    );
  } else {
    plans = syncAll(ws, reg, { apply: Boolean(opts.apply), homeOverride: opts.homeOverride });
  }
  printPlans(plans, Boolean(opts.apply));

  // Snapshot the git state so `osprey status` can tell when the workspace has
  // drifted from what agents last received.
  if (opts.apply && isRepo(ws.root)) {
    const state = loadState(ws.root);
    state.lastSync = {
      commit: headCommit(ws.root),
      dirty: dirtyPaths(ws.root, [ws.config.assetsDir, ws.config.registryFile, "osprey.json"]),
      at: new Date().toISOString(),
    };
    saveState(ws.root, state);
  }

  // Deploy/refresh guardrails so agents are steered + blocked through osprey.
  // `installGuards` reasons over every target enabled in osprey.json (not just
  // this run's set), so it only runs on a full, unscoped sync — a `--target`
  // sync is a deliberately narrow operation and must not also wire or touch
  // homes outside the ones it was asked to touch.
  if (opts.apply && !opts.target?.length) {
    try {
      const g = installGuards(ws, { apply: true, homeOverride: opts.homeOverride });
      console.log(
        pc.dim(
          `guardrails: shim ${g.shim.wrote ? "installed" : "current"}` +
            `${g.shim.onPath ? "" : " (not on PATH)"}, manifest refreshed, ` +
            `claude hook ${g.claudeHook.wired ? "wired" : "skipped"}`,
        ),
      );
      if (!g.shim.onPath) {
        console.log(pc.yellow(`  add the shim dir to PATH - run \`osprey shim\` for the exact line`));
      }
    } catch (err) {
      console.log(pc.yellow(`guardrails: skipped (${String((err as Error).message ?? err)})`));
    }
  }

  return plans.some((p) => p.problems.some((x) => x.severity === "error")) ? 1 : 0;
}
