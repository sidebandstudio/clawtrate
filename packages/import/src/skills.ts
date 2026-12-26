import { join, relative, sep } from "node:path";
import {
  WHY,
  andFolder,
  entriesOf,
  findInside,
  isDir,
  isFile,
  readText,
  rootFolder,
  skipUnlessMissing,
  unchanged,
  type SeenFolder,
} from "./files.ts";
import type { OpenClawSkill, OpenClawSkillSource, Skipped } from "./types.ts";

/** A place skills are kept: the folder `rel` inside `root`. Earlier places win a name. */
export type SkillPlace = { from: OpenClawSkillSource; root: string; rel: string };

const MAX_SKILL_BYTES = 1024 * 1024;

/** Another skill or folder of skills is in its place by now, or its `SKILL.md` is another file. */
export const changedSkill = (what: string, where: string): Skipped => ({
  what,
  where,
  why: WHY.changed,
  left: "skillsUnreadable",
  count: 1,
});

/** The person's skills in `places`, in order; a later skill with a name already taken is skipped. */
export function readSkills(places: SkillPlace[], skipped: Skipped[]): OpenClawSkill[] {
  const skills: OpenClawSkill[] = [];
  // Skills that changed as they were read: one of a later place doesn't come over instead.
  const changed = new Set<string>();
  for (const place of places) {
    const folder = findInside(place.root, place.rel);
    if (!isDir(folder)) {
      skipUnlessMissing(skipped, "skills", join(place.root, place.rel), folder);
      continue;
    }
    // Each folder on the way to the skills, the place's own root first.
    let folders: readonly SeenFolder[] | undefined = rootFolder(place.root);
    const steps = relative(place.root, folder.path).split(sep);
    for (const at of steps.keys())
      folders = folders && andFolder(folders, join(place.root, ...steps.slice(0, at + 1)));
    const found = folders && entriesOf(folders);
    if (folders === undefined || found === undefined) {
      skipped.push(changedSkill("skills", folder.path));
      continue;
    }
    for (const entry of found) {
      const dir = join(folder.path, entry.name);
      if (!entry.isDirectory()) {
        skipped.push({
          what: "skill",
          where: dir,
          why: entry.isSymbolicLink() ? WHY.link : WHY.notTaken,
        });
        continue;
      }
      const own = andFolder(folders, dir);
      const main = findInside(dir, "SKILL.md");
      const body = own && readText(dir, "SKILL.md", MAX_SKILL_BYTES, own);
      const wasThere = isFile(main) && main.stat.size <= MAX_SKILL_BYTES;
      if (own === undefined || !unchanged(own) || (body === undefined && wasThere)) {
        skipped.push(changedSkill("skill", dir));
        changed.add(entry.name);
        continue;
      }
      if (body === undefined) {
        skipped.push({ what: "skill", where: dir, why: "no SKILL.md" });
        continue;
      }
      const front = frontMatter(body);
      const name = front.name ?? entry.name;
      if (changed.has(name) || skills.some((each) => each.name === name)) {
        skipped.push({ what: "skill", where: dir, why: "a skill of the same name comes first" });
        continue;
      }
      skills.push({
        name,
        dir,
        id: own.at(-1)!.id,
        from: place.from,
        ...(front.description === undefined ? {} : { description: front.description }),
      });
    }
  }
  return skills;
}

/** The `name` and `description` of a SKILL.md's YAML front matter: plain, quoted or block values. */
export function frontMatter(body: string): { name?: string; description?: string } {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)?.[1];
  const out: { name?: string; description?: string } = {};
  if (block === undefined) return out;
  const lines = block.split(/\r?\n/);
  lines.forEach((line, index) => {
    const field = /^(name|description):[ \t]*(.*)$/.exec(line);
    if (!field?.[1]) return;
    let value = (field[2] ?? "").trim();
    if (/^[>|][+-]?$/.test(value)) {
      const rest: string[] = [];
      for (const next of lines.slice(index + 1)) {
        if (next.trim() && !/^\s/.test(next)) break;
        rest.push(next.trim());
      }
      value = rest.join(value.startsWith(">") ? " " : "\n").trim();
    } else if (/^(["']).*\1$/.test(value)) {
      value = value.slice(1, -1);
    }
    if (value) out[field[1] as "name" | "description"] = value;
  });
  return out;
}
