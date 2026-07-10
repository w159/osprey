# Evidence: osprey CLI restored (dist/cli.js rebuild)

Date: 2026-07-10
Change: rebuilt `dist/cli.js` via `npm run build` (tsc) after the `osprey shim`
launcher had overwritten the compiled entrypoint, breaking every invocation.

## Failure reproduced (before fix)

```
$ osprey doctor
file:///Users/jerry/MEGA/Projects/Agentic/osprey/dist/cli.js:2
# osprey launcher (deployed by `osprey shim`). Resolves the workspace from the
^
SyntaxError: Invalid or unexpected token
```

Node loaded `dist/cli.js` as an ES module and hit a `#!/bin/sh` shell script
instead of JavaScript. The bin symlink chain makes `dist/cli.js` the live
executable:

```
~/.local/bin/osprey -> ../lib/node_modules/osprey-cli/dist/cli.js
~/.local/lib/node_modules/osprey-cli -> /Users/jerry/MEGA/Projects/Agentic/osprey  (npm link)
```

## Fix

```
$ npm run build
> osprey-cli@0.1.0 build
> tsc -p tsconfig.json
EXIT: 0
```

## Verification (fresh, independent)

1. Shebang/entrypoint is valid JS again
```
$ head -3 dist/cli.js
#!/usr/bin/env node
// osprey — one source of truth for your coding agents.
import { Command } from "commander";
```

2. Direct node execution, no SyntaxError
```
$ node dist/cli.js --version
0.1.0
EXIT: 0
```

3. Installed shim from /tmp (no workspace) — clean error, not a crash
```
$ osprey --version
0.1.0        (EXIT 0)
$ osprey doctor
no osprey workspace found — no osprey.json in this directory or any parent.
EXIT: 1
```

4. Installed shim from repo — runs, produces doctor output
```
$ osprey doctor
WARNING backup_cruft  /Users/jerry/.claude/mcp/mcp.json.backup-... (+27 lines)
EXIT: 0
```

5. Help renders full subcommand list
```
$ osprey --help
Commands: init sync status doctor list add remove import update help
EXIT: 0
```

## Verdict

CLI working. No `SyntaxError` on any path. Exit codes correct (0 on success, 1
on the expected no-workspace case).

## Orphan cleanup (dist matched to src)

The `shim`/`guard`/`runtime` modules exist only on branch
`feat/osprey-self-driving-guardrails`, not on main. Their compiled outputs were
stale orphans left in `dist/` by a prior feature-branch build; the stale
`dist/core/shim.js` is what wrote the launcher over `dist/cli.js`. Removed them
so main's `dist` matches main's `src`:

```
$ rm -f dist/core/shim.js dist/core/guard.js dist/core/runtime.js
$ diff <(ls src/core/ | sed 's/\.ts$//' | sort) <(ls dist/core/ | sed 's/\.js$//' | sort)
$ echo $?
0        # PARITY OK: dist/core matches src/core

$ node dist/cli.js --version   -> 0.1.0
$ osprey --version             -> 0.1.0
```

## Open follow-up (decision for the user)

The `osprey shim` command and its guardrails feature live only on
`feat/osprey-self-driving-guardrails`, never merged to main. Decision needed:
merge that branch (and fix the shim so it never targets `dist/cli.js`), or drop
it. Until then, building that branch locally can re-clobber `dist/cli.js`;
recovery is `npm run build` on main.
