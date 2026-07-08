// The `osprey` launcher shim. `osprey sync --apply` (and `osprey shim`) write a
// tiny POSIX-sh launcher onto PATH that resolves the workspace from the pointer
// file ~/.osprey/home and execs the built CLI. This gives every coding agent a
// stable `osprey` command instead of `node dist/cli.js`, and keeps working if
// the clone moves (re-run to rewrite the pointer).

import fs from "node:fs";
import path from "node:path";
import { userHome, runtimeDir, homePointerPath } from "./runtime.js";
import type { Workspace } from "./workspace.js";

export const SHIM_SCRIPT = `#!/bin/sh
# osprey launcher (deployed by \`osprey shim\`). Resolves the workspace from the
# pointer file so \`osprey\` works from any directory. Do not edit by hand.
POINTER="\${OSPREY_HOME_POINTER:-$HOME/.osprey/home}"
if [ ! -f "$POINTER" ]; then
  echo "osprey: no workspace pointer at $POINTER - run \\\`osprey shim\\\` from your osprey repo" >&2
  exit 1
fi
OSPREY_HOME="$(cat "$POINTER")"
exec node "$OSPREY_HOME/dist/cli.js" "$@"
`;

export function shimDir(ws: Workspace, homeOverride?: string): string {
  const configured = ws.config.shimDir;
  if (configured) {
    return configured.startsWith("~/")
      ? path.join(userHome(homeOverride), configured.slice(2))
      : configured;
  }
  return path.join(userHome(homeOverride), ".local", "bin");
}

export function shimPath(ws: Workspace, homeOverride?: string): string {
  return path.join(shimDir(ws, homeOverride), "osprey");
}

export function isOnPath(dir: string): boolean {
  const parts = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const want = path.resolve(dir);
  return parts.some((p) => path.resolve(p) === want);
}

export interface ShimResult {
  shimPath: string;
  onPath: boolean;
  wrote: boolean;
}

export function installShim(
  ws: Workspace,
  opts: { apply: boolean; homeOverride?: string },
): ShimResult {
  const dir = shimDir(ws, opts.homeOverride);
  const sp = path.join(dir, "osprey");
  const onPath = isOnPath(dir);
  let wrote = false;
  if (opts.apply) {
    fs.mkdirSync(runtimeDir(opts.homeOverride), { recursive: true });
    fs.writeFileSync(homePointerPath(opts.homeOverride), ws.root + "\n", "utf-8");
    fs.mkdirSync(dir, { recursive: true });
    const existing = fs.existsSync(sp) ? fs.readFileSync(sp, "utf-8") : "";
    if (existing !== SHIM_SCRIPT) {
      fs.writeFileSync(sp, SHIM_SCRIPT, "utf-8");
      fs.chmodSync(sp, 0o755);
      wrote = true;
    }
  }
  return { shimPath: sp, onPath, wrote };
}
