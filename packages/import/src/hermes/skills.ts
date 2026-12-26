// A profile's own skills: every folder with a SKILL.md under `<profile>/skills/`, at any depth
// (Hermes groups them in category folders), never through a link. The folders Hermes leaves out
// follow agent/skill_utils.py (EXCLUDED_SKILL_DIRS).
import { join } from "node:path";
import {
  WHY,
  entries,
  findInside,
  folderId,
  isDir,
  isFile,
  readText,
  skipUnlessMissing,
} from "../files.ts";
import { frontMatter } from "../skills.ts";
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
  const walk = (dir: string) => {
    for (const entry of entries(dir)) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) skipped.push({ what: "skill", where: path, why: WHY.link });
      else if (!entry.isDirectory() || EXCLUDED.has(entry.name))
        skipped.push({
          what: entry.isDirectory() ? "folder" : "file",
          where: path,
          why: WHY.notTaken,
        });
      else if (dir === top.path && entry.name === "_org")
        skipped.push({ what: "skills", where: path, why: HERMES_WHY.org });
      else readSkill(path, entry.name);
    }
  };
  const readSkill = (dir: string, folder: string) => {
    const id = folderId(dir);
    const file = findInside(dir, "SKILL.md");
    if ("why" in file && file.why === WHY.missing) return walk(dir);
    if (!isFile(file) || file.stat.size > MAX_SKILL_BYTES) {
      skipped.push({ what: "skill", where: dir, why: "why" in file ? file.why : WHY.unreadable });
      return;
    }
    const body = readText(dir, "SKILL.md", MAX_SKILL_BYTES);
    if (body === undefined || id === undefined || folderId(dir) !== id) {
      skipped.push({ what: "skill", where: dir, why: WHY.changed });
      return;
    }
    const front = frontMatter(body);
    const name = front.name ?? folder;
    if (skills.some((each) => each.name === name)) {
      skipped.push({ what: "skill", where: dir, why: "a skill of the same name comes first" });
      return;
    }
    skills.push({
      name,
      dir,
      id,
      from: "profile",
      ...(front.description === undefined ? {} : { description: front.description }),
      ...(settings.disabled.has(name) ? { disabled: true } : {}),
    });
  };
  walk(top.path);
  return skills;
}
