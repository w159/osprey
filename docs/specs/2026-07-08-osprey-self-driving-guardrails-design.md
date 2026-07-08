# osprey self-driving + guardrails — design

Date: 2026-07-08
Status: approved, pre-implementation

## Problem

Two related pains:

1. **Clunky invocation.** osprey is run as `node dist/cli.js <cmd>` from inside
   the repo. There is no stable `osprey` command a coding agent (or a human in a
   different directory) can call, and the output reads as a raw script rather
   than a first-class CLI.
2. **No guardrails.** Nothing stops a coding agent from "helpfully" editing
   files directly under a managed agent home (`~/.claude/skills`, `~/.codex/*`,
   `~/.copilot/*`, ...) instead of going through osprey. Those out-of-band edits
   produce results that are invisible to osprey, drift between machines, and get
   silently reverted on the next `sync` — the opposite of the repeatable,
   consistent experience osprey exists to provide.

## Goal

Make osprey drivable from inside any coding agent through one stable command,
and enforce that agents change agent-home config only through osprey — so every
machine converges to the same source of truth.

## Decisions (locked during brainstorming)

- Enforcement level: **skill + hard block (PreToolUse hook) + doctor drift
  check.** Not steer-only; not full lockdown (no read-only chmod, no
  auto-revert).
- Invocation: **osprey deploys a launcher shim** onto PATH. Not npm
  link/global; not npx-only.
- Skill scope: **all four** — operate assets, author new assets, manage MCP
  servers, diagnose & self-heal.

## Components

Four components, one spec.

### 1. `osprey` shim (invocation)

- New module `src/core/shim.ts`. New command `osprey shim [--dir <path>]`
  ([re]install or print status). Auto-invoked by `init` and `sync --apply`.
- Deploys a launcher to `~/.local/bin/osprey` (dir configurable via `--dir` and
  via `osprey.json` `shimDir`; default `~/.local/bin`). Contents:

  ```sh
  #!/bin/sh
  OSPREY_HOME="$(cat "${OSPREY_HOME_POINTER:-$HOME/.osprey/home}")"
  exec node "$OSPREY_HOME/dist/cli.js" "$@"
  ```

  where the workspace root is read at runtime from the pointer file
  `~/.osprey/home` (written at deploy time). The pointer indirection means the
  shim keeps working if the clone moves, as long as `osprey shim`/`sync` is
  re-run from the new location so the pointer is rewritten.
- If the chosen bin dir is not on `PATH`, print a warning with the exact
  `export PATH=...` line. Never fail the sync over shim placement.
- `osprey.json` gains an optional `shimDir` string field (default
  `~/.local/bin`).

### 2. `osprey-driver` skill (the operations manual)

- New library asset `assets/skills/osprey-driver/SKILL.md`, added to
  `registry/active.json` under `skills` so it syncs into every enabled agent
  home.
- Covers the four scopes:
  - **Operate assets:** `osprey list [class]`, `osprey add <class> <id>`,
    `osprey remove <class> <id>`, `osprey sync --apply`, `osprey status`.
  - **Author new assets:** create a new skill/subagent/command/MCP entry in the
    library with the correct folder + `SKILL.md` frontmatter + `mcp.json` shape,
    then activate it via `osprey add`. Never drop files directly into an agent
    home.
  - **Manage MCP servers:** edit the canonical `assets/mcp/mcp.json`, then
    `osprey sync --apply` to render/merge into each agent's native config. Never
    hand-edit `config.toml` / `mcp-config.json` / `.claude/mcp/mcp.json` in a
    home.
  - **Diagnose & self-heal:** read `osprey doctor` output, interpret
    drift/orphans, run the right remediation (`sync --apply`, targeted
    re-activate).
- States the prohibition explicitly and always pairs it with the command to run
  instead. Closes every workflow with "verify with `osprey doctor`".

### 3. Guard hook (hard block)

- On `sync --apply`, osprey regenerates a manifest `~/.osprey/managed-paths`: a
  newline-delimited list of absolute path prefixes derived from
  `.osprey/state.json` (every path osprey wrote/linked) plus each target's home
  surface. This is a byproduct of data osprey already computes.
- A fast PreToolUse shell hook is wired into each hook-capable agent home (same
  wiring mechanism as the existing lean-ctx hooks under `assets/hooks/`). It:
  1. reads the tool-call JSON from stdin,
  2. matches tool name in {Edit, Write, MultiEdit} (and the agent's equivalents),
  3. extracts the target file path,
  4. **denies** with a clear message if that path is under any managed prefix:
     `managed by osprey — do not edit directly. run: osprey add <class> <id> && osprey sync --apply`
- Pure shell reading a static file: no `node` cold-start per tool call.
- **Not** blocked: the workspace itself (`assets/`, `osprey.json`,
  `registry/`). That is where legitimate edits belong; the manifest excludes the
  workspace root.
- Path-resolution approach (chosen): **static manifest read by the shell hook.**
  Rejected alternatives: hook shells `osprey guard check <path>` (authoritative
  but node cold-start per edit); hardcoded home globs in the hook (no manifest,
  misses `extraLinks`/custom surfaces).

### 4. doctor integration (drift / verify)

- `osprey doctor` gains a `guard` section:
  - shim present and on `PATH`,
  - `~/.osprey/managed-paths` present and fresh (regenerated by the last sync),
  - guard hook wired in each hook-capable home.
- Contributes to the existing non-zero exit on drift.
- Labels each agent **enforced** (hook active) vs **steer-only** (no PreToolUse
  support) so the coverage gap is visible, not silent.

## Data flow

```
osprey sync --apply
  -> deploy active assets into each home (existing)
  -> record deployments in .osprey/state.json (existing)
  -> regenerate ~/.osprey/managed-paths from state + home surfaces (new)
  -> ensure ~/.local/bin/osprey shim + ~/.osprey/home pointer (new)
  -> ensure guard hook wired in each hook-capable home (new)

agent session
  -> osprey-driver skill steers the agent to use osprey commands
  -> if the agent still attempts an Edit/Write under a managed prefix
       -> guard hook DENIES with the osprey command to run instead
       -> agent runs `osprey add ... && osprey sync --apply`

osprey doctor
  -> confirms shim + manifest + hook chain healthy; flags drift
```

## Error handling

- **Shim:** bin dir not writable or not on PATH -> warn with manual
  instructions; do not fail the sync.
- **Guard hook:** fails **open** on unparseable input or a missing manifest
  (e.g. osprey not synced yet) so it can never brick an agent's ability to edit;
  it logs the skip rather than denying. The trade: a narrow miss window is
  acceptable versus locking a user out of all edits.
- **Non-hook agents:** Codex/Copilot/OpenCode where PreToolUse is unavailable
  get skill-level steer only; `doctor` marks them steer-only.

## Testing

- **Unit:**
  - manifest generation from a `state.json` fixture (correct prefixes, workspace
    root excluded),
  - shim content resolves the correct `OSPREY_HOME` from the pointer,
  - guard shell script denies a path under a managed prefix and allows a path
    outside it (feed fixture stdin to the script).
- **Integration:** extend the existing sandbox-home round-trip — `sync --apply`
  produces manifest + shim + hook; `doctor` reports healthy; a simulated
  managed-path edit is denied and a workspace edit is allowed.

## Out of scope (YAGNI)

- Read-only (`chmod a-w`) on synced renders.
- Auto-revert of out-of-band edits.
- CI-strict `--strict` mode beyond the existing exit-code behavior.

(These were the "full lockdown" option, not selected.)
