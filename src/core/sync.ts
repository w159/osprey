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
import { agentFileName, renderAgentFile, looksLikeOspreyRender } from "./render.js";
import { loadCanonicalMcp, syncMcpToTarget, writeWithBackup } from "./mcp.js";
import { parse as parseJsonc } from "jsonc-parser";
import { loadState, saveState, recordDeployment, sha256, deploymentExists } from "./state.js";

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
          home: target.home,
          target: targetId,
          cls,
          id: e.id,
          path: path.join(linkDir, e.id),
          mode: mode === "copy" ? "copy" : "symlink",
          hash: null,
          syncedAt: new Date().toISOString(),
        });
      }
      // Garbage-collect state records for ids no longer in the active set
      // whose file is already gone (either just unlinked by plan.toRemove
      // above, or gone before this sync ever ran — e.g. externally swept, or
      // deactivated back when this cleanup didn't exist yet). Without this,
      // a deactivated skill/agent's stale record lives in state.json forever
      // and `osprey doctor` reports a phantom missing_deployment for content
      // that was never supposed to be there — it must never be resurrected
      // just because a record for it still exists (see deploymentExists).
      const desiredIds = new Set(entries.map(({ entry }) => path.basename(entry.source)));
      state.deployments = state.deployments.filter((d) => {
        if (!(d.home === target.home && d.target === targetId && d.cls === cls)) return true;
        return desiredIds.has(d.id) || deploymentExists(d.path);
      });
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
          home: target.home,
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
    // Converge outDir to exactly the desired set. Scan the real directory
    // rather than only state.deployments: a file whose id is not in `desired`
    // is an orphan BY DEFINITION, so a matching state.json record — proof
    // osprey wrote this exact path — is enough to prune it outright. The
    // record's content hash is irrelevant here: safeToRemove()'s hash-edit
    // safety exists to protect a still-ACTIVE render a user hand-edited (an
    // active id never reaches this loop at all, see `desired.has` above), not
    // to spare an orphan just because someone (or a template change) touched
    // its bytes before it was deactivated. An UNTRACKED file — no state
    // record at all — is pruned only if it carries this format's ownership
    // marker (or, for codex only, the legacy pre-marker structural
    // signature) via looksLikeOspreyRender, so a genuine user-authored file
    // in the same dir is never touched either way.
    if (fs.existsSync(outDir)) {
      for (const fileName of fs.readdirSync(outDir)) {
        const filePath = path.join(outDir, fileName);
        if (desired.has(filePath)) continue;
        const dep = state.deployments.find(
          (d) =>
            d.path === filePath && d.home === target.home && d.target === targetId && d.cls === "agents" && d.mode === "render",
        );
        let prunable: boolean;
        if (dep) {
          prunable = true;
        } else {
          let content: string;
          try {
            content = fs.readFileSync(filePath, "utf-8");
          } catch {
            continue; // not a regular readable file (e.g. a subdirectory) — leave it
          }
          prunable = looksLikeOspreyRender(content, target.agentFormat);
        }
        if (!prunable) continue;
        actions.push({
          kind: "unlink",
          target: filePath,
          detail: dep ? "stale rendered agent" : "orphaned rendered agent (untracked legacy render)",
        });
        if (opts.apply) {
          fs.rmSync(filePath);
          state.deployments = state.deployments.filter((d) => d.path !== filePath);
        }
      }
    }
    // Garbage-collect records for renders no longer desired whose file is
    // ALREADY gone (the loop above only visits filenames the live directory
    // listing still contains, so a render swept — or deactivated — before
    // this cleanup existed is never visited there and would otherwise rot in
    // state.json forever, tripping `osprey doctor`'s missing_deployment
    // check for content that isn't supposed to exist anymore).
    if (opts.apply) {
      state.deployments = state.deployments.filter((d) => {
        if (!(d.home === target.home && d.target === targetId && d.cls === "agents" && d.mode === "render")) return true;
        return desired.has(d.path) || deploymentExists(d.path);
      });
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
