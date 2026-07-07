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
    /**
     * Built-in wholesale surface links: home-relative path -> assets-relative
     * source (dir or file). Applied whenever the source exists in the workspace;
     * an osprey.json extraLinks entry with the same home path overrides. This is
     * where each agent's full surface lives (rules, hooks, plugins, workflows,
     * global instructions, ...) so a bare osprey.json still gets full coverage.
     */
    defaultLinks: Array<{ home: string; source: string }>;
    /**
     * Per-file fanout: every assets/<sourceDir>/*<suffix> file gets its own
     * link in home/<homeDir>. Used where an agent loads mixed file types from
     * one folder that also holds user-authored files (e.g. VS Code User/prompts),
     * so a wholesale dir symlink would clobber the user's own content.
     */
    fileFanout: Array<{ homeDir: string; sourceDir: string; suffix: string }>;
    /**
     * Instruction files registered through the agent's config file rather than
     * a directory the agent scans (e.g. OpenCode's "instructions" array).
     * `sources` are assets-relative paths/globs; sync ensures each resolved
     * absolute path is present in the array (add-only, user entries preserved).
     */
    instructionsConfig?: { file: string; key: string; sources: string[] };
    /** Agent renderer: how subagent definitions must be shaped for this target. */
    agentFormat: "claude-md" | "copilot-agent-md" | "codex-toml" | null;
    mcp: {
        file: string;
        format: McpFormat;
        topKey: string;
    } | null;
}

const HOME = os.homedir();

function targetTable(homeOverride?: string): TargetDescriptor[] {
    const h = homeOverride ?? HOME;
    return [
        {
            id: "claude",
            label: "Claude Code",
            home: path.join(h, ".claude"),
            bin: "claude",
            classes: {
                selective: ["agents", "skills"],
                wholesale: ["commands"],
            },
            // ~/.claude loads every one of these surfaces; sources verified against
            // the live install (each was a hand-authored extraLink before v0.2).
            defaultLinks: [
                { home: "hooks", source: "hooks" },
                { home: "rules", source: "rules" },
                { home: "scripts", source: "scripts" },
                { home: "workflows", source: "workflows" },
                { home: "extensions", source: "extensions" },
                { home: "plans", source: "plans" },
                { home: "plugins", source: "plugins" },
                { home: "context-mode", source: "context-mode" },
                { home: "AGENTS.md", source: "AGENTS.md" },
                { home: "CLAUDE.md", source: "CLAUDE.md" },
            ],
            fileFanout: [],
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
            // Codex loads custom prompts from ~/.codex/prompts/*.md (flat files
            // only, no subdirectories) and global guidance from ~/.codex/AGENTS.md.
            // hooks/ is the conventional scripts dir referenced by the user's
            // ~/.codex/hooks.json (hooks are on by default; the json file itself
            // stays user-authored). ~/.codex/rules/*.rules is Starlark execpolicy
            // (command permissions), NOT markdown — never link assets/rules there.
            // Plugins are managed by `codex plugin` (marketplace snapshots wired in
            // config.toml); their on-disk cache is not a documented symlink surface.
            defaultLinks: [
                { home: "prompts", source: "commands" },
                { home: "hooks", source: "hooks" },
                { home: "AGENTS.md", source: "AGENTS.md" },
            ],
            fileFanout: [],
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
            // Copilot CLI has no user command dir; its global-instructions file is
            // ~/.copilot/copilot-instructions.md and per-topic instruction files
            // load from ~/.copilot/instructions/*.instructions.md. User-level hooks
            // are *.json files in ~/.copilot/hooks/ — fan out per file so the
            // user's own hook configs in that dir are never clobbered. Plugins are
            // managed by `copilot plugin install` into ~/.copilot/installed-plugins
            // with state in config.json; not a symlink surface.
            defaultLinks: [
                { home: "copilot-instructions.md", source: "AGENTS.md" },
                { home: "instructions", source: "instructions" },
            ],
            fileFanout: [
                { homeDir: "hooks", sourceDir: "hooks", suffix: ".json" },
            ],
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
            // OpenCode loads agents/, skills/ (SKILL.md format, Claude-compatible;
            // it also auto-discovers ~/.claude/skills), commands/, and
            // ~/.config/opencode/AGENTS.md (all plural dir names per its docs).
            // Markdown rules have no scanned dir — they register through the
            // "instructions" array in opencode.json(c). OpenCode plugins are JS/TS
            // modules in plugins/ (Bun-loaded); Claude-style marketplace plugins
            // are NOT compatible, so assets/plugins is never linked here.
            classes: { selective: ["agents", "skills"], wholesale: [] },
            defaultLinks: [
                { home: "commands", source: "commands" },
                { home: "AGENTS.md", source: "AGENTS.md" },
            ],
            fileFanout: [],
            instructionsConfig: {
                file: path.join(h, ".config", "opencode", "opencode.jsonc"),
                key: "instructions",
                sources: ["rules/*.md"],
            },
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
            classes: {
                selective: ["agents", "skills"],
                wholesale: ["commands"],
            },
            defaultLinks: [{ home: "AGENTS.md", source: "AGENTS.md" }],
            fileFanout: [],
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
                process.platform === "darwin" ?
                    path.join(
                        h,
                        "Library",
                        "Application Support",
                        "Code",
                        "User",
                    )
                : process.platform === "win32" ?
                    path.join(
                        process.env.APPDATA ??
                            path.join(h, "AppData", "Roaming"),
                        "Code",
                        "User",
                    )
                :   path.join(h, ".config", "Code", "User"),
            bin: "code",
            classes: { selective: [], wholesale: [] },
            defaultLinks: [],
            // VS Code loads *.instructions.md (and *.prompt.md / *.chatmode.md) from
            // the single User/prompts folder, which also holds user-authored files —
            // fan out per-file links so the user's own prompts are never clobbered.
            // Plugins install through the Extensions view (@agentPlugins) / "Chat:
            // Plugins" command; VS Code manages them itself — nothing to link.
            fileFanout: [
                {
                    homeDir: "prompts",
                    sourceDir: "instructions",
                    suffix: ".instructions.md",
                },
            ],
            agentFormat: null,
            mcp: {
                file: "",
                format: "json",
                topKey: "servers",
            },
        },
    ].map((t) => {
        if (t.id === "vscode" && t.mcp)
            t.mcp.file = path.join(t.home, "mcp.json");
        return t as TargetDescriptor;
    });
}

export function getTarget(
    id: TargetId,
    homeOverride?: string,
): TargetDescriptor {
    const t = targetTable(homeOverride).find((t) => t.id === id);
    if (!t) throw new Error(`unknown target: ${id}`);
    return t;
}

function binOnPath(bin: string): boolean {
    const pathVar = process.env.PATH ?? "";
    const exts =
        process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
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
        return {
            target,
            binFound,
            homeExists,
            installed: binFound || homeExists,
        };
    });
}
