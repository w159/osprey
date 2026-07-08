// Home-scope runtime paths for osprey's launcher and guardrails. Distinct from
// the workspace's <root>/.osprey/state.json: these live under the USER's home
// (~/.osprey) so the shim, the managed-paths manifest, and the guard hook are
// found the same way from any agent session regardless of cwd. Every function
// accepts an optional homeOverride so tests relocate them under a sandbox.

import os from "node:os";
import path from "node:path";

export function userHome(homeOverride?: string): string {
  return homeOverride ?? os.homedir();
}

export function runtimeDir(homeOverride?: string): string {
  return path.join(userHome(homeOverride), ".osprey");
}

export function homePointerPath(homeOverride?: string): string {
  return path.join(runtimeDir(homeOverride), "home");
}

export function managedManifestPath(homeOverride?: string): string {
  return path.join(runtimeDir(homeOverride), "managed-paths");
}

export function guardScriptPath(homeOverride?: string): string {
  return path.join(runtimeDir(homeOverride), "guard.sh");
}
