// Git plumbing for the public-repo / private-fork model.
//
// GitHub cannot make a private fork of a public repo, so osprey uses the
// mirror pattern: the user's workspace is its own private repo with the public
// osprey repo wired as the `upstream` remote. `osprey update` fetches upstream
// and merges, so CLI/starter-asset updates flow in while the user's private
// assets and registry stay local.

import { spawnSync } from "node:child_process";

export const UPSTREAM_URL = "https://github.com/jmorg83/osprey.git";

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export function git(root: string, ...args: string[]): GitResult {
  const res = spawnSync("git", args, { cwd: root, encoding: "utf-8" });
  return {
    ok: res.status === 0,
    stdout: (res.stdout ?? "").trim(),
    stderr: (res.stderr ?? "").trim(),
  };
}

export function isRepo(root: string): boolean {
  const res = git(root, "rev-parse", "--show-toplevel");
  // must be THIS directory's repo, not a parent's
  return res.ok && res.stdout === root;
}

export function headCommit(root: string): string | null {
  const res = git(root, "rev-parse", "HEAD");
  return res.ok ? res.stdout : null;
}

/** Paths with uncommitted changes (staged, unstaged, or untracked) under `subpaths`. */
export function dirtyPaths(root: string, subpaths: string[]): string[] {
  const res = git(root, "status", "--porcelain", "--", ...subpaths);
  if (!res.ok || !res.stdout) return [];
  // porcelain v1: two status chars, then space(s), then the path
  return res.stdout.split("\n").map((l) => l.slice(2).trim()).filter(Boolean);
}

/** Commits on HEAD since `commit` (0 when commit is HEAD or unknown). */
export function commitsSince(root: string, commit: string): number {
  const res = git(root, "rev-list", "--count", `${commit}..HEAD`);
  return res.ok ? Number(res.stdout) || 0 : 0;
}

export function initRepo(root: string): GitResult {
  if (isRepo(root)) return { ok: true, stdout: "already a repository", stderr: "" };
  return git(root, "init", "-b", "main");
}

export function hasRemote(root: string, name: string): boolean {
  const res = git(root, "remote");
  return res.ok && res.stdout.split("\n").includes(name);
}

export function ensureUpstream(root: string, url: string = UPSTREAM_URL): GitResult {
  if (hasRemote(root, "upstream")) return git(root, "remote", "get-url", "upstream");
  return git(root, "remote", "add", "upstream", url);
}

export interface UpdateResult {
  fetched: boolean;
  merged: boolean;
  conflicts: boolean;
  message: string;
}

/** Fetch upstream and merge its default branch into the current branch. */
export function updateFromUpstream(root: string): UpdateResult {
  if (!isRepo(root))
    return { fetched: false, merged: false, conflicts: false, message: "not a git repository — run `git init` first" };
  if (!hasRemote(root, "upstream"))
    return { fetched: false, merged: false, conflicts: false, message: "no `upstream` remote — run `osprey init` or `git remote add upstream <public-osprey-url>`" };

  const fetch = git(root, "fetch", "upstream");
  if (!fetch.ok)
    return { fetched: false, merged: false, conflicts: false, message: `fetch failed: ${fetch.stderr}` };

  let branch = "main";
  const head = git(root, "symbolic-ref", "refs/remotes/upstream/HEAD", "--short");
  if (head.ok) branch = head.stdout.replace(/^upstream\//, "");
  else if (!git(root, "rev-parse", "--verify", "upstream/main").ok) branch = "master";

  const merge = git(root, "merge", "--no-edit", `upstream/${branch}`);
  if (merge.ok)
    return { fetched: true, merged: true, conflicts: false, message: merge.stdout || "already up to date" };

  const conflicts = git(root, "diff", "--name-only", "--diff-filter=U").stdout;
  return {
    fetched: true,
    merged: false,
    conflicts: Boolean(conflicts),
    message: conflicts
      ? `merge conflicts in:\n${conflicts}\nResolve them, then \`git commit\`. Your private assets always win — keep your side for anything under assets/ or registry/.`
      : `merge failed: ${merge.stderr}`,
  };
}
