---
name: orc-doctor
description: Health-check the coding-agent setup (registry, agent frontmatter, symlinks, cruft) across Claude/Codex/Pi and report findings with fixes.
argument-hint: "[--json]"
---

# /orc-doctor

Run the read-only cross-agent setup doctor and report.

1. Run the doctor from the workspace root:

   ```bash
   python3 scripts/doctor.py $ARGUMENTS
   ```

2. Summarize the findings grouped by severity (errors first). For each **error**,
   name the source file and the concrete fix (edit the workspace source, never the
   symlinked runtime copy).
3. If there are errors, propose the fixes and **wait for go-ahead** before changing
   anything (gate writes). After applying fixes, re-run the doctor and
   `scripts/run-tests.sh`, and quote the results as evidence.
4. If clean, say so and stop.

See `scripts/agent-maintenance.md` for the full model and verbs.
