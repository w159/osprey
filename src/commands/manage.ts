// `osprey list / add / remove / status / doctor / update` — registry curation
// and health, the day-to-day verbs.

import fs from "node:fs";
import path from "node:path";
import pc from "picocolors";
import type { Registry } from "../types.js";
import type { Workspace } from "../core/workspace.js";
import { loadRegistry, saveRegistry, entrySource } from "../core/workspace.js";
import { detectTargets } from "../core/targets.js";
import { enabledTargets } from "../core/sync.js";
import { runDoctor } from "../core/doctor.js";
import {
    updateFromUpstream,
    isRepo,
    headCommit,
    dirtyPaths,
    commitsSince,
} from "../core/git.js";
import { loadState } from "../core/state.js";

type Cls = keyof Registry;
const CLASSES: Cls[] = ["agents", "skills", "commands", "hooks"];

function asClass(input: string): Cls {
    const cls = (input.endsWith("s") ? input : input + "s") as Cls;
    if (!CLASSES.includes(cls)) {
        throw new Error(
            `unknown class '${input}' (expected: ${CLASSES.join(", ")})`,
        );
    }
    return cls;
}

/** Library = everything under assets/<cls>; active = registry entries. */
function libraryIds(ws: Workspace, cls: Cls): Map<string, string> {
    const dir = path.join(ws.root, ws.config.assetsDir, cls);
    const out = new Map<string, string>();
    if (!fs.existsSync(dir)) return out;
    for (const name of fs.readdirSync(dir).sort()) {
        if (name.startsWith(".") || name.includes(".backup-")) continue;
        const p = path.join(dir, name);
        if (cls === "skills" || cls === "hooks") {
            if (
                fs.statSync(p).isDirectory() ||
                fs.lstatSync(p).isSymbolicLink()
            )
                out.set(name, `${cls}/${name}`);
        } else if (name.endsWith(".md")) {
            out.set(
                name.replace(/\.agent\.md$/, "").replace(/\.md$/, ""),
                `${cls}/${name}`,
            );
        }
    }
    return out;
}

export function listCommand(ws: Workspace, clsInput?: string): number {
    const reg = loadRegistry(ws);
    const classes = clsInput ? [asClass(clsInput)] : CLASSES;
    for (const cls of classes) {
        const lib = libraryIds(ws, cls);
        const active = new Set(reg[cls].map((e) => e.id));
        console.log(
            pc.bold(
                `\n${cls}  ${pc.dim(`(${active.size} active / ${lib.size} in library)`)}`,
            ),
        );
        for (const [id] of lib) {
            console.log(
                `  ${active.has(id) ? pc.green("● active ") : pc.dim("○ library")} ${id}`,
            );
        }
        for (const e of reg[cls]) {
            if (!lib.has(e.id))
                console.log(
                    `  ${pc.red("● active ")} ${e.id} ${pc.red("(source missing!)")}`,
                );
        }
    }
    return 0;
}

export function addCommand(
    ws: Workspace,
    clsInput: string,
    id: string,
): number {
    const cls = asClass(clsInput);
    const reg = loadRegistry(ws);
    if (reg[cls].some((e) => e.id === id)) {
        console.log(`${id} is already active in ${cls}`);
        return 0;
    }
    const lib = libraryIds(ws, cls);
    const source = lib.get(id);
    if (!source) {
        console.error(
            `'${id}' not found in ${ws.config.assetsDir}/${cls}/ — available: ${[...lib.keys()].slice(0, 20).join(", ")}${lib.size > 20 ? ", …" : ""}`,
        );
        return 1;
    }
    reg[cls].push({ id, source });
    saveRegistry(ws, reg);
    console.log(
        pc.green(
            `✓ activated ${cls.replace(/s$/, "")} '${id}' — run \`osprey sync --apply\``,
        ),
    );
    return 0;
}

export function removeCommand(
    ws: Workspace,
    clsInput: string,
    id: string,
): number {
    const cls = asClass(clsInput);
    const reg = loadRegistry(ws);
    const before = reg[cls].length;
    reg[cls] = reg[cls].filter((e) => e.id !== id);
    if (reg[cls].length === before) {
        console.error(`'${id}' is not active in ${cls}`);
        return 1;
    }
    saveRegistry(ws, reg);
    console.log(
        pc.green(
            `✓ deactivated '${id}' — run \`osprey sync --apply\` to remove its links`,
        ),
    );
    return 0;
}

export function statusCommand(ws: Workspace): number {
    const reg = loadRegistry(ws);
    const enabled = new Set(enabledTargets(ws));
    console.log(pc.bold("workspace ") + ws.root);
    console.log(pc.bold("\nagents on this machine"));
    for (const d of detectTargets()) {
        const state =
            enabled.has(d.target.id) ? pc.green("managed")
            : d.installed ? pc.yellow("detected, not managed")
            : pc.dim("not detected");
        console.log(
            `  ${d.target.id.padEnd(9)} ${state}  ${pc.dim(d.target.home)}`,
        );
    }
    console.log(pc.bold("\nactive assets"));
    for (const cls of CLASSES)
        console.log(`  ${cls.padEnd(9)} ${reg[cls].length}`);
    const mcp = path.join(ws.root, ws.config.mcpSource);
    if (fs.existsSync(mcp)) {
        const n = Object.keys(
            JSON.parse(fs.readFileSync(mcp, "utf-8")).mcpServers ?? {},
        ).length;
        console.log(`  mcp       ${n} servers  ${pc.dim(ws.config.mcpSource)}`);
    }

    // git-based out-of-sync detection
    console.log(pc.bold("\nsync state"));
    if (!isRepo(ws.root)) {
        console.log(
            pc.yellow(
                "  not a git repository — change tracking disabled (git init to enable)",
            ),
        );
        return 0;
    }
    const state = loadState(ws.root);
    const dirty = dirtyPaths(ws.root, [
        ws.config.assetsDir,
        ws.config.registryFile,
        "osprey.json",
    ]);
    if (!state.lastSync) {
        console.log(pc.yellow("  never synced — run `osprey sync --apply`"));
    } else {
        const head = headCommit(ws.root);
        const behind =
            state.lastSync.commit && head !== state.lastSync.commit ?
                commitsSince(ws.root, state.lastSync.commit)
            :   0;
        const dirtyChanged =
            JSON.stringify([...dirty].sort()) !==
            JSON.stringify([...(state.lastSync.dirty ?? [])].sort());
        if (behind === 0 && !dirtyChanged) {
            console.log(
                pc.green(`  ✓ in sync — last sync ${state.lastSync.at}`),
            );
        } else {
            if (behind > 0)
                console.log(pc.yellow(`  ${behind} commit(s) since last sync`));
            if (dirtyChanged)
                console.log(
                    pc.yellow(
                        `  uncommitted asset changes since last sync (${dirty.length} dirty path(s))`,
                    ),
                );
            console.log(
                pc.yellow("  → out of sync — run `osprey sync --apply`"),
            );
        }
    }
    if (dirty.length) {
        console.log(
            pc.dim(
                `  uncommitted: ${dirty.slice(0, 5).join(", ")}${dirty.length > 5 ? ` … +${dirty.length - 5} more` : ""}`,
            ),
        );
    }
    return 0;
}

export function doctorCommand(ws: Workspace, opts: { json?: boolean }): number {
    const problems = runDoctor(ws, loadRegistry(ws));
    if (opts.json) {
        console.log(JSON.stringify(problems, null, 2));
    } else if (!problems.length) {
        console.log(pc.green("✓ healthy — no findings"));
    } else {
        for (const prob of problems) {
            const paint =
                prob.severity === "error" ? pc.red
                : prob.severity === "warning" ? pc.yellow
                : pc.dim;
            console.log(
                `${paint(prob.severity.toUpperCase().padEnd(7))} ${prob.code}  ${prob.path}\n        ${pc.dim(prob.detail)}`,
            );
        }
    }
    return problems.some((p) => p.severity === "error") ? 1 : 0;
}

export function updateCommand(ws: Workspace): number {
    const res = updateFromUpstream(ws.root);
    console.log(res.message);
    if (res.merged)
        console.log(
            pc.dim(
                "run `osprey sync --apply` to roll the update out to your agents",
            ),
        );
    return res.merged || (!res.fetched && !res.conflicts) ? 0 : 1;
}

/** Verify a registry entry's source still exists (used by tests). */
function entryExists(ws: Workspace, cls: Cls, id: string): boolean {
    const reg = loadRegistry(ws);
    const e = reg[cls].find((x) => x.id === id);
    return Boolean(e && fs.existsSync(entrySource(ws, e)));
}
