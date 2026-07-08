# osprey self-driving + guardrails Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give osprey a stable `osprey` command any coding agent can call, plus a skill + PreToolUse hard-block + doctor drift-check that force agents to change agent-home config only through osprey.

**Architecture:** A home-scope runtime dir `~/.osprey/` holds a launcher pointer, a managed-paths manifest, and a guard shell script. `osprey sync --apply` deploys a launcher shim onto PATH, regenerates the manifest from deployment state + target surfaces, writes the guard script, and merges a PreToolUse hook into `~/.claude/settings.json` (add-only). A synced `osprey-driver` skill teaches agents the workflow; `osprey doctor` verifies the whole chain.

**Tech Stack:** TypeScript (ESM, Node >=18), commander, picocolors, jsonc-parser; vitest; POSIX sh for the deployed shim and guard hook.

## Global Constraints

- Node ESM: all intra-repo imports use the `.js` extension on `.ts` source (e.g. `import { getTarget } from "./targets.js"`). Copy verbatim.
- Tests relocate every home-scope path under a sandbox via a `homeOverride` argument (never touch the real `~`). Every new home-scope path function takes an optional `homeOverride`.
- Two distinct `.osprey/` dirs exist: `<workspace>/.osprey/` (deployment `state.json`, already present) and `<userHome>/.osprey/` (new runtime dir for shim pointer, manifest, guard script). Never conflate them.
- The guard hook and shim are POSIX `sh` and must NOT invoke `node` per call (the shim invokes node; the guard hook must not).
- The guard hook fails OPEN: on missing manifest, unmatched tool, or unparseable input it exits 0. It denies only on a positive prefix match, with exit code 2 (Claude PreToolUse block semantics).
- Enforced target for v1 is Claude Code (PreToolUse via settings.json). All other targets are steer-only; doctor must label the difference. Do not attempt Codex/Copilot/OpenCode hook wiring in this plan.
- Prose (skill copy, comments, docs): U.S.-keyboard characters only. No em/en dashes, no curly quotes.
- Commit after each task.

---

### Task 1: Runtime paths + config field

**Files:**
- Create: `src/core/runtime.ts`
- Modify: `src/types.ts` (add `shimDir?` to `OspreyConfig`, after `mcpMerge`)
- Test: `tests/guard.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `userHome(homeOverride?: string): string`
  - `runtimeDir(homeOverride?: string): string` -> `<userHome>/.osprey`
  - `homePointerPath(homeOverride?: string): string` -> `<runtimeDir>/home`
  - `managedManifestPath(homeOverride?: string): string` -> `<runtimeDir>/managed-paths`
  - `guardScriptPath(homeOverride?: string): string` -> `<runtimeDir>/guard.sh`
  - `OspreyConfig.shimDir?: string`

- [ ] **Step 1: Write the failing test**

Create `tests/guard.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
import path from "node:path";
import {
  userHome,
  runtimeDir,
  homePointerPath,
  managedManifestPath,
  guardScriptPath,
} from "../src/core/runtime.js";

describe("runtime paths", () => {
  it("derives every home-scope path under the override", () => {
    const h = "/sandbox/home";
    expect(userHome(h)).toBe(h);
    expect(runtimeDir(h)).toBe(path.join(h, ".osprey"));
    expect(homePointerPath(h)).toBe(path.join(h, ".osprey", "home"));
    expect(managedManifestPath(h)).toBe(path.join(h, ".osprey", "managed-paths"));
    expect(guardScriptPath(h)).toBe(path.join(h, ".osprey", "guard.sh"));
  });

  it("falls back to os home when no override", () => {
    expect(userHome()).not.toBe("");
    expect(runtimeDir()).toContain(".osprey");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/guard.test.ts`
Expected: FAIL — cannot find module `../src/core/runtime.js`.

- [ ] **Step 3: Write the implementation**

Create `src/core/runtime.ts`:

```typescript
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
```

Modify `src/types.ts` — in the `OspreyConfig` interface, add the field after `mcpMerge`:

```typescript
  /** "add-only" never overwrites existing MCP entries; "upsert" replaces canonical ids. */
  mcpMerge: "add-only" | "upsert";
  /** Directory the `osprey` launcher shim is installed into (default ~/.local/bin). */
  shimDir?: string;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/guard.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Build to confirm types**

Run: `npm run build`
Expected: exit 0, no type errors.

- [ ] **Step 6: Commit**

```bash
git add src/core/runtime.ts src/types.ts tests/guard.test.ts
git commit -m "feat(runtime): home-scope paths + shimDir config field"
```

---

### Task 2: Shim installer

**Files:**
- Create: `src/core/shim.ts`
- Test: `tests/guard.test.ts` (append)

**Interfaces:**
- Consumes: `runtime.ts` (`userHome`, `runtimeDir`, `homePointerPath`), `Workspace`.
- Produces:
  - `SHIM_SCRIPT: string`
  - `shimDir(ws: Workspace, homeOverride?: string): string`
  - `shimPath(ws: Workspace, homeOverride?: string): string`
  - `isOnPath(dir: string): boolean`
  - `installShim(ws: Workspace, opts: { apply: boolean; homeOverride?: string }): { shimPath: string; onPath: boolean; wrote: boolean }`

- [ ] **Step 1: Write the failing test**

Append to `tests/guard.test.ts`:

```typescript
import fs from "node:fs";
import os from "node:os";
import { installShim, shimPath, SHIM_SCRIPT } from "../src/core/shim.js";
import type { Workspace } from "../src/core/workspace.js";

function fakeWs(root: string): Workspace {
  return {
    root,
    config: {
      assetsDir: "assets",
      registryFile: "registry/active.json",
      mcpSource: "assets/mcp/mcp.json",
      mcpMerge: "add-only",
      targets: { claude: { enabled: true, mode: "symlink" } },
    },
  };
}

describe("installShim", () => {
  it("writes an executable shim and a pointer to the workspace root", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osprey-shim-"));
    const ws = fakeWs(path.join(tmp, "workspace"));
    const home = path.join(tmp, "home");
    const res = installShim(ws, { apply: true, homeOverride: home });

    expect(res.shimPath).toBe(path.join(home, ".local", "bin", "osprey"));
    expect(fs.readFileSync(res.shimPath, "utf-8")).toBe(SHIM_SCRIPT);
    expect(fs.statSync(res.shimPath).mode & 0o111).toBeTruthy(); // executable
    expect(fs.readFileSync(path.join(home, ".osprey", "home"), "utf-8").trim()).toBe(ws.root);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("dry-run writes nothing but reports the path", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osprey-shim-"));
    const ws = fakeWs(path.join(tmp, "workspace"));
    const home = path.join(tmp, "home");
    const res = installShim(ws, { apply: false, homeOverride: home });
    expect(res.wrote).toBe(false);
    expect(fs.existsSync(res.shimPath)).toBe(false);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("honors a configured shimDir", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osprey-shim-"));
    const ws = fakeWs(path.join(tmp, "workspace"));
    ws.config.shimDir = "~/bin";
    const home = path.join(tmp, "home");
    expect(shimPath(ws, home)).toBe(path.join(home, "bin", "osprey"));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/guard.test.ts`
Expected: FAIL — cannot find module `../src/core/shim.js`.

- [ ] **Step 3: Write the implementation**

Create `src/core/shim.ts`:

```typescript
// The `osprey` launcher shim. `osprey sync --apply` (and `osprey shim`) write a
// tiny POSIX-sh launcher onto PATH that resolves the workspace from the pointer
// file ~/.osprey/home and execs the built CLI. This gives every coding agent a
// stable `osprey` command instead of `node dist/cli.js`, and keeps working if
// the clone moves (re-run to rewrite the pointer).

import fs from "node:fs";
import path from "node:path";
import { userHome, runtimeDir, homePointerPath } from "./runtime.js";
import type { Workspace } from "./workspace.js";

export const SHIM_SCRIPT = `#!/bin/sh
# osprey launcher (deployed by \`osprey shim\`). Resolves the workspace from the
# pointer file so \`osprey\` works from any directory. Do not edit by hand.
POINTER="\${OSPREY_HOME_POINTER:-$HOME/.osprey/home}"
if [ ! -f "$POINTER" ]; then
  echo "osprey: no workspace pointer at $POINTER - run \\\`osprey shim\\\` from your osprey repo" >&2
  exit 1
fi
OSPREY_HOME="$(cat "$POINTER")"
exec node "$OSPREY_HOME/dist/cli.js" "$@"
`;

export function shimDir(ws: Workspace, homeOverride?: string): string {
  const configured = ws.config.shimDir;
  if (configured) {
    return configured.startsWith("~/")
      ? path.join(userHome(homeOverride), configured.slice(2))
      : configured;
  }
  return path.join(userHome(homeOverride), ".local", "bin");
}

export function shimPath(ws: Workspace, homeOverride?: string): string {
  return path.join(shimDir(ws, homeOverride), "osprey");
}

export function isOnPath(dir: string): boolean {
  const parts = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const want = path.resolve(dir);
  return parts.some((p) => path.resolve(p) === want);
}

export interface ShimResult {
  shimPath: string;
  onPath: boolean;
  wrote: boolean;
}

export function installShim(
  ws: Workspace,
  opts: { apply: boolean; homeOverride?: string },
): ShimResult {
  const dir = shimDir(ws, opts.homeOverride);
  const sp = path.join(dir, "osprey");
  const onPath = isOnPath(dir);
  let wrote = false;
  if (opts.apply) {
    fs.mkdirSync(runtimeDir(opts.homeOverride), { recursive: true });
    fs.writeFileSync(homePointerPath(opts.homeOverride), ws.root + "\n", "utf-8");
    fs.mkdirSync(dir, { recursive: true });
    const existing = fs.existsSync(sp) ? fs.readFileSync(sp, "utf-8") : "";
    if (existing !== SHIM_SCRIPT) {
      fs.writeFileSync(sp, SHIM_SCRIPT, "utf-8");
      fs.chmodSync(sp, 0o755);
      wrote = true;
    }
  }
  return { shimPath: sp, onPath, wrote };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/guard.test.ts`
Expected: PASS (all shim tests green).

- [ ] **Step 5: Commit**

```bash
git add src/core/shim.ts tests/guard.test.ts
git commit -m "feat(shim): install a stable osprey launcher onto PATH"
```

---

### Task 3: Managed-paths manifest

**Files:**
- Create: `src/core/guard.ts`
- Test: `tests/guard.test.ts` (append)

**Interfaces:**
- Consumes: `getTarget` (targets.ts), `enabledTargets` (sync.ts), `loadState` (state.ts), `managedManifestPath` (runtime.ts), `Workspace`, `TargetId`.
- Produces:
  - `managedPrefixes(ws: Workspace, homeOverride?: string): string[]`
  - `writeManagedManifest(ws: Workspace, homeOverride?: string): string`

- [ ] **Step 1: Write the failing test**

Append to `tests/guard.test.ts`:

```typescript
import { managedPrefixes } from "../src/core/guard.js";

describe("managedPrefixes", () => {
  it("lists agent-home surfaces but never the workspace or home root", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osprey-mp-"));
    const ws = fakeWs(path.join(tmp, "workspace"));
    fs.mkdirSync(ws.root, { recursive: true });
    const home = path.join(tmp, "home");

    const prefixes = managedPrefixes(ws, home);

    // claude skills dir and CLAUDE.md are managed
    expect(prefixes).toContain(path.join(home, ".claude", "skills"));
    expect(prefixes).toContain(path.join(home, ".claude", "CLAUDE.md"));
    // the agent-home root itself is NOT a prefix (would block settings.json)
    expect(prefixes).not.toContain(path.join(home, ".claude"));
    // the workspace is never blocked
    expect(prefixes.some((p) => p.startsWith(ws.root))).toBe(false);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/guard.test.ts`
Expected: FAIL — cannot find module `../src/core/guard.js`.

- [ ] **Step 3: Write the implementation**

Create `src/core/guard.ts`:

```typescript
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/guard.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/guard.ts tests/guard.test.ts
git commit -m "feat(guard): compute + write the managed-paths manifest"
```

---

### Task 4: Guard shell script + its behavior test

**Files:**
- Modify: `src/core/guard.ts` (add `GUARD_SCRIPT`, `writeGuardScript`)
- Test: `tests/guard.test.ts` (append — drives the real shell script)

**Interfaces:**
- Consumes: `guardScriptPath`, `runtimeDir` (runtime.ts).
- Produces:
  - `GUARD_SCRIPT: string`
  - `writeGuardScript(homeOverride?: string): string` (returns the written path)

- [ ] **Step 1: Write the failing test**

Append to `tests/guard.test.ts`:

```typescript
import { execFileSync } from "node:child_process";
import { writeGuardScript } from "../src/core/guard.js";

function runGuard(scriptPath: string, manifestPath: string, input: object): number {
  try {
    execFileSync("sh", [scriptPath], {
      input: JSON.stringify(input),
      env: { ...process.env, OSPREY_MANAGED_PATHS: manifestPath, HOME: process.env.HOME ?? "" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    return 0;
  } catch (e: any) {
    return e.status ?? 1;
  }
}

describe("guard shell script", () => {
  it("denies an Edit under a managed prefix and allows one outside it", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osprey-gs-"));
    const home = path.join(tmp, "home");
    const scriptPath = writeGuardScript(home);
    const manifest = path.join(tmp, "managed-paths");
    const managedDir = path.join(home, ".claude", "skills");
    fs.writeFileSync(manifest, managedDir + "\n");

    // under prefix -> deny (exit 2)
    expect(
      runGuard(scriptPath, manifest, {
        tool_name: "Edit",
        tool_input: { file_path: path.join(managedDir, "foo", "SKILL.md") },
      }),
    ).toBe(2);

    // outside prefix -> allow (exit 0)
    expect(
      runGuard(scriptPath, manifest, {
        tool_name: "Edit",
        tool_input: { file_path: path.join(tmp, "project", "app.ts") },
      }),
    ).toBe(0);

    // non-edit tool -> allow
    expect(
      runGuard(scriptPath, manifest, {
        tool_name: "Read",
        tool_input: { file_path: path.join(managedDir, "foo", "SKILL.md") },
      }),
    ).toBe(0);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("fails open when the manifest is missing", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osprey-gs-"));
    const scriptPath = writeGuardScript(path.join(tmp, "home"));
    expect(
      runGuard(scriptPath, path.join(tmp, "does-not-exist"), {
        tool_name: "Edit",
        tool_input: { file_path: "/anything" },
      }),
    ).toBe(0);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/guard.test.ts`
Expected: FAIL — `writeGuardScript` is not exported.

- [ ] **Step 3: Write the implementation**

Append to `src/core/guard.ts`:

```typescript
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/guard.test.ts`
Expected: PASS (deny=2, allow=0, non-edit=0, missing-manifest=0).

- [ ] **Step 5: Commit**

```bash
git add src/core/guard.ts tests/guard.test.ts
git commit -m "feat(guard): PreToolUse shell hook that blocks managed-path edits"
```

---

### Task 5: Wire the guard hook into Claude settings.json (add-only)

**Files:**
- Modify: `src/core/guard.ts` (add `GUARD_MATCHER`, `installClaudeGuardHook`, `claudeGuardWired`)
- Test: `tests/guard.test.ts` (append)

**Interfaces:**
- Consumes: `getTarget` (targets.ts), `guardScriptPath` (runtime.ts).
- Produces:
  - `GUARD_MATCHER = "Edit|Write|MultiEdit|NotebookEdit"`
  - `claudeGuardWired(settings: unknown, scriptPath: string): boolean`
  - `installClaudeGuardHook(opts: { apply: boolean; homeOverride?: string }): { settingsPath: string; wired: boolean; changed: boolean }`

- [ ] **Step 1: Write the failing test**

Append to `tests/guard.test.ts`:

```typescript
import { installClaudeGuardHook, claudeGuardWired } from "../src/core/guard.js";

describe("installClaudeGuardHook", () => {
  it("adds a PreToolUse entry, preserves existing hooks, and is idempotent", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osprey-hook-"));
    const home = path.join(tmp, "home");
    const settingsPath = path.join(home, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    // pre-existing unrelated hook the user owns
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: { PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "echo hi" }] }] },
      }),
    );

    const res = installClaudeGuardHook({ apply: true, homeOverride: home });
    expect(res.changed).toBe(true);
    expect(res.wired).toBe(true);

    const after = JSON.parse(fs.readFileSync(settingsPath, "utf-8"));
    // user's PostToolUse survives
    expect(after.hooks.PostToolUse[0].hooks[0].command).toBe("echo hi");
    // guard PreToolUse present
    expect(claudeGuardWired(after, path.join(home, ".osprey", "guard.sh"))).toBe(true);

    // second run makes no change
    const again = installClaudeGuardHook({ apply: true, homeOverride: home });
    expect(again.changed).toBe(false);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/guard.test.ts`
Expected: FAIL — `installClaudeGuardHook` not exported.

- [ ] **Step 3: Write the implementation**

Append to `src/core/guard.ts`:

```typescript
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/guard.test.ts`
Expected: PASS (change=true, user hook preserved, second run change=false).

- [ ] **Step 5: Commit**

```bash
git add src/core/guard.ts tests/guard.test.ts
git commit -m "feat(guard): add-only PreToolUse wiring into Claude settings.json"
```

---

### Task 6: Orchestrate + wire into `osprey sync --apply` and the `osprey shim` command

**Files:**
- Modify: `src/core/guard.ts` (add `installGuards`)
- Create: `src/commands/shim.ts`
- Modify: `src/commands/sync.ts` (call `installGuards` on apply; print summary)
- Modify: `src/cli.ts` (register `shim` command)
- Test: `tests/sync.test.ts` (append — end-to-end via `syncCommand` with homeOverride)

**Interfaces:**
- Consumes: `installShim` (shim.ts), `writeManagedManifest`, `writeGuardScript`, `installClaudeGuardHook` (guard.ts), `Workspace`.
- Produces:
  - `installGuards(ws: Workspace, opts: { apply: boolean; homeOverride?: string }): { shim: ShimResult; manifestPath: string; guardScriptPath: string; claudeHook: { wired: boolean; changed: boolean } }`
  - `shimCommand(ws: Workspace, opts?: { homeOverride?: string }): number`

- [ ] **Step 1: Write the failing test**

Append to `tests/sync.test.ts`:

```typescript
import { installGuards } from "../src/core/guard.js";
import { managedManifestPath, guardScriptPath, homePointerPath } from "../src/core/runtime.js";
import { shimPath } from "../src/core/shim.js";

describe("sync deploys guardrails", () => {
  it("writes shim, pointer, manifest, guard script and wires Claude on apply", () => {
    const { ws, home } = makeWorkspace();
    const runtimeHome = path.join(tmp, "runtime-home");

    const res = installGuards(ws, { apply: true, homeOverride: runtimeHome });

    expect(fs.existsSync(shimPath(ws, runtimeHome))).toBe(true);
    expect(fs.readFileSync(homePointerPath(runtimeHome), "utf-8").trim()).toBe(ws.root);
    const manifest = fs.readFileSync(managedManifestPath(runtimeHome), "utf-8");
    expect(manifest).toContain(path.join(runtimeHome, ".claude", "skills"));
    expect(fs.existsSync(guardScriptPath(runtimeHome))).toBe(true);
    expect(res.claudeHook.wired).toBe(true);
    expect(fs.existsSync(path.join(runtimeHome, ".claude", "settings.json"))).toBe(true);
  });
});
```

Note: `makeWorkspace()` already returns `{ ws, reg, home }`; the guardrails install uses its own `homeOverride` so it does not collide with the sync `home`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/sync.test.ts`
Expected: FAIL — `installGuards` not exported.

- [ ] **Step 3: Write `installGuards`**

Append to `src/core/guard.ts`:

```typescript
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
```

- [ ] **Step 4: Write the `shim` command**

Create `src/commands/shim.ts`:

```typescript
// `osprey shim` - (re)install the launcher and print its PATH status.

import pc from "picocolors";
import type { Workspace } from "../core/workspace.js";
import { installShim, shimDir } from "../core/shim.js";

export function shimCommand(ws: Workspace, opts?: { homeOverride?: string }): number {
  const res = installShim(ws, { apply: true, homeOverride: opts?.homeOverride });
  console.log(pc.green(`✓ shim installed: ${res.shimPath}`));
  if (!res.onPath) {
    console.log(
      pc.yellow(
        `  ${shimDir(ws, opts?.homeOverride)} is not on your PATH. Add it:\n` +
          `    export PATH="${shimDir(ws, opts?.homeOverride)}:$PATH"`,
      ),
    );
  }
  return 0;
}
```

- [ ] **Step 5: Wire into `syncCommand`**

In `src/commands/sync.ts`, add the import near the other core imports:

```typescript
import { installGuards } from "../core/guard.js";
```

Then, inside `syncCommand`, immediately AFTER the `if (opts.apply && isRepo(ws.root)) { ... }` block and BEFORE `return plans.some(...)`, insert:

```typescript
  // Deploy/refresh guardrails so agents are steered + blocked through osprey.
  if (opts.apply) {
    try {
      const g = installGuards(ws, { apply: true, homeOverride: opts.homeOverride });
      console.log(
        pc.dim(
          `guardrails: shim ${g.shim.wrote ? "installed" : "current"}` +
            `${g.shim.onPath ? "" : " (not on PATH)"}, manifest refreshed, ` +
            `claude hook ${g.claudeHook.wired ? "wired" : "skipped"}`,
        ),
      );
      if (!g.shim.onPath) {
        console.log(pc.yellow(`  add the shim dir to PATH — run \`osprey shim\` for the exact line`));
      }
    } catch (err) {
      console.log(pc.yellow(`guardrails: skipped (${String((err as Error).message ?? err)})`));
    }
  }
```

- [ ] **Step 6: Register the CLI command**

In `src/cli.ts`, add the import beside the others:

```typescript
import { shimCommand } from "./commands/shim.js";
```

Then add the command registration after the `update` command block:

```typescript
program
  .command("shim")
  .description("(re)install the `osprey` launcher onto PATH and show its status")
  .action(() => {
    process.exitCode = shimCommand(requireWorkspace());
  });
```

- [ ] **Step 7: Run tests + build**

Run: `npm run build && npx vitest run`
Expected: PASS — all suites green, no type errors.

- [ ] **Step 8: Manual smoke check**

Run: `node dist/cli.js sync --apply`
Expected: normal sync output plus a `guardrails:` line; `~/.osprey/managed-paths`, `~/.osprey/guard.sh`, and the shim exist afterward. (This writes to your real home; if you prefer not to, skip and rely on the tests.)

- [ ] **Step 9: Commit**

```bash
git add src/core/guard.ts src/commands/shim.ts src/commands/sync.ts src/cli.ts tests/sync.test.ts
git commit -m "feat(sync): deploy guardrails on apply; add osprey shim command"
```

---

### Task 7: doctor guard section

**Files:**
- Modify: `src/core/doctor.ts` (append guard checks + enforced/steer-only labels)
- Test: `tests/sync.test.ts` (append)

**Interfaces:**
- Consumes: `shimPath`, `isOnPath` (shim.ts), `managedManifestPath`, `guardScriptPath` (runtime.ts), `claudeGuardWired` (guard.ts).
- Produces: new `Problem` codes `guard_shim_missing`, `guard_shim_not_on_path`, `guard_manifest_missing`, `guard_script_missing`, `guard_hook_unwired`, and an `info` line `guard_enforcement` per target.

- [ ] **Step 1: Write the failing test**

Append to `tests/sync.test.ts`:

```typescript
describe("doctor guard section", () => {
  it("flags missing guardrails and passes after installGuards", () => {
    const { ws, reg } = makeWorkspace();
    const rh = path.join(tmp, "doc-home");

    // before install: manifest + guard script missing
    let problems = runDoctor(ws, reg, rh);
    expect(problems.some((p) => p.code === "guard_manifest_missing")).toBe(true);
    expect(problems.some((p) => p.code === "guard_script_missing")).toBe(true);

    // install then re-check
    installGuards(ws, { apply: true, homeOverride: rh });
    problems = runDoctor(ws, reg, rh);
    expect(problems.some((p) => p.code === "guard_manifest_missing")).toBe(false);
    expect(problems.some((p) => p.code === "guard_script_missing")).toBe(false);
    // claude is labeled enforced
    expect(
      problems.some((p) => p.code === "guard_enforcement" && p.detail.includes("claude")),
    ).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/sync.test.ts`
Expected: FAIL — no `guard_manifest_missing` code emitted yet.

- [ ] **Step 3: Write the implementation**

In `src/core/doctor.ts`, add imports beside the existing ones:

```typescript
import { managedManifestPath, guardScriptPath } from "./runtime.js";
import { shimPath, isOnPath, shimDir } from "./shim.js";
import { claudeGuardWired } from "./guard.js";
import { parse as parseJsonc } from "jsonc-parser";
```

(Note: `parse as parseJsonc` is already imported at the top of doctor.ts — do NOT add a second import; reuse the existing one. Add only the runtime/shim/guard imports.)

Then, inside `runDoctor`, immediately BEFORE the final `return problems;`, insert:

```typescript
  // --- guardrails ---
  const sp = shimPath(ws, homeOverride);
  if (!fs.existsSync(sp)) {
    problems.push({
      severity: "warning",
      code: "guard_shim_missing",
      path: sp,
      detail: "osprey launcher shim not installed — run `osprey shim` or `osprey sync --apply`",
    });
  } else if (!isOnPath(shimDir(ws, homeOverride))) {
    problems.push({
      severity: "warning",
      code: "guard_shim_not_on_path",
      path: shimDir(ws, homeOverride),
      detail: "shim dir is not on PATH — `osprey` will not resolve; add it to PATH",
    });
  }
  const manifest = managedManifestPath(homeOverride);
  if (!fs.existsSync(manifest)) {
    problems.push({
      severity: "warning",
      code: "guard_manifest_missing",
      path: manifest,
      detail: "managed-paths manifest missing — run `osprey sync --apply` to generate it",
    });
  }
  const gs = guardScriptPath(homeOverride);
  if (!fs.existsSync(gs)) {
    problems.push({
      severity: "warning",
      code: "guard_script_missing",
      path: gs,
      detail: "guard hook script missing — run `osprey sync --apply`",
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
          detail: "Claude PreToolUse guard hook not wired — run `osprey sync --apply`",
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/sync.test.ts`
Expected: PASS.

- [ ] **Step 5: Full suite + build**

Run: `npm run build && npx vitest run`
Expected: all green.

- [ ] **Step 6: Commit**

```bash
git add src/core/doctor.ts tests/sync.test.ts
git commit -m "feat(doctor): guard section + enforced/steer-only labels"
```

---

### Task 8: `osprey-driver` skill + activate it + docs

**Files:**
- Create: `assets/skills/osprey-driver/SKILL.md`
- Modify: `registry/active.json` (add the skill entry)
- Modify: `README.md` (document the shim, the skill, and the guardrails)
- Modify: `docs/ROADMAP.md` (mark this delivered; note Codex/Copilot enforcement as follow-up)
- Test: `tests/guard.test.ts` (append — asset validity)

**Interfaces:**
- Consumes: nothing new.
- Produces: `assets/skills/osprey-driver/SKILL.md` with YAML frontmatter (`name`, `description`) and the operations manual body.

- [ ] **Step 1: Write the failing test**

Append to `tests/guard.test.ts`:

```typescript
import { fileURLToPath } from "node:url";

describe("osprey-driver skill asset", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const skillMd = path.join(repoRoot, "assets", "skills", "osprey-driver", "SKILL.md");

  it("exists with name + description frontmatter", () => {
    expect(fs.existsSync(skillMd)).toBe(true);
    const body = fs.readFileSync(skillMd, "utf-8");
    expect(body.startsWith("---")).toBe(true);
    expect(/\nname:\s*osprey-driver/.test(body)).toBe(true);
    expect(/\ndescription:\s*\S/.test(body)).toBe(true);
  });

  it("is activated in the registry", () => {
    const reg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "registry", "active.json"), "utf-8"),
    );
    expect(reg.skills.some((e: { id: string }) => e.id === "osprey-driver")).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/guard.test.ts`
Expected: FAIL — SKILL.md does not exist.

- [ ] **Step 3: Create the skill**

Create `assets/skills/osprey-driver/SKILL.md`:

```markdown
---
name: osprey-driver
description: Use whenever you need to add, change, remove, or repair a coding agent's skills, subagents, slash commands, MCP servers, or instruction files. osprey is the single source of truth for every agent home on this machine; make the change in the osprey workspace and run osprey, never hand-edit files under an agent home.
---

# Driving osprey

osprey projects one asset library into every coding agent home (Claude, Codex,
Copilot, OpenCode, Pi, VS Code). Files under those homes are outputs, not
inputs. Editing them directly gives results that are invisible to osprey, differ
between machines, and get reverted on the next sync. Always change the workspace
and let osprey project it.

The command is `osprey` (a launcher on your PATH). If it is not found, run the
built CLI once as `node <workspace>/dist/cli.js shim` to install it.

## The loop for any change

1. Make the change in the osprey WORKSPACE (never in an agent home).
2. `osprey sync --apply`
3. `osprey doctor` and confirm no new findings.

`osprey sync` with no flags is a dry run. Nothing changes until `--apply`.

## Operate assets (activate / deactivate what is live)

- See library vs active: `osprey list` (or `osprey list skills`).
- Activate: `osprey add <class> <id>` then `osprey sync --apply`.
- Deactivate: `osprey remove <class> <id>` then `osprey sync --apply`.
- `<class>` is one of: agents, skills, commands, hooks.

## Author a new asset

Add the source to the library, then activate it. Do not drop files into an agent
home.

- Skill: create `assets/skills/<id>/SKILL.md` with YAML frontmatter containing
  `name` and `description`, then `osprey add skills <id>`.
- Subagent: create `assets/agents/<id>.md` (or `<id>.agent.md`) with `name`,
  `description`, and optional `tools` frontmatter, then `osprey add agents <id>`.
  osprey renders the per-agent formats (Claude .md, Copilot .agent.md, Codex
  .toml) itself.
- Command: create `assets/commands/<id>.md`, then `osprey add commands <id>`.
- Then `osprey sync --apply`.

## Manage MCP servers

Edit the canonical `assets/mcp/mcp.json` only, then `osprey sync --apply`.
osprey renders and merges it add-only into each agent's native config
(`config.toml`, `mcp-config.json`, `opencode.jsonc`, ...). Never edit those
native files by hand; your hand-written servers there are preserved, but new
canonical servers must flow through mcp.json so every agent gets them.

## Diagnose and self-heal

- `osprey doctor` is read-only. Read its findings:
  - `dangling_symlink` / `missing_deployment`: run `osprey sync --apply`.
  - `foreign_symlink` / `foreign_wholesale_symlink`: a legacy source of truth
    lives outside the workspace. `osprey import --apply` then `osprey sync --apply`.
  - `guard_*`: a guardrail is missing. `osprey sync --apply` (or `osprey shim`).
  - `backup_cruft`: old timestamped backups; safe to delete once verified.
- `osprey status` shows detected agents, managed targets, and active counts.

## If the guard blocks you

A PreToolUse block means you tried to edit an osprey-managed path directly. That
is the guardrail working. Do not try to bypass it. Instead make the change in
the workspace and run `osprey sync --apply`, or activate the asset with
`osprey add <class> <id>`.
```

- [ ] **Step 4: Activate in the registry**

In `registry/active.json`, add an entry to the `skills` array (keep it valid JSON; alphabetical placement is nice but not required):

```json
    {
      "id": "osprey-driver",
      "source": "skills/osprey-driver"
    }
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/guard.test.ts`
Expected: PASS (exists + activated).

- [ ] **Step 6: Update README and ROADMAP**

In `README.md`, under the features list, add a bullet:

```markdown
- **Self-driving with guardrails.** `osprey sync --apply` installs an `osprey`
  launcher on your PATH, a synced `osprey-driver` skill that teaches any coding
  agent the osprey workflow, and a Claude PreToolUse hook that blocks direct
  edits to osprey-managed paths so every machine stays consistent. `osprey
  doctor` verifies the chain and labels each agent enforced vs steer-only.
```

In `docs/ROADMAP.md`, add under a delivered/changelog-style heading:

```markdown
## Delivered

- osprey self-driving + guardrails: PATH shim, osprey-driver skill, Claude
  PreToolUse hard-block, doctor guard section.

## Follow-ups

- Extend hard-block enforcement to Codex (~/.codex/hooks.json) and Copilot
  (~/.copilot/hooks/*.json); today they are steer-only.
```

- [ ] **Step 7: Full suite + build**

Run: `npm run build && npx vitest run`
Expected: all green.

- [ ] **Step 8: Commit**

```bash
git add assets/skills/osprey-driver/SKILL.md registry/active.json README.md docs/ROADMAP.md tests/guard.test.ts
git commit -m "feat(skill): osprey-driver operations manual + activate + docs"
```

---

## Self-Review

**Spec coverage:**
- Shim (spec 1): Tasks 1, 2, 6 (config field, installer, `osprey shim` command, sync wiring, PATH warning). Covered.
- osprey-driver skill, all four scopes (spec 2): Task 8 SKILL.md sections operate/author/MCP/diagnose. Covered.
- Guard hook: manifest (spec 3): Task 3; shell script + fail-open + exit 2 (spec 3): Task 4; Claude settings.json add-only wiring (spec 3): Task 5; sync regenerates all (spec data flow): Task 6. Covered.
- doctor guard section + enforced/steer-only labels (spec 4): Task 7. Covered.
- Error handling: shim never fails sync (Task 6 try/catch); guard fails open (Task 4 tests); non-hook agents steer-only labeled (Task 7). Covered.
- Testing (spec): unit manifest/shim/guard-script (Tasks 2-4), integration sync+doctor round trip (Tasks 6-7). Covered.
- Out of scope respected: no chmod read-only, no auto-revert. Confirmed absent.

**Placeholder scan:** No TBD/TODO; every code step shows complete code; every command has expected output. Clear.

**Type consistency:** `homeOverride?: string` threaded through runtime/shim/guard/doctor uniformly. `installShim` returns `{shimPath,onPath,wrote}` (defined Task 2, consumed Task 6). `installGuards` returns `{shim, manifestPath, guardScriptPathValue, claudeHook:{wired,changed}}` (Task 6) — sync.ts reads `g.shim.wrote/onPath` and `g.claudeHook.wired`, which match. `claudeGuardWired(settings, scriptPath)` signature identical in Tasks 5 and 7. `GUARD_MATCHER`, `GUARD_SCRIPT`, `SHIM_SCRIPT` referenced only where defined. doctor reuses the existing `parseJsonc` import (noted). Consistent.
