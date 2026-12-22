// Reading inside a folder without following a link out of it. Roots (the home, a workspace,
// an agent folder) are taken as given; every part below a root is checked with lstat.
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  type Dirent,
  type Stats,
} from "node:fs";
import { isAbsolute, join, normalize, sep } from "node:path";
import type { OpenClawFile, Skipped } from "./types.ts";
import { withoutGatewayGuides } from "./guides.ts";

export const WHY = {
  link: "a link",
  notFile: "not a file",
  notTaken: "not brought over",
  notMarkdown: "not Markdown",
  outside: "outside the workspace",
  missing: "missing",
  newer: "written by a newer OpenClaw",
  notClosed: "OpenClaw was not closed cleanly; open and close it once",
  notTables: "a view or trigger where a table belongs",
  neverRead: "a folder that is never read",
  unreadable: "could not be read",
  failedCheck: "does not match its hash",
  inDatabase: "already in the database",
  hardLink: "a file with more than one name",
  tooLarge: "over the reader's size limit",
  tooLong: "a line over the reader's length limit",
  tooMany: "over the reader's limit of events in one chat",
  changedWhileRead: "archived or removed while the chat was read",
  writtenWhileRead: "written while the chat was read",
  badName: "a name OpenClaw does not allow",
} as const;

export type Found = { path: string; stat: Stats } | { why: string };

/** The entry `rel` names inside `root`, or why it can't be read. */
export function findInside(root: string, rel: string): Found {
  const clean = normalize(rel);
  if (isAbsolute(clean) || clean === ".." || clean.startsWith(`..${sep}`))
    return { why: WHY.outside };
  let path = root;
  let stat: Stats | undefined;
  for (const part of clean.split(sep).filter((each) => each && each !== ".")) {
    path = join(path, part);
    stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return { why: WHY.missing };
    if (stat.isSymbolicLink()) return { why: WHY.link };
  }
  return stat ? { path, stat } : { why: WHY.outside };
}

/** The entries of a folder, sorted by name; links are reported by the caller, never followed. */
export function entries(dir: string): Dirent[] {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
}

export const isDir = (found: Found): found is { path: string; stat: Stats } =>
  "stat" in found && found.stat.isDirectory();

export const isFile = (found: Found): found is { path: string; stat: Stats } =>
  "stat" in found && found.stat.isFile();

/**
 * A file's facts: path, size and hash, never its contents. Read from one descriptor opened
 * without following a link, or why it is not read: a file with more than one name is refused.
 */
export function fileFacts(name: string, path: string): OpenClawFile | { why: string } {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { why: code === "ENOENT" ? WHY.missing : code === "ELOOP" ? WHY.link : WHY.unreadable };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { why: WHY.notFile };
    if (stat.nlink !== 1) return { why: WHY.hardLink };
    const bytes = readFileSync(fd);
    const copy = withoutGatewayGuides(name, bytes);
    return {
      name,
      path,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      ...(copy !== bytes && { copySha256: createHash("sha256").update(copy).digest("hex") }),
    };
  } finally {
    closeSync(fd);
  }
}

/** Reads a small text file at `rel` inside `root`, or undefined when it isn't a plain file. */
export function readText(root: string, rel: string, maxBytes: number): string | undefined {
  const found = findInside(root, rel);
  if (!isFile(found) || found.stat.size > maxBytes) return undefined;
  return readFileSync(found.path, "utf8");
}

/** Records `found` as skipped when it exists but can't be read; a missing entry is not reported. */
export function skipUnlessMissing(
  skipped: Skipped[],
  what: string,
  where: string,
  found: Found,
): void {
  if ("why" in found && found.why !== WHY.missing) skipped.push({ what, where, why: found.why });
}
