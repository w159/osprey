# Changelog

All notable changes to osprey. Newest first. Dates are US Eastern.

## 2026-07-07

### Fixed
- **Sync now prunes orphaned agent renders and no longer leaves stale files behind.**
  Root cause: `.osprey/state.json` deployments were a flat list keyed by workspace
  root only, not `(home, target)`, so (a) rendered-target pruning could not identify
  which files belonged to which home and left renamed/removed agents on disk, and
  (b) syncing one repo against multiple homes clobbered tracking. Live impact found:
  18 orphaned `orc-*` agent renders (9 each in `~/.codex/agents` and
  `~/.copilot/agents`) that Codex/Copilot still loaded.
  - `src/core/state.ts`: `Deployment` gains a `home` field; records dedupe on
    `(home, target, cls, id)`; `migrateLegacyHome()` backfills `home` from each
    record's path on load; `deploymentExists()` lets sync detect a recorded
    deployment whose file is gone and re-create it (if active) or GC the record
    (if deactivated) — this cleared 4 false `missing_deployment` doctor warnings.
  - `src/core/sync.ts`: rendered-target prune scans the output dir (not just state)
    and removes orphans; deployment lookups filter by `home` so homes never clobber.
  - `src/core/render.ts`: renders now carry a provenance marker
    (`# osprey-managed: do not edit` in codex TOML; `<!-- osprey-managed: do not edit -->`
    in the copilot `.agent.md` body, after the frontmatter so parsing is unaffected).
    Prune of untracked files requires the marker (codex also accepts a legacy
    signature), closing a false-positive where a hand-authored minimal Copilot agent
    could be deleted.
  - Tests: `tests/sync.test.ts` +8 (tracked-orphan prune, two-home no-clobber,
    recreate-missing, GC-deactivated, markerless-preserved). Suite 48 -> 56, green.
  - Remediation applied to this machine: 18 pre-marker orphans removed (backup at
    `.osprey/orphan-backup-*`), `sync --apply` re-rendered 152 agents with markers.
    Verified by re-inspection: `~/.codex/agents` and `~/.copilot/agents` now hold
    exactly the 76 active agents, 0 orphans; doctor clean.
  - Evidence: `docs/evidence/orphan-prune-verification.txt`.

- **`osprey sync --target` accepts multiple ids and validates them.** It was
  single-valued, so `--target codex --target copilot` silently synced only the last.
  Now variadic (`--target codex copilot` syncs both), and an unknown or disabled
  target id errors with exit 1 instead of being silently ignored. Found via an
  end-to-end deactivate/prune/reactivate round-trip that also confirmed pruning works
  across all four managed targets and that repeat syncs are no-ops. `src/cli.ts`,
  `src/commands/sync.ts`, `README.md`; +5 tests (suite 56 -> 61, green).

### Added
- **Plugin + marketplace import** in `osprey import` (`importPluginState` in
  `src/core/import.ts`; report in `src/commands/import.ts`; 2 tests). Add-only union
  of `installed_plugins.json` + `known_marketplaces.json`; detects when the live
  plugins dir already resolves into the workspace. Independently verified.
  Evidence: `docs/evidence/plugin-import-verification.txt`.

### Changed
- `.gitignore`: allowlisted the `docs/` SSOT subtree (root `*.md` + architecture/,
  features/, specs/, audits/, lessons/, wiki/, plans/, evidence/, reference_files/)
  while keeping `docs/.run/` ignored, so the atlas single-source-of-truth is tracked.
  Secret protections unchanged; verified no secrets tracked.

### Tooling
- CLI made invokable via `npm link` (`osprey` -> `~/.local/bin/osprey`, `0.1.0`).

### Investigated (no code change)
- Claude plugin sweep: 8 deleted `assets/plugins/*` were dangling symlinks to
  non-existent iCloud paths, not referenced by `installed_plugins.json`. Not
  load-bearing; recommend tightening the plugins `.gitignore` to metadata-only
  (deferred, separate change).
