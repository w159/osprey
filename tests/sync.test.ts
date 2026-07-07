import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncSelective, syncWholesale } from "../src/core/links.js";
import { syncTarget } from "../src/core/sync.js";
import { runDoctor } from "../src/core/doctor.js";
import { parseAgentMd, renderCodexAgent, renderCopilotAgent } from "../src/core/render.js";
import { validateWorkspace, emptyRegistry, type Workspace } from "../src/core/workspace.js";
import type { Registry } from "../src/types.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osprey-sync-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function makeWorkspace(): { ws: Workspace; reg: Registry; home: string } {
  const root = path.join(tmp, "workspace");
  const home = path.join(tmp, "home");
  fs.mkdirSync(path.join(root, "assets", "skills", "my-skill"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "assets", "skills", "my-skill", "SKILL.md"),
    "---\nname: my-skill\ndescription: test skill\n---\nbody\n",
  );
  fs.mkdirSync(path.join(root, "assets", "agents"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "assets", "agents", "reviewer.md"),
    "---\nname: reviewer\ndescription: reviews code\ntools: Read, Grep\n---\nReview things.\n",
  );
  fs.mkdirSync(path.join(root, "assets", "commands"), { recursive: true });
  fs.writeFileSync(path.join(root, "assets", "commands", "go.md"), "# go\n");
  fs.mkdirSync(path.join(root, "assets", "mcp"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "assets", "mcp", "mcp.json"),
    JSON.stringify({ mcpServers: { serena: { command: "uvx", args: ["serena"] } } }),
  );
  const ws: Workspace = {
    root,
    config: {
      assetsDir: "assets",
      registryFile: "registry/active.json",
      mcpSource: "assets/mcp/mcp.json",
      mcpMerge: "add-only",
      targets: { claude: { enabled: true, mode: "symlink" } },
    },
  };
  const reg: Registry = {
    ...emptyRegistry(),
    skills: [{ id: "my-skill", source: "skills/my-skill" }],
    agents: [{ id: "reviewer", source: "agents/reviewer.md" }],
    commands: [{ id: "go", source: "commands/go.md" }],
  };
  fs.mkdirSync(path.join(root, "registry"), { recursive: true });
  fs.writeFileSync(path.join(root, "registry", "active.json"), JSON.stringify(reg));
  return { ws, reg, home };
}

describe("syncSelective", () => {
  it("creates selective dir with one link per active asset", () => {
    const { ws } = makeWorkspace();
    const linkDir = path.join(tmp, "home", ".claude", "skills");
    const src = path.join(ws.root, "assets", "skills", "my-skill");
    const plan = syncSelective(ws.root, linkDir, [{ entry: { id: "my-skill", source: "skills/my-skill" }, source: src }], { apply: true, mode: "symlink" });
    expect(plan.action).toBe("setup");
    const link = path.join(linkDir, "my-skill");
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(link)).toBe(fs.realpathSync(src));
    // idempotent
    const plan2 = syncSelective(ws.root, linkDir, [{ entry: { id: "my-skill", source: "skills/my-skill" }, source: src }], { apply: true, mode: "symlink" });
    expect(plan2.action).toBe("ok");
    expect(plan2.toAdd).toHaveLength(0);
  });

  it("skips an active entry whose source was deleted instead of dangling-linking it", () => {
    const { ws } = makeWorkspace();
    const linkDir = path.join(tmp, "home", ".claude", "skills");
    const gone = path.join(ws.root, "assets", "skills", "self-improving"); // never created
    const plan = syncSelective(
      ws.root,
      linkDir,
      [{ entry: { id: "self-improving", source: "skills/self-improving" }, source: gone }],
      { apply: true, mode: "symlink" },
    );
    expect(plan.skipped.map((s) => s.id)).toEqual(["self-improving"]);
    expect(plan.toAdd).toHaveLength(0);
    // no link — dangling or otherwise — was materialized
    expect(fs.existsSync(path.join(linkDir, "self-improving"))).toBe(false);
    expect(fs.lstatSync(path.join(linkDir, "self-improving"), { throwIfNoEntry: false })).toBeUndefined();
  });

  it("removes stale workspace links but leaves user links alone", () => {
    const { ws } = makeWorkspace();
    const linkDir = path.join(tmp, "home", ".claude", "skills");
    fs.mkdirSync(linkDir, { recursive: true });
    const src = path.join(ws.root, "assets", "skills", "my-skill");
    fs.symlinkSync(src, path.join(linkDir, "old-skill")); // stale workspace link
    const userTarget = path.join(tmp, "elsewhere");
    fs.mkdirSync(userTarget);
    fs.symlinkSync(userTarget, path.join(linkDir, "user-thing")); // user's own link
    const plan = syncSelective(ws.root, linkDir, [], { apply: true, mode: "symlink" });
    expect(plan.toRemove).toEqual(["old-skill"]);
    expect(fs.existsSync(path.join(linkDir, "old-skill"))).toBe(false);
    expect(fs.lstatSync(path.join(linkDir, "user-thing")).isSymbolicLink()).toBe(true);
  });

  it("backs up a real dir before converting", () => {
    const { ws } = makeWorkspace();
    const linkDir = path.join(tmp, "home", ".claude", "skills");
    fs.mkdirSync(linkDir, { recursive: true });
    fs.symlinkSync(path.join(ws.root, "assets", "skills"), path.join(tmp, "wholesale-src")); // noise
    const wholesale = path.join(tmp, "home", ".claude", "agents");
    fs.symlinkSync(path.join(ws.root, "assets", "agents"), wholesale);
    const entry = {
      entry: { id: "reviewer.md", source: "agents/reviewer.md" },
      source: path.join(ws.root, "assets", "agents", "reviewer.md"),
    };
    // guard: empty active set must NOT convert a wholesale symlink
    const guarded = syncSelective(ws.root, wholesale, [], { apply: true, mode: "symlink" });
    expect(guarded.action).toBe("skip");
    expect(fs.lstatSync(wholesale).isSymbolicLink()).toBe(true);

    const plan = syncSelective(ws.root, wholesale, [entry], { apply: true, mode: "symlink" });
    expect(plan.action).toBe("convert");
    expect(plan.backup).toMatch(/wholesale-backup-\d+/);
    expect(fs.lstatSync(plan.backup!).isSymbolicLink()).toBe(true);
    expect(fs.statSync(wholesale).isDirectory()).toBe(true);
  });

  it("copy mode copies instead of linking", () => {
    const { ws } = makeWorkspace();
    const linkDir = path.join(tmp, "home", ".claude", "skills");
    const src = path.join(ws.root, "assets", "skills", "my-skill");
    syncSelective(ws.root, linkDir, [{ entry: { id: "my-skill", source: "skills/my-skill" }, source: src }], { apply: true, mode: "copy" });
    const dest = path.join(linkDir, "my-skill");
    expect(fs.lstatSync(dest).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(path.join(dest, "SKILL.md"), "utf-8")).toContain("my-skill");
  });
});

describe("syncWholesale", () => {
  it("creates and is idempotent", () => {
    const { ws } = makeWorkspace();
    const linkDir = path.join(tmp, "home", ".claude", "commands");
    const src = path.join(ws.root, "assets", "commands");
    expect(syncWholesale(linkDir, src, { apply: true, mode: "symlink" }).action).toBe("setup");
    expect(syncWholesale(linkDir, src, { apply: true, mode: "symlink" }).action).toBe("ok");
    expect(fs.realpathSync(linkDir)).toBe(fs.realpathSync(src));
  });
});

describe("syncTarget end-to-end (claude, sandbox home)", () => {
  it("dry-run plans but writes nothing; apply deploys skills+agents+commands+mcp", () => {
    const { ws, reg, home } = makeWorkspace();
    const dry = syncTarget(ws, reg, "claude", { apply: false, homeOverride: home });
    expect(dry.actions.length).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(home, ".claude"))).toBe(false);

    const plan = syncTarget(ws, reg, "claude", { apply: true, homeOverride: home });
    expect(plan.problems.filter((p) => p.severity === "error")).toHaveLength(0);
    expect(fs.lstatSync(path.join(home, ".claude", "skills", "my-skill")).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(home, ".claude", "agents", "reviewer.md")).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(path.join(home, ".claude", "commands"))).toBe(
      fs.realpathSync(path.join(ws.root, "assets", "commands")),
    );
    const mcp = JSON.parse(fs.readFileSync(path.join(home, ".claude", "mcp", "mcp.json"), "utf-8"));
    expect(mcp.mcpServers.serena.command).toBe("uvx");

    // doctor clean afterwards
    const problems = runDoctor(ws, reg, home);
    expect(problems.filter((p) => p.severity === "error")).toHaveLength(0);
  });

  it("codex gets rendered TOML agents, prunes when deactivated", () => {
    const { ws, reg, home } = makeWorkspace();
    ws.config.targets = { codex: { enabled: true, mode: "symlink" } };
    syncTarget(ws, reg, "codex", { apply: true, homeOverride: home });
    const tomlPath = path.join(home, ".codex", "agents", "reviewer.toml");
    const toml = fs.readFileSync(tomlPath, "utf-8");
    expect(toml).toContain('name = "reviewer"');
    expect(toml).toContain("developer_instructions");
    // deactivate -> prune
    const plan = syncTarget(ws, { ...reg, agents: [] }, "codex", { apply: true, homeOverride: home });
    expect(fs.existsSync(tomlPath)).toBe(false);
    expect(plan.actions.some((a) => a.kind === "unlink")).toBe(true);
  });
});

describe("validateWorkspace", () => {
  it("flags duplicates and missing sources", () => {
    const { ws } = makeWorkspace();
    const reg: Registry = {
      ...emptyRegistry(),
      skills: [
        { id: "my-skill", source: "skills/my-skill" },
        { id: "my-skill", source: "skills/my-skill" },
        { id: "ghost", source: "skills/ghost" },
      ],
    };
    const codes = validateWorkspace(ws, reg).map((p) => p.code);
    expect(codes).toContain("duplicate_id");
    expect(codes).toContain("missing_source");
  });
});

describe("agent renderers", () => {
  const md = "---\nname: reviewer\ndescription: reviews code\ntools: Read, Grep\n---\nBody here.\n";
  it("parses frontmatter", () => {
    const parsed = parseAgentMd(md);
    expect(parsed.frontmatter.description).toBe("reviews code");
    expect(parsed.body.trim()).toBe("Body here.");
  });
  it("codex toml escapes and underscores name", () => {
    const out = renderCodexAgent({ id: "code-reviewer", source: "x" }, parseAgentMd(md));
    expect(out).toContain('name = "code_reviewer"');
    expect(out).toContain('sandbox_mode = "workspace-write"');
  });
  it("copilot agent gets title-cased display name", () => {
    const out = renderCopilotAgent({ id: "code-reviewer", source: "x" }, parseAgentMd("---\ndescription: d\n---\nb"));
    expect(out).toContain("name: Code Reviewer");
  });
});
