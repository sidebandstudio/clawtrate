// Both local checks include the branch, the index and edits on disk. Actions
// compares the two commits for the event, even if the checkout has local edits.
import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

/** Keep both paths of a move. A rename into docs/ still affects the code it left. */
export function diffNames(cwd: string, ...revisions: string[]): string[] {
  return git(cwd, "diff", "--name-only", "--no-renames", "-z", ...revisions, "--")
    .split("\0")
    .filter(Boolean);
}

/** A linked record is still present when deciding whether to check both themes. */
export function browserFiles(cwd: string): string[] {
  const suites = ["visual", "e2e-engine", "e2e-packaged", "e2e-updates"];
  return git(cwd, "ls-tree", "-r", "--name-only", "-z", "HEAD", "--", ...suites)
    .split("\0")
    .filter(Boolean);
}

/** Only regular files can be selected as individual unit tests. */
export function unitFiles(cwd: string, paths: readonly string[]): string[] {
  return git(cwd, "ls-tree", "-r", "-z", "HEAD", "--", ...paths)
    .split("\0")
    .filter((line) => line.startsWith("100"))
    .map((line) => line.slice(line.indexOf("\t") + 1));
}

export function branchDiff(cwd: string, ref: string) {
  const base = git(cwd, "merge-base", "--", ref, "HEAD").trim();
  return { base, files: diffNames(cwd, base, "HEAD") };
}

export function changes(cwd: string, ref: string) {
  const { base, files: committed } = branchDiff(cwd, ref);
  const paths = new Set(committed);
  // Keep index membership in the cache key. Some checks enumerate tracked files.
  const staged: string[] = [];
  const untracked: string[] = [];
  const status = git(
    cwd,
    "--no-optional-locks",
    "status",
    "--porcelain=v1",
    "--no-renames",
    "--untracked-files=all",
    "-z",
  );
  for (const entry of status.split("\0")) {
    if (!entry) continue;
    // In v1 each entry is the index and worktree status, one space, then the raw path.
    const file = entry.slice(3);
    paths.add(file);
    if (entry[0] === "?") untracked.push(file);
    else if (entry[0] !== " ") staged.push(file);
  }
  const files: string[] = [];
  const deleted: string[] = [];
  for (const file of [...paths].sort()) {
    const stat = lstatSync(join(cwd, file), { throwIfNoEntry: false });
    (stat && !stat.isDirectory() ? files : deleted).push(file);
  }
  return { base, files, deleted, staged, untracked };
}
