import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseCodexToml, unionMcp, runImport, irToCanonical } from "../src/core/import.js";
import { renderCodexToml, tomlServerHeader, parseCanonicalMcp } from "../src/core/mcp.js";
import { syncTarget } from "../src/core/sync.js";
import { runDoctor } from "../src/core/doctor.js";
import { loadRegistry, emptyRegistry, type Workspace } from "../src/core/workspace.js";
import type { McpServerIR } from "../src/types.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osprey-import-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("parseCodexToml", () => {
  const TOML = `
model = "gpt-5"

[mcp_servers]

[mcp_servers.serena]
command = "uvx"
args = [
    "--from",
    "git+https://github.com/oraios/serena",
]
env.SERENA_CONTEXT = "codex"

[mcp_servers.magic]
command = "npx"
args = ["-y", "@21st/magic"]

[mcp_servers.magic.env]
API_KEY = "xyz"

[mcp_servers."com.example/remote"]
url = "https://example.com/mcp"
transport = "streamable_http"
bearer_token_env_var = "EX_TOKEN"
`;
  it("parses stdio servers with multiline args and env forms", () => {
    const servers = parseCodexToml(TOML);
    const byId = new Map(servers.map((s) => [s.id, s]));
    expect(byId.get("serena")!.command).toBe("uvx");
    expect(byId.get("serena")!.args).toEqual(["--from", "git+https://github.com/oraios/serena"]);
    expect(byId.get("serena")!.env.SERENA_CONTEXT).toBe("codex");
    expect(byId.get("magic")!.args).toEqual(["-y", "@21st/magic"]);
    expect(byId.get("magic")!.env.API_KEY).toBe("xyz");
  });
  it("parses quoted-id remote servers", () => {
    const servers = parseCodexToml(TOML);
    const remote = servers.find((s) => s.id === "com.example/remote")!;
    expect(remote.transport).toBe("http");
    expect(remote.remote?.url).toBe("https://example.com/mcp");
    expect(remote.remote?.bearerTokenEnvVar).toBe("EX_TOKEN");
  });
  it("ignores the bare [mcp_servers] header and unrelated tables", () => {
    expect(parseCodexToml(TOML).map((s) => s.id).sort()).toEqual([
      "com.example/remote",
      "magic",
      "serena",
    ]);
  });
});

describe("codex TOML quoted-id roundtrip", () => {
  it("renders and re-parses ids that are not bare-key safe", () => {
    const ir: McpServerIR = {
      id: "com.microsoft/azure",
      description: "",
      transport: "http",
      command: null,
      args: [],
      env: {},
      remote: { url: "https://ms/mcp", headers: {}, bearerTokenEnvVar: null },
      toolAllow: ["*"],
      enabled: true,
      targets: { exclude: [] },
    };
    const [toml] = renderCodexToml([ir]);
    expect(toml).toContain('[mcp_servers."com.microsoft/azure"]');
    expect(tomlServerHeader('[mcp_servers."com.microsoft/azure"]')).toBe("com.microsoft/azure");
    const back = parseCodexToml(toml);
    expect(back[0].id).toBe("com.microsoft/azure");
    expect(back[0].remote?.url).toBe("https://ms/mcp");
  });
});

describe("unionMcp", () => {
  it("keeps the most complete definition and reports conflicts", () => {
    const a = parseCanonicalMcp({ mcpServers: { s: { command: "uvx" } } });
    const b = parseCanonicalMcp({
      mcpServers: { s: { command: "uvx", args: ["x"], env: { K: "v" } }, only: { command: "n" } },
    });
    const u = unionMcp([
      ["claude", a],
      ["codex", b],
    ]);
    expect(u.servers.get("s")!.args).toEqual(["x"]);
    expect(u.presence.get("s")).toEqual(["claude", "codex"]);
    expect(u.conflicts).toHaveLength(1);
    expect(u.conflicts[0].chosen).toBe("codex");
    expect(u.servers.has("only")).toBe(true);
  });
  it("irToCanonical roundtrips through parseCanonicalMcp", () => {
    const irs = parseCanonicalMcp({
      mcpServers: { r: { url: "https://x", headers: { A: "b" }, bearerTokenEnvVar: "T" } },
    });
    const entry = irToCanonical(irs[0]);
    const back = parseCanonicalMcp({ mcpServers: { r: entry } });
    expect(back[0].remote?.url).toBe("https://x");
    expect(back[0].remote?.bearerTokenEnvVar).toBe("T");
  });
});

// ---------------------------------------------------------------------------
// Full migration scenario: old symlink-farm workspace -> osprey
// ---------------------------------------------------------------------------

function makeMigrationFixture() {
  const old = path.join(tmp, "old-workspace"); // stands in for agentic-tools
  const home = path.join(tmp, "home");
  const root = path.join(tmp, "osprey-ws");

  // old workspace with real content
  fs.mkdirSync(path.join(old, "skills", "legacy-skill"), { recursive: true });
  fs.writeFileSync(
    path.join(old, "skills", "legacy-skill", "SKILL.md"),
    "---\nname: legacy-skill\ndescription: from the old farm\n---\nbody\n",
  );
  fs.mkdirSync(path.join(old, "agents"), { recursive: true });
  fs.writeFileSync(
    path.join(old, "agents", "old-reviewer.agent.md"),
    "---\nname: old-reviewer\ndescription: legacy agent\n---\nreview\n",
  );
  fs.mkdirSync(path.join(old, "commands"), { recursive: true });
  fs.writeFileSync(path.join(old, "commands", "orc-sync.md"), "# orc-sync\n");
  fs.mkdirSync(path.join(old, "mcp"), { recursive: true });
  fs.writeFileSync(
    path.join(old, "mcp", "mcp.json"),
    JSON.stringify({ mcpServers: { serena: { command: "uvx", args: ["serena"] } } }),
  );
  // a skill that lives only in the old workspace but is NOT live (library-only import)
  fs.mkdirSync(path.join(old, "skills", "dormant-skill"), { recursive: true });
  fs.writeFileSync(
    path.join(old, "skills", "dormant-skill", "SKILL.md"),
    "---\nname: dormant-skill\ndescription: never linked\n---\nz\n",
  );

  // live claude home: wholesale symlinks into old workspace, INCLUDING mcp dir
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.symlinkSync(path.join(old, "agents"), path.join(home, ".claude", "agents"));
  fs.symlinkSync(path.join(old, "commands"), path.join(home, ".claude", "commands"));
  fs.symlinkSync(path.join(old, "mcp"), path.join(home, ".claude", "mcp"));
  // skills: real dir with per-skill symlink (mixed style)
  fs.mkdirSync(path.join(home, ".claude", "skills"), { recursive: true });
  fs.symlinkSync(
    path.join(old, "skills", "legacy-skill"),
    path.join(home, ".claude", "skills", "legacy-skill"),
  );

  // live codex home with an MCP server nobody else has
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".codex", "config.toml"),
    `model = "gpt-5"\n\n[mcp_servers.serena]\ncommand = "uvx"\nargs = ["serena"]\n\n[mcp_servers.sonarqube]\ncommand = "npx"\nargs = ["sonar-mcp"]\n`,
  );

  // fresh osprey workspace
  fs.mkdirSync(path.join(root, "assets", "mcp"), { recursive: true });
  const ws: Workspace = {
    root,
    config: {
      assetsDir: "assets",
      registryFile: "registry/active.json",
      mcpSource: "assets/mcp/mcp.json",
      mcpMerge: "add-only",
      targets: { claude: { enabled: true, mode: "symlink" }, codex: { enabled: true, mode: "symlink" } },
    },
  };
  fs.mkdirSync(path.join(root, "registry"), { recursive: true });
  fs.writeFileSync(path.join(root, "registry", "active.json"), JSON.stringify(emptyRegistry()));
  return { old, home, root, ws };
}

describe("runImport migration", () => {
  it("dry-run writes nothing", () => {
    const { home, ws, old } = makeMigrationFixture();
    const report = runImport(ws, {
      apply: false,
      activate: true,
      fromWorkspaces: [old],
      homeOverride: home,
    });
    expect(report.assets.some((a) => a.status === "imported")).toBe(true);
    expect(fs.existsSync(path.join(ws.root, "assets", "skills", "legacy-skill"))).toBe(false);
    expect(fs.existsSync(path.join(ws.root, "assets", "mcp", "mcp.json"))).toBe(false);
    expect(loadRegistry(ws).skills).toHaveLength(0);
  });

  it("apply ingests live assets + old workspace, unions MCP, activates live set", () => {
    const { home, ws, old } = makeMigrationFixture();
    const report = runImport(ws, {
      apply: true,
      activate: true,
      fromWorkspaces: [old],
      homeOverride: home,
    });

    // live assets copied + activated
    expect(fs.readFileSync(path.join(ws.root, "assets", "skills", "legacy-skill", "SKILL.md"), "utf-8")).toContain("old farm");
    expect(fs.existsSync(path.join(ws.root, "assets", "agents", "old-reviewer.agent.md"))).toBe(true);
    expect(fs.existsSync(path.join(ws.root, "assets", "commands", "orc-sync.md"))).toBe(true);
    // library-only import from the old workspace
    expect(fs.existsSync(path.join(ws.root, "assets", "skills", "dormant-skill"))).toBe(true);

    const reg = loadRegistry(ws);
    expect(reg.skills.map((e) => e.id)).toEqual(["legacy-skill"]); // dormant NOT active
    expect(reg.agents.map((e) => e.id)).toEqual(["old-reviewer"]);
    expect(reg.commands.map((e) => e.id)).toEqual(["orc-sync"]);

    // MCP union: serena (claude+codex) + sonarqube (codex only)
    const canonical = JSON.parse(fs.readFileSync(path.join(ws.root, "assets", "mcp", "mcp.json"), "utf-8"));
    expect(Object.keys(canonical.mcpServers).sort()).toEqual(["serena", "sonarqube"]);
    expect(report.mcp!.union.presence.get("serena")).toContain("codex");

    // idempotent: second apply imports nothing new
    const again = runImport(ws, { apply: true, activate: true, fromWorkspaces: [old], homeOverride: home });
    expect(again.assets.filter((a) => a.status === "imported")).toHaveLength(0);
  });

  it("after import + sync --apply the home leaves the old workspace, and mcp dir symlink is materialized", () => {
    const { home, ws, old } = makeMigrationFixture();
    runImport(ws, { apply: true, activate: true, fromWorkspaces: [old], homeOverride: home });

    // BEFORE migration doctor flags the legacy symlinks
    const before = runDoctor(ws, loadRegistry(ws), home);
    expect(before.some((p) => p.code === "foreign_wholesale_symlink")).toBe(true);
    expect(before.some((p) => p.code === "foreign_symlink")).toBe(true);

    const reg = loadRegistry(ws);
    for (const t of ["claude", "codex"] as const) syncTarget(ws, reg, t, { apply: true, homeOverride: home });

    // home now points into the osprey workspace
    const skillLink = path.join(home, ".claude", "skills", "legacy-skill");
    expect(fs.realpathSync(skillLink)).toBe(fs.realpathSync(path.join(ws.root, "assets", "skills", "legacy-skill")));
    expect(fs.realpathSync(path.join(home, ".claude", "commands"))).toBe(
      fs.realpathSync(path.join(ws.root, "assets", "commands")),
    );

    // mcp dir was a symlink into the old workspace -> now a real dir; old workspace untouched
    expect(fs.lstatSync(path.join(home, ".claude", "mcp")).isSymbolicLink()).toBe(false);
    const oldMcp = JSON.parse(fs.readFileSync(path.join(old, "mcp", "mcp.json"), "utf-8"));
    expect(Object.keys(oldMcp.mcpServers)).toEqual(["serena"]); // sonarqube NOT written into old workspace
    const liveMcp = JSON.parse(fs.readFileSync(path.join(home, ".claude", "mcp", "mcp.json"), "utf-8"));
    expect(Object.keys(liveMcp.mcpServers).sort()).toEqual(["serena", "sonarqube"]);

    // doctor: no foreign symlinks left (only backup cruft warnings allowed)
    const after = runDoctor(ws, loadRegistry(ws), home);
    expect(after.filter((p) => p.code === "foreign_wholesale_symlink")).toHaveLength(0);
    expect(after.filter((p) => p.code === "foreign_symlink")).toHaveLength(0);
    expect(after.filter((p) => p.severity === "error")).toHaveLength(0);
  });

  it("materializes library symlinks so the repo is self-contained", () => {
    const { home, ws } = makeMigrationFixture();
    const external = path.join(tmp, "skills-manager", "ext-skill");
    fs.mkdirSync(external, { recursive: true });
    fs.writeFileSync(path.join(external, "SKILL.md"), "---\nname: ext-skill\ndescription: e\n---\n");
    fs.mkdirSync(path.join(ws.root, "assets", "skills"), { recursive: true });
    fs.symlinkSync(external, path.join(ws.root, "assets", "skills", "ext-skill"));

    runImport(ws, { apply: true, activate: false, fromWorkspaces: [], homeOverride: home });
    const p = path.join(ws.root, "assets", "skills", "ext-skill");
    expect(fs.lstatSync(p).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(path.join(p, "SKILL.md"), "utf-8")).toContain("ext-skill");
  });

  it("replaces a dangling library symlink at the destination", () => {
    const { home, ws } = makeMigrationFixture();
    fs.mkdirSync(path.join(ws.root, "assets", "skills"), { recursive: true });
    // dangling symlink occupying the exact destination of a live skill
    fs.symlinkSync(path.join(tmp, "gone"), path.join(ws.root, "assets", "skills", "legacy-skill"));
    const report = runImport(ws, { apply: true, activate: true, fromWorkspaces: [], homeOverride: home });
    const p = path.join(ws.root, "assets", "skills", "legacy-skill");
    expect(fs.lstatSync(p).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(p, "SKILL.md"), "utf-8")).toContain("old farm");
    expect(report.problems.filter((x) => x.severity === "error")).toHaveLength(0);
  });

  it("workspace ingestion skips SKILL.md-less dirs and never activates unloadable skills", () => {
    const { home, ws, old } = makeMigrationFixture();
    // junk dir in the old workspace posing as a skill
    fs.mkdirSync(path.join(old, "skills", "not-a-skill", "scripts"), { recursive: true });
    fs.writeFileSync(path.join(old, "skills", "not-a-skill", "scripts", "x.py"), "print()");
    // library already has a VALID copy of a skill whose old-workspace twin lost its SKILL.md
    fs.mkdirSync(path.join(ws.root, "assets", "skills", "half-migrated"), { recursive: true });
    fs.writeFileSync(
      path.join(ws.root, "assets", "skills", "half-migrated", "SKILL.md"),
      "---\nname: half-migrated\ndescription: ok\n---\n",
    );
    fs.mkdirSync(path.join(old, "skills", "half-migrated"), { recursive: true }); // no SKILL.md

    const report = runImport(ws, {
      apply: true,
      activate: true,
      fromWorkspaces: [old],
      homeOverride: home,
      prefer: "theirs",
    });
    // junk not ingested
    expect(fs.existsSync(path.join(ws.root, "assets", "skills", "not-a-skill"))).toBe(false);
    // valid library copy NOT replaced by the SKILL.md-less twin
    expect(fs.existsSync(path.join(ws.root, "assets", "skills", "half-migrated", "SKILL.md"))).toBe(true);
    // nothing unloadable activated
    const reg = loadRegistry(ws);
    for (const e of reg.skills) {
      expect(fs.existsSync(path.join(ws.root, "assets", e.source, "SKILL.md"))).toBe(true);
    }
    expect(report.problems.filter((p) => p.severity === "error")).toHaveLength(0);
  });

  it("imports plugin + marketplace state from a real live plugins dir", () => {
    const { home, ws } = makeMigrationFixture();
    const liveP = path.join(home, ".claude", "plugins");
    fs.mkdirSync(liveP, { recursive: true });
    fs.writeFileSync(
      path.join(liveP, "installed_plugins.json"),
      JSON.stringify({
        version: 2,
        plugins: { "superpowers@obra": [{ scope: "user", version: "1.0.0" }] },
      }),
    );
    fs.writeFileSync(
      path.join(liveP, "known_marketplaces.json"),
      JSON.stringify({ obra: { source: { source: "github", repo: "obra/superpowers" } } }),
    );
    fs.writeFileSync(path.join(liveP, "config.json"), JSON.stringify({ enabledPlugins: {} }));
    // workspace already tracks a different marketplace + plugin
    const wsP = path.join(ws.root, "assets", "plugins");
    fs.mkdirSync(wsP, { recursive: true });
    fs.writeFileSync(
      path.join(wsP, "installed_plugins.json"),
      JSON.stringify({ version: 2, plugins: { "context-mode@context-mode": [{ scope: "user" }] } }),
    );
    fs.writeFileSync(
      path.join(wsP, "known_marketplaces.json"),
      JSON.stringify({ "context-mode": { source: { source: "github", repo: "mksglu/claude-context-mode" } } }),
    );

    // dry-run: reported, nothing written
    const dry = runImport(ws, { apply: false, activate: false, fromWorkspaces: [], homeOverride: home });
    expect(dry.plugins).toMatchObject({
      linked: false,
      newPlugins: ["superpowers@obra"],
      newMarketplaces: ["obra"],
    });
    expect(JSON.parse(fs.readFileSync(path.join(wsP, "installed_plugins.json"), "utf-8")).plugins)
      .not.toHaveProperty("superpowers@obra");

    // apply: add-only union written into the workspace, config.json copied
    const report = runImport(ws, { apply: true, activate: false, fromWorkspaces: [], homeOverride: home });
    expect(report.plugins!.installed).toEqual(["context-mode@context-mode", "superpowers@obra"]);
    expect(report.plugins!.marketplaces).toEqual(["context-mode", "obra"]);
    const written = JSON.parse(fs.readFileSync(path.join(wsP, "installed_plugins.json"), "utf-8"));
    expect(Object.keys(written.plugins).sort()).toEqual(["context-mode@context-mode", "superpowers@obra"]);
    const markets = JSON.parse(fs.readFileSync(path.join(wsP, "known_marketplaces.json"), "utf-8"));
    expect(Object.keys(markets).sort()).toEqual(["context-mode", "obra"]);
    expect(fs.existsSync(path.join(wsP, "config.json"))).toBe(true);

    // idempotent: nothing new on the second run
    const again = runImport(ws, { apply: true, activate: false, fromWorkspaces: [], homeOverride: home });
    expect(again.plugins!.newPlugins).toHaveLength(0);
    expect(again.plugins!.newMarketplaces).toHaveLength(0);
  });

  it("reports linked plugin state without copying when plugins dir already points into the workspace", () => {
    const { home, ws } = makeMigrationFixture();
    const wsP = path.join(ws.root, "assets", "plugins");
    fs.mkdirSync(wsP, { recursive: true });
    fs.writeFileSync(
      path.join(wsP, "installed_plugins.json"),
      JSON.stringify({ version: 2, plugins: { "superpowers@obra": [{ scope: "user" }] } }),
    );
    fs.writeFileSync(
      path.join(wsP, "known_marketplaces.json"),
      JSON.stringify({ obra: { source: { source: "github", repo: "obra/superpowers" } } }),
    );
    fs.symlinkSync(wsP, path.join(home, ".claude", "plugins"));

    const report = runImport(ws, { apply: true, activate: false, fromWorkspaces: [], homeOverride: home });
    expect(report.plugins).toMatchObject({
      linked: true,
      installed: ["superpowers@obra"],
      marketplaces: ["obra"],
      newPlugins: [],
      newMarketplaces: [],
    });
  });

  it("conflicting library copy is kept and reported", () => {
    const { home, ws, old } = makeMigrationFixture();
    // pre-existing DIFFERENT library copy of legacy-skill
    fs.mkdirSync(path.join(ws.root, "assets", "skills", "legacy-skill"), { recursive: true });
    fs.writeFileSync(
      path.join(ws.root, "assets", "skills", "legacy-skill", "SKILL.md"),
      "---\nname: legacy-skill\ndescription: MY edited version\n---\n",
    );
    const report = runImport(ws, { apply: true, activate: true, fromWorkspaces: [old], homeOverride: home });
    expect(report.problems.some((p) => p.code === "import_conflict")).toBe(true);
    expect(
      fs.readFileSync(path.join(ws.root, "assets", "skills", "legacy-skill", "SKILL.md"), "utf-8"),
    ).toContain("MY edited version");
  });
});
