// A bot's workspace: the instruction and memory files that come over, and its picture.
import { join } from "node:path";
import {
  WHY,
  fileFacts,
  findInside,
  isEntry,
  isFile,
  listInside,
  skipUnlessMissing,
  stillLeads,
} from "./files.ts";
import type { OpenClawFile, OpenClawPicture, RootSeen, Skipped } from "./types.ts";

const ROOT_FILES = new Set(["AGENTS.md", "SOUL.md", "USER.md", "IDENTITY.md", "MEMORY.md"]);
/** Read by the skills reader. */
const SKILL_FOLDERS = new Set(["skills", ".agents"]);

type Workspace = { path: string; seen: RootSeen; outside: boolean };

/**
 * The workspace's files that come over; everything else in it is reported as skipped. In a
 * workspace outside the home, what is left is only counted: those files are not OpenClaw's. Each
 * folder is listed, and each file read, only while the workspace still leads where it was seen
 * and the folder or file is the one below it (`listInside`, `fileFacts`).
 */
export function readWorkspaceFiles(workspace: Workspace, into: Skipped[]): OpenClawFile[] {
  const files: OpenClawFile[] = [];
  const skipped: Skipped[] = workspace.outside ? [] : into;
  const listed = listInside(workspace.path, workspace.seen, "");
  if (!Array.isArray(listed)) skipUnlessMissing(skipped, "folder", workspace.path, listed);
  for (const entry of Array.isArray(listed) ? listed : []) {
    const path = join(workspace.path, entry.name);
    if (entry.isSymbolicLink()) skipped.push(linked(path));
    else if (ROOT_FILES.has(entry.name) && entry.isFile())
      take(fileFacts(entry.name, workspace.path, workspace.seen, entry.name), path, files, skipped);
    else if (entry.name === "memory" && entry.isDirectory())
      readMemory(workspace, "memory", files, skipped);
    else if (entry.name === ".agents" && entry.isDirectory()) {
      const inner = listInside(workspace.path, workspace.seen, ".agents");
      if (!Array.isArray(inner)) skipUnlessMissing(skipped, "folder", path, inner);
      for (const each of Array.isArray(inner) ? inner : []) {
        if (each.name !== "skills")
          skipped.push({ what: "file", where: join(path, each.name), why: WHY.notTaken });
      }
    } else if (!SKILL_FOLDERS.has(entry.name)) {
      skipped.push({
        what: entry.isDirectory() ? "folder" : "file",
        where: path,
        why: WHY.notTaken,
      });
    }
  }
  const counts = Map.groupBy(skipped === into ? [] : skipped, (each) => each.why);
  for (const [why, left] of counts) {
    into.push({
      what: `${left.length} ${left.length === 1 ? "file" : "files"}`,
      where: workspace.path,
      why,
      ...(LINKED.has(why) ? { left: "linkedFiles" as const, count: left.length } : {}),
    });
  }
  return files;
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

/** A file read for its facts, or counted as left behind with why. */
function take(
  facts: OpenClawFile | { why: string },
  path: string,
  files: OpenClawFile[],
  skipped: Skipped[],
): void {
  if (!("why" in facts)) files.push(facts);
  else if (LINKED.has(facts.why)) skipped.push(linked(path, facts.why));
  else skipped.push({ what: "file", where: path, why: facts.why });
}

/**
 * Markdown under `memory/`, all of it but the dreaming notes in `memory/.dreams/`, by whatever
 * letter case names that folder where case does not count (`isEntry`).
 */
function readMemory(
  workspace: Workspace,
  rel: string,
  files: OpenClawFile[],
  skipped: Skipped[],
): void {
  const folder = join(workspace.path, rel);
  const listed = listInside(workspace.path, workspace.seen, rel);
  if (!Array.isArray(listed)) skipUnlessMissing(skipped, "folder", folder, listed);
  for (const entry of Array.isArray(listed) ? listed : []) {
    const name = `${rel}/${entry.name}`;
    const path = join(workspace.path, name);
    if (entry.isSymbolicLink()) skipped.push(linked(path));
    else if (entry.isDirectory()) {
      if (rel === "memory" && isEntry(folder, entry.name, ".dreams"))
        skipped.push({ what: "folder", where: path, why: WHY.notTaken });
      else readMemory(workspace, name, files, skipped);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
      take(fileFacts(name, workspace.path, workspace.seen, name), path, files, skipped);
    else skipped.push({ what: "file", where: path, why: WHY.notMarkdown });
  }
}

/** `identity.avatar`: a file inside the workspace, an http(s) address or a data URI. Never fetched. */
export function readPicture(
  avatar: string | undefined,
  workspace: Workspace | undefined,
  skipped: Skipped[],
): OpenClawPicture | undefined {
  if (avatar === undefined) return undefined;
  if (/^https?:\/\//i.test(avatar)) return { kind: "url", url: avatar };
  if (/^data:/i.test(avatar)) return { kind: "data", uri: avatar };
  if (!workspace) return undefined;
  const { path, seen } = workspace;
  const found =
    /^[a-z][a-z0-9+.-]*:|^~|\0/i.test(avatar) || !stillLeads(path, seen)
      ? { why: WHY.outside }
      : findInside(path, avatar.replace(/\\/g, "/"), seen);
  if (isFile(found) && stillLeads(path, seen)) return { kind: "file", path: found.path };
  const why = "why" in found ? found.why : isFile(found) ? WHY.outside : WHY.notFile;
  skipped.push({ what: "picture", where: join(path, avatar), why });
  return undefined;
}
