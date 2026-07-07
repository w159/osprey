// MCP engine: parse the canonical mcp.json (Claude-native shape) into an IR,
// render per-target fragments, and merge them into live agent configs without
// ever clobbering user-authored servers. Faithful port of the Python reference
// (assets/scripts/agent_assets.py: _parse_native_mcp, _render_*_mcp,
// _merge_json_mcp, _merge_toml_mcp) including its dropped-field bookkeeping.

import fs from "node:fs";
import path from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import type { McpServerIR, Problem, TargetId } from "../types.js";
import { KNOWN_TARGETS } from "../types.js";
import type { TargetDescriptor } from "./targets.js";

// ---------------------------------------------------------------------------
// Parse canonical source
// ---------------------------------------------------------------------------

export function parseCanonicalMcp(obj: Record<string, any>): McpServerIR[] {
    const servers: McpServerIR[] = [];
    const mcpServers: Record<string, any> = obj.mcpServers ?? {};
    for (const [id, entry] of Object.entries<any>(mcpServers)) {
        const command: string | null = entry.command ?? null;
        const url: string | undefined = entry.url ?? entry.remote?.url;
        const transport = command ? "stdio" : "http";
        const exclude: string[] = entry.targets?.exclude ?? [];
        for (const t of exclude) {
            if (!KNOWN_TARGETS.includes(t as TargetId)) {
                throw new Error(
                    `mcp server '${id}': targets.exclude contains unknown target '${t}' (expected ${KNOWN_TARGETS.join(", ")})`,
                );
            }
        }
        if (transport === "http" && !url) {
            throw new Error(`mcp server '${id}' has neither command nor url`);
        }
        servers.push({
            id,
            description: entry.description ?? "",
            transport,
            command,
            args: [...(entry.args ?? [])],
            env: { ...(entry.env ?? {}) },
            remote:
                url ?
                    {
                        url,
                        headers: { ...(entry.headers ?? {}) },
                        bearerTokenEnvVar: entry.bearerTokenEnvVar ?? null,
                        oauth: entry.oauth,
                    }
                :   null,
            toolAllow: entry.toolAllow ?? ["*"],
            enabled: entry.enabled ?? true,
            targets: { exclude: exclude as TargetId[] },
        });
    }
    return servers;
}

export function loadCanonicalMcp(file: string): McpServerIR[] {
    if (!fs.existsSync(file)) return [];
    return parseCanonicalMcp(JSON.parse(fs.readFileSync(file, "utf-8")));
}

function included(srv: McpServerIR, target: TargetId): boolean {
    return srv.enabled && !srv.targets.exclude.includes(target);
}

/** Per-target env-var interpolation syntax for secret references. */
function secretRef(envVar: string, target: TargetId): string {
    if (target === "claude" || target === "copilot" || target === "vscode")
        return `\${${envVar}}`;
    if (target === "opencode") return `{env:${envVar}}`;
    return envVar; // codex / pi resolve the env-var name at runtime
}

function drop(problems: Problem[], code: string, id: string, detail: string) {
    problems.push({ severity: "info", code, path: id, detail });
}

// ---------------------------------------------------------------------------
// Renderers — each returns the server map for the target's top-level key
// ---------------------------------------------------------------------------

export function renderClaude(
    servers: McpServerIR[],
): [Record<string, any>, Problem[]] {
    const out: Record<string, any> = {};
    for (const srv of servers) {
        if (!included(srv, "claude")) continue;
        if (srv.transport === "stdio") {
            const e: Record<string, any> = {
                command: srv.command,
                args: srv.args,
            };
            if (Object.keys(srv.env).length) e.env = srv.env;
            out[srv.id] = e;
        } else {
            const e: Record<string, any> = { url: srv.remote!.url };
            if (Object.keys(srv.remote!.headers).length)
                e.headers = srv.remote!.headers;
            out[srv.id] = e;
        }
    }
    return [out, []];
}

export function renderCopilot(
    servers: McpServerIR[],
): [Record<string, any>, Problem[]] {
    const out: Record<string, any> = {};
    const problems: Problem[] = [];
    for (const srv of servers) {
        if (!included(srv, "copilot")) continue;
        if (srv.transport === "stdio") {
            const e: Record<string, any> = {
                type: "local",
                command: srv.command,
                args: [...srv.args],
                tools: [...srv.toolAllow],
            };
            if (Object.keys(srv.env).length) e.env = srv.env;
            out[srv.id] = e;
        } else {
            const e: Record<string, any> = {
                type: "http",
                url: srv.remote!.url,
                tools: [...srv.toolAllow],
            };
            if (Object.keys(srv.remote!.headers).length)
                e.headers = srv.remote!.headers;
            if (srv.remote!.bearerTokenEnvVar)
                e.authorization = `Bearer ${secretRef(srv.remote!.bearerTokenEnvVar, "copilot")}`;
            if (srv.remote!.oauth)
                drop(
                    problems,
                    "dropped_oauth",
                    srv.id,
                    "oauth is not supported by copilot; dropped",
                );
            out[srv.id] = e;
        }
    }
    return [out, problems];
}

export function renderOpencode(
    servers: McpServerIR[],
): [Record<string, any>, Problem[]] {
    const out: Record<string, any> = {};
    const problems: Problem[] = [];
    for (const srv of servers) {
        if (!included(srv, "opencode")) continue;
        if (srv.transport === "stdio") {
            const e: Record<string, any> = {
                type: "local",
                command: [srv.command, ...srv.args],
                enabled: true,
            };
            if (Object.keys(srv.env).length) e.environment = srv.env;
            if (srv.toolAllow.length && srv.toolAllow[0] !== "*")
                drop(
                    problems,
                    "dropped_tool_allow",
                    srv.id,
                    "toolAllow is not supported by opencode; dropped",
                );
            out[srv.id] = e;
        } else {
            const e: Record<string, any> = {
                type: "remote",
                url: srv.remote!.url,
                enabled: true,
            };
            if (Object.keys(srv.remote!.headers).length)
                e.headers = srv.remote!.headers;
            if (srv.remote!.bearerTokenEnvVar)
                e.authorization = `Bearer ${secretRef(srv.remote!.bearerTokenEnvVar, "opencode")}`;
            if (srv.remote!.oauth)
                drop(
                    problems,
                    "dropped_oauth",
                    srv.id,
                    "oauth is not supported by opencode; dropped",
                );
            out[srv.id] = e;
        }
    }
    return [out, problems];
}

export function renderPi(
    servers: McpServerIR[],
): [Record<string, any>, Problem[]] {
    const out: Record<string, any> = {};
    const problems: Problem[] = [];
    for (const srv of servers) {
        if (!included(srv, "pi")) continue;
        if (srv.transport !== "stdio") {
            drop(
                problems,
                "dropped_remote_server",
                srv.id,
                "pi adapter is stdio-only; remote server dropped",
            );
            continue;
        }
        const e: Record<string, any> = {
            command: srv.command,
            args: [...srv.args],
        };
        if (Object.keys(srv.env).length) e.env = srv.env;
        if (srv.toolAllow.length && srv.toolAllow[0] !== "*")
            drop(
                problems,
                "dropped_tool_allow",
                srv.id,
                "toolAllow is not supported by pi; dropped",
            );
        out[srv.id] = e;
    }
    return [out, problems];
}

export function renderVscode(
    servers: McpServerIR[],
): [Record<string, any>, Problem[]] {
    const out: Record<string, any> = {};
    const problems: Problem[] = [];
    for (const srv of servers) {
        if (!included(srv, "vscode")) continue;
        if (srv.transport === "stdio") {
            const e: Record<string, any> = {
                type: "stdio",
                command: srv.command,
                args: [...srv.args],
            };
            if (Object.keys(srv.env).length) e.env = srv.env;
            out[srv.id] = e;
        } else {
            const e: Record<string, any> = {
                type: "http",
                url: srv.remote!.url,
            };
            if (Object.keys(srv.remote!.headers).length)
                e.headers = srv.remote!.headers;
            if (srv.remote!.bearerTokenEnvVar)
                e.authorization = `Bearer ${secretRef(srv.remote!.bearerTokenEnvVar, "vscode")}`;
            if (srv.remote!.oauth)
                drop(
                    problems,
                    "dropped_oauth",
                    srv.id,
                    "oauth is not supported by vscode; dropped",
                );
            out[srv.id] = e;
        }
        if (srv.toolAllow.length && srv.toolAllow[0] !== "*")
            drop(
                problems,
                "dropped_tool_allow",
                srv.id,
                "toolAllow is not supported by vscode; dropped",
            );
    }
    return [out, problems];
}

function tomlEscape(s: string): string {
    return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** TOML table key: quote ids that aren't bare-key safe (e.g. "com.microsoft/azure"). */
function tomlKey(id: string): string {
    return /^[A-Za-z0-9_-]+$/.test(id) ? id : `"${tomlEscape(id)}"`;
}

/** Match a top-level [mcp_servers.<id>] header (bare or quoted id), returning the id. */
export function tomlServerHeader(line: string): string | null {
    const m = line.match(
        /^\[mcp_servers\.(?:"((?:[^"\\]|\\.)+)"|([A-Za-z0-9_-]+))\]\s*$/,
    );
    if (!m) return null;
    return m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2];
}

/** Match any [mcp_servers.<id>...] header including subtables, returning the id. */
function tomlServerBlockId(line: string): string | null {
    const m = line.match(
        /^\[mcp_servers\.(?:"((?:[^"\\]|\\.)+)"|([A-Za-z0-9_-]+))(\.|\])/,
    );
    if (!m) return null;
    return m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2];
}

export function renderCodexToml(servers: McpServerIR[]): [string, Problem[]] {
    const lines: string[] = [];
    const problems: Problem[] = [];
    for (const srv of servers) {
        if (!included(srv, "codex")) continue;
        lines.push(`[mcp_servers.${tomlKey(srv.id)}]`);
        if (srv.transport === "stdio") {
            lines.push(`command = "${tomlEscape(srv.command ?? "")}"`);
            if (srv.args.length) {
                lines.push("args = [");
                for (const arg of srv.args)
                    lines.push(`    "${tomlEscape(arg)}",`);
                lines.push("]");
            }
            for (const [k, v] of Object.entries(srv.env))
                lines.push(`env.${k} = "${tomlEscape(String(v))}"`);
        } else {
            lines.push(`url = "${tomlEscape(srv.remote!.url)}"`);
            lines.push('transport = "streamable_http"');
            if (srv.remote!.bearerTokenEnvVar)
                lines.push(
                    `bearer_token_env_var = "${tomlEscape(srv.remote!.bearerTokenEnvVar)}"`,
                );
            const headers = srv.remote!.headers;
            if (Object.keys(headers).length) {
                lines.push(`[mcp_servers.${tomlKey(srv.id)}.http_headers]`);
                for (const [hk, hv] of Object.entries(headers))
                    lines.push(`${hk} = "${tomlEscape(String(hv))}"`);
            }
        }
        if (srv.toolAllow.length && srv.toolAllow[0] !== "*")
            drop(
                problems,
                "dropped_tool_allow",
                srv.id,
                "toolAllow is not supported by codex; dropped",
            );
        if (srv.remote?.oauth)
            drop(
                problems,
                "dropped_oauth",
                srv.id,
                "oauth is not supported by codex; dropped",
            );
        lines.push("");
    }
    return [lines.join("\n"), problems];
}

function renderForTarget(
    target: TargetDescriptor,
    servers: McpServerIR[],
): [Record<string, any> | string, Problem[]] {
    switch (target.id) {
        case "claude":
            return renderClaude(servers);
        case "copilot":
            return renderCopilot(servers);
        case "opencode":
            return renderOpencode(servers);
        case "pi":
            return renderPi(servers);
        case "vscode":
            return renderVscode(servers);
        case "codex":
            return renderCodexToml(servers);
    }
}

// ---------------------------------------------------------------------------
// Merge into live configs (backup first; add-only by default)
// ---------------------------------------------------------------------------

export interface MergeDiff {
    added: string[];
    updated: string[];
    preserved: string[];
    backup: string | null;
}

function backupPath(live: string): string {
    return `${live}.backup-${Math.floor(Date.now() / 1000)}`;
}

/**
 * If any ancestor dir of `live` is a symlink (e.g. ~/.claude/mcp -> old
 * workspace), writing would silently mutate the symlink target. Replace the
 * symlinked dir with a real dir seeded with a copy of its previous contents,
 * and keep the old link as a timestamped backup.
 */
function ensureRealParent(live: string): string | null {
    const dir = path.dirname(live);
    let link: string | null = null;
    try {
        if (fs.lstatSync(dir).isSymbolicLink()) link = dir;
    } catch {
        return null;
    }
    if (!link) return null;
    const resolved = fs.realpathSync(link);
    const backup = `${link}.wholesale-backup-${Math.floor(Date.now() / 1000)}`;
    fs.renameSync(link, backup);
    fs.mkdirSync(link, { recursive: true });
    fs.cpSync(resolved, link, { recursive: true });
    return backup;
}

export function writeWithBackup(live: string, content: string): string | null {
    ensureRealParent(live);
    let backup: string | null = null;
    fs.mkdirSync(path.dirname(live), { recursive: true });
    if (fs.existsSync(live)) {
        backup = backupPath(live);
        fs.renameSync(live, backup);
    }
    fs.writeFileSync(live, content, "utf-8");
    return backup;
}

export function mergeJsonMcp(
    livePath: string,
    fragment: Record<string, any>,
    topKey: string,
    opts: { dryRun: boolean; addOnly: boolean; jsonc?: boolean },
): MergeDiff {
    let existing: Record<string, any> = {};
    if (fs.existsSync(livePath)) {
        const raw = fs.readFileSync(livePath, "utf-8");
        try {
            existing = (opts.jsonc ? parseJsonc(raw) : JSON.parse(raw)) ?? {};
        } catch {
            existing = {};
        }
    }
    const existingServers: Record<string, any> = {
        ...(existing[topKey] ?? {}),
    };
    const canonicalIds = new Set(Object.keys(fragment));
    const added = Object.keys(fragment).filter(
        (id) => !(id in existingServers),
    );
    const updated = Object.keys(fragment).filter((id) => id in existingServers);
    const preserved = Object.keys(existingServers).filter(
        (id) => !canonicalIds.has(id),
    );

    let backup: string | null = null;
    const nothingToDo =
        opts.addOnly ? added.length === 0 : Object.keys(fragment).length === 0;
    if (!opts.dryRun && !nothingToDo) {
        const merged = { ...existingServers };
        if (opts.addOnly) {
            for (const [id, entry] of Object.entries(fragment))
                if (!(id in merged)) merged[id] = entry;
        } else {
            Object.assign(merged, fragment);
        }
        const mergedObj = { ...existing, [topKey]: merged };
        // NOTE: JSONC comments outside the merged file are not preserved; opencode
        // users with hand-commented configs should review the timestamped backup.
        backup = writeWithBackup(
            livePath,
            JSON.stringify(mergedObj, null, 2) + "\n",
        );
    }
    return { added, updated, preserved, backup };
}

export function mergeTomlMcp(
    livePath: string,
    tomlFragment: string,
    opts: { dryRun: boolean; addOnly: boolean },
): MergeDiff {
    const existingText =
        fs.existsSync(livePath) ? fs.readFileSync(livePath, "utf-8") : "";

    const fragIds: string[] = [];
    const seen = new Set<string>();
    for (const line of tomlFragment.split("\n")) {
        const id = tomlServerHeader(line);
        if (id && !seen.has(id)) {
            fragIds.push(id);
            seen.add(id);
        }
    }
    const existingIds = new Set<string>();
    for (const line of existingText.split("\n")) {
        const id = tomlServerHeader(line);
        if (id) existingIds.add(id);
    }
    const added = fragIds.filter((id) => !existingIds.has(id));
    const updated = fragIds.filter((id) => existingIds.has(id));
    const preserved = [...existingIds].filter((id) => !seen.has(id));

    let backup: string | null = null;
    const nothingToDo = opts.addOnly && added.length === 0;
    if (!opts.dryRun && !nothingToDo) {
        let mergedText: string;
        if (opts.addOnly) {
            const idsToAdd = new Set(added);
            const linesToAdd: string[] = [];
            let inBlock = false;
            for (const line of tomlFragment.split("\n")) {
                if (line.startsWith("[")) {
                    const id = tomlServerBlockId(line);
                    inBlock = id ? idsToAdd.has(id) : false;
                }
                if (inBlock) linesToAdd.push(line);
            }
            const pruned = existingText.replace(/\n+$/, "");
            mergedText =
                pruned ?
                    `${pruned}\n\n${linesToAdd.join("\n").trim()}\n`
                :   `${linesToAdd.join("\n").trim()}\n`;
        } else {
            // Remove existing canonical blocks, then append the full fragment.
            const resultLines: string[] = [];
            let skip = false;
            for (const line of existingText.split("\n")) {
                if (line.startsWith("[")) {
                    const id = tomlServerBlockId(line);
                    skip = id ? seen.has(id) : false;
                }
                if (!skip) resultLines.push(line);
            }
            const pruned = resultLines.join("\n").replace(/\n+$/, "");
            mergedText =
                pruned ?
                    `${pruned}\n\n${tomlFragment.trim()}\n`
                :   `${tomlFragment.trim()}\n`;
        }
        backup = writeWithBackup(livePath, mergedText);
    }
    return { added, updated, preserved, backup };
}

/** Render + merge canonical servers into one target's live MCP config. */
export function syncMcpToTarget(
    target: TargetDescriptor,
    servers: McpServerIR[],
    opts: { dryRun: boolean; addOnly: boolean },
): { diff: MergeDiff; problems: Problem[] } {
    if (!target.mcp) throw new Error(`target ${target.id} has no MCP support`);
    const [fragment, problems] = renderForTarget(target, servers);
    const diff =
        target.mcp.format === "toml" ?
            mergeTomlMcp(target.mcp.file, fragment as string, opts)
        :   mergeJsonMcp(
                target.mcp.file,
                fragment as Record<string, any>,
                target.mcp.topKey,
                {
                    ...opts,
                    jsonc: target.mcp.format === "jsonc",
                },
            );
    return { diff, problems };
}
