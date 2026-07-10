#!/usr/bin/env node
// osprey — one source of truth for your coding agents.

import { Command } from "commander";
import pc from "picocolors";
import { findWorkspaceRoot, loadWorkspace, type Workspace } from "./core/workspace.js";
import { initCommand } from "./commands/init.js";
import { syncCommand } from "./commands/sync.js";
import {
  addCommand,
  doctorCommand,
  listCommand,
  removeCommand,
  statusCommand,
  updateCommand,
} from "./commands/manage.js";
import { importCommand } from "./commands/import.js";
import { shimCommand } from "./commands/shim.js";

function requireWorkspace(): Workspace {
  const root = findWorkspaceRoot(process.cwd());
  if (!root) {
    console.error(
      `${pc.red("no osprey workspace found")} — no osprey.json in this directory or any parent.\n` +
        `Run ${pc.cyan("osprey init")} inside your osprey repo (or a fresh directory) first.`,
    );
    process.exit(1);
  }
  return loadWorkspace(root);
}

const program = new Command()
  .name("osprey")
  .description(
    "Maintain skills, subagents, commands, MCP servers, and hooks across all your coding agents from one private repo.",
  )
  .version("0.1.0");

program
  .command("init")
  .description("interactive setup: detect agents, choose targets, seed the registry")
  .action(async () => {
    await initCommand(process.cwd());
  });

program
  .command("sync")
  .description("project the active asset set into every enabled agent home (dry-run by default)")
  .option("--apply", "actually make changes (default is a dry-run plan)")
  .option("--target <id...>", "sync specific agent(s) (claude|codex|copilot|opencode|pi|vscode)")
  .action((opts) => {
    process.exitCode = syncCommand(requireWorkspace(), opts);
  });

program
  .command("status")
  .description("detected agents, managed targets, and active asset counts")
  .action(() => {
    process.exitCode = statusCommand(requireWorkspace());
  });

program
  .command("doctor")
  .description("read-only health check: registry, symlinks, MCP configs, cruft")
  .option("--json", "machine-readable output")
  .action((opts) => {
    process.exitCode = doctorCommand(requireWorkspace(), opts);
  });

program
  .command("list [class]")
  .description("show library vs active assets (agents|skills|commands|hooks)")
  .action((cls) => {
    process.exitCode = listCommand(requireWorkspace(), cls);
  });

program
  .command("add <class> <id>")
  .description("activate a library asset (adds it to the registry)")
  .action((cls, id) => {
    process.exitCode = addCommand(requireWorkspace(), cls, id);
  });

program
  .command("remove <class> <id>")
  .description("deactivate an asset (keeps it in the library)")
  .action((cls, id) => {
    process.exitCode = removeCommand(requireWorkspace(), cls, id);
  });

program
  .command("import")
  .description(
    "pull existing setups INTO the workspace: live agent configs (MCP, skills, agents, commands) and legacy workspaces",
  )
  .option("--apply", "actually import (default is a dry-run report)")
  .option("--from <dir...>", "additional source workspace(s) to ingest, e.g. an old symlink farm")
  .option("--no-activate", "import into the library only; do not mark live assets active")
  .option("--target <id...>", "only import from these agents")
  .option("--prefer <side>", "conflict resolution: ours (keep library, default) or theirs (live source replaces, with backup)")
  .action((opts) => {
    process.exitCode = importCommand(requireWorkspace(), opts);
  });

program
  .command("update")
  .description("pull improvements from the public osprey repo (upstream remote) into your private fork")
  .action(() => {
    process.exitCode = updateCommand(requireWorkspace());
  });

program
  .command("shim")
  .description("(re)install the `osprey` launcher onto PATH and show its status")
  .action(() => {
    process.exitCode = shimCommand(requireWorkspace());
  });

// no args -> help with a hint
if (process.argv.length <= 2) {
  program.outputHelp();
  console.log(`\n${pc.dim("first time?")} ${pc.cyan("osprey init")}`);
} else {
  program.parseAsync(process.argv).catch((err) => {
    console.error(pc.red(String(err?.message ?? err)));
    process.exit(1);
  });
}
