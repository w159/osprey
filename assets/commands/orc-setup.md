---
name: orc-setup
description: Set up or repair a coding agent's symlinks into the workspace source of truth (Claude/Codex/Pi or a custom --home), backing up any real dir first.
argument-hint: "[--home ~/.somdir | --all] [--apply]"
---

# /orc-setup

Wire a coding agent's config dir to the workspace so it loads the curated agents/commands/skills live.

1. Show the plan (dry-run is the default — it never mutates):

   ```bash
   python3 scripts/setup.py $ARGUMENTS
   ```

   - `--list` (or no args): show known homes (claude, codex, pi) and their link status.
   - `--home ~/.claude`: plan links for one home. `--all`: every known home.
2. Present the plan. Any existing **real directory** will be backed up to a timestamped
   `.backup-<ts>` sibling before it's replaced by a symlink — call that out.
3. **Gate:** writing into an agent home (`~/.claude`, `~/.codex`, …) is an outward change.
   Get explicit go-ahead, then re-run with `--apply`.
4. Verify: `python3 scripts/doctor.py` should report the home's
   subdirs as `-> workspace`. Quote it as evidence.

See `scripts/agent-maintenance.md` for the full model.
