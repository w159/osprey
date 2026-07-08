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

/**
 * Self-identifying provenance marker so orphan-pruning never has to guess
 * ownership from a render's structural shape alone (see
 * looksLikeOspreyRender). One literal string, embedded differently per
 * format so it never touches the agent's actual instructions:
 *  - codex-toml: a top-level `#` comment line, outside the triple-quoted
 *    developer_instructions string entirely — verified TOML-comment syntax,
 *    zero effect on parsing or on the rendered prompt body.
 *  - copilot-agent-md: an HTML comment as the body's first line, placed
 *    strictly AFTER the closing frontmatter `---` fence. This cannot affect
 *    frontmatter parsing (the frontmatter block is already closed before this
 *    line begins) — the only documented custom-annotation frontmatter field,
 *    `metadata`, is described upstream as "an object consisting of a name
 *    and value pair" with no confirmed nested-map syntax and is explicitly
 *    "not used in VS Code and other IDE custom agents", so a frontmatter key
 *    was rejected as the marker location: an unrecognized top-level key
 *    triggers a Copilot CLI "unknown field ignored" warning on every load
 *    (github/copilot-cli#2187), which is the exact non-breaking bar this
 *    marker must clear.
 */
const OSPREY_RENDER_MARKER = "osprey-managed: do not edit";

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
    // Marker rides in the body, strictly after the closing frontmatter fence,
    // so it can never be mistaken for (or interfere with) a frontmatter key.
    const body = `<!-- ${OSPREY_RENDER_MARKER} -->\n${parsed.body}`;
    return fmtFrontmatter(fields, body);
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
    // Marker is a bare TOML comment line, kept outside developer_instructions
    // entirely so it never appears in the agent's actual rendered prompt.
    const lines = [`# ${OSPREY_RENDER_MARKER}`, ...Object.entries(fields).map(
        ([k, v]) => `${k} = "${tomlEscape(v)}"`,
    )];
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

/**
 * Structural ownership signature: does this content look like osprey's own
 * render for `format`? Used ONLY to decide whether an UNTRACKED file (no
 * matching state.json record — e.g. a render from a version prior to the
 * marker below, or whose tracking entry was lost) is safe to prune as an
 * orphan, without ever touching a user-authored file. A file that DOES have
 * a matching state.json record is proven ours by that record alone and is
 * pruned unconditionally once it's no longer in the desired set — this
 * function is never consulted for that case (see syncTarget's rendered-agent
 * prune loop in sync.ts).
 *
 * codex-toml: the marker comment is checked first; the legacy triple-field
 * match is kept as a fallback so untracked, unmarked renders written by a
 * pre-marker osprey version (the exact real-world orc-*.toml pollution this
 * function was written to clean up) are still recognized. That combination
 * of fields is specific to renderCodexAgent and not something a hand-authored
 * prompt would coincide with, so the fallback carries no false-positive risk.
 *
 * copilot-agent-md: the marker is REQUIRED, full stop — no structural
 * fallback. The prior heuristic (frontmatter keys subset of
 * name/description/tools) was proven, empirically, to also match ordinary
 * hand-authored Copilot agents (a minimal name+description frontmatter is
 * about as plain as a human-written agent gets), which deleted a genuine
 * user file with no warning. Requiring the marker means an untracked file
 * without it is left alone even if it happens to look render-shaped; the
 * cost is that copilot renders from before the marker existed, with no
 * state.json record either, are no longer auto-prunable — a documented,
 * acceptable trade against silently deleting real user content.
 */
export function looksLikeOspreyRender(content: string, format: AgentFormat): boolean {
    switch (format) {
        case "codex-toml":
            return (
                content.includes(`# ${OSPREY_RENDER_MARKER}`) ||
                (/^name = "/m.test(content) &&
                    content.includes('sandbox_mode = "workspace-write"') &&
                    content.includes('developer_instructions = """'))
            );
        case "copilot-agent-md":
            return content.includes(`<!-- ${OSPREY_RENDER_MARKER} -->`);
        case "claude-md":
            return false; // claude-md agents are symlinked, never rendered/pruned this way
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
