// Workspace discovery and configuration. A workspace is a directory (usually
// the user's private osprey repo) containing osprey.json, a registry, and an
// assets library. osprey.json and registry/active.json are git-tracked; local
// deployment state lives in .osprey/ (untracked).

import fs from "node:fs";
import path from "node:path";
import type { OspreyConfig, Registry, RegistryEntry, Problem } from "../types.js";
import { KNOWN_TARGETS } from "../types.js";

export const CONFIG_FILE = "osprey.json";

export const DEFAULT_CONFIG: OspreyConfig = {
  assetsDir: "assets",
  registryFile: "registry/active.json",
  mcpSource: "assets/mcp/mcp.json",
  mcpMerge: "add-only",
  targets: {
    claude: { enabled: true, mode: "symlink" },
  },
};

export interface Workspace {
  root: string;
  config: OspreyConfig;
}

/** Walk up from `start` looking for osprey.json. */
export function findWorkspaceRoot(start: string): string | null {
  let p = path.resolve(start);
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(p, CONFIG_FILE))) return p;
    const parent = path.dirname(p);
    if (parent === p) break;
    p = parent;
  }
  return null;
}

export function loadWorkspace(root: string): Workspace {
  const configPath = path.join(root, CONFIG_FILE);
  const raw = JSON.parse(fs.readFileSync(configPath, "utf-8"));
  const config: OspreyConfig = {
    ...DEFAULT_CONFIG,
    ...raw,
    targets: { ...raw.targets },
  };
  return { root, config };
}

export function saveConfig(ws: Workspace): void {
  fs.writeFileSync(
    path.join(ws.root, CONFIG_FILE),
    JSON.stringify(ws.config, null, 2) + "\n",
    "utf-8",
  );
}

const REGISTRY_CLASSES = ["agents", "skills", "commands", "hooks"] as const;

export function emptyRegistry(): Registry {
  return { agents: [], skills: [], commands: [], hooks: [] };
}

export function loadRegistry(ws: Workspace): Registry {
  const p = path.join(ws.root, ws.config.registryFile);
  if (!fs.existsSync(p)) return emptyRegistry();
  const raw = JSON.parse(fs.readFileSync(p, "utf-8"));
  const reg = emptyRegistry();
  for (const cls of REGISTRY_CLASSES) {
    if (Array.isArray(raw[cls])) reg[cls] = raw[cls];
  }
  return reg;
}

export function saveRegistry(ws: Workspace, reg: Registry): void {
  const p = path.join(ws.root, ws.config.registryFile);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(reg, null, 2) + "\n", "utf-8");
}

/** Absolute path of a registry entry's source inside the workspace. */
export function entrySource(ws: Workspace, entry: RegistryEntry): string {
  return path.join(ws.root, ws.config.assetsDir, entry.source);
}

/** Validate registry: unique ids, sources exist, skills have SKILL.md, config sane. */
export function validateWorkspace(ws: Workspace, reg: Registry): Problem[] {
  const problems: Problem[] = [];
  for (const cls of REGISTRY_CLASSES) {
    const seen = new Set<string>();
    for (const entry of reg[cls]) {
      if (!entry.id || !entry.source) {
        problems.push({
          severity: "error",
          code: "malformed_entry",
          path: `${cls}`,
          detail: `entry missing id or source: ${JSON.stringify(entry)}`,
        });
        continue;
      }
      if (seen.has(entry.id)) {
        problems.push({
          severity: "error",
          code: "duplicate_id",
          path: `${cls}/${entry.id}`,
          detail: "duplicate registry id",
        });
      }
      seen.add(entry.id);
      const src = entrySource(ws, entry);
      if (!fs.existsSync(src)) {
        problems.push({
          severity: "error",
          code: "missing_source",
          path: src,
          detail: `active ${cls.replace(/s$/, "")} source does not exist`,
        });
        continue;
      }
      if (cls === "skills" && !fs.existsSync(path.join(src, "SKILL.md"))) {
        problems.push({
          severity: "error",
          code: "missing_skill_md",
          path: src,
          detail: "active skill directory has no SKILL.md",
        });
      }
    }
  }
  for (const id of Object.keys(ws.config.targets)) {
    if (!KNOWN_TARGETS.includes(id as (typeof KNOWN_TARGETS)[number])) {
      problems.push({
        severity: "error",
        code: "unknown_target",
        path: CONFIG_FILE,
        detail: `osprey.json targets.${id} is not a known agent (${KNOWN_TARGETS.join(", ")})`,
      });
    }
  }
  const mcpSource = path.join(ws.root, ws.config.mcpSource);
  if (!fs.existsSync(mcpSource)) {
    problems.push({
      severity: "warning",
      code: "missing_mcp_source",
      path: mcpSource,
      detail: "no canonical mcp.json — MCP sync will be skipped",
    });
  }
  return problems;
}
