import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncSelective, syncWholesale } from "../src/core/links.js";
import { syncTarget } from "../src/core/sync.js";
import { syncCommand } from "../src/commands/sync.js";
import { runDoctor } from "../src/core/doctor.js";
import { parseAgentMd, renderCodexAgent, renderCopilotAgent } from "../src/core/render.js";
import { loadState } from "../src/core/state.js";
import { validateWorkspace, emptyRegistry, type Workspace } from "../src/core/workspace.js";
import type { Registry } from "../src/types.js";
import { installGuards } from "../src/core/guard.js";
import { managedManifestPath, guardScriptPath, homePointerPath } from "../src/core/runtime.js";
import { shimPath } from "../src/core/shim.js";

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

  it("copilot gets rendered agent.md agents, prunes when deactivated", () => {
    const { ws, reg, home } = makeWorkspace();
    ws.config.targets = { copilot: { enabled: true, mode: "symlink" } };
    syncTarget(ws, reg, "copilot", { apply: true, homeOverride: home });
    const agentMdPath = path.join(home, ".copilot", "agents", "reviewer.agent.md");
    const agentMd = fs.readFileSync(agentMdPath, "utf-8");
    // fixture's reviewer.md carries its own frontmatter `name`, so the renderer
    // passes it through as-is rather than title-casing the registry id
    expect(agentMd).toContain("name: reviewer");
    expect(agentMd).toContain("description: reviews code");
    // deactivate -> prune
    const plan = syncTarget(ws, { ...reg, agents: [] }, "copilot", { apply: true, homeOverride: home });
    expect(fs.existsSync(agentMdPath)).toBe(false);
    expect(plan.actions.some((a) => a.kind === "unlink")).toBe(true);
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

  it("prunes a TRACKED orphan even when its content no longer matches the recorded hash, while an ACTIVE render a user hand-edited is left in place", () => {
    const { ws, reg, home } = makeWorkspace();
    ws.config.targets = { codex: { enabled: true, mode: "symlink" } };
    fs.writeFileSync(
      path.join(ws.root, "assets", "agents", "keeper.md"),
      "---\nname: keeper\ndescription: stays active\n---\nKeep me.\n",
    );
    const twoAgents = { ...reg, agents: [...reg.agents, { id: "keeper", source: "agents/keeper.md" }] };
    syncTarget(ws, twoAgents, "codex", { apply: true, homeOverride: home });
    const reviewerPath = path.join(home, ".codex", "agents", "reviewer.toml");
    const keeperPath = path.join(home, ".codex", "agents", "keeper.toml");
    expect(fs.existsSync(reviewerPath)).toBe(true);
    expect(fs.existsSync(keeperPath)).toBe(true);

    // Simulate a user hand-editing both rendered files after osprey wrote
    // them — their content no longer matches the hash state.json recorded.
    fs.appendFileSync(reviewerPath, "\n# hand edit\n");
    fs.appendFileSync(keeperPath, "\n# hand edit\n");

    // reviewer is deactivated (becomes an orphan); keeper stays active.
    const oneAgentActive = { ...twoAgents, agents: [{ id: "keeper", source: "agents/keeper.md" }] };
    const plan = syncTarget(ws, oneAgentActive, "codex", { apply: true, homeOverride: home });

    // Defect 1: the tracked orphan is pruned despite the hash mismatch — a
    // stale hash must never be read as "user protection" for a file that
    // isn't even in the desired set anymore.
    expect(fs.existsSync(reviewerPath)).toBe(false);
    expect(plan.actions.some((a) => a.kind === "unlink" && a.target === reviewerPath)).toBe(true);

    // The still-ACTIVE hand-edited render never enters the prune path at all
    // (it's excluded via `desired.has`) — it is not deleted.
    expect(fs.existsSync(keeperPath)).toBe(true);
    expect(plan.actions.some((a) => a.kind === "unlink" && a.target === keeperPath)).toBe(false);
  });

  it("prunes untracked orphan TOML renders (prior naming scheme) without touching a genuine user file", () => {
    const { ws, reg, home } = makeWorkspace();
    ws.config.targets = { codex: { enabled: true, mode: "symlink" } };
    const agentsDir = path.join(home, ".codex", "agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    // leftovers from a prior naming scheme: never synced by this workspace,
    // so there is no state.json record for them at all — exactly the real
    // ~/.codex/agents pollution this fix targets.
    const orphanA = path.join(agentsDir, "orc-explorer.toml");
    const orphanB = path.join(agentsDir, "orc-implementer.toml");
    fs.writeFileSync(
      orphanA,
      'name = "orc_explorer"\ndescription = "old"\nmodel_reasoning_effort = "medium"\nsandbox_mode = "workspace-write"\ndeveloper_instructions = """\nold body\n"""\n',
    );
    fs.writeFileSync(
      orphanB,
      'name = "orc_implementer"\ndescription = "old"\nmodel_reasoning_effort = "medium"\nsandbox_mode = "workspace-write"\ndeveloper_instructions = """\nold body\n"""\n',
    );
    // a genuine hand-authored Codex prompt file that happens to share the
    // .toml extension but not osprey's exact field signature — must survive.
    const userFile = path.join(agentsDir, "my-own-prompt.toml");
    fs.writeFileSync(userFile, 'title = "my custom prompt"\nbody = "do the thing"\n');

    const plan = syncTarget(ws, reg, "codex", { apply: true, homeOverride: home });

    expect(fs.existsSync(orphanA)).toBe(false);
    expect(fs.existsSync(orphanB)).toBe(false);
    expect(fs.existsSync(userFile)).toBe(true);
    expect(fs.readFileSync(userFile, "utf-8")).toContain("my custom prompt");
    expect(fs.existsSync(path.join(agentsDir, "reviewer.toml"))).toBe(true);
    expect(fs.readdirSync(agentsDir).sort()).toEqual(["my-own-prompt.toml", "reviewer.toml"]);
    const unlinkTargets = plan.actions.filter((a) => a.kind === "unlink").map((a) => a.target);
    expect(unlinkTargets).toContain(orphanA);
    expect(unlinkTargets).toContain(orphanB);
  });

  it("prunes untracked orphan copilot agent.md renders that carry the osprey marker, without touching a genuine user agent file", () => {
    const { ws, reg, home } = makeWorkspace();
    ws.config.targets = { copilot: { enabled: true, mode: "symlink" } };
    const agentsDir = path.join(home, ".copilot", "agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    // an untracked render carrying osprey's ownership marker — e.g. written
    // by a prior sync whose state.json record was since lost — is safe to
    // recognize and prune purely from the marker, no state record needed.
    const orphan = path.join(agentsDir, "orc-docs-auditor.agent.md");
    fs.writeFileSync(
      orphan,
      "---\nname: Orc Docs Auditor\ndescription: old\n---\n<!-- osprey-managed: do not edit -->\nold body\n",
    );
    // a genuine hand-authored Copilot agent carrying an extra frontmatter key
    // osprey's renderer never emits — must survive regardless (no marker).
    const userFile = path.join(agentsDir, "my-own-agent.agent.md");
    fs.writeFileSync(userFile, "---\nname: My Own Agent\ndescription: hand-authored\nauthor: me\n---\nbody\n");

    const plan = syncTarget(ws, reg, "copilot", { apply: true, homeOverride: home });

    expect(fs.existsSync(orphan)).toBe(false);
    expect(fs.existsSync(userFile)).toBe(true);
    expect(fs.existsSync(path.join(agentsDir, "reviewer.agent.md"))).toBe(true);
    expect(fs.readdirSync(agentsDir).sort()).toEqual(["my-own-agent.agent.md", "reviewer.agent.md"]);
    expect(plan.actions.some((a) => a.kind === "unlink" && a.target === orphan)).toBe(true);
  });

  it("never prunes a markerless, untracked copilot agent.md even when its frontmatter is a bare name+description (the exact false-positive the old broad heuristic hit)", () => {
    const { ws, reg, home } = makeWorkspace();
    ws.config.targets = { copilot: { enabled: true, mode: "symlink" } };
    const agentsDir = path.join(home, ".copilot", "agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    // The minimum viable hand-written Copilot agent: only name + description,
    // no osprey marker, no state.json record (never touched by osprey). The
    // pre-fix key-subset heuristic classified this as an osprey render and
    // deleted it; requiring the marker must leave it untouched.
    const handAuthored = path.join(agentsDir, "my-side-project-bot.agent.md");
    const handAuthoredContent = "---\nname: My Side Project Bot\ndescription: a bot I wrote myself, never used osprey\n---\ndo the thing\n";
    fs.writeFileSync(handAuthored, handAuthoredContent);

    const plan = syncTarget(ws, reg, "copilot", { apply: true, homeOverride: home });

    expect(fs.existsSync(handAuthored)).toBe(true);
    expect(fs.readFileSync(handAuthored, "utf-8")).toBe(handAuthoredContent);
    expect(plan.actions.some((a) => a.kind === "unlink" && a.target === handAuthored)).toBe(false);
  });

  it("syncing one workspace root against two different homes never clobbers or cross-prunes the other home's tracking", () => {
    const { ws, reg } = makeWorkspace();
    ws.config.targets = { codex: { enabled: true, mode: "symlink" } };
    const homeA = path.join(tmp, "homeA");
    const homeB = path.join(tmp, "homeB");
    const tomlA = path.join(homeA, ".codex", "agents", "reviewer.toml");
    const tomlB = path.join(homeB, ".codex", "agents", "reviewer.toml");

    syncTarget(ws, reg, "codex", { apply: true, homeOverride: homeA });
    expect(fs.existsSync(tomlA)).toBe(true);

    // same workspace root, a DIFFERENT (empty) active registry, different
    // home — this is the exact pollution scenario: a verification run
    // syncing a sandbox home with its own registry snapshot must not disturb
    // the real home's deployment record or files. With a flat, home-blind
    // dedup key, recording nothing for "reviewer" here still leaves homeA's
    // tracked deployment as the only "codex/agents/render" record in state;
    // the prune step (which pruned-by-target+cls, not by home) would then
    // see homeA's real, still-desired file as "not desired by this run" and
    // delete it out from under the real home.
    const emptyReg: Registry = { ...reg, agents: [] };
    syncTarget(ws, emptyReg, "codex", { apply: true, homeOverride: homeB });
    expect(fs.existsSync(tomlB)).toBe(false); // homeB never had any agents active
    expect(fs.existsSync(tomlA)).toBe(true); // untouched by the homeB sync

    // re-sync homeA with nothing changed: must be a no-op, not a cross-home
    // prune of its own still-valid, still-desired render.
    const plan = syncTarget(ws, reg, "codex", { apply: true, homeOverride: homeA });
    expect(plan.actions.some((a) => a.kind === "unlink")).toBe(false);
    expect(fs.existsSync(tomlA)).toBe(true);
  });

  it("a recorded-but-missing deployment (symlinked skill) is re-created on the next sync", () => {
    const { ws, reg, home } = makeWorkspace();
    syncTarget(ws, reg, "claude", { apply: true, homeOverride: home });
    const skillLink = path.join(home, ".claude", "skills", "my-skill");
    expect(fs.lstatSync(skillLink).isSymbolicLink()).toBe(true);

    // Simulate an external sweep: the symlink osprey wrote is gone, but the
    // skill is still active in the registry and state.json still carries its
    // deployment record.
    fs.rmSync(skillLink);
    expect(fs.existsSync(skillLink)).toBe(false);

    const plan = syncTarget(ws, reg, "claude", { apply: true, homeOverride: home });
    expect(fs.lstatSync(skillLink).isSymbolicLink()).toBe(true);
    expect(plan.actions.some((a) => a.kind === "symlink" && a.target === skillLink)).toBe(true);
  });

  it("a recorded-but-missing deployment (rendered agent) is re-created on the next sync", () => {
    const { ws, reg, home } = makeWorkspace();
    ws.config.targets = { codex: { enabled: true, mode: "symlink" } };
    syncTarget(ws, reg, "codex", { apply: true, homeOverride: home });
    const tomlPath = path.join(home, ".codex", "agents", "reviewer.toml");
    expect(fs.existsSync(tomlPath)).toBe(true);

    fs.rmSync(tomlPath);
    const plan = syncTarget(ws, reg, "codex", { apply: true, homeOverride: home });
    expect(fs.existsSync(tomlPath)).toBe(true);
    expect(plan.actions.some((a) => a.kind === "write" && a.target === tomlPath)).toBe(true);
  });

  it("a deactivated skill's stale deployment record is garbage-collected once its file is gone, instead of being resurrected or reported missing forever", () => {
    const { ws, reg, home } = makeWorkspace();
    syncTarget(ws, reg, "claude", { apply: true, homeOverride: home });
    const skillLink = path.join(home, ".claude", "skills", "my-skill");
    expect(fs.lstatSync(skillLink).isSymbolicLink()).toBe(true);

    // Deactivate the skill AND remove its symlink out-of-band before the next
    // sync — this reproduces the real scenario: the state.json record
    // predates deactivation, and the file is already gone by the time sync
    // gets a chance to prune it through the normal (still-present) path.
    fs.rmSync(skillLink);
    const deactivated = { ...reg, skills: [] };
    syncTarget(ws, deactivated, "claude", { apply: true, homeOverride: home });

    const state = loadState(ws.root);
    expect(state.deployments.some((d) => d.id === "my-skill" && d.target === "claude")).toBe(false);
    expect(fs.existsSync(skillLink)).toBe(false); // never resurrected — it is not active

    const problems = runDoctor(ws, deactivated, home);
    expect(problems.some((p) => p.code === "missing_deployment")).toBe(false);
  });
});

describe("syncCommand --target filter", () => {
  function makeMultiTargetWorkspace() {
    const built = makeWorkspace();
    built.ws.config.targets = {
      claude: { enabled: true, mode: "symlink" },
      codex: { enabled: true, mode: "symlink" },
      copilot: { enabled: true, mode: "symlink" },
    };
    return built;
  }

  it("with no --target, syncs every enabled target", () => {
    const { ws, home } = makeMultiTargetWorkspace();
    const code = syncCommand(ws, { apply: true, homeOverride: home });
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(home, ".claude"))).toBe(true);
    expect(fs.existsSync(path.join(home, ".codex"))).toBe(true);
    expect(fs.existsSync(path.join(home, ".copilot"))).toBe(true);
  });

  it("a single --target syncs only that target", () => {
    const { ws, home } = makeMultiTargetWorkspace();
    const code = syncCommand(ws, { apply: true, target: ["codex"], homeOverride: home });
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(home, ".codex"))).toBe(true);
    expect(fs.existsSync(path.join(home, ".claude"))).toBe(false);
    expect(fs.existsSync(path.join(home, ".copilot"))).toBe(false);
  });

  it("multiple --target ids sync exactly those targets, not just the last one", () => {
    const { ws, home } = makeMultiTargetWorkspace();
    const code = syncCommand(ws, {
      apply: true,
      target: ["codex", "copilot"],
      homeOverride: home,
    });
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(home, ".codex"))).toBe(true);
    expect(fs.existsSync(path.join(home, ".copilot"))).toBe(true);
    // claude was never requested — must stay untouched
    expect(fs.existsSync(path.join(home, ".claude"))).toBe(false);
  });

  it("an unknown target id is rejected with a clear error instead of being silently dropped", () => {
    const { ws, home } = makeMultiTargetWorkspace();
    const errors: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((msg: string) => {
      errors.push(msg);
    });
    const code = syncCommand(ws, {
      apply: true,
      target: ["codex", "typo-target"],
      homeOverride: home,
    });
    spy.mockRestore();
    expect(code).toBe(1);
    expect(errors.some((m) => m.includes("typo-target"))).toBe(true);
    // nothing should have been synced when the target set is invalid
    expect(fs.existsSync(path.join(home, ".codex"))).toBe(false);
  });

  it("a target not enabled in osprey.json is rejected even though it's a known agent id", () => {
    const { ws, home } = makeWorkspace(); // only claude is enabled here
    const errors: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((msg: string) => {
      errors.push(msg);
    });
    const code = syncCommand(ws, { apply: true, target: ["codex"], homeOverride: home });
    spy.mockRestore();
    expect(code).toBe(1);
    expect(errors.some((m) => m.includes("codex"))).toBe(true);
    expect(fs.existsSync(path.join(home, ".codex"))).toBe(false);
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

describe("sync deploys guardrails", () => {
  it("writes shim, pointer, manifest, guard script and wires Claude on apply", () => {
    const { ws } = makeWorkspace();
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

  it("deploys guardrails end-to-end through syncCommand on a full, unscoped apply", () => {
    const { ws } = makeWorkspace();
    const runtimeHome = path.join(tmp, "runtime-home-e2e");

    const code = syncCommand(ws, { apply: true, homeOverride: runtimeHome });

    expect(code).toBe(0);
    expect(fs.existsSync(shimPath(ws, runtimeHome))).toBe(true);
    expect(fs.existsSync(managedManifestPath(runtimeHome))).toBe(true);
    expect(fs.existsSync(guardScriptPath(runtimeHome))).toBe(true);
    expect(fs.existsSync(path.join(runtimeHome, ".claude", "settings.json"))).toBe(true);
  });
});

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
