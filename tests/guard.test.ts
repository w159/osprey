import { describe, it, expect } from "vitest";
import path from "node:path";
import {
  userHome,
  runtimeDir,
  homePointerPath,
  managedManifestPath,
  guardScriptPath,
} from "../src/core/runtime.js";
import fs from "node:fs";
import os from "node:os";
import { installShim, shimPath, SHIM_SCRIPT } from "../src/core/shim.js";
import type { Workspace } from "../src/core/workspace.js";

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

  it("includes user-configured extraLinks surfaces in the manifest", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osprey-mp-"));
    const ws = fakeWs(path.join(tmp, "workspace"));
    ws.config.targets.claude.extraLinks = [{ home: "my-surface", source: "assets/my-surface" }];
    fs.mkdirSync(ws.root, { recursive: true });
    const home = path.join(tmp, "home");

    const prefixes = managedPrefixes(ws, home);

    expect(prefixes).toContain(path.join(home, ".claude", "my-surface"));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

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
