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
  // full-surface sources exercised by defaultLinks / fileFanout
  fs.mkdirSync(path.join(root, "assets", "rules"), { recursive: true });
  fs.writeFileSync(path.join(root, "assets", "rules", "security.md"), "# rule\n");
  fs.mkdirSync(path.join(root, "assets", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(root, "assets", "hooks", "on-start.sh"), "#!/bin/sh\n");
  fs.writeFileSync(path.join(root, "assets", "AGENTS.md"), "# shared guidance\n");
  fs.writeFileSync(path.join(root, "assets", "CLAUDE.md"), "# claude guidance\n");
  fs.mkdirSync(path.join(root, "assets", "instructions"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "assets", "instructions", "a11y.instructions.md"),
    "---\napplyTo: '**'\n---\nbe accessible\n",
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

  it("claude gets the full surface: rules, hooks, AGENTS.md, CLAUDE.md via defaultLinks", () => {
    const { ws, reg, home } = makeWorkspace();
    syncTarget(ws, reg, "claude", { apply: true, homeOverride: home });
    for (const [homeName, source] of [
      ["rules", "rules"],
      ["hooks", "hooks"],
      ["AGENTS.md", "AGENTS.md"],
      ["CLAUDE.md", "CLAUDE.md"],
    ]) {
      const link = path.join(home, ".claude", homeName);
      expect(fs.lstatSync(link).isSymbolicLink(), homeName).toBe(true);
      expect(fs.realpathSync(link)).toBe(fs.realpathSync(path.join(ws.root, "assets", source)));
    }
    // sources absent from this workspace (plugins/, workflows/, ...) are skipped silently
    expect(fs.existsSync(path.join(home, ".claude", "plugins"))).toBe(false);
  });

  it("an osprey.json extraLink overrides the built-in default for the same home path", () => {
    const { ws, reg, home } = makeWorkspace();
    fs.mkdirSync(path.join(ws.root, "custom-rules"));
    fs.writeFileSync(path.join(ws.root, "custom-rules", "mine.md"), "# mine\n");
    ws.config.targets.claude!.extraLinks = [{ home: "rules", source: "custom-rules" }];
    syncTarget(ws, reg, "claude", { apply: true, homeOverride: home });
    expect(fs.realpathSync(path.join(home, ".claude", "rules"))).toBe(
      fs.realpathSync(path.join(ws.root, "custom-rules")),
    );
  });

  it("codex gets prompts (commands), hooks, AGENTS.md, and skills", () => {
    const { ws, reg, home } = makeWorkspace();
    ws.config.targets = { codex: { enabled: true, mode: "symlink" } };
    syncTarget(ws, reg, "codex", { apply: true, homeOverride: home });
    expect(fs.realpathSync(path.join(home, ".codex", "prompts"))).toBe(
      fs.realpathSync(path.join(ws.root, "assets", "commands")),
    );
    expect(fs.realpathSync(path.join(home, ".codex", "hooks"))).toBe(
      fs.realpathSync(path.join(ws.root, "assets", "hooks")),
    );
    expect(fs.realpathSync(path.join(home, ".codex", "AGENTS.md"))).toBe(
      fs.realpathSync(path.join(ws.root, "assets", "AGENTS.md")),
    );
    expect(fs.lstatSync(path.join(home, ".codex", "skills", "my-skill")).isSymbolicLink()).toBe(true);
    // markdown rules are never linked into ~/.codex/rules (Starlark execpolicy)
    expect(fs.existsSync(path.join(home, ".codex", "rules"))).toBe(false);
  });

  it("copilot gets copilot-instructions.md, the instructions dir, and per-file json hooks", () => {
    const { ws, reg, home } = makeWorkspace();
    ws.config.targets = { copilot: { enabled: true, mode: "symlink" } };
    // hooks fanout only links *.json; the user's own hook file must survive
    fs.writeFileSync(path.join(ws.root, "assets", "hooks", "notify.json"), "{\"version\":1}\n");
    const hooksDir = path.join(home, ".copilot", "hooks");
    fs.mkdirSync(hooksDir, { recursive: true });
    fs.writeFileSync(path.join(hooksDir, "user-own.json"), "{\"version\":1}\n");
    syncTarget(ws, reg, "copilot", { apply: true, homeOverride: home });
    expect(fs.realpathSync(path.join(home, ".copilot", "copilot-instructions.md"))).toBe(
      fs.realpathSync(path.join(ws.root, "assets", "AGENTS.md")),
    );
    expect(fs.realpathSync(path.join(home, ".copilot", "instructions"))).toBe(
      fs.realpathSync(path.join(ws.root, "assets", "instructions")),
    );
    expect(fs.lstatSync(path.join(home, ".copilot", "skills", "my-skill")).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(hooksDir, "notify.json")).isSymbolicLink()).toBe(true);
    // shell scripts are not copilot hook configs and are not fanned out
    expect(fs.existsSync(path.join(hooksDir, "on-start.sh"))).toBe(false);
    expect(fs.readFileSync(path.join(hooksDir, "user-own.json"), "utf-8")).toBe("{\"version\":1}\n");
  });

  it("opencode gets agents, skills, commands, AGENTS.md, and rules via the instructions array", () => {
    const { ws, reg, home } = makeWorkspace();
    ws.config.targets = { opencode: { enabled: true, mode: "symlink" } };
    const oc = path.join(home, ".config", "opencode");
    // pre-existing user config: entries and unrelated keys must be preserved
    fs.mkdirSync(oc, { recursive: true });
    fs.writeFileSync(
      path.join(oc, "opencode.jsonc"),
      JSON.stringify({ theme: "dark", instructions: ["~/my-notes.md"] }, null, 2),
    );
    syncTarget(ws, reg, "opencode", { apply: true, homeOverride: home });
    expect(fs.lstatSync(path.join(oc, "agents", "reviewer.md")).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(oc, "skills", "my-skill")).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(path.join(oc, "commands"))).toBe(
      fs.realpathSync(path.join(ws.root, "assets", "commands")),
    );
    expect(fs.realpathSync(path.join(oc, "AGENTS.md"))).toBe(
      fs.realpathSync(path.join(ws.root, "assets", "AGENTS.md")),
    );
    const cfg = JSON.parse(fs.readFileSync(path.join(oc, "opencode.jsonc"), "utf-8"));
    expect(cfg.theme).toBe("dark");
    expect(cfg.instructions).toContain("~/my-notes.md");
    expect(cfg.instructions).toContain(path.join(ws.root, "assets", "rules", "*.md"));
    // Claude-style plugins are incompatible with opencode's JS plugin system
    expect(fs.existsSync(path.join(oc, "plugins"))).toBe(false);
    // idempotent: a second sync adds nothing
    const plan2 = syncTarget(ws, reg, "opencode", { apply: true, homeOverride: home });
    expect(plan2.actions.filter((a) => a.kind === "merge-config")).toHaveLength(0);
  });

  it("vscode fans instruction files into User/prompts without touching user files", () => {
    const { ws, reg, home } = makeWorkspace();
    ws.config.targets = { vscode: { enabled: true, mode: "symlink" } };
    const user =
      process.platform === "darwin"
        ? path.join(home, "Library", "Application Support", "Code", "User")
        : path.join(home, ".config", "Code", "User");
    const promptsDir = path.join(user, "prompts");
    fs.mkdirSync(promptsDir, { recursive: true });
    fs.writeFileSync(path.join(promptsDir, "my-own.prompt.md"), "user authored\n");
    syncTarget(ws, reg, "vscode", { apply: true, homeOverride: home });
    const link = path.join(promptsDir, "a11y.instructions.md");
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(link)).toBe(
      fs.realpathSync(path.join(ws.root, "assets", "instructions", "a11y.instructions.md")),
    );
    // the user's own prompt file survives untouched
    expect(fs.readFileSync(path.join(promptsDir, "my-own.prompt.md"), "utf-8")).toBe("user authored\n");
    // fanout prunes its own stale links on the next sync
    fs.rmSync(path.join(ws.root, "assets", "instructions", "a11y.instructions.md"));
    syncTarget(ws, reg, "vscode", { apply: true, homeOverride: home });
    expect(fs.existsSync(link)).toBe(false);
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
