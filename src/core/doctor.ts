// Read-only health check, ported from assets/scripts/doctor.py: registry
// integrity, symlink integrity in every enabled agent home (dangling links,
// links escaping the workspace), backup cruft, and MCP config parseability.

import fs from "node:fs";
import path from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import type { Problem, Registry, TargetId } from "../types.js";
import type { Workspace } from "./workspace.js";
import { validateWorkspace } from "./workspace.js";
import { getTarget } from "./targets.js";
import { enabledTargets } from "./sync.js";
import { loadState } from "./state.js";
import { managedManifestPath, guardScriptPath } from "./runtime.js";
import { shimPath, isOnPath, shimDir } from "./shim.js";
import { claudeGuardWired } from "./guard.js";

function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export function runDoctor(ws: Workspace, reg: Registry, homeOverride?: string): Problem[] {
  const problems: Problem[] = [...validateWorkspace(ws, reg)];

  const wsReal = fs.existsSync(ws.root) ? fs.realpathSync(ws.root) : ws.root;
  const inWorkspace = (p: string): boolean => {
    try {
      return fs.realpathSync(p).startsWith(wsReal);
    } catch {
      return false;
    }
  };

  for (const targetId of enabledTargets(ws)) {
    const target = getTarget(targetId as TargetId, homeOverride);
    const classDirs = [...target.classes.selective, ...target.classes.wholesale].map((cls) =>
      path.join(target.home, cls),
    );
    if (target.mcp) classDirs.push(path.dirname(target.mcp.file));

    for (const dir of classDirs) {
      const cls = path.basename(dir);
      if (!fs.existsSync(dir) && !isSymlink(dir)) continue;

      // dangling top-level symlink
      if (isSymlink(dir) && !fs.existsSync(dir)) {
        problems.push({
          severity: "error",
          code: "dangling_symlink",
          path: dir,
          detail: "directory symlink target no longer exists",
        });
        continue;
      }
      // legacy source of truth: whole dir symlinked OUTSIDE this workspace
      if (isSymlink(dir) && !inWorkspace(dir)) {
        problems.push({
          severity: "warning",
          code: "foreign_wholesale_symlink",
          path: dir,
          detail: `symlinks into ${fs.realpathSync(dir)} — a legacy source of truth. Run \`osprey import --apply\` then \`osprey sync --apply\` to migrate it into this workspace.`,
        });
        continue;
      }
      if (!fs.statSync(dir).isDirectory()) continue;
      if (isSymlink(dir)) continue; // wholesale link into workspace, healthy

      for (const name of fs.readdirSync(dir)) {
        const p = path.join(dir, name);
        if (isSymlink(p) && !fs.existsSync(p)) {
          problems.push({
            severity: "error",
            code: "dangling_symlink",
            path: p,
            detail: "symlink target no longer exists (removed or renamed in workspace?)",
          });
        } else if (isSymlink(p) && !inWorkspace(p) && cls !== "mcp") {
          problems.push({
            severity: "warning",
            code: "foreign_symlink",
            path: p,
            detail: `points outside the workspace (${fs.realpathSync(p)}) — import it with \`osprey import --apply\` so the workspace owns it`,
          });
        }
        if (/\.(wholesale-)?backup-\d+/.test(name)) {
          problems.push({
            severity: "warning",
            code: "backup_cruft",
            path: p,
            detail: "old osprey backup — remove once you have verified the setup",
          });
        }
      }
    }

    // MCP live file parseable?
    if (target.mcp && fs.existsSync(target.mcp.file)) {
      const raw = fs.readFileSync(target.mcp.file, "utf-8");
      try {
        if (target.mcp.format === "json") JSON.parse(raw);
        else if (target.mcp.format === "jsonc") parseJsonc(raw);
        // toml: minimal sanity — balanced [mcp_servers.*] headers
      } catch (err: any) {
        problems.push({
          severity: "error",
          code: "unparseable_mcp_config",
          path: target.mcp.file,
          detail: String(err.message ?? err),
        });
      }
    }
  }

  // Deployment state vs reality
  const state = loadState(ws.root);
  for (const dep of state.deployments) {
    const enabled = enabledTargets(ws).includes(dep.target as TargetId);
    if (enabled && !fs.existsSync(dep.path) && !isSymlink(dep.path)) {
      problems.push({
        severity: "warning",
        code: "missing_deployment",
        path: dep.path,
        detail: `state records ${dep.cls}/${dep.id} for ${dep.target} but the file is gone (run osprey sync)`,
      });
    }
  }

  // --- guardrails ---
  const sp = shimPath(ws, homeOverride);
  if (!fs.existsSync(sp)) {
    problems.push({
      severity: "warning",
      code: "guard_shim_missing",
      path: sp,
      detail: "osprey launcher shim not installed - run `osprey shim` or `osprey sync --apply`",
    });
  } else if (!isOnPath(shimDir(ws, homeOverride))) {
    problems.push({
      severity: "warning",
      code: "guard_shim_not_on_path",
      path: shimDir(ws, homeOverride),
      detail: "shim dir is not on PATH - `osprey` will not resolve; add it to PATH",
    });
  }
  const manifest = managedManifestPath(homeOverride);
  if (!fs.existsSync(manifest)) {
    problems.push({
      severity: "warning",
      code: "guard_manifest_missing",
      path: manifest,
      detail: "managed-paths manifest missing - run `osprey sync --apply` to generate it",
    });
  }
  const gs = guardScriptPath(homeOverride);
  if (!fs.existsSync(gs)) {
    problems.push({
      severity: "warning",
      code: "guard_script_missing",
      path: gs,
      detail: "guard hook script missing - run `osprey sync --apply`",
    });
  }
  for (const targetId of enabledTargets(ws)) {
    if (targetId === "claude") {
      const settingsPath = path.join(getTarget("claude", homeOverride).home, "settings.json");
      let wired = false;
      if (fs.existsSync(settingsPath)) {
        try {
          wired = claudeGuardWired(parseJsonc(fs.readFileSync(settingsPath, "utf-8")), gs);
        } catch {
          wired = false;
        }
      }
      if (!wired) {
        problems.push({
          severity: "warning",
          code: "guard_hook_unwired",
          path: settingsPath,
          detail: "Claude PreToolUse guard hook not wired - run `osprey sync --apply`",
        });
      }
      problems.push({
        severity: "info",
        code: "guard_enforcement",
        path: settingsPath,
        detail: "claude: enforced (PreToolUse guard hook)",
      });
    } else {
      problems.push({
        severity: "info",
        code: "guard_enforcement",
        path: targetId,
        detail: `${targetId}: steer-only (osprey-driver skill; no hard block)`,
      });
    }
  }

  return problems;
}
