// Local deployment state (.osprey/state.json, untracked). Records every file
// osprey wrote or linked into an agent home so later syncs can remove stale
// deployments safely: a recorded file is only deleted if its content hash still
// matches what osprey wrote (i.e. the user hasn't edited it).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export interface Deployment {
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

export function loadState(root: string): State {
  const p = stateFile(root);
  if (!fs.existsSync(p)) return { deployments: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf-8"));
    return { deployments: raw.deployments ?? [], lastSync: raw.lastSync };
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
    (d) => !(d.target === dep.target && d.cls === dep.cls && d.id === dep.id),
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
