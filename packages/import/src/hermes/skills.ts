// A profile's own skills: every folder with a SKILL.md under `<profile>/skills/`, at any depth
// (Hermes groups them in category folders), never through a link. The folders Hermes leaves out
// follow agent/skill_utils.py (EXCLUDED_SKILL_DIRS).
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  WHY,
  andFolder,
  entriesOf,
  findInside,
  isDir,
  isFile,
  readText,
  unchanged,
  type SeenFolder,
} from "../files.ts";
import { foldersOf, isWithin } from "../same-folder.ts";
import { changedSkill, frontMatter, leaveSkills, linkedSkill } from "../skills.ts";
import type { OpenClawSkill, Skipped } from "../types.ts";
import type { SkillSettings } from "./settings.ts";
import { HERMES_WHY } from "./why.ts";

const MAX_SKILL_BYTES = 1024 * 1024;
const EXCLUDED = new Set([
  ".git",
  ".github",
  ".hub",
  ".archive",
  ".curator_backups",
  ".locks",
  ".hermes-dist",
  ".venv",
  "venv",
  "node_modules",
  "site-packages",
  "__pycache__",
  ".tox",
  ".nox",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
]);

export function readHermesSkills(
  profile: string,
  above: readonly SeenFolder[],
  settings: SkillSettings,
  skipped: Skipped[],
): OpenClawSkill[] {
  const skills: OpenClawSkill[] = [];
  const own = foldersOf([join(profile, "skills")]);
  for (const named of settings.externalDirs) {
    const where = resolve(profile, named.replace(/^~(?=[\\/]|$)/, homedir));
    // One in the profile's own skills comes with them.
    if (isWithin(where, own)) continue;
    skipped.push({
      what: "skill folder",
      where,
      why: HERMES_WHY.outsideHome,
      left: "skillFolders",
    });
  }
  const top = findInside(profile, "skills");
  if (!isDir(top)) {
    leaveSkills(skipped, join(profile, "skills"), top);
    return skills;
  }
  /** The skills in the last of `folders`, which are the ones on the way to it. */
  const walk = (dir: string, folders: readonly SeenFolder[] | undefined) => {
    const found = folders && entriesOf(folders);
    if (folders === undefined || found === undefined)
      return void skipped.push(changedSkill("skills", dir));
    for (const entry of found) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) skipped.push(linkedSkill(path));
      else if (!entry.isDirectory() || EXCLUDED.has(entry.name))
        skipped.push({
          what: entry.isDirectory() ? "folder" : "file",
          where: path,
          why: WHY.notTaken,
        });
      else if (dir === top.path && entry.name === "_org")
        skipped.push({ what: "skills", where: path, why: HERMES_WHY.org });
      else readSkill(path, entry.name, folders);
    }
  };
  const readSkill = (dir: string, folder: string, above: readonly SeenFolder[]) => {
    const own = andFolder(above, dir);
    const file = findInside(dir, "SKILL.md");
    if ("why" in file && file.why === WHY.missing) return walk(dir, own);
    if ("why" in file && file.why === WHY.unreadable)
      return void skipped.push(changedSkill("skill", dir));
    if (!isFile(file) || file.stat.size > MAX_SKILL_BYTES) {
      skipped.push({ what: "skill", where: dir, why: "why" in file ? file.why : WHY.unreadable });
      return;
    }
    const body = own && readText(dir, "SKILL.md", MAX_SKILL_BYTES, own);
    if (body === undefined || own === undefined || !unchanged(own)) {
      skipped.push(changedSkill("skill", dir));
      return;
    }
    const front = frontMatter(body);
    const name = front.name ?? folder;
    if (settings.disabled.has(name))
      return void skipped.push({
        what: "skill",
        where: dir,
        why: HERMES_WHY.off,
        left: "skillsOff",
        count: 1,
      });
    if (skills.some((each) => each.name === name)) {
      skipped.push({ what: "skill", where: dir, why: "a skill of the same name comes first" });
      return;
    }
    skills.push({
      name,
      dir,
      id: own.at(-1)!.id,
      from: "profile",
      ...(front.description === undefined ? {} : { description: front.description }),
    });
  };
  walk(top.path, andFolder(above, top.path));
  return skills;
}
