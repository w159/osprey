// The sync orchestrator: project the registry-active asset set into each
// enabled agent home.
//
//   skills   -> selective symlink of the skill dir (SKILL.md is the shared standard)
//   commands -> wholesale dir symlink (claude/pi)
//   agents   -> claude-md targets get selective symlinks of the source .md;
//               copilot/codex get RENDERED native files (.agent.md / .toml),
//               tracked in .osprey/state.json so stale renders can be pruned
//   mcp      -> canonical mcp.json rendered + merged add-only into live configs

import fs from "node:fs";
import path from "node:path";
import type { Registry, SyncPlan, TargetId, Problem, PlanAction } from "../types.js";
import type { Workspace } from "./workspace.js";
import { entrySource } from "./workspace.js";
import { getTarget, type TargetDescriptor } from "./targets.js";
import { syncSelective, syncWholesale } from "./links.js";
import { agentFileName, renderAgentFile } from "./render.js";
import { loadCanonicalMcp, syncMcpToTarget } from "./mcp.js";
import { loadState, saveState, recordDeployment, safeToRemove, sha256 } from "./state.js";

export interface SyncOptions {
  apply: boolean;
  homeOverride?: string; // for tests: relocate all agent homes under a sandbox
}

export function syncTarget(ws: Workspace, reg: Registry, targetId: TargetId, opts: SyncOptions): SyncPlan {
  const target = getTarget(targetId, opts.homeOverride);
  const cfg = ws.config.targets[targetId];
  const mode = cfg?.mode ?? "symlink";
  const actions: PlanAction[] = [];
  const problems: Problem[] = [];
  const state = loadState(ws.root);

  // --- skills / agents via selective links ---
  for (const cls of target.classes.selective) {
    const linkDir = path.join(target.home, cls);
    if (cls === "agents" && target.agentFormat !== "claude-md") continue; // rendered below
    const entries = reg[cls].map((entry) => ({ entry, source: entrySource(ws, entry) }));
    const plan = syncSelective(ws.root, linkDir, entries, { apply: opts.apply, mode });
    actions.push(...plan.actions);
    for (const s of plan.skipped) {
      problems.push({
        severity: "error",
        code: "missing_source",
        path: s.source,
        detail: `active ${cls.slice(0, -1)} ${s.id} source missing — remove it from the registry or restore the file`,
      });
    }
    if (opts.apply) {
      for (const e of plan.toAdd) {
        recordDeployment(state, {
          target: targetId,
          cls,
          id: e.id,
          path: path.join(linkDir, e.id),
          mode: mode === "copy" ? "copy" : "symlink",
          hash: null,
          syncedAt: new Date().toISOString(),
        });
      }
    }
  }

  // --- rendered agents (copilot .agent.md / codex .toml) ---
  if (target.agentFormat && target.agentFormat !== "claude-md") {
    const outDir = path.join(target.home, "agents");
    const desired = new Set<string>();
    for (const entry of reg.agents) {
      const src = entrySource(ws, entry);
      if (!fs.existsSync(src)) {
        problems.push({
          severity: "error",
          code: "missing_source",
          path: src,
          detail: `agent ${entry.id} source missing`,
        });
        continue;
      }
      const fileName = agentFileName(entry.id, target.agentFormat);
      const outPath = path.join(outDir, fileName);
      desired.add(outPath);
      const content = renderAgentFile(entry, src, target.agentFormat);
      const exists = fs.existsSync(outPath) && fs.readFileSync(outPath, "utf-8") === content;
      if (!exists) {
        actions.push({ kind: "write", target: outPath, detail: `render ${target.agentFormat}` });
        if (opts.apply) {
          fs.mkdirSync(outDir, { recursive: true });
          fs.writeFileSync(outPath, content, "utf-8");
        }
      }
      if (opts.apply) {
        recordDeployment(state, {
          target: targetId,
          cls: "agents",
          id: entry.id,
          path: outPath,
          mode: "render",
          hash: sha256(content),
          syncedAt: new Date().toISOString(),
        });
      }
    }
    // prune renders we previously wrote that are no longer active
    for (const dep of state.deployments.filter(
      (d) => d.target === targetId && d.cls === "agents" && d.mode === "render",
    )) {
      if (!desired.has(dep.path) && safeToRemove(dep)) {
        actions.push({ kind: "unlink", target: dep.path, detail: "stale rendered agent" });
        if (opts.apply) {
          fs.rmSync(dep.path);
          state.deployments = state.deployments.filter((d) => d !== dep);
        }
      }
    }
  }

  // --- wholesale commands ---
  for (const cls of target.classes.wholesale) {
    const sourceDir = path.join(ws.root, ws.config.assetsDir, cls);
    const res = syncWholesale(path.join(target.home, cls), sourceDir, { apply: opts.apply, mode });
    actions.push(...res.actions);
  }

  // --- user-configured extra wholesale links (plugins/, hooks/, CLAUDE.md, …) ---
  for (const link of cfg?.extraLinks ?? []) {
    const source = path.join(ws.root, link.source);
    if (!fs.existsSync(source)) {
      problems.push({
        severity: "warning",
        code: "missing_extra_link_source",
        path: source,
        detail: `extraLinks source for ${targetId}:${link.home} does not exist; skipped`,
      });
      continue;
    }
    const res = syncWholesale(path.join(target.home, link.home), source, {
      apply: opts.apply,
      mode,
    });
    actions.push(...res.actions);
  }

  // --- mcp ---
  const mcpSourcePath = path.join(ws.root, ws.config.mcpSource);
  if (target.mcp && fs.existsSync(mcpSourcePath)) {
    const servers = loadCanonicalMcp(mcpSourcePath);
    if (servers.length) {
      const { diff, problems: mcpProblems } = syncMcpToTarget(target, servers, {
        dryRun: !opts.apply,
        addOnly: ws.config.mcpMerge !== "upsert",
      });
      problems.push(...mcpProblems);
      actions.push({
        kind: "merge-mcp",
        target: target.mcp.file,
        detail: `+${diff.added.length} added, ${diff.updated.length} canonical existing, ${diff.preserved.length} user servers preserved${diff.backup ? `, backup: ${diff.backup}` : ""}`,
      });
    }
  }

  if (opts.apply) saveState(ws.root, state);
  return { targetId, actions, problems };
}

export function enabledTargets(ws: Workspace): TargetId[] {
  return (Object.entries(ws.config.targets) as Array<[TargetId, { enabled: boolean }]>)
    .filter(([, cfg]) => cfg.enabled)
    .map(([id]) => id);
}

export function syncAll(ws: Workspace, reg: Registry, opts: SyncOptions): SyncPlan[] {
  return enabledTargets(ws).map((id) => syncTarget(ws, reg, id, opts));
}
