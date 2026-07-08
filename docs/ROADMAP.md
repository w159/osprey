# Roadmap

## Shipped (2026-07-07)
- Plugin + marketplace import in `osprey import` (independently verified).
- Sync orphan-render pruning + per-home deployment state + provenance markers;
  the 18 `orc-*` orphans cleaned from Codex/Copilot on this machine, doctor clean.
- `docs/` SSOT allowlisted in `.gitignore`.

## Delivered (2026-07-08)
- osprey self-driving + guardrails: PATH shim, osprey-driver skill, Claude
  PreToolUse hard-block, doctor guard section.

## Pending decision (uncommitted working tree)
- `assets/plugins/` carries uncommitted changes NOT part of the sync fix: 8 swept
  dangling-symlink dirs deleted (the sweep investigation recommends accepting these,
  do not restore) and `installed_plugins.json` / `known_marketplaces.json` updated by
  an earlier `osprey import --apply`. Left uncommitted pending your call: commit as a
  separate `chore` (accept deletions + record plugin state) or discard. Best paired
  with the plugins `.gitignore` tightening below.

## Follow-ups (not yet done)
- **Codex/Copilot guard enforcement.** Extend hard-block enforcement to Codex
  (~/.codex/hooks.json) and Copilot (~/.copilot/hooks/*.json); today they are
  steer-only.
- **Plugins `.gitignore` tightening.** Per the sweep investigation, allowlist only
  `assets/plugins/{installed_plugins,known_marketplaces,config}.json` instead of the
  whole subtree, so Claude Code's runtime symlink churn stops causing git noise.
- **Copilot commands surface.** `~/.copilot/commands` is unpopulated (6 registry
  commands go nowhere). Confirm via Copilot CLI docs whether a user commands dir is
  loaded before adding a mapping.
- **Backup cruft.** ~27 old `*.backup-*` files across the agent homes (doctor
  `backup_cruft`); safe to delete, low priority.
- **Legacy-orphan cleanup capability.** Pre-marker renders with no state record are
  intentionally not auto-pruned (that heuristic was the false-positive risk). A
  `doctor`-driven, confirmation-gated cleanup could handle future cases instead of a
  manual pass.
- **`safeToRemove` in `state.ts`** is now unreferenced in `src/`; remove or repurpose
  in a later cleanup.
- **Bash-based edits are not hard-blocked.** The guard hook matches only
  Edit/Write/MultiEdit/NotebookEdit. An agent using tee, sed -i, cp, or shell
  redirection against a managed path is steer-only (via the osprey-driver
  skill), not hard-blocked.
- **settings.json is user-editable, including the hook wiring.** An agent can
  edit ~/.claude/settings.json to remove the guard hook itself. This is
  intentional: settings.json is left user-editable rather than locked down.
