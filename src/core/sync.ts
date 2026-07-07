// The sync orchestrator: project the registry-active asset set into each
// enabled agent home.
//
//   skills    -> selective symlink of the skill dir (SKILL.md is the shared standard)
//   commands  -> wholesale dir symlink (claude/pi) or defaultLinks (codex prompts/,
//                opencode commands/)
//   agents    -> claude-md targets get selective symlinks of the source .md;
//                copilot/codex get RENDERED native files (.agent.md / .toml),
//                tracked in .osprey/state.json so stale renders can be pruned
//   surfaces  -> per-target defaultLinks project rules/, hooks/, plugins/,
//                workflows/, AGENTS.md etc. wholesale; osprey.json extraLinks
//                override; fileFanout links single files into shared folders
//                (VS Code User/prompts/*.instructions.md)
//   mcp       -> canonical mcp.json rendered + merged add-only into live configs

import fs from "node:fs";
import path from "node:path";
import type { Registry, SyncPlan, TargetId, Problem, PlanAction } from "../types.js";
import type { Workspace } from "./workspace.js";
import { entrySource } from "./workspace.js";
import { getTarget } from "./targets.js";
import { syncSelective, syncWholesale } from "./links.js";
import { agentFileName, renderAgentFile } from "./render.js";
import { loadCanonicalMcp, syncMcpToTarget, writeWithBackup } from "./mcp.js";
import { parse as parseJsonc } from "jsonc-parser";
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

  // --- wholesale surface links: built-in defaults + user extraLinks ---
  // Defaults come from the target descriptor (rules/, hooks/, plugins/,
  // AGENTS.md, ...) so a bare osprey.json still projects the full surface.
  // A user extraLink with the same home path overrides its default. Missing
  // default sources are skipped silently (not every workspace carries every
  // surface); missing user-configured sources warn.
  const links = new Map<string, { source: string; userConfigured: boolean }>();
  for (const link of target.defaultLinks) {
    links.set(link.home, {
      source: path.join(ws.root, ws.config.assetsDir, link.source),
      userConfigured: false,
    });
  }
  for (const link of cfg?.extraLinks ?? []) {
    links.set(link.home, { source: path.join(ws.root, link.source), userConfigured: true });
  }
  for (const [home, link] of links) {
    if (!fs.existsSync(link.source)) {
      if (link.userConfigured) {
        problems.push({
          severity: "warning",
          code: "missing_extra_link_source",
          path: link.source,
          detail: `extraLinks source for ${targetId}:${home} does not exist; skipped`,
        });
      }
      continue;
    }
    const res = syncWholesale(path.join(target.home, home), link.source, {
      apply: opts.apply,
      mode,
    });
    actions.push(...res.actions);
  }

  // --- per-file fanout (e.g. VS Code User/prompts/*.instructions.md) ---
  // One link per matching source file into a folder the agent shares with
  // user-authored files; the selective engine prunes only osprey's own links.
  for (const fan of target.fileFanout) {
    const srcDir = path.join(ws.root, ws.config.assetsDir, fan.sourceDir);
    if (!fs.existsSync(srcDir)) continue;
    const entries = fs
      .readdirSync(srcDir)
      .filter((name) => name.endsWith(fan.suffix))
      .sort()
      .map((name) => ({
        entry: { id: name, source: `${fan.sourceDir}/${name}` },
        source: path.join(srcDir, name),
      }));
    if (!entries.length) continue;
    const plan = syncSelective(ws.root, path.join(target.home, fan.homeDir), entries, {
      apply: opts.apply,
      mode,
    });
    actions.push(...plan.actions);
  }

  // --- config-registered instructions (e.g. opencode "instructions" array) ---
  // Some agents load extra instruction files via a config array instead of a
  // scanned directory. Add-only: workspace paths are appended, user entries
  // and unrelated config keys are preserved; the merge runs before the MCP
  // merge so both land in the same file without stepping on each other.
  if (target.instructionsConfig) {
    const ic = target.instructionsConfig;
    const wanted = ic.sources
      .map((g) => path.join(ws.root, ws.config.assetsDir, g))
      // skip sources absent from this workspace (glob -> check its base dir)
      .filter((g) => fs.existsSync(g.includes("*") ? path.dirname(g) : g));
    let existing: Record<string, any> = {};
    if (fs.existsSync(ic.file)) {
      try {
        existing = parseJsonc(fs.readFileSync(ic.file, "utf-8")) ?? {};
      } catch {
        existing = {};
      }
    }
    const current: string[] = Array.isArray(existing[ic.key]) ? existing[ic.key] : [];
    const missing = wanted.filter((w) => !current.includes(w));
    if (missing.length) {
      actions.push({
        kind: "merge-config",
        target: ic.file,
        detail: `${ic.key} += ${missing.join(", ")} (${current.length} user entries preserved)`,
      });
      if (opts.apply) {
        writeWithBackup(
          ic.file,
          JSON.stringify({ ...existing, [ic.key]: [...current, ...missing] }, null, 2) + "\n",
        );
      }
    }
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
