---
name: orc-port
description: Port your MCP toolset across the six coding agents (claude, codex, copilot, opencode, pi, vscode) — detect → diff → pick → apply. Read-only by default; applies back up first.
argument-hint: "[--detect | --diff [--home <agent>] | --apply --home <agent> [--force]]"
---

# /orc-port

Carry the universal MCP set (`context7`, `serena`, `claude-mem`) across every
installed agent, without disturbing each agent's own servers. Read-only/dry-run
by default; an apply backs up each live file first and is add-only unless `--force`.

1. If no args, show the capability table and the dry-run plan, then stop and let
   the user pick a target:

   ```bash
   python3 scripts/port.py --detect
   python3 scripts/port.py --diff
   ```

   - `--detect` — which agents are installed, where their MCP file is, server counts.
   - `--diff [--home <agent>]` — exactly what would be added/preserved per home (no writes).

2. **Gate:** applying writes into an agent home is an outward change. Get explicit
   go-ahead, then apply to the chosen target (it backs up first):

   ```bash
   python3 scripts/port.py --apply --home <agent>
   ```

3. Verify with `/orc-doctor` and quote the result. The managed set is only
   `{context7, serena, claude-mem}`; every other server in a target is preserved.

Full model, verbs, and the per-agent capability matrix:
`scripts/cross-agent-port.md`.
