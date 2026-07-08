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
    if (!p) return;
    const abs = path.resolve(p);
    if (abs === wsRoot || abs.startsWith(wsRoot + path.sep)) return;
    prefixes.add(abs);
  };
  // Adds every link's home path under the target's agent-home root, skipping
  // any link with an empty `home` so it can never resolve to the bare root.
  const addLinkHomes = (home: string, links: Array<{ home: string }>): void => {
    for (const link of links) {
      if (!link.home) continue;
      add(path.join(home, link.home));
    }
  };
  for (const id of enabled) {
    const t = getTarget(id as TargetId, homeOverride);
    for (const cls of [...t.classes.selective, ...t.classes.wholesale]) {
      add(path.join(t.home, cls));
    }
    addLinkHomes(t.home, t.defaultLinks);
    addLinkHomes(t.home, ws.config.targets[id]?.extraLinks ?? []);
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

/**
 * The PreToolUse guard hook, POSIX sh. Reads the tool-call JSON on stdin; if the
 * tool is a file mutation whose target sits at or under a managed prefix, it
 * blocks with exit code 2 (Claude PreToolUse "deny", stderr shown to the model).
 * Fails OPEN (exit 0) on a missing manifest, a non-mutating tool, or a path it
 * cannot extract, so it can never lock an agent out of editing. It never runs
 * node: the manifest is a static file. JSON is scraped with sed, matching the
 * repo's existing hook precedent; pathological escaped-quote paths fall through
 * to fail-open, which is acceptable for a guardrail.
 */
export const GUARD_SCRIPT = `#!/bin/sh
# osprey guard - PreToolUse hook (deployed by \`osprey sync --apply\`). Do not edit.
MANIFEST="\${OSPREY_MANAGED_PATHS:-$HOME/.osprey/managed-paths}"
[ -f "$MANIFEST" ] || exit 0

INPUT="$(cat)"

TOOL="$(printf '%s' "$INPUT" | sed -n 's/.*"tool_name"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' | head -1)"
case "$TOOL" in
  Edit|Write|MultiEdit|NotebookEdit) ;;
  *) exit 0 ;;
esac

FP="$(printf '%s' "$INPUT" | sed -n 's/.*"file_path"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' | head -1)"
[ -n "$FP" ] || FP="$(printf '%s' "$INPUT" | sed -n 's/.*"notebook_path"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' | head -1)"
[ -n "$FP" ] || exit 0

while IFS= read -r PREFIX; do
  [ -n "$PREFIX" ] || continue
  case "$FP" in
    "$PREFIX"|"$PREFIX"/*)
      echo "osprey guard: $FP is managed by osprey - do not edit it directly." >&2
      echo "Edit it in your osprey workspace, then run: osprey sync --apply" >&2
      echo "To activate a library asset: osprey add <class> <id> && osprey sync --apply" >&2
      exit 2
      ;;
  esac
done < "$MANIFEST"

exit 0
`;

export function writeGuardScript(homeOverride?: string): string {
  const p = guardScriptPath(homeOverride);
  fs.mkdirSync(runtimeDir(homeOverride), { recursive: true });
  const existing = fs.existsSync(p) ? fs.readFileSync(p, "utf-8") : "";
  if (existing !== GUARD_SCRIPT) {
    fs.writeFileSync(p, GUARD_SCRIPT, "utf-8");
    fs.chmodSync(p, 0o755);
  }
  return p;
}

export const GUARD_MATCHER = "Edit|Write|MultiEdit|NotebookEdit";

interface HookCommand { type: string; command: string; timeout?: number }
interface HookEntry { matcher?: string; hooks: HookCommand[] }

/** True if any PreToolUse entry already runs our guard script. */
export function claudeGuardWired(settings: unknown, scriptPath: string): boolean {
  const s = settings as { hooks?: { PreToolUse?: HookEntry[] } } | null;
  const pre = s?.hooks?.PreToolUse ?? [];
  return pre.some((e) => e.hooks?.some((h) => h.command.includes(scriptPath)));
}

/**
 * Merge the guard PreToolUse hook into ~/.claude/settings.json, add-only: the
 * user's other hooks and settings are preserved, and a second run is a no-op.
 * settings.json is standard JSON (Claude does not read JSONC here), so it is
 * parsed with parseJsonc for tolerance but written as JSON.
 */
export function installClaudeGuardHook(opts: {
  apply: boolean;
  homeOverride?: string;
}): { settingsPath: string; wired: boolean; changed: boolean } {
  const claude = getTarget("claude", opts.homeOverride);
  const settingsPath = path.join(claude.home, "settings.json");
  const scriptPath = guardScriptPath(opts.homeOverride);

  let settings: any = {};
  if (fs.existsSync(settingsPath)) {
    try {
      settings = parseJsonc(fs.readFileSync(settingsPath, "utf-8")) ?? {};
    } catch {
      settings = {};
    }
  }
  const wiredBefore = claudeGuardWired(settings, scriptPath);
  if (wiredBefore) return { settingsPath, wired: true, changed: false };

  if (opts.apply) {
    settings.hooks = settings.hooks ?? {};
    settings.hooks.PreToolUse = settings.hooks.PreToolUse ?? [];
    (settings.hooks.PreToolUse as HookEntry[]).push({
      matcher: GUARD_MATCHER,
      hooks: [{ type: "command", command: `sh ${JSON.stringify(scriptPath)}` }],
    });
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n", "utf-8");
  }
  return { settingsPath, wired: opts.apply, changed: opts.apply };
}

import { installShim, type ShimResult } from "./shim.js";

/** Deploy every guardrail artifact. Called by `osprey sync --apply`. */
export function installGuards(
  ws: Workspace,
  opts: { apply: boolean; homeOverride?: string },
): {
  shim: ShimResult;
  manifestPath: string;
  guardScriptPathValue: string;
  claudeHook: { wired: boolean; changed: boolean };
} {
  const shim = installShim(ws, opts);
  const manifestPath = opts.apply
    ? writeManagedManifest(ws, opts.homeOverride)
    : managedManifestPath(opts.homeOverride);
  const guardScriptPathValue = opts.apply
    ? writeGuardScript(opts.homeOverride)
    : guardScriptPath(opts.homeOverride);
  const enabled = enabledTargets(ws).includes("claude");
  const claudeHook = enabled
    ? (() => {
        const r = installClaudeGuardHook(opts);
        return { wired: r.wired, changed: r.changed };
      })()
    : { wired: false, changed: false };
  return { shim, manifestPath, guardScriptPathValue, claudeHook };
}
