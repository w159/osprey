// Local deployment state (.osprey/state.json, untracked). Records every file
// osprey wrote or linked into an agent home so later syncs can remove stale
// deployments safely: a recorded file is only deleted if its content hash still
// matches what osprey wrote (i.e. the user hasn't edited it).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export interface Deployment {
  /**
   * Absolute path to the agent home this deployment was written into (e.g.
   * ~/.codex or a test's homeOverride sandbox). Deployments are scoped by
   * (home, target) so syncing the same workspace root against two different
   * homes — a real home and a verification sandbox, say — can never clobber
   * or prune the other's tracking. Optional on read for backward compat with
   * pre-existing flat-list state.json files; migrateLegacyHome() backfills it.
   */
  home: string;
  target: string;
  cls: string;
  id: string;
  path: string;
  mode: "symlink" | "copy" | "render";
  hash: string | null; // sha256 of written content for render/copy; null for symlink
  syncedAt: string;
}

export interface State {
  deployments: Deployment[];
  /** git snapshot at the last successful `sync --apply` — powers out-of-sync detection */
  lastSync?: {
    commit: string | null;
    dirty: string[];
    at: string;
  };
}

function stateFile(root: string): string {
  return path.join(root, ".osprey", "state.json");
}

/**
 * Recover `home` for deployments written before this field existed (or by any
 * path that lost it). Every recordDeployment call site builds `path` as
 * home/cls/<file>, so home is mechanically derivable from the path itself —
 * no guessing, and no risk of misattributing a record to the wrong home.
 */
function migrateLegacyHome(dep: Deployment): Deployment {
  if (dep.home) return dep;
  return { ...dep, home: path.dirname(path.dirname(dep.path)) };
}

export function loadState(root: string): State {
  const p = stateFile(root);
  if (!fs.existsSync(p)) return { deployments: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf-8"));
    const deployments: Deployment[] = (raw.deployments ?? []).map(migrateLegacyHome);
    return { deployments, lastSync: raw.lastSync };
  } catch {
    return { deployments: [] };
  }
}

export function saveState(root: string, state: State): void {
  const p = stateFile(root);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(state, null, 2) + "\n", "utf-8");
}

export function sha256(content: string): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

export function recordDeployment(state: State, dep: Deployment): void {
  state.deployments = state.deployments.filter(
    (d) => !(d.home === dep.home && d.target === dep.target && d.cls === dep.cls && d.id === dep.id),
  );
  state.deployments.push(dep);
}

/** Safe to remove: file untouched since osprey wrote it. */
export function safeToRemove(dep: Deployment): boolean {
  if (!fs.existsSync(dep.path)) return false;
  if (dep.mode === "symlink") {
    try {
      return fs.lstatSync(dep.path).isSymbolicLink();
    } catch {
      return false;
    }
  }
  if (dep.hash == null) return false;
  try {
    return sha256(fs.readFileSync(dep.path, "utf-8")) === dep.hash;
  } catch {
    return false;
  }
}

/**
 * Ground truth for "is anything still there at all" — checked via lstat, not
 * existsSync, so a dangling symlink still counts as present (it needs a real
 * unlink, not silent bookkeeping removal). Used to decide whether a state.json
 * record reflects reality before trusting it: an active id whose file is gone
 * needs re-deploying, and a deactivated id whose file is already gone is
 * stale bookkeeping that should be garbage-collected rather than left to rot
 * (and rather than being resurrected — it is not active).
 */
export function deploymentExists(depPath: string): boolean {
  try {
    fs.lstatSync(depPath);
    return true;
  } catch {
    return false;
  }
}
