// A profile's own skills: every folder with a SKILL.md under `<profile>/skills/`, at any depth
// (Hermes groups them in category folders), never through a link. The folders Hermes leaves out
// follow agent/skill_utils.py (EXCLUDED_SKILL_DIRS), by whatever letter case names them where
// case does not count (`isEntry`).
import { join } from "node:path";
import {
  WHY,
  findInside,
  isDir,
  isEntry,
  isFile,
  isOneOf,
  listInside,
  readInside,
  skipUnlessMissing,
  stillLeads,
} from "../files.ts";
import { frontMatter } from "../skills.ts";
import type { OpenClawSkill, RootSeen, Skipped } from "../types.ts";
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

/** A profile's skills, read only while `profile` still leads where it was seen (`seen`). */
export function readHermesSkills(
  profile: string,
  seen: RootSeen,
  settings: SkillSettings,
  skipped: Skipped[],
): OpenClawSkill[] {
  const skills: OpenClawSkill[] = [];
  const top = findInside(profile, "skills");
  if (!isDir(top)) {
    skipUnlessMissing(skipped, "skills", join(profile, "skills"), top);
    return skills;
  }
  if (settings.externalDirs > 0) {
    const count = settings.externalDirs;
    skipped.push({
      what: `${count} skill ${count === 1 ? "folder" : "folders"}`,
      where: join(profile, "config.yaml"),
      why: HERMES_WHY.outsideHome,
    });
  }
  // Each folder is listed, and each entry it gives used, only while it is the one below the
  // profile it was (`listInside`).
  const walk = (rel: string) => {
    const dir = join(profile, rel);
    const listed = listInside(profile, seen, rel);
    if (!Array.isArray(listed)) {
      skipUnlessMissing(skipped, "skills", dir, listed);
      return;
    }
    for (const entry of listed) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) skipped.push({ what: "skill", where: path, why: WHY.link });
      else if (!entry.isDirectory() || isOneOf(dir, entry.name, EXCLUDED))
        skipped.push({
          what: entry.isDirectory() ? "folder" : "file",
          where: path,
          why: WHY.notTaken,
        });
      else if (rel === "skills" && isEntry(dir, entry.name, "_org"))
        skipped.push({ what: "skills", where: path, why: HERMES_WHY.org });
      else readSkill(join(rel, entry.name), entry.name);
    }
  };
  const readSkill = (rel: string, folder: string) => {
    const dir = join(profile, rel);
    const found = stillLeads(profile, seen) ? findInside(profile, rel) : { why: WHY.outside };
    if (!isDir(found)) {
      skipUnlessMissing(skipped, "skill", dir, found);
      return;
    }
    const file = findInside(profile, join(rel, "SKILL.md"));
    if ("why" in file && file.why === WHY.missing) return walk(rel);
    if (!isFile(file) || file.stat.size > MAX_SKILL_BYTES) {
      skipped.push({ what: "skill", where: dir, why: "why" in file ? file.why : WHY.unreadable });
      return;
    }
    // Read from the profile down, so a folder on the way a link took the place of since the walk
    // is refused.
    const read = readInside(
      profile,
      { ...seen, child: { path: dir, id: found.fileId } },
      join(rel, "SKILL.md"),
      MAX_SKILL_BYTES,
    );
    if ("why" in read) {
      skipped.push({ what: "skill", where: dir, why: read.why });
      return;
    }
    const front = frontMatter(read.toString("utf8"));
    const name = front.name ?? folder;
    if (skills.some((each) => each.name === name)) {
      skipped.push({ what: "skill", where: dir, why: "a skill of the same name comes first" });
      return;
    }
    skills.push({
      name,
      dir,
      dirId: found.fileId,
      from: "profile",
      ...(front.description === undefined ? {} : { description: front.description }),
      ...(settings.disabled.has(name) ? { disabled: true } : {}),
    });
  };
  walk("skills");
  return skills;
}
