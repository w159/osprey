# Agent maintenance — set up / maintain / fix / doctor / optimize coding agents

Load this when the task is maintaining the **coding-agent setup itself** (this
workspace), not a target codebase. The workspace is the single source of truth;
each agent's config dir symlinks into it.

## The model (how the pieces fit)

- **Library** — `agents/`, `skills/`, `commands/`, `plugins/`: every asset, active or not.
- **Switchboard** — `registry/active.json`: the curated *active* set (agents, skills, plugins).
- **Engine** — `scripts/agent_assets.py`: `--validate`, `--build` (→ `dist/`), `--install`
  (→ `~/.claude` etc.), `--archive-inactive`, `--prune-runtime`.
- **Runtime** — `~/.claude/{agents,commands,skills}`, `~/.codex/...`, `~/.pi/agent/...`
  **symlink straight into this workspace.** So source files are loaded *directly*:
  an active agent's `agents/<id>.md` frontmatter must be runtime-valid
  (`name: <id>` lowercase-hyphen, `description`, `tools`, `model`), or that agent
  fails to load. `.toml`/per-tool adapters are *generated* into `dist/` by `--build`.

## The verbs

| Verb | Do this |
|---|---|
| **doctor** | `python3 ${CLAUDE_SKILL_DIR}/scripts/doctor.py` — read-only health check: registry, agent frontmatter, symlink integrity, dangling links, cruft. `--json` for machine output. |
| **fix** | Address each doctor error at its source in the workspace (never in the runtime symlink target). Re-run doctor to confirm. |
| **maintain / update** | Edit assets in the workspace; run `--validate`; for non-symlinked targets (e.g. Copilot `.github/`) run `--build` then `--install`. |
| **set up / repair an agent** | `python3 ${CLAUDE_SKILL_DIR}/scripts/setup.py --home ~/.claude` (dry-run) → review → `--apply`. Symlinks the agent's `{agents,commands,skills}` → workspace, backing up any real dir first. `--all` does claude+codex+pi; `--list` shows status. For non-symlink targets (Copilot `.github/`) use `--install` instead. Then doctor. |
| **optimize** | After `doctor` is clean, route to `references/claude-code-tuning.md` for capability/coverage tuning of the live setup. |

## Safety (inherits the seven laws)

- Read-only first: always `doctor` before changing anything.
- **Gate writes** (law 6): present findings + planned fixes, get go-ahead before mutating.
- Mutations go to the **workspace source**, never to the symlinked runtime copy.
- Archive (move), don't delete: reuse `archive/` like `agent_assets.py` does — reversible.
- Verify with evidence: re-run `doctor.py` and `scripts/run-tests.sh` after fixes; quote the result.

## Tests

`scripts/run-tests.sh` covers the registry, build pipeline, agent hygiene, and the
doctor itself (`tests/test_doctor.py`). Add a guard test for any new invariant you fix.
