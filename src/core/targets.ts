// Per-agent target descriptors: where each coding agent keeps its home-scope
// config, which asset classes it loads, and how its MCP file is shaped.
// Ported from assets/scripts/{setup.py,detect.py,agent_assets.py} (MCP_INSTALL,
// KNOWN_HOMES) — those tables were verified against live installs.

import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import type { TargetId } from "../types.js";

export type McpFormat = "json" | "jsonc" | "toml";

export interface TargetDescriptor {
  id: TargetId;
  label: string;
  /** Home-scope config dir for this agent. */
  home: string;
  /** CLI binary whose presence indicates the agent is installed (empty = dir check only). */
  bin: string;
  /** Asset classes this target loads from its home dir. */
  classes: {
    /** dirs that receive one symlink/copy per active asset */
    selective: Array<"agents" | "skills">;
    /** dirs that receive a wholesale directory symlink */
    wholesale: Array<"commands">;
  };
  /** Agent renderer: how subagent definitions must be shaped for this target. */
  agentFormat: "claude-md" | "copilot-agent-md" | "codex-toml" | null;
  mcp: {
    file: string;
    format: McpFormat;
    topKey: string;
  } | null;
}

const HOME = os.homedir();

export function targetTable(homeOverride?: string): TargetDescriptor[] {
  const h = homeOverride ?? HOME;
  return [
    {
      id: "claude",
      label: "Claude Code",
      home: path.join(h, ".claude"),
      bin: "claude",
      classes: { selective: ["agents", "skills"], wholesale: ["commands"] },
      agentFormat: "claude-md",
      mcp: {
        file: path.join(h, ".claude", "mcp", "mcp.json"),
        format: "json",
        topKey: "mcpServers",
      },
    },
    {
      id: "codex",
      label: "OpenAI Codex",
      home: path.join(h, ".codex"),
      bin: "codex",
      classes: { selective: ["skills"], wholesale: [] },
      agentFormat: "codex-toml",
      mcp: {
        file: path.join(h, ".codex", "config.toml"),
        format: "toml",
        topKey: "mcp_servers",
      },
    },
    {
      id: "copilot",
      label: "GitHub Copilot CLI",
      home: path.join(h, ".copilot"),
      bin: "copilot",
      classes: { selective: ["skills"], wholesale: [] },
      agentFormat: "copilot-agent-md",
      mcp: {
        file: path.join(h, ".copilot", "mcp-config.json"),
        format: "json",
        topKey: "mcpServers",
      },
    },
    {
      id: "opencode",
      label: "OpenCode",
      home: path.join(h, ".config", "opencode"),
      bin: "opencode",
      classes: { selective: ["agents"], wholesale: [] },
      agentFormat: "claude-md",
      mcp: {
        file: path.join(h, ".config", "opencode", "opencode.jsonc"),
        format: "jsonc",
        topKey: "mcp",
      },
    },
    {
      id: "pi",
      label: "Pi",
      home: path.join(h, ".pi", "agent"),
      bin: "pi",
      classes: { selective: ["agents", "skills"], wholesale: ["commands"] },
      agentFormat: "claude-md",
      mcp: {
        file: path.join(h, ".pi", "agent", "mcp.json"),
        format: "json",
        topKey: "mcpServers",
      },
    },
    {
      id: "vscode",
      label: "VS Code (Copilot)",
      home:
        process.platform === "darwin"
          ? path.join(h, "Library", "Application Support", "Code", "User")
          : process.platform === "win32"
            ? path.join(
                process.env.APPDATA ?? path.join(h, "AppData", "Roaming"),
                "Code",
                "User",
              )
            : path.join(h, ".config", "Code", "User"),
      bin: "code",
      classes: { selective: [], wholesale: [] },
      agentFormat: null,
      mcp: {
        file: "",
        format: "json",
        topKey: "servers",
      },
    },
  ].map((t) => {
    if (t.id === "vscode" && t.mcp) t.mcp.file = path.join(t.home, "mcp.json");
    return t as TargetDescriptor;
  });
}

export function getTarget(id: TargetId, homeOverride?: string): TargetDescriptor {
  const t = targetTable(homeOverride).find((t) => t.id === id);
  if (!t) throw new Error(`unknown target: ${id}`);
  return t;
}

function binOnPath(bin: string): boolean {
  const pathVar = process.env.PATH ?? "";
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of pathVar.split(path.delimiter)) {
    for (const ext of exts) {
      try {
        fs.accessSync(path.join(dir, bin + ext), fs.constants.X_OK);
        return true;
      } catch {
        /* keep looking */
      }
    }
  }
  return false;
}

export interface DetectResult {
  target: TargetDescriptor;
  binFound: boolean;
  homeExists: boolean;
  installed: boolean;
}

export function detectTargets(homeOverride?: string): DetectResult[] {
  return targetTable(homeOverride).map((target) => {
    const binFound = binOnPath(target.bin);
    const homeExists = fs.existsSync(target.home);
    return { target, binFound, homeExists, installed: binFound || homeExists };
  });
}
