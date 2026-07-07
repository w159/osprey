// Selective symlink engine, ported from assets/scripts/setup.py.
//
// For selective classes (agents/, skills/) the agent home gets a REAL directory
// containing one symlink per registry-active asset pointing into the workspace.
// This keeps token cost down: only curated assets load each session, while the
// full library stays in the repo. Wholesale classes (commands/) get a single
// directory symlink. Pre-existing real dirs are renamed to timestamped backups
// before conversion; everything is dry-run unless apply=true. On filesystems
// where symlinks fail (e.g. Windows without developer mode) copy mode is used.

import fs from "node:fs";
import path from "node:path";
import type { PlanAction, RegistryEntry, SyncMode } from "../types.js";

function ts(): string {
  return String(Math.floor(Date.now() / 1000));
}

function realpathSafe(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function linkOrCopy(src: string, dest: string, mode: SyncMode): void {
  if (mode === "copy") {
    fs.cpSync(src, dest, { recursive: true });
    return;
  }
  const type = fs.statSync(src).isDirectory() ? "dir" : "file";
  try {
    fs.symlinkSync(src, dest, type);
  } catch (err: any) {
    if (process.platform === "win32" && (err.code === "EPERM" || err.code === "EACCES")) {
      fs.cpSync(src, dest, { recursive: true });
      return;
    }
    throw err;
  }
}

export interface SelectivePlan {
  action: "ok" | "setup" | "update" | "convert" | "skip";
  linkDir: string;
  toAdd: RegistryEntry[];
  toRemove: string[];
  backup: string | null;
  reason: string;
  actions: PlanAction[];
  /** Active entries whose source no longer exists on disk; never linked. */
  skipped: Array<{ id: string; source: string }>;
}

/**
 * Plan (and optionally apply) a selective dir: home/<cls> becomes a real dir
 * with one link per active entry. Stale links previously created by osprey
 * (links resolving into workspaceRoot) are removed; anything the user put
 * there by hand is left alone.
 */
export function syncSelective(
  workspaceRoot: string,
  linkDir: string,
  entries: Array<{ entry: RegistryEntry; source: string }>,
  opts: { apply: boolean; mode: SyncMode },
): SelectivePlan {
  const actions: PlanAction[] = [];
  const wsReal = realpathSafe(workspaceRoot) ?? workspaceRoot;
  const plan: SelectivePlan = {
    action: "ok",
    linkDir,
    toAdd: [],
    toRemove: [],
    backup: null,
    reason: "",
    actions,
    skipped: [],
  };

  // A registry entry whose source was deleted must never be linked: symlinkSync
  // succeeds against a missing target and produces a dangling link doctor then
  // flags. Skip and surface it instead, mirroring the rendered-agents path.
  const desired = new Map<string, string>(); // link name -> absolute source
  for (const { entry, source } of entries) {
    const name = path.basename(entry.source);
    if (!fs.existsSync(source)) {
      plan.skipped.push({ id: name, source });
      actions.push({ kind: "noop", target: path.join(linkDir, name), detail: `source missing, skipped -> ${source}` });
      continue;
    }
    desired.set(name, source);
  }

  const exists = fs.existsSync(linkDir) || isSymlink(linkDir);
  const wholesaleIntoWs =
    isSymlink(linkDir) && (realpathSafe(linkDir)?.startsWith(wsReal) ?? false);

  // Safety: converting an existing populated dir/symlink while the active set is
  // empty would hide every asset the agent currently loads. Require a non-empty
  // registry (or a manual backup) before converting.
  if (exists && isSymlink(linkDir) && desired.size === 0) {
    plan.action = "skip";
    plan.reason =
      "active set is empty but a wholesale symlink exists — activate assets (osprey add) before converting, or remove the symlink yourself";
    actions.push({ kind: "noop", target: linkDir, detail: plan.reason });
    return plan;
  }

  if (!exists) {
    plan.action = "setup";
    plan.reason = "no dir present, will create selective dir";
  } else if (isSymlink(linkDir)) {
    plan.action = "convert";
    plan.backup = `${linkDir}.wholesale-backup-${ts()}`;
    plan.reason = wholesaleIntoWs
      ? "wholesale symlink into workspace -> convert to selective dir"
      : `symlink points elsewhere (${realpathSafe(linkDir) ?? "?"}), will replace`;
  } else if (!fs.statSync(linkDir).isDirectory()) {
    plan.action = "convert";
    plan.backup = `${linkDir}.backup-${ts()}`;
    plan.reason = "path is not a directory, will replace";
  }

  // Compute the diff against whatever is currently in the dir.
  const existingLinks = new Map<string, string>(); // name -> resolved target
  if (plan.action === "ok" || plan.action === "update") {
    for (const name of fs.readdirSync(linkDir)) {
      const p = path.join(linkDir, name);
      if (isSymlink(p)) existingLinks.set(name, realpathSafe(p) ?? "");
    }
  }
  for (const [name, source] of desired) {
    const current = existingLinks.get(name);
    if (plan.action !== "ok" && plan.action !== "update") {
      plan.toAdd.push({ id: name, source });
    } else if (current === undefined || current !== realpathSafe(source)) {
      plan.toAdd.push({ id: name, source });
    }
  }
  for (const [name, resolved] of existingLinks) {
    if (!desired.has(name) && resolved.startsWith(wsReal)) plan.toRemove.push(name);
  }
  if (plan.action === "ok" && (plan.toAdd.length || plan.toRemove.length)) {
    plan.action = "update";
    plan.reason = `${plan.toAdd.length} to add, ${plan.toRemove.length} stale to remove`;
  }

  // Record actions for display.
  if (plan.backup) actions.push({ kind: "backup", target: linkDir, detail: `-> ${plan.backup}` });
  for (const e of plan.toAdd)
    actions.push({ kind: opts.mode === "copy" ? "copy" : "symlink", target: path.join(linkDir, e.id), detail: `-> ${e.source}` });
  for (const name of plan.toRemove)
    actions.push({ kind: "unlink", target: path.join(linkDir, name), detail: "stale workspace link" });

  if (!opts.apply || plan.action === "skip") return plan;

  // ---- apply ----
  if (plan.backup) fs.renameSync(linkDir, plan.backup);
  fs.mkdirSync(linkDir, { recursive: true });
  for (const e of plan.toAdd) {
    const dest = path.join(linkDir, e.id);
    if (isSymlink(dest) || fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
    linkOrCopy(e.source, dest, opts.mode);
  }
  for (const name of plan.toRemove) fs.unlinkSync(path.join(linkDir, name));
  return plan;
}

/** Wholesale symlink of a dir or file: home/<name> -> workspace source. */
export function syncWholesale(
  linkDir: string,
  sourceDir: string,
  opts: { apply: boolean; mode: SyncMode },
): { action: "ok" | "setup" | "replace" | "skip"; backup: string | null; actions: PlanAction[] } {
  const actions: PlanAction[] = [];
  if (!fs.existsSync(sourceDir))
    return { action: "skip", backup: null, actions };

  const current = realpathSafe(linkDir);
  const want = realpathSafe(sourceDir) ?? sourceDir;
  if (isSymlink(linkDir) && current === want) return { action: "ok", backup: null, actions };

  let backup: string | null = null;
  let action: "setup" | "replace" = "setup";
  if (fs.existsSync(linkDir) || isSymlink(linkDir)) {
    action = "replace";
    backup = `${linkDir}.backup-${ts()}`;
    actions.push({ kind: "backup", target: linkDir, detail: `-> ${backup}` });
  }
  actions.push({ kind: "symlink", target: linkDir, detail: `-> ${sourceDir}` });

  if (opts.apply) {
    if (backup) fs.renameSync(linkDir, backup);
    fs.mkdirSync(path.dirname(linkDir), { recursive: true });
    const isDir = fs.statSync(sourceDir).isDirectory();
    if (opts.mode === "copy") fs.cpSync(sourceDir, linkDir, { recursive: true });
    else fs.symlinkSync(sourceDir, linkDir, isDir ? "dir" : "file");
  }
  return { action, backup, actions };
}
