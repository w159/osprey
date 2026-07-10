// `osprey shim` - (re)install the launcher and print its PATH status.

import pc from "picocolors";
import type { Workspace } from "../core/workspace.js";
import { installShim, shimDir } from "../core/shim.js";

export function shimCommand(ws: Workspace, opts?: { homeOverride?: string }): number {
  const res = installShim(ws, { apply: true, homeOverride: opts?.homeOverride });
  console.log(pc.green(`✓ shim installed: ${res.shimPath}`));
  if (!res.onPath) {
    console.log(
      pc.yellow(
        `  ${shimDir(ws, opts?.homeOverride)} is not on your PATH. Add it:\n` +
          `    export PATH="${shimDir(ws, opts?.homeOverride)}:$PATH"`,
      ),
    );
  }
  return 0;
}
