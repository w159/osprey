# Agent Orientation

## Build hazard: rebuild `dist/` after switching branches

`dist/` is gitignored (`.gitignore:154`, `**/dist/`) and is not cleaned on
branch switch. If you build `feat/osprey-self-driving-guardrails` (which
adds `src/core/shim.ts` and `src/core/guard.ts`, see `docs/ROADMAP.md`)
and then check out `main`, the compiled `dist/core/shim.js` and
`dist/core/guard.js` remain in the working tree even though main's
`src/core/` does not contain those source files. Running that stale
`shim.js` overwrites the bin entrypoint `dist/cli.js`
(`package.json:6-8`, `"bin": {"osprey": "dist/cli.js"}`) with a shell
launcher, which breaks every `osprey` invocation with
`SyntaxError: Invalid or unexpected token` at `dist/cli.js:2`.

**Before running `osprey` from a local checkout after switching branches,
or after building a feature branch, run `npm run build` from `main` to
regenerate `dist/cli.js` cleanly.** If `osprey` or `osprey doctor` throws
a `SyntaxError` at `dist/cli.js:2`, this is the known cause - see
`docs/CHANGELOG.md` (2026-07-10 entry) and
`docs/evidence/2026-07-10-cli-rebuild-fix.md` for the full diagnosis and
verification.
