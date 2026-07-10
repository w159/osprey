# Roadmap

## Done (shipped on `main`)

Subcommands registered in `src/cli.ts:40-106` (tip `1c9e0c0`):

- `init` - `src/cli.ts:40`
- `sync` - `src/cli.ts:47`
- `status` - `src/cli.ts:56`
- `doctor` - `src/cli.ts:63`
- `list [class]` - `src/cli.ts:71`
- `add <class> <id>` - `src/cli.ts:78`
- `remove <class> <id>` - `src/cli.ts:85`
- `import` - `src/cli.ts:92`
- `update` - `src/cli.ts:106`

Backing modules present in `src/core/`: `doctor.ts`, `git.ts`, `import.ts`,
`links.ts`, `mcp.ts`, `render.ts`, `state.ts`, `sync.ts`, `targets.ts`,
`workspace.ts`.

- 2026-07-10: `dist/cli.js` build restored after a stale shim launcher
  clobbered it. See `docs/CHANGELOG.md` (2026-07-10 entry) and
  `docs/evidence/2026-07-10-cli-rebuild-fix.md`.

## In flight / unmerged

**`feat/osprey-self-driving-guardrails`** (tip `80b74a1`, not merged to
main): adds a `shim` subcommand and a `guard` module.

- `src/cli.ts:18` on that branch imports `shimCommand` from
  `./commands/shim.js`.
- `src/cli.ts:113` registers a `.command("shim")`; `src/cli.ts:116` wires
  `shimCommand(requireWorkspace())`.
- `src/core/` on that branch adds `guard.ts`, `shim.ts`, and `runtime.ts`
  on top of main's module set.

This feature is not part of `main` and is not reachable by any user running
the published/linked CLI unless that branch is checked out and rebuilt.

### Follow-up decision needed

Merge `feat/osprey-self-driving-guardrails` into `main`, or drop it.
Neither has happened yet - the branch sits 1 commit ahead of a much older
divergence point (feature tip predates main tip `1c9e0c0`, `c6f7486`,
`7c40956`, `62866f1` by history), so it is unclear whether it is still
current against main. This decision is unresolved and needs an owner.

### Known hazard (root cause of the 2026-07-10 incident)

Building `feat/osprey-self-driving-guardrails` locally (`npm run build`)
compiles `src/core/shim.ts` and `src/core/guard.ts` into `dist/core/`.
Because `dist/` is gitignored (`.gitignore:154`), that compiled output is
not tied to a branch checkout - it persists in the working tree even after
switching back to `main`, where those source files do not exist. Running
the resulting `dist/core/shim.js` overwrites `dist/cli.js` (`package.json:7`
bin target) with a shell launcher, breaking `osprey` for every command
until `npm run build` is re-run from `main`.

As of 2026-07-10, the orphaned artifacts (`shim.js`, `guard.js`,
`runtime.js`) have all been removed and `dist/core` now matches `src/core`
exactly. The hazard recurs only if the feature branch is built locally again;
the merge/drop decision above resolves it permanently.
