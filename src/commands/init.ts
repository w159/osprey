// `osprey init` — the Vercel-style interactive onboarding:
// detect installed coding agents, let the user pick targets, choose
// symlink/copy, write osprey.json + starter registry, wire the upstream
// remote, then offer a first (dry-run) sync.

import fs from "node:fs";
import path from "node:path";
import * as p from "@clack/prompts";
import pc from "picocolors";
import type { OspreyConfig, Registry, TargetId } from "../types.js";
import { detectTargets } from "../core/targets.js";
import {
  CONFIG_FILE,
  DEFAULT_CONFIG,
  emptyRegistry,
  loadWorkspace,
  saveConfig,
  saveRegistry,
  type Workspace,
} from "../core/workspace.js";
import { ensureUpstream, git, initRepo, isRepo } from "../core/git.js";
import { syncAll } from "../core/sync.js";
import { printPlans } from "./sync.js";
import { spawnSync } from "node:child_process";

/** Seed a starter registry from whatever already exists in assets/. */
function seedRegistry(root: string, assetsDir: string): Registry {
  const reg = emptyRegistry();
  const base = path.join(root, assetsDir);
  const skillsDir = path.join(base, "skills");
  if (fs.existsSync(skillsDir)) {
    for (const name of fs.readdirSync(skillsDir).sort()) {
      if (fs.existsSync(path.join(skillsDir, name, "SKILL.md")))
        reg.skills.push({ id: name, source: `skills/${name}` });
    }
  }
  const agentsDir = path.join(base, "agents");
  if (fs.existsSync(agentsDir)) {
    for (const name of fs.readdirSync(agentsDir).sort()) {
      if (!name.endsWith(".md") || name.includes(".backup-")) continue;
      const id = name.replace(/\.agent\.md$/, "").replace(/\.md$/, "");
      reg.agents.push({ id, source: `agents/${name}` });
    }
  }
  return reg;
}

export async function initCommand(cwd: string): Promise<void> {
  p.intro(pc.bgCyan(pc.black(" osprey init ")));

  // 0. save location — where the source of truth lives
  let root = cwd;
  if (!fs.existsSync(path.join(cwd, CONFIG_FILE))) {
    const loc = await p.text({
      message: "Where should your osprey workspace (source of truth) live?",
      initialValue: cwd,
      validate: (v) => (v && v.trim() ? undefined : "enter a directory path"),
    });
    if (p.isCancel(loc)) return cancel();
    root = path.resolve(String(loc).replace(/^~(?=$|\/)/, process.env.HOME ?? "~"));
    fs.mkdirSync(root, { recursive: true });
  }

  const hasConfig = fs.existsSync(path.join(root, CONFIG_FILE));
  if (hasConfig) p.log.info(`Found existing ${CONFIG_FILE} — updating it.`);

  // 1. detect agents
  const detected = detectTargets();
  const options = detected.map((d) => ({
    value: d.target.id,
    label: d.target.label,
    hint: d.installed
      ? `detected (${d.binFound ? d.target.bin + " on PATH" : d.target.home})`
      : "not detected",
  }));
  const preselected = detected.filter((d) => d.installed).map((d) => d.target.id);

  const picked = await p.multiselect({
    message: "Which coding agents should osprey manage?",
    options,
    initialValues: preselected,
    required: true,
  });
  if (p.isCancel(picked)) return cancel();

  // 2. symlink vs copy
  const mode = await p.select({
    message: "How should assets be installed into each agent home?",
    options: [
      {
        value: "symlink",
        label: "Symlinks (recommended)",
        hint: "single source of truth — edits in your repo apply everywhere instantly",
      },
      { value: "copy", label: "Copies", hint: "no symlinks; re-run osprey sync after edits" },
    ],
    initialValue: "symlink",
  });
  if (p.isCancel(mode)) return cancel();

  // 3. write config — re-running init must never wipe per-target customization
  // (extraLinks etc.); unpicked targets are kept but disabled.
  const prior = hasConfig ? loadWorkspace(root).config : null;
  const config: OspreyConfig = {
    ...DEFAULT_CONFIG,
    ...(prior ?? {}),
    targets: {},
  };
  for (const [id, cfg] of Object.entries(prior?.targets ?? {}))
    config.targets[id as TargetId] = { ...cfg, enabled: false };
  for (const id of picked as TargetId[])
    config.targets[id] = {
      ...(prior?.targets?.[id] ?? {}),
      enabled: true,
      mode: mode as "symlink" | "copy",
    };
  const ws: Workspace = { root, config };
  saveConfig(ws);
  p.log.success(`Wrote ${CONFIG_FILE} (${(picked as string[]).join(", ")})`);

  // 4. registry
  const regPath = path.join(root, config.registryFile);
  if (!fs.existsSync(regPath)) {
    const seed = await p.confirm({
      message: `No registry found. Seed ${config.registryFile} from your ${config.assetsDir}/ library?`,
      initialValue: true,
    });
    if (p.isCancel(seed)) return cancel();
    const reg = seed ? seedRegistry(root, config.assetsDir) : emptyRegistry();
    saveRegistry(ws, reg);
    p.log.success(
      `Wrote ${config.registryFile} (${reg.skills.length} skills, ${reg.agents.length} agents active)`,
    );
    if (reg.skills.length + reg.agents.length > 60)
      p.log.warn(
        "That is a large active set — every active asset costs context tokens each session. Trim with `osprey remove`.",
      );
  }

  // ensure assets skeleton + gitignore local state
  for (const sub of ["agents", "skills", "commands", "hooks", "mcp"])
    fs.mkdirSync(path.join(root, config.assetsDir, sub), { recursive: true });
  const gi = path.join(root, ".gitignore");
  const giText = fs.existsSync(gi) ? fs.readFileSync(gi, "utf-8") : "";
  if (!giText.includes(".osprey/"))
    fs.writeFileSync(gi, giText + (giText.endsWith("\n") || !giText ? "" : "\n") + ".osprey/\nnode_modules/\n");

  // 5. git — change detection + the private-repo model both need it
  if (!isRepo(root)) {
    const doGit = await p.confirm({
      message: "Initialize a git repository here? (powers change detection and private GitHub backup)",
      initialValue: true,
    });
    if (!p.isCancel(doGit) && doGit) {
      const res = initRepo(root);
      if (res.ok) {
        git(root, "add", CONFIG_FILE, config.registryFile, ".gitignore");
        git(root, "commit", "-m", "osprey: initial workspace configuration");
        p.log.success("git repository initialized (config committed; commit your assets when ready)");
      } else {
        p.log.warn(`git init failed: ${res.stderr}`);
      }
    }
  }

  // 6. GitHub — private repo backup via gh, if available
  if (isRepo(root)) {
    const origin = git(root, "remote", "get-url", "origin");
    if (!origin.ok) {
      const ghOk = spawnSync("gh", ["auth", "status"], { encoding: "utf-8" }).status === 0;
      if (ghOk) {
        const wantGh = await p.confirm({
          message: "Create a private GitHub repo for this workspace and push? (via gh)",
          initialValue: false,
        });
        if (!p.isCancel(wantGh) && wantGh) {
          const name = await p.text({
            message: "Repository name",
            initialValue: path.basename(root),
          });
          if (!p.isCancel(name)) {
            git(root, "add", "-A");
            git(root, "commit", "-m", "osprey: workspace assets");
            const res = spawnSync(
              "gh",
              ["repo", "create", String(name), "--private", "--source", root, "--push"],
              { encoding: "utf-8" },
            );
            res.status === 0
              ? p.log.success(`private repo created and pushed (${String(name)})`)
              : p.log.warn(`gh repo create failed: ${res.stderr?.trim()}`);
          }
        }
      } else {
        p.log.info(
          "To back this up privately later:\n" +
            "  gh repo create <you>/" + path.basename(root) + " --private --source . --push",
        );
      }
    }
    const wire = await p.confirm({
      message: "Wire the public osprey repo as `upstream` so `osprey update` can pull improvements?",
      initialValue: false,
    });
    if (!p.isCancel(wire) && wire) {
      const res = ensureUpstream(root);
      res.ok ? p.log.success("upstream remote ready") : p.log.warn(`could not add upstream: ${res.stderr}`);
    }
  }

  // 7. point at existing setups
  const withContent = detectTargets().filter((d) => d.installed);
  if (withContent.length) {
    p.log.info(
      `Detected existing agent setups (${withContent.map((d) => d.target.id).join(", ")}).\n` +
        `Run ${pc.cyan("osprey import")} to pull their skills/agents/commands/MCP servers into this workspace\n` +
        `(dry-run first; ${pc.cyan("osprey import --apply")} to ingest, then ${pc.cyan("osprey sync --apply")}).`,
    );
  }

  // 6. first sync (dry-run)
  const doSync = await p.confirm({ message: "Preview the first sync now (dry-run)?", initialValue: true });
  if (!p.isCancel(doSync) && doSync) {
    const { loadRegistry } = await import("../core/workspace.js");
    const plans = syncAll(ws, loadRegistry(ws), { apply: false });
    printPlans(plans, false);
    p.log.info(`Run ${pc.cyan("osprey sync --apply")} to make it real.`);
  }

  p.outro("osprey is ready 🪶");
}

function cancel(): void {
  p.cancel("init aborted — nothing written beyond what was reported.");
  process.exitCode = 1;
}
