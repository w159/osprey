# Changelog

All notable changes to this repository's shipped state are recorded here, newest first.

## 2026-07-10 - Fix: `osprey` / `osprey doctor` crash (`dist/cli.js` clobbered by stale shim launcher)

**Symptom**: `osprey` and `osprey doctor` crashed on every invocation with
`SyntaxError: Invalid or unexpected token` at `dist/cli.js:2`. Node was
parsing a `#!/bin/sh` shell launcher as an ES module.

**Cause**: The compiled entrypoint `dist/cli.js` had been overwritten by an
`osprey shim` launcher script. `package.json:6-8` declares
`"bin": { "osprey": "dist/cli.js" }`, and the local install resolves
`~/.local/bin/osprey` through `~/.local/lib/node_modules/osprey-cli` (npm
link) to that same file, so clobbering `dist/cli.js` breaks every entry
point.

**Root cause (branch drift)**: The `shim`/`guard` feature is not part of
main. It exists only on `feat/osprey-self-driving-guardrails` (tip
`80b74a1`), which adds `src/core/shim.ts`, `src/core/guard.ts`, and a
`shim` subcommand (`shimCommand` imported and wired at
`src/cli.ts:18,113,116` on that branch). Main's `src/cli.ts:40-106`
registers only `init`, `sync`, `status`, `doctor`, `list`, `add`,
`remove`, `import`, `update` - no `shim` command, and main's `src/core/`
has no `shim.ts` or `guard.ts`. `dist/` is gitignored
(`.gitignore:154` = `**/dist/`), so a local build of the feature branch
left compiled output in `dist/core/` that main's `src/` does not produce.
Running the stale `dist/core/shim.js` from that orphaned build wrote its
launcher over `dist/cli.js`.

**Fix applied**:
- `npm run build` (`tsc -p tsconfig.json`, exit 0) regenerated a valid
  `dist/cli.js` from main's `src/cli.ts`.
- Orphaned stale build artifacts `dist/core/shim.js` and
  `dist/core/guard.js` (left over from a local build of
  `feat/osprey-self-driving-guardrails`, not reproducible from main's
  `src/`) were removed so `dist/` matches main's `src/` tree.

**Verification**: `osprey --version` -> `0.1.0`, exit 0. `osprey doctor`
exit 0 from the repo (cruft warnings only), exit 1 with a clean
"no osprey workspace found" message when run from a directory with no
workspace (`/tmp`). `osprey --help` lists all nine subcommands
(`init sync status doctor list add remove import update`). No
`SyntaxError` reproduced on any path. Full command transcripts in
`docs/evidence/2026-07-10-cli-rebuild-fix.md`.

A third orphan, `dist/core/runtime.js`, was found and removed in the same
pass (main's `src/core/` has no `runtime.ts`; it exists only on
`feat/osprey-self-driving-guardrails` alongside `shim.ts`/`guard.ts`). After
cleanup, `dist/core` matches `src/core` exactly (verified via `diff`, exit 0).
