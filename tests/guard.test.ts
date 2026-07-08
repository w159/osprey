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
