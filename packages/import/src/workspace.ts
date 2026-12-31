// A bot's workspace: the instruction and memory files that come over, its picture, and what stays.
import type { Dirent } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  WHY,
  andFolder,
  entries,
  entriesOf,
  entriesOrNone,
  fileFacts,
  findInside,
  goneReason,
  isFile,
  whyNoEntries,
  type SeenFolder,
} from "./files.ts";
import type { Allowed } from "./roots.ts";
import type { OpenClawFile, OpenClawPicture, Skipped } from "./types.ts";

const ROOT_FILES = new Set(["AGENTS.md", "SOUL.md", "USER.md", "IDENTITY.md", "MEMORY.md"]);
/** Read by the skills reader. */
const SKILL_FOLDERS = new Set(["skills", ".agents"]);

/**
 * The workspace's files that come over; everything else in it is reported as skipped, and counted
 * where a person may look for it: not a hidden entry, nor `picture`, which comes over by itself. In
 * a workspace outside the home, what is left is only counted: those files are not OpenClaw's.
 */
export function readWorkspaceFiles(
  { path: workspace, outside, folders }: Allowed,
  into: Skipped[],
  picture?: OpenClawPicture,
): OpenClawFile[] {
  const files: OpenClawFile[] = [];
  const skipped: Skipped[] = outside ? [] : into;
  const found = entriesOf(folders);
  if (found === undefined) skipped.push(gone("folder", workspace, whyNoEntries(folders)));
  for (const entry of found ?? []) {
    const path = join(workspace, entry.name);
    if (entry.isSymbolicLink()) skipped.push(linked(path));
    else if (ROOT_FILES.has(entry.name) && entry.isFile())
      take(fileFacts(entry.name, path, folders), path, files, skipped);
    else if (entry.name === "memory" && entry.isDirectory())
      readMemory(path, "memory", folders, files, skipped);
    else if (entry.name === ".agents" && entry.isDirectory()) {
      for (const inner of entriesOrNone(path).filter((each) => each.name !== "skills")) {
        skipped.push({ what: "file", where: join(path, inner.name), why: WHY.notTaken });
      }
    } else if (!SKILL_FOLDERS.has(entry.name)) {
      const what = entry.isDirectory() ? "folder" : "file";
      const isPicture = picture?.kind === "file" && holdsOnly(path, entry, picture.path);
      skipped.push(
        isPicture ? { what, where: path, why: WHY.notTaken } : stays(what, path, WHY.notTaken),
      );
    }
  }
  const counts = Map.groupBy(skipped === into ? [] : skipped, (each) =>
    JSON.stringify([each.why, each.left]),
  );
  for (const left of counts.values()) {
    into.push({
      what: `${left.length} ${left.length === 1 ? "file" : "files"}`,
      where: workspace,
      why: left[0]!.why,
      ...(left[0]?.left === undefined ? {} : { left: left[0].left, count: left.length }),
    });
  }
  return files;
}

const isHidden = (name: string) => name.startsWith(".");

/** Something that doesn't come over: counted for the person, unless it is hidden. */
const stays = (what: string, where: string, why: string): Skipped => ({
  what,
  where,
  why,
  ...(isHidden(basename(where)) ? {} : { left: "filesBeside" as const, count: 1 }),
});

/** Whether the entry at `path` is `file`, or a folder with nothing else in it but hidden entries. */
function holdsOnly(path: string, entry: Dirent, file: string): boolean {
  if (path === file) return true;
  if (!entry.isDirectory() || dirname(file) !== path) return false;
  try {
    return entries(path).every(({ name }) => isHidden(name) || join(path, name) === file);
  } catch {
    return false;
  }
}

/** A link of either kind: a symbolic one, or a file with more than one name. */
const LINKED = new Set<string>([WHY.link, WHY.hardLink]);

const linked = (path: string, why: string = WHY.link): Skipped => ({
  what: "file",
  where: path,
  why,
  left: "linkedFiles",
  count: 1,
});

/** Something that was there, and by now can't be read or is another. */
const gone = (what: string, where: string, why: string): Skipped => ({
  what,
  where,
  why,
  left: goneReason(why),
  count: 1,
});

/** A file read for its facts, or counted as left behind with why. */
export function take(
  facts: OpenClawFile | { why: string },
  path: string,
  files: OpenClawFile[],
  skipped: Skipped[],
): void {
  if (!("why" in facts)) files.push(facts);
  else if (LINKED.has(facts.why)) skipped.push(linked(path, facts.why));
  else skipped.push(gone("file", path, facts.why));
}

/** Markdown under `memory/`, all of it but the dreaming notes in `memory/.dreams/`. */
function readMemory(
  folder: string,
  rel: string,
  above: readonly SeenFolder[],
  files: OpenClawFile[],
  skipped: Skipped[],
): void {
  const folders = andFolder(above, folder);
  const found = folders && entriesOf(folders);
  if (found === undefined) return void skipped.push(gone("folder", folder, whyNoEntries(folders)));
  for (const entry of found) {
    const name = `${rel}/${entry.name}`;
    const path = join(folder, entry.name);
    if (entry.isSymbolicLink()) skipped.push(linked(path));
    else if (entry.isDirectory()) {
      if (name === "memory/.dreams")
        skipped.push({ what: "folder", where: path, why: WHY.notTaken });
      else readMemory(path, name, folders ?? [], files, skipped);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
      take(fileFacts(name, path, folders ?? []), path, files, skipped);
    else skipped.push(stays("file", path, WHY.notMarkdown));
  }
}

/** `identity.avatar`: a file inside the workspace, an http(s) address or a data URI. Never fetched. */
export function readPicture(
  avatar: string | undefined,
  workspace: string,
  skipped: Skipped[],
): OpenClawPicture | undefined {
  if (avatar === undefined) return undefined;
  if (/^https?:\/\//i.test(avatar)) return { kind: "url", url: avatar };
  if (/^data:/i.test(avatar)) return { kind: "data", uri: avatar };
  const found = /^[a-z][a-z0-9+.-]*:|^~|\0/i.test(avatar)
    ? { why: WHY.outside }
    : findInside(workspace, avatar.replace(/\\/g, "/"));
  if (isFile(found)) return { kind: "file", path: found.path };
  const why = "why" in found ? found.why : WHY.notFile;
  skipped.push({ what: "picture", where: join(workspace, avatar), why });
  return undefined;
}
