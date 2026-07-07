# Cross-agent port

Carry one curated toolset across every coding agent you use, instead of
re-configuring each by hand. The source of truth is this workspace
(`registry/active.json` + `mcp/mcp.json`); the port machinery projects it into
each agent's native runtime and keeps them from drifting apart.

Load this when: syncing MCP servers across agents, onboarding a new agent home,
auditing which agents have which tools, or deciding how to port a skill/subagent/
hook to a non-Claude runtime.

---

## The six homes

All paths are the **home/user** scope (portable). Several agents also support a
per-repo scope; this skill targets the home scope so the toolset follows *you*.

| Agent | MCP config | Format | Top key |
|---|---|---|---|
| claude | `~/.claude/mcp/mcp.json` | JSON | `mcpServers` |
| codex | `~/.codex/config.toml` | TOML | `[mcp_servers.*]` |
| copilot (CLI) | `~/.copilot/mcp-config.json` | JSON | `mcpServers` |
| opencode | `~/.config/opencode/opencode.jsonc` | JSONC | `mcp` |
| pi | `~/.pi/agent/mcp.json` | JSON | `mcpServers` |
| vscode | `~/Library/Application Support/Code/User/mcp.json` | JSON | `servers` |

Paths/formats live in `scripts/detect.py` and `scripts/import_config.py` and are
asserted by `agent_assets._KNOWN_TARGETS`. The **canonical** server set lives in
`mcp/mcp.json` (Claude-native shape) and is rendered into each format by
`agent_assets.build_mcp` (`_render_codex_mcp_toml`, `_render_copilot_mcp`,
`_render_opencode_mcp`, `_render_pi_mcp`, `_render_vscode_mcp`).

---

## The verbs

Every verb is **read-only or dry-run by default**; nothing touches a live home
without an explicit `--apply`, and every apply backs up the target first. This
mirrors the law-6 "gate writes" discipline and the fail-safe hook contract.

### Read-only scanners

| Verb | Script | What it tells you |
|---|---|---|
| **detect** | `scripts/detect.py` | Per-agent: installed? where's its MCP file? how many servers? |
| **import** | `scripts/import_config.py` | Parse every live home → the UNION of servers, a presence matrix (who has what), and any conflicts. The "what's already out there" view. |
| **usage_audit** | `scripts/usage_audit.py` | Mines Claude/Codex/Copilot session transcripts for what skills/agents/MCP you *actually* invoke, and cross-references against the registry. The evidence behind which assets are worth keeping active. |
| **doctor** | `scripts/doctor.py` | Health check: registry validity, runtime-valid agent frontmatter, symlink integrity, selective-symlink token bloat, cruft. (`/orc-doctor`) |

```bash
python3 scripts/detect.py                 # capability table
python3 scripts/import_config.py --json    # proposed union + presence matrix
python3 scripts/usage_audit.py             # what you actually use, vs active set
python3 scripts/doctor.py                  # 0 exit = no error-severity findings
```

### Mutating verbs (gated)

| Verb | Script | Effect |
|---|---|---|
| **sync** | `scripts/sync_mcp.py` | Merge the canonical/managed server set into each home. Dry-run by default; `--apply` writes (backup first). **Add-only** unless `--force`. |
| **setup** | `scripts/setup.py` | Selective-symlink the registry-active agents/skills into a home (claude/codex/pi). Prevents per-session token bloat. Dry-run by default; `--apply` writes. (`/orc-setup`) |
| **port** | `scripts/port.py` | Interactive front-end: **detect → diff → pick → apply**, wrapping detect + sync. The guided UX. |

```bash
python3 scripts/sync_mcp.py --all                  # dry-run plan for every home
python3 scripts/sync_mcp.py --home codex --apply   # apply to one home (backs up)
python3 scripts/setup.py --home ~/.claude --apply  # selective-symlink active assets
python3 scripts/port.py                            # interactive menu (TTY)
python3 scripts/port.py --detect                   # non-interactive table
python3 scripts/port.py --diff --home vscode       # dry-run plan, one home
python3 scripts/port.py --apply --home pi --yes    # apply, skip the prompt
```

### What "managed" means

`sync_mcp` only touches the **universal managed set** —
`{context7, serena, claude-mem}` (`sync_mcp._UNIVERSAL_IDS`). Every other server
already in a target home (codex's niche servers, vscode's markitdown, etc.) is
**preserved, never overwritten**. Add `--force` to allow overwriting managed
entries; even then, unmanaged user servers are left alone.

---

## Backup & reversibility

- **Every apply backs up first.** MCP merges write a timestamped backup beside
  the live file (`agent_assets._backup_path`); `setup.py` renames a pre-existing
  real dir to `<class>.backup-<ts>` and a wholesale symlink to
  `<class>.wholesale-backup-<ts>` before converting.
- **Dry-run is the default** for `sync_mcp`, `setup`, and `port`. The plan prints
  exactly what would change; nothing is written until `--apply`.
- **Add-only by default.** Re-running a sync is idempotent and never clobbers a
  server you configured yourself.
- **Restore** = move the `.backup-<ts>` / `.wholesale-backup-<ts>` sibling back
  over the live path.

---

## How it ties into setup & doctor

`port`/`sync_mcp` handle **MCP** (the cross-agent toolset). `setup` handles
**which agents/skills are exposed** to a home (selective symlinks, no bloat).
`doctor` is the read-only check that ties them together and is the thing to run
before claiming any of this works:

```
detect ─┐
import ─┼─→  port (pick) ─→ sync_mcp --apply ─→  [live homes]
audit  ─┘                         │
setup --apply ────────────────────┤
                                  ▼
                              doctor  (verify: 0 errors)
```

A clean `doctor` run means: registry resolves, agent frontmatter is runtime-valid,
homes use selective symlinking (no token bloat), and there's no tracked cruft.

---

## Phase 2/3 — porting skills, subagents, hooks, instructions

MCP ports cleanly to all six because every agent reads MCP from a home-dir config
file. **Skills, subagents, and hooks do not share one format** — porting them is
per-runtime, and some targets have no native mechanism at all. The matrix below
is the authoritative map (sourced from each tool's official docs, June 2026).
`✓ home` = portable from a home dir; `repo` = per-repository only; `—` = no native
mechanism (use the fallback).

| Agent | Subagents | Skills | Hooks | Instructions |
|---|---|---|---|---|
| **claude** | ✓ home `~/.claude/agents/*.md` | ✓ home `~/.claude/skills/<n>/SKILL.md` | ✓ `~/.claude/settings.json` (`hooks`) | ✓ `~/.claude/CLAUDE.md` |
| **codex** | ✓ home `~/.codex/agents/*.toml` ⚠ TOML, not md | ✓ via plugins `~/.codex/plugins/` (SKILL.md) | ✓ `config.toml` / `hooks.json` | ✓ `~/.codex/AGENTS.md` |
| **copilot (CLI)** | ✓ home `~/.copilot/agents/*.agent.md` | ✓ home `~/.copilot/skills/` (SKILL.md) | — (no hook system) | ✓ `~/.copilot/instructions` |
| **copilot (cloud)** | repo `.github/agents/` | repo `.github/skills/` | — | repo `.github/copilot-instructions.md` |
| **opencode** | ✓ home `~/.config/opencode/agents/*.md` ⚠ needs `mode: subagent` | — (express as command/subagent) | ✓ TS plugins `~/.config/opencode/plugins/` | `opencode.json` `instructions[]` + AGENTS.md |
| **pi** | ⚠ needs `pi-subagents` extension | ✓ home `~/.pi/agent/skills/` (SKILL.md) | ⚠ TS extensions `~/.pi/agent/extensions/` | AGENTS.md (home + cwd) |
| **vscode** | ✓ home `~/.copilot/agents/*.agent.md` | partial → `.prompt.md` / agent-mode honors Copilot skills | — (instruction-scoped) | ✓ `.instructions.md` / `CLAUDE.md` / `AGENTS.md` |

Sources: code.claude.com/docs (sub-agents, skills, hooks); developers.openai.com/codex
(agents-md, subagents, plugins/build); docs.github.com/copilot (add-skills,
create-custom-agents, mcp); opencode.ai/docs (agents, plugins, rules, mcp-servers);
code.visualstudio.com/docs/copilot (custom-chat-modes, custom-instructions, mcp);
pi-mono README.

### The correct port mechanism (not raw symlinks)

Because the formats differ, **subagents/skills are ported through renderers, not
by symlinking the raw workspace `.md`**. `agent_assets.build_targets` renders each
registry agent into its native shape and writes them under `dist/agent-assets/<target>/`:

- `_render_claude_agent` → `claude/agents/<id>.md`
- `_render_copilot_agent` → `copilot/agents/<id>.agent.md`
- `_render_codex_agent` → `codex/agents/<id>.toml` (correct: Codex subagents are TOML)

Skills are copied verbatim (`SKILL.md` is already the shared standard) into
`claude/`, `copilot/`, `codex/` skill dirs. `install_targets` then copies the
rendered output into the live homes for **claude, copilot, codex** (the runtimes
verified to load home-dir assets in this format today).

### Implementation status & what remains

- **Done & verified:** MCP for all six (render + add-only merge with backup);
  native **subagent** rendering for claude/copilot/codex; **skill** copy for
  claude/copilot/codex; selective-symlink exposure (`setup.py`) for claude/codex/pi.
- **Mechanism known, not yet wired to live-home install:** opencode subagents
  (claude-format `.md` + an injected `mode: subagent`), vscode agents (copilot
  `.agent.md` shape). Renderers are straightforward; the gap is a live opencode/
  VS Code runtime to *verify* loading before auto-installing — so these are
  rendered-and-inspectable but not pushed into live homes by default.
- **No native target (document the fallback, don't fake a port):** opencode skills
  (none → model as a command/subagent), copilot/vscode hooks (none → use
  permission allowlists + instructions), pi subagents (require the `pi-subagents`
  extension).
- **Per-runtime, heterogeneous (not a single port):** hooks. Claude = `settings.json`
  merge (already shipped via `install_hooks.py`); opencode/pi = TypeScript plugin
  modules; codex = `config.toml`/`hooks.json`. Each is its own gated installer;
  the fail-safe + merge-not-clobber contract applies to every one.

> Honest boundary: anything marked ⚠ or "not yet wired" has **not** been verified
> by loading it in that agent's live runtime. Don't claim a skill/subagent/hook
> "works" in opencode/copilot-cloud/vscode/pi until it's been exercised there.
