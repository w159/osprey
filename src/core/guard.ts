// Guardrails: keep coding agents inside the osprey framework. This module
// computes the set of agent-home paths osprey manages (the manifest the guard
// hook reads), deploys the guard shell script, and wires the PreToolUse hook
// into Claude's settings.json. Enforced target for v1 is Claude; other agents
// are steer-only (the osprey-driver skill guides them, nothing blocks them).

import fs from "node:fs";
import path from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import type { Workspace } from "./workspace.js";
import type { TargetId } from "../types.js";
import { getTarget } from "./targets.js";
import { enabledTargets } from "./sync.js";
import { loadState } from "./state.js";
import {
  managedManifestPath,
  guardScriptPath,
  runtimeDir,
} from "./runtime.js";

/**
 * Union of absolute path prefixes osprey manages across enabled targets. A path
 * at or under one of these (and outside the workspace) must go through osprey.
 * The agent-home ROOT is deliberately never a prefix: that would block
 * settings.json and other user-owned files. Only the specific surfaces osprey
 * projects are listed.
 */
export function managedPrefixes(ws: Workspace, homeOverride?: string): string[] {
  const wsRoot = path.resolve(ws.root);
  const prefixes = new Set<string>();
  const enabled = enabledTargets(ws);
  const add = (p: string): void => {
    const abs = path.resolve(p);
    if (abs === wsRoot || abs.startsWith(wsRoot + path.sep)) return;
    prefixes.add(abs);
  };
  for (const id of enabled) {
    const t = getTarget(id as TargetId, homeOverride);
    for (const cls of [...t.classes.selective, ...t.classes.wholesale]) {
      add(path.join(t.home, cls));
    }
    for (const link of t.defaultLinks) add(path.join(t.home, link.home));
    for (const fan of t.fileFanout) add(path.join(t.home, fan.homeDir));
    if (t.mcp && t.mcp.file) add(t.mcp.file);
  }
  for (const dep of loadState(ws.root).deployments) {
    if (enabled.includes(dep.target as TargetId)) add(dep.path);
  }
  return [...prefixes].sort();
}

export function writeManagedManifest(ws: Workspace, homeOverride?: string): string {
  const p = managedManifestPath(homeOverride);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, managedPrefixes(ws, homeOverride).join("\n") + "\n", "utf-8");
  return p;
}
