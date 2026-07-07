// `osprey sync [--apply] [--target <id>]` — dry-run by default, like the
// reference setup.py. Prints a per-target plan; only mutates with --apply.

import pc from "picocolors";
import type { SyncPlan, TargetId } from "../types.js";
import type { Workspace } from "../core/workspace.js";
import { loadRegistry } from "../core/workspace.js";
import { syncAll, syncTarget, enabledTargets } from "../core/sync.js";
import { loadState, saveState } from "../core/state.js";
import { headCommit, dirtyPaths, isRepo } from "../core/git.js";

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
  opts: { apply?: boolean; target?: string },
): number {
  const reg = loadRegistry(ws);
  const enabled = enabledTargets(ws);
  if (!enabled.length) {
    console.error("no targets enabled — run `osprey init` first");
    return 1;
  }
  let plans: SyncPlan[];
  if (opts.target) {
    if (!enabled.includes(opts.target as TargetId)) {
      console.error(`target '${opts.target}' is not enabled in osprey.json (enabled: ${enabled.join(", ")})`);
      return 1;
    }
    plans = [syncTarget(ws, reg, opts.target as TargetId, { apply: Boolean(opts.apply) })];
  } else {
    plans = syncAll(ws, reg, { apply: Boolean(opts.apply) });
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
  return plans.some((p) => p.problems.some((x) => x.severity === "error")) ? 1 : 0;
}
