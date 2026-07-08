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
});
