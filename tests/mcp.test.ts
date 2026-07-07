import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseCanonicalMcp,
  renderClaude,
  renderCopilot,
  renderOpencode,
  renderPi,
  renderVscode,
  renderCodexToml,
  mergeJsonMcp,
  mergeTomlMcp,
} from "../src/core/mcp.js";

const CANONICAL = {
  mcpServers: {
    serena: {
      command: "uvx",
      args: ["--from", "git+https://github.com/oraios/serena", "serena-mcp-server"],
      env: { SERENA_CONTEXT: "pi" },
      description: "symbol-level code nav",
    },
    "docs-remote": {
      url: "https://docs.example.com/mcp",
      headers: { "X-Org": "acme" },
      bearerTokenEnvVar: "DOCS_TOKEN",
      targets: { exclude: ["pi"] },
    },
  },
};

describe("parseCanonicalMcp", () => {
  it("derives transport from command/url", () => {
    const servers = parseCanonicalMcp(CANONICAL);
    expect(servers).toHaveLength(2);
    expect(servers[0].transport).toBe("stdio");
    expect(servers[1].transport).toBe("http");
    expect(servers[1].remote?.bearerTokenEnvVar).toBe("DOCS_TOKEN");
  });

  it("rejects unknown exclude targets", () => {
    expect(() =>
      parseCanonicalMcp({ mcpServers: { x: { command: "x", targets: { exclude: ["emacs"] } } } }),
    ).toThrow(/unknown target/);
  });

  it("rejects servers with neither command nor url", () => {
    expect(() => parseCanonicalMcp({ mcpServers: { broken: {} } })).toThrow(/neither/);
  });
});

describe("renderers", () => {
  const servers = parseCanonicalMcp(CANONICAL);

  it("claude keeps native shape", () => {
    const [out] = renderClaude(servers);
    expect(out.serena.command).toBe("uvx");
    expect(out["docs-remote"].url).toBe("https://docs.example.com/mcp");
  });

  it("copilot: type local/http, tools, Bearer secret ref", () => {
    const [out] = renderCopilot(servers);
    expect(out.serena.type).toBe("local");
    expect(out.serena.tools).toEqual(["*"]);
    expect(out["docs-remote"].type).toBe("http");
    expect(out["docs-remote"].authorization).toBe("Bearer ${DOCS_TOKEN}");
  });

  it("opencode: argv merge + environment rename + {env:} ref", () => {
    const [out] = renderOpencode(servers);
    expect(out.serena.command[0]).toBe("uvx");
    expect(out.serena.command).toHaveLength(4);
    expect(out.serena.environment.SERENA_CONTEXT).toBe("pi");
    expect(out["docs-remote"].type).toBe("remote");
    expect(out["docs-remote"].authorization).toBe("Bearer {env:DOCS_TOKEN}");
  });

  it("pi: stdio-only, remote dropped with problem", () => {
    const [out, problems] = renderPi(servers);
    expect(out.serena).toBeDefined();
    expect(out["docs-remote"]).toBeUndefined();
    // docs-remote excludes pi, so it is filtered before the stdio check: no problem emitted
    expect(problems.filter((p) => p.code === "dropped_remote_server")).toHaveLength(0);
    const [, problems2] = renderPi(
      parseCanonicalMcp({ mcpServers: { r: { url: "https://x" } } }),
    );
    expect(problems2[0].code).toBe("dropped_remote_server");
  });

  it("vscode: type stdio/http under servers key", () => {
    const [out] = renderVscode(servers);
    expect(out.serena.type).toBe("stdio");
    expect(out["docs-remote"].type).toBe("http");
  });

  it("codex TOML: mcp_servers tables, streamable_http, headers subtable", () => {
    const [toml] = renderCodexToml(servers);
    expect(toml).toContain("[mcp_servers.serena]");
    expect(toml).toContain('command = "uvx"');
    expect(toml).toContain('env.SERENA_CONTEXT = "pi"');
    expect(toml).toContain('transport = "streamable_http"');
    expect(toml).toContain('bearer_token_env_var = "DOCS_TOKEN"');
    expect(toml).toContain("[mcp_servers.docs-remote.http_headers]");
  });

  it("honors targets.exclude", () => {
    const [pi] = renderPi(servers);
    expect(pi["docs-remote"]).toBeUndefined();
  });
});

describe("merge", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "osprey-mcp-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("json add-only preserves user servers and never overwrites", () => {
    const live = path.join(dir, "mcp.json");
    fs.writeFileSync(
      live,
      JSON.stringify({
        mcpServers: {
          "my-private": { command: "secret-thing" },
          serena: { command: "old-serena" },
        },
      }),
    );
    const [fragment] = renderClaude(parseCanonicalMcp(CANONICAL));
    const diff = mergeJsonMcp(live, fragment, "mcpServers", { dryRun: false, addOnly: true });
    expect(diff.added).toEqual(["docs-remote"]);
    expect(diff.preserved).toEqual(["my-private"]);
    const merged = JSON.parse(fs.readFileSync(live, "utf-8"));
    expect(merged.mcpServers["my-private"].command).toBe("secret-thing");
    expect(merged.mcpServers.serena.command).toBe("old-serena"); // add-only: untouched
    expect(merged.mcpServers["docs-remote"].url).toBe("https://docs.example.com/mcp");
    // backup created
    expect(fs.readdirSync(dir).some((f) => f.includes(".backup-"))).toBe(true);
  });

  it("json dry-run writes nothing", () => {
    const live = path.join(dir, "mcp.json");
    const [fragment] = renderClaude(parseCanonicalMcp(CANONICAL));
    const diff = mergeJsonMcp(live, fragment, "mcpServers", { dryRun: true, addOnly: true });
    expect(diff.added.sort()).toEqual(["docs-remote", "serena"]);
    expect(fs.existsSync(live)).toBe(false);
  });

  it("toml add-only appends only missing tables, preserves other content", () => {
    const live = path.join(dir, "config.toml");
    fs.writeFileSync(
      live,
      `model = "gpt-5"\n\n[mcp_servers.serena]\ncommand = "my-custom"\n\n[mcp_servers.mine]\ncommand = "keepme"\n`,
    );
    const [toml] = renderCodexToml(parseCanonicalMcp(CANONICAL));
    const diff = mergeTomlMcp(live, toml, { dryRun: false, addOnly: true });
    expect(diff.added).toEqual(["docs-remote"]);
    expect(diff.preserved).toEqual(["mine"]);
    const text = fs.readFileSync(live, "utf-8");
    expect(text).toContain('model = "gpt-5"');
    expect(text).toContain('command = "my-custom"'); // untouched
    expect(text).toContain("[mcp_servers.docs-remote]");
  });

  it("jsonc live file parses", () => {
    const live = path.join(dir, "opencode.jsonc");
    fs.writeFileSync(live, `{\n  // my config\n  "mcp": { "mine": { "type": "local" } }\n}\n`);
    const [fragment] = renderOpencode(parseCanonicalMcp(CANONICAL));
    const diff = mergeJsonMcp(live, fragment, "mcp", { dryRun: false, addOnly: true, jsonc: true });
    expect(diff.preserved).toEqual(["mine"]);
    const merged = JSON.parse(fs.readFileSync(live, "utf-8"));
    expect(merged.mcp.mine.type).toBe("local");
    expect(merged.mcp.serena.type).toBe("local");
  });
});
