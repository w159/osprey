// `osprey import` engine: pull the user's EXISTING world into the workspace.
//
// Three sources, all read-only until apply:
//   1. Live agent homes (claude/codex/copilot/opencode/pi/vscode):
//      - each home's native MCP config is parsed into the canonical IR and
//        UNIONed (most-complete definition wins; conflicts reported)
//      - each home's asset dirs (agents/skills/commands) are scanned, symlinks
//        resolved to their real sources (e.g. an old workspace like
//        agentic-tools), and the content copied into the assets/ library;
//        whatever is live today becomes the ACTIVE registry set
//   2. Extra workspaces (--from <dir>): library-only ingestion of anything missing
//   3. The library itself: symlinked library entries are materialized into real
//      copies so the repo is self-contained and git-trackable
//
// Dedup is by content hash: identical -> skipped, different -> conflict
// (existing library copy wins; reported, never clobbered).

import fs from "node:fs";
import path from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import type { McpServerIR, Problem, Registry, RegistryEntry, TargetId } from "../types.js";
import type { Workspace } from "./workspace.js";
import { loadRegistry, saveRegistry } from "./workspace.js";
import { detectTargets, type TargetDescriptor } from "./targets.js";
import { parseCanonicalMcp } from "./mcp.js";
import { sha256 } from "./state.js";

// ---------------------------------------------------------------------------
// Native MCP parsers -> IR (per-target shapes, mirroring import_config.py)
// ---------------------------------------------------------------------------

function baseIR(id: string): McpServerIR {
  return {
    id,
    description: "",
    transport: "stdio",
    command: null,
    args: [],
    env: {},
    remote: null,
    toolAllow: ["*"],
    enabled: true,
    targets: { exclude: [] },
  };
}

function remoteIR(ir: McpServerIR, url: string, headers?: Record<string, string>) {
  ir.transport = "http";
  ir.remote = { url, headers: headers ?? {}, bearerTokenEnvVar: null };
}

function parseCopilotNative(obj: any): McpServerIR[] {
  const out: McpServerIR[] = [];
  for (const [id, e] of Object.entries<any>(obj?.mcpServers ?? {})) {
    const ir = baseIR(id);
    if (e.url || e.type === "http" || e.type === "sse") {
      remoteIR(ir, e.url ?? "", e.headers);
    } else {
      ir.command = e.command ?? null;
      ir.args = [...(e.args ?? [])];
      ir.env = { ...(e.env ?? {}) };
    }
    if (Array.isArray(e.tools) && e.tools.length && e.tools[0] !== "*") ir.toolAllow = e.tools;
    if (!ir.command && !ir.remote) continue;
    out.push(ir);
  }
  return out;
}

function parseOpencodeNative(obj: any): McpServerIR[] {
  const out: McpServerIR[] = [];
  for (const [id, e] of Object.entries<any>(obj?.mcp ?? {})) {
    const ir = baseIR(id);
    if (e.type === "remote" || e.url) {
      remoteIR(ir, e.url ?? "", e.headers);
    } else {
      const argv: string[] = Array.isArray(e.command) ? e.command : [e.command].filter(Boolean);
      ir.command = argv[0] ?? null;
      ir.args = argv.slice(1);
      ir.env = { ...(e.environment ?? e.env ?? {}) };
    }
    if (e.enabled === false) ir.enabled = false;
    if (!ir.command && !ir.remote) continue;
    out.push(ir);
  }
  return out;
}

function parseVscodeNative(obj: any): McpServerIR[] {
  const out: McpServerIR[] = [];
  for (const [id, e] of Object.entries<any>(obj?.servers ?? {})) {
    const ir = baseIR(id);
    if (e.url || e.type === "http" || e.type === "sse") {
      remoteIR(ir, e.url ?? "", e.headers);
    } else if (e.command) {
      ir.command = e.command;
      ir.args = [...(e.args ?? [])];
      ir.env = { ...(e.env ?? {}) };
    } else {
      continue; // gallery-managed entry without a runnable definition
    }
    out.push(ir);
  }
  return out;
}

/** Minimal TOML reader for codex config.toml [mcp_servers.*] tables. */
export function parseCodexToml(text: string): McpServerIR[] {
  const servers = new Map<string, McpServerIR>();
  let current: McpServerIR | null = null;
  let sub: "env" | "http_headers" | null = null;
  let pendingArrayKey: string | null = null;

  const headerRe = /^\[mcp_servers\.(?:"((?:[^"\\]|\\.)+)"|([A-Za-z0-9_-]+))(?:\.(env|http_headers))?\]\s*$/;

  const unquote = (v: string): string => {
    v = v.trim();
    if (v.startsWith('"') && v.endsWith('"'))
      return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    return v;
  };

  for (let rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    if (pendingArrayKey && current) {
      if (line.startsWith("]")) {
        pendingArrayKey = null;
      } else {
        const item = unquote(line.replace(/,\s*$/, ""));
        if (item) current.args.push(item);
      }
      continue;
    }

    if (line.startsWith("[")) {
      const m = line.match(headerRe);
      if (m) {
        const id = m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2];
        if (!servers.has(id)) servers.set(id, baseIR(id));
        current = servers.get(id)!;
        sub = (m[3] as "env" | "http_headers" | undefined) ?? null;
      } else {
        current = null;
        sub = null;
      }
      continue;
    }
    if (!current) continue;

    const kv = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const value = kv[2].trim();

    if (sub === "env") {
      current.env[key] = unquote(value);
      continue;
    }
    if (sub === "http_headers") {
      if (!current.remote) remoteIR(current, "");
      current.remote!.headers[key] = unquote(value);
      continue;
    }
    if (key === "command") current.command = unquote(value);
    else if (key === "url") {
      const url = unquote(value);
      if (current.remote) current.remote.url = url;
      else remoteIR(current, url, current.remote ?? undefined);
      current.command = null;
    } else if (key === "bearer_token_env_var") {
      if (!current.remote) remoteIR(current, "");
      current.remote!.bearerTokenEnvVar = unquote(value);
    } else if (key.startsWith("env.")) current.env[key.slice(4)] = unquote(value);
    else if (key === "args") {
      if (value.startsWith("[") && !value.includes("]")) pendingArrayKey = "args";
      else if (value.startsWith("[")) {
        const inner = value.slice(1, value.lastIndexOf("]"));
        current.args = inner
          .split(",")
          .map((s) => unquote(s))
          .filter(Boolean);
      }
    }
    // transport/startup_timeout/etc: not needed for the canonical IR
  }
  // drop tables that never got a runnable definition
  return [...servers.values()].filter((s) => s.command || s.remote?.url);
}

export function parseNativeMcpFile(target: TargetDescriptor): McpServerIR[] {
  if (!target.mcp || !fs.existsSync(target.mcp.file)) return [];
  const raw = fs.readFileSync(target.mcp.file, "utf-8");
  try {
    switch (target.id) {
      case "claude":
      case "pi":
        return parseCanonicalMcp(JSON.parse(raw));
      case "copilot":
        return parseCopilotNative(JSON.parse(raw));
      case "opencode":
        return parseOpencodeNative(parseJsonc(raw));
      case "vscode":
        return parseVscodeNative(JSON.parse(raw));
      case "codex":
        return parseCodexToml(raw);
    }
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Union + canonical rendering
// ---------------------------------------------------------------------------

export interface McpUnion {
  servers: Map<string, McpServerIR>;
  presence: Map<string, TargetId[]>;
  conflicts: Array<{ id: string; homes: TargetId[]; chosen: TargetId }>;
}

function completeness(ir: McpServerIR): number {
  let score = 0;
  if (ir.command) score += 2;
  if (ir.args.length) score += ir.args.length;
  score += Object.keys(ir.env).length * 2;
  if (ir.remote?.url) score += 2;
  score += Object.keys(ir.remote?.headers ?? {}).length;
  if (ir.remote?.bearerTokenEnvVar) score += 1;
  if (ir.description) score += 1;
  return score;
}

function materiallyDiffer(a: McpServerIR, b: McpServerIR): boolean {
  return (
    a.command !== b.command ||
    JSON.stringify(a.args) !== JSON.stringify(b.args) ||
    (a.remote?.url ?? null) !== (b.remote?.url ?? null)
  );
}

export function unionMcp(perHome: Array<[TargetId, McpServerIR[]]>): McpUnion {
  const servers = new Map<string, McpServerIR>();
  const chosenFrom = new Map<string, TargetId>();
  const presence = new Map<string, TargetId[]>();
  const conflicts: McpUnion["conflicts"] = [];
  const conflicted = new Set<string>();

  for (const [home, irs] of perHome) {
    for (const ir of irs) {
      presence.set(ir.id, [...(presence.get(ir.id) ?? []), home]);
      const existing = servers.get(ir.id);
      if (!existing) {
        servers.set(ir.id, ir);
        chosenFrom.set(ir.id, home);
        continue;
      }
      if (materiallyDiffer(existing, ir) && !conflicted.has(ir.id)) conflicted.add(ir.id);
      if (completeness(ir) > completeness(existing)) {
        servers.set(ir.id, ir);
        chosenFrom.set(ir.id, home);
      }
    }
  }
  for (const id of conflicted) {
    conflicts.push({ id, homes: presence.get(id) ?? [], chosen: chosenFrom.get(id)! });
  }
  return { servers, presence, conflicts };
}

/** IR -> canonical (Claude-native) mcp.json entry. */
export function irToCanonical(ir: McpServerIR): Record<string, any> {
  const entry: Record<string, any> = {};
  if (ir.description) entry.description = ir.description;
  if (ir.transport === "stdio") {
    entry.command = ir.command;
    if (ir.args.length) entry.args = ir.args;
    if (Object.keys(ir.env).length) entry.env = ir.env;
  } else {
    entry.url = ir.remote!.url;
    if (Object.keys(ir.remote!.headers).length) entry.headers = ir.remote!.headers;
    if (ir.remote!.bearerTokenEnvVar) entry.bearerTokenEnvVar = ir.remote!.bearerTokenEnvVar;
  }
  if (ir.toolAllow.length && ir.toolAllow[0] !== "*") entry.toolAllow = ir.toolAllow;
  if (!ir.enabled) entry.enabled = false;
  if (ir.targets.exclude.length) entry.targets = { exclude: ir.targets.exclude };
  return entry;
}

// ---------------------------------------------------------------------------
// Asset ingestion
// ---------------------------------------------------------------------------

const CLASSES = ["agents", "skills", "commands", "hooks"] as const;
type Cls = (typeof CLASSES)[number];

function isCruft(name: string): boolean {
  return (
    name.startsWith(".") ||
    name.includes(".backup-") ||
    name.includes(".wholesale-backup-") ||
    name === "__pycache__" ||
    name === "node_modules"
  );
}

function hashPath(p: string): string {
  const st = fs.lstatSync(p);
  if (st.isFile()) return sha256(fs.readFileSync(p, "utf-8"));
  if (!st.isDirectory()) return "other";
  const parts: string[] = [];
  for (const name of fs.readdirSync(p).sort()) {
    if (isCruft(name)) continue;
    parts.push(`${name}:${hashPath(path.join(p, name))}`);
  }
  return sha256(parts.join("\n"));
}

export interface ImportedAsset {
  cls: Cls;
  id: string;
  name: string;
  from: string;
  status: "imported" | "identical" | "conflict" | "replaced" | "materialized";
  activate: boolean;
}

function idFor(cls: Cls, name: string): string {
  if (cls === "agents" || cls === "commands")
    return name.replace(/\.agent\.md$/, "").replace(/\.md$/, "").replace(/\.toml$/, "");
  return name;
}

/**
 * Ingest one asset (file or dir) into assets/<cls>/<name>.
 * Existing identical -> skip; existing different -> conflict (library wins).
 */
function ingest(
  ws: Workspace,
  cls: Cls,
  name: string,
  realSource: string,
  activate: boolean,
  apply: boolean,
  prefer: "ours" | "theirs",
): ImportedAsset {
  const dest = path.join(ws.root, ws.config.assetsDir, cls, name);
  const asset: ImportedAsset = { cls, id: idFor(cls, name), name, from: realSource, status: "imported", activate };
  // a dangling symlink occupies the path but existsSync() is false — replace it
  let destIsDangling = false;
  try {
    destIsDangling = fs.lstatSync(dest).isSymbolicLink() && !fs.existsSync(dest);
  } catch {
    /* nothing at dest */
  }
  if (destIsDangling) {
    if (apply) {
      fs.rmSync(dest);
      fs.cpSync(realSource, dest, { recursive: true, dereference: true });
    }
    return asset;
  }
  const destReal = fs.existsSync(dest) ? fs.realpathSync(dest) : null;
  if (destReal && destReal === fs.realpathSync(realSource)) {
    asset.status = "identical"; // same underlying file (dest may be the source itself)
    return asset;
  }
  if (fs.existsSync(dest)) {
    if (hashPath(dest) === hashPath(realSource)) {
      asset.status = "identical";
      return asset;
    }
    if (prefer === "ours") {
      asset.status = "conflict";
      return asset;
    }
    // prefer=theirs: live source replaces the library copy; keep a backup
    asset.status = "replaced";
    if (apply) {
      fs.renameSync(dest, `${dest}.backup-${Math.floor(Date.now() / 1000)}`);
      fs.cpSync(realSource, dest, { recursive: true, dereference: true });
    }
    return asset;
  }
  if (apply) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(realSource, dest, { recursive: true, dereference: true });
  }
  return asset;
}

/** Scan one live home class dir; returns [name, realSourcePath] pairs. */
function scanLiveClass(dir: string, cls: Cls): Array<[string, string]> {
  if (!fs.existsSync(dir)) return [];
  const out: Array<[string, string]> = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (isCruft(name)) continue;
    const p = path.join(dir, name);
    let real: string;
    try {
      real = fs.realpathSync(p);
    } catch {
      continue; // dangling symlink
    }
    const st = fs.statSync(real);
    if (cls === "skills" || cls === "hooks") {
      if (!st.isDirectory()) continue;
      if (cls === "skills" && !fs.existsSync(path.join(real, "SKILL.md"))) continue;
    } else {
      if (!st.isFile() || !name.endsWith(".md")) continue;
    }
    out.push([name, real]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Claude plugin + marketplace state
// ---------------------------------------------------------------------------

/**
 * Claude's plugin world is state-file driven: installed_plugins.json (which
 * plugins, at what version, from which marketplace) and
 * known_marketplaces.json (where marketplaces come from). The caches under
 * cache/ and marketplaces/ are re-downloadable, so importing the two state
 * files IS importing the plugins.
 */
export interface PluginStateReport {
  /** live ~/.claude/plugins already resolves into this workspace (post-sync) */
  linked: boolean;
  installed: string[];
  marketplaces: string[];
  newPlugins: string[];
  newMarketplaces: string[];
}

function readJsonFile(p: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return null;
  }
}

function readPluginState(dir: string): { installed: any | null; markets: any | null } {
  return {
    installed: readJsonFile(path.join(dir, "installed_plugins.json")),
    markets: readJsonFile(path.join(dir, "known_marketplaces.json")),
  };
}

export function importPluginState(
  ws: Workspace,
  claudeHome: string,
  opts: Pick<ImportOptions, "apply" | "prefer">,
  problems: Problem[],
): PluginStateReport | null {
  const liveDir = path.join(claudeHome, "plugins");
  const wsDir = path.join(ws.root, ws.config.assetsDir, "plugins");
  if (!fs.existsSync(liveDir)) return null;

  let liveReal: string;
  try {
    liveReal = fs.realpathSync(liveDir);
  } catch {
    problems.push({
      severity: "warning",
      code: "dangling_plugins_symlink",
      path: liveDir,
      detail: "live plugins dir is a dangling symlink; run `osprey sync --apply` to relink it",
    });
    return null;
  }
  const wsReal = fs.existsSync(ws.root) ? fs.realpathSync(ws.root) : ws.root;
  const live = readPluginState(liveReal);

  if (liveReal.startsWith(wsReal)) {
    // already served from the workspace — nothing to copy, just report
    return {
      linked: true,
      installed: Object.keys(live.installed?.plugins ?? {}).sort(),
      marketplaces: Object.keys(live.markets ?? {}).sort(),
      newPlugins: [],
      newMarketplaces: [],
    };
  }

  const prefer = opts.prefer ?? "ours";
  const wsState = readPluginState(wsDir);

  // add-only union; prefer=theirs lets the live definition replace ours
  const mergedMarkets: Record<string, any> = { ...(wsState.markets ?? {}) };
  const newMarketplaces: string[] = [];
  for (const [id, def] of Object.entries<any>(live.markets ?? {})) {
    if (!(id in mergedMarkets)) {
      mergedMarkets[id] = def;
      newMarketplaces.push(id);
    } else if (prefer === "theirs") mergedMarkets[id] = def;
  }

  const mergedPlugins: Record<string, any> = { ...(wsState.installed?.plugins ?? {}) };
  const newPlugins: string[] = [];
  for (const [id, def] of Object.entries<any>(live.installed?.plugins ?? {})) {
    if (!(id in mergedPlugins)) {
      mergedPlugins[id] = def;
      newPlugins.push(id);
    } else if (prefer === "theirs") mergedPlugins[id] = def;
  }

  if (opts.apply) {
    fs.mkdirSync(wsDir, { recursive: true });
    if (live.installed || wsState.installed) {
      const version = live.installed?.version ?? wsState.installed?.version ?? 2;
      fs.writeFileSync(
        path.join(wsDir, "installed_plugins.json"),
        JSON.stringify({ version, plugins: mergedPlugins }, null, 2) + "\n",
        "utf-8",
      );
    }
    if (live.markets || wsState.markets) {
      fs.writeFileSync(
        path.join(wsDir, "known_marketplaces.json"),
        JSON.stringify(mergedMarkets, null, 2) + "\n",
        "utf-8",
      );
    }
    // per-plugin enable/disable prefs: take the live copy only when we have none
    const liveCfg = path.join(liveReal, "config.json");
    const wsCfg = path.join(wsDir, "config.json");
    if (fs.existsSync(liveCfg) && !fs.existsSync(wsCfg)) fs.copyFileSync(liveCfg, wsCfg);
  }

  return {
    linked: false,
    installed: Object.keys(mergedPlugins).sort(),
    marketplaces: Object.keys(mergedMarkets).sort(),
    newPlugins: newPlugins.sort(),
    newMarketplaces: newMarketplaces.sort(),
  };
}

export interface ImportReport {
  assets: ImportedAsset[];
  mcp: {
    union: McpUnion;
    newInCanonical: string[];
    canonicalPath: string;
  } | null;
  plugins: PluginStateReport | null;
  activated: Partial<Record<Cls, number>>;
  problems: Problem[];
}

export interface ImportOptions {
  apply: boolean;
  activate: boolean; // live-home assets become registry-active
  fromWorkspaces: string[]; // extra source dirs (e.g. agentic-tools)
  homeOverride?: string;
  targetsFilter?: TargetId[];
  /** on content conflict: keep the library copy (ours) or let the live source replace it (theirs, with backup) */
  prefer?: "ours" | "theirs";
}

export function runImport(ws: Workspace, opts: ImportOptions): ImportReport {
  const report: ImportReport = { assets: [], mcp: null, plugins: null, activated: {}, problems: [] };
  const detected = detectTargets(opts.homeOverride).filter(
    (d) => d.installed && (!opts.targetsFilter || opts.targetsFilter.includes(d.target.id)),
  );

  // --- 1. MCP union from every installed home + existing canonical ---
  const canonicalPath = path.join(ws.root, ws.config.mcpSource);
  const perHome: Array<[TargetId, McpServerIR[]]> = [];
  if (fs.existsSync(canonicalPath)) {
    try {
      // existing canonical goes first so it wins ties
      perHome.push([
        "claude",
        parseCanonicalMcp(JSON.parse(fs.readFileSync(canonicalPath, "utf-8"))),
      ]);
    } catch {
      report.problems.push({
        severity: "warning",
        code: "unparseable_canonical_mcp",
        path: canonicalPath,
        detail: "existing canonical mcp.json could not be parsed; rebuilding from live homes",
      });
    }
  }
  const canonicalIds = new Set(perHome.flatMap(([, irs]) => irs.map((s) => s.id)));
  for (const d of detected) perHome.push([d.target.id, parseNativeMcpFile(d.target)]);
  const union = unionMcp(perHome);
  const newInCanonical = [...union.servers.keys()].filter((id) => !canonicalIds.has(id));
  report.mcp = { union, newInCanonical, canonicalPath };
  if (opts.apply) {
    const mcpServers: Record<string, any> = {};
    for (const [id, ir] of [...union.servers.entries()].sort(([a], [b]) => a.localeCompare(b)))
      mcpServers[id] = irToCanonical(ir);
    fs.mkdirSync(path.dirname(canonicalPath), { recursive: true });
    fs.writeFileSync(canonicalPath, JSON.stringify({ mcpServers }, null, 2) + "\n", "utf-8");
  }

  // --- 1.5 Claude plugin + marketplace state (state files ARE the plugins) ---
  const claude = detected.find((d) => d.target.id === "claude");
  if (claude) {
    report.plugins = importPluginState(ws, claude.target.home, opts, report.problems);
  }

  // --- 2. Live-home assets (symlinks resolved to their real sources) ---
  const wsReal = fs.existsSync(ws.root) ? fs.realpathSync(ws.root) : ws.root;
  const activeByClass = new Map<Cls, Map<string, RegistryEntry>>();
  for (const cls of CLASSES) activeByClass.set(cls, new Map());

  for (const d of detected) {
    for (const cls of [...d.target.classes.selective, ...d.target.classes.wholesale]) {
      for (const [name, real] of scanLiveClass(path.join(d.target.home, cls), cls)) {
        // skip things already served FROM this workspace (previous osprey sync)
        const fromWorkspace = real.startsWith(wsReal);
        const asset = fromWorkspace
          ? ({ cls, id: idFor(cls, name), name, from: real, status: "identical", activate: true } as ImportedAsset)
          : ingest(ws, cls, name, real, true, opts.apply, opts.prefer ?? "ours");
        report.assets.push(asset);
        if (opts.activate && asset.status !== "conflict") {
          activeByClass.get(cls)!.set(asset.id, { id: asset.id, source: `${cls}/${name}` });
        }
        if (asset.status === "conflict") {
          report.problems.push({
            severity: "warning",
            code: "import_conflict",
            path: `${cls}/${name}`,
            detail: `library copy differs from live source ${real} — library kept; diff and reconcile manually`,
          });
        }
      }
    }
  }

  // --- 3. Extra workspaces (library-only) ---
  for (const from of opts.fromWorkspaces) {
    for (const cls of CLASSES) {
      const dir = path.join(from, cls);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir).sort()) {
        if (isCruft(name)) continue;
        const p = path.join(dir, name);
        let real: string;
        try {
          real = fs.realpathSync(p);
        } catch {
          continue;
        }
        if (real.startsWith(wsReal)) continue;
        const st = fs.statSync(real);
        if (cls === "skills" || cls === "hooks") {
          if (!st.isDirectory()) continue;
          // a "skill" without SKILL.md is not loadable anywhere — don't let it
          // shadow (or replace) a valid library copy
          if (cls === "skills" && !fs.existsSync(path.join(real, "SKILL.md"))) continue;
        } else if (!st.isFile() || !name.endsWith(".md")) continue;
        report.assets.push(ingest(ws, cls, name, real, false, opts.apply, opts.prefer ?? "ours"));
      }
    }
  }

  // --- 4. Materialize library symlinks (self-contained repo) ---
  for (const cls of CLASSES) {
    const dir = path.join(ws.root, ws.config.assetsDir, cls);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).sort()) {
      if (isCruft(name)) continue;
      const p = path.join(dir, name);
      if (!fs.lstatSync(p).isSymbolicLink()) continue;
      let real: string;
      try {
        real = fs.realpathSync(p);
      } catch {
        report.problems.push({
          severity: "warning",
          code: "dangling_library_symlink",
          path: p,
          detail: "library entry is a dangling symlink; remove or restore it",
        });
        continue;
      }
      if (opts.apply) {
        fs.rmSync(p);
        fs.cpSync(real, p, { recursive: true, dereference: true });
      }
      report.assets.push({ cls, id: idFor(cls, name), name, from: real, status: "materialized", activate: false });
    }
  }

  // --- 5. Registry activation (validated against the FINAL library state,
  // since step 3 may have changed a copy after step 2 scanned it) ---
  if (opts.activate) {
    const reg: Registry = loadRegistry(ws);
    for (const cls of CLASSES) {
      const live = activeByClass.get(cls)!;
      const have = new Set(reg[cls].map((e) => e.id));
      let added = 0;
      for (const [id, entry] of live) {
        if (have.has(id)) continue;
        const libPath = path.join(ws.root, ws.config.assetsDir, entry.source);
        const valid =
          cls === "skills"
            ? fs.existsSync(path.join(libPath, "SKILL.md"))
            : fs.existsSync(libPath);
        if (!valid) {
          report.problems.push({
            severity: "warning",
            code: "activation_skipped",
            path: entry.source,
            detail: `library copy is not loadable (${cls === "skills" ? "no SKILL.md" : "missing"}); not activated`,
          });
          continue;
        }
        reg[cls].push(entry);
        added++;
      }
      report.activated[cls] = added;
    }
    if (opts.apply) saveRegistry(ws, reg);
  }

  return report;
}
