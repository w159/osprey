// `osprey import [--from <dir>]... [--apply] [--no-activate]` — CLI wrapper
// around the import engine with a readable report. Dry-run by default.

import pc from "picocolors";
import type { Workspace } from "../core/workspace.js";
import { runImport, type ImportReport } from "../core/import.js";
import type { TargetId } from "../types.js";

function printImportReport(report: ImportReport, applied: boolean): void {
    if (report.mcp) {
        const { union, newInCanonical } = report.mcp;
        console.log(
            pc.bold(
                `\nMCP union — ${union.servers.size} servers total, ${newInCanonical.length} new to canonical`,
            ),
        );
        for (const [id, homes] of [...union.presence.entries()].sort()) {
            const mark =
                newInCanonical.includes(id) ? pc.green("+ ") : pc.dim("= ");
            console.log(
                `  ${mark}${id.padEnd(28)} ${pc.dim(homes.join(", "))}`,
            );
        }
        for (const c of union.conflicts) {
            console.log(
                `  ${pc.yellow("!")} ${c.id}: differing definitions in ${c.homes.join(", ")} — kept the most complete (${c.chosen})`,
            );
        }
    }

    if (report.plugins) {
        const p = report.plugins;
        console.log(
            pc.bold(
                `\nplugins — ${p.installed.length} installed, ${p.marketplaces.length} marketplaces`,
            ) +
                (p.linked ?
                    pc.dim(
                        "  (live plugins dir already served from this workspace)",
                    )
                :   ` — ${p.newPlugins.length} plugins + ${p.newMarketplaces.length} marketplaces new to workspace`),
        );
        for (const id of p.newMarketplaces)
            console.log(`  ${pc.green("+")} marketplace ${id}`);
        for (const id of p.newPlugins)
            console.log(`  ${pc.green("+")} plugin ${id}`);
    }

    const byStatus = (s: string) => report.assets.filter((a) => a.status === s);
    const imported = byStatus("imported");
    const identical = byStatus("identical");
    const conflicts = byStatus("conflict");
    const materialized = byStatus("materialized");
    const replaced = byStatus("replaced");

    console.log(
        pc.bold(
            `\nassets — ${imported.length} to import, ${identical.length} already in library, ${conflicts.length} conflicts, ${replaced.length} replaced by live source, ${materialized.length} symlinks to materialize`,
        ),
    );
    const counts = new Map<string, number>();
    for (const a of imported) counts.set(a.cls, (counts.get(a.cls) ?? 0) + 1);
    for (const [cls, n] of counts)
        console.log(`  ${pc.green("+")} ${String(n).padStart(4)} ${cls}`);
    for (const a of conflicts)
        console.log(
            `  ${pc.yellow("!")} ${a.cls}/${a.name}  differs from ${a.from}`,
        );

    const act = Object.entries(report.activated).filter(([, n]) => n);
    if (act.length)
        console.log(
            pc.bold("\nregistry activation: ") +
                act.map(([c, n]) => `${c} +${n}`).join(", "),
        );

    for (const p of report.problems) {
        const paint =
            p.severity === "error" ? pc.red
            : p.severity === "warning" ? pc.yellow
            : pc.dim;
        console.log(
            `  ${paint(p.severity.toUpperCase())} ${p.code} ${p.path}: ${p.detail}`,
        );
    }

    console.log(
        applied ?
            pc.green(
                "\n✓ imported — run `osprey sync --apply` to point every agent at the workspace",
            )
        :   pc.dim("\ndry-run — re-run with --apply to import"),
    );
}

export function importCommand(
    ws: Workspace,
    opts: {
        apply?: boolean;
        from?: string[];
        activate?: boolean;
        target?: string[];
        prefer?: string;
    },
): number {
    const report = runImport(ws, {
        apply: Boolean(opts.apply),
        activate: opts.activate !== false,
        fromWorkspaces: opts.from ?? [],
        targetsFilter:
            opts.target?.length ? (opts.target as TargetId[]) : undefined,
        prefer: opts.prefer === "theirs" ? "theirs" : "ours",
    });
    printImportReport(report, Boolean(opts.apply));
    return report.problems.some((p) => p.severity === "error") ? 1 : 0;
}
