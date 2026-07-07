// Subagent renderers. Formats differ per runtime, so agents are RENDERED into
// each target's native shape (not raw-symlinked): Claude/OpenCode/Pi load
// Claude-style .md, Copilot wants <id>.agent.md, Codex wants TOML with
// developer_instructions. Ported from agent_assets.py _render_*_agent.

import fs from "node:fs";
import type { RegistryEntry } from "../types.js";

export interface ParsedAgent {
    frontmatter: Record<string, string>;
    body: string;
}

/** Parse a simple `---` fenced YAML frontmatter block (flat string values only). */
export function parseAgentMd(text: string): ParsedAgent {
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    if (!m) return { frontmatter: {}, body: text };
    const frontmatter: Record<string, string> = {};
    let currentKey: string | null = null;
    for (const line of m[1].split(/\r?\n/)) {
        const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
        if (kv) {
            currentKey = kv[1];
            frontmatter[currentKey] = kv[2].replace(/^['"]|['"]$/g, "");
        } else if (currentKey && /^\s+\S/.test(line)) {
            frontmatter[currentKey] += " " + line.trim();
        }
    }
    return { frontmatter, body: m[2] };
}

function fmtFrontmatter(fields: Record<string, string>, body: string): string {
    const lines = ["---"];
    for (const [k, v] of Object.entries(fields)) lines.push(`${k}: ${v}`);
    lines.push("---", "");
    return lines.join("\n") + body;
}

function title(id: string): string {
    return id
        .split("-")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
}

function tomlEscape(s: string): string {
    return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function renderClaudeAgent(entry: RegistryEntry, parsed: ParsedAgent): string {
    const fields: Record<string, string> = {
        name: entry.id,
        description: parsed.frontmatter.description ?? "",
    };
    const tools = entry.tools?.join(", ") ?? parsed.frontmatter.tools;
    if (tools) fields.tools = tools;
    fields.model = parsed.frontmatter.model ?? "inherit";
    return fmtFrontmatter(fields, parsed.body);
}

export function renderCopilotAgent(
    entry: RegistryEntry,
    parsed: ParsedAgent,
): string {
    const fields: Record<string, string> = {
        name: entry.display_name ?? parsed.frontmatter.name ?? title(entry.id),
        description: parsed.frontmatter.description ?? "",
    };
    const tools = entry.tools?.join(", ") ?? parsed.frontmatter.tools;
    if (tools) fields.tools = tools;
    return fmtFrontmatter(fields, parsed.body);
}

export function renderCodexAgent(
    entry: RegistryEntry,
    parsed: ParsedAgent,
): string {
    const fields: Record<string, string> = {
        name: entry.id.replace(/-/g, "_"),
        description: parsed.frontmatter.description ?? "",
        model_reasoning_effort: "medium",
        sandbox_mode: "workspace-write",
    };
    const lines = Object.entries(fields).map(
        ([k, v]) => `${k} = "${tomlEscape(v)}"`,
    );
    lines.push('developer_instructions = """');
    lines.push(parsed.body.replace(/\\/g, "\\\\").replace(/"""/g, '\\"\\"\\"'));
    lines.push('"""');
    return lines.join("\n") + "\n";
}

export type AgentFormat = "claude-md" | "copilot-agent-md" | "codex-toml";

export function agentFileName(id: string, format: AgentFormat): string {
    switch (format) {
        case "claude-md":
            return `${id}.md`;
        case "copilot-agent-md":
            return `${id}.agent.md`;
        case "codex-toml":
            return `${id}.toml`;
    }
}

export function renderAgentFile(
    entry: RegistryEntry,
    sourcePath: string,
    format: AgentFormat,
): string {
    const parsed = parseAgentMd(fs.readFileSync(sourcePath, "utf-8"));
    switch (format) {
        case "claude-md":
            return renderClaudeAgent(entry, parsed);
        case "copilot-agent-md":
            return renderCopilotAgent(entry, parsed);
        case "codex-toml":
            return renderCodexAgent(entry, parsed);
    }
}
