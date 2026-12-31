import { join, relative, sep } from "node:path";
import {
  WHY,
  andFolder,
  entriesOf,
  findInside,
  isDir,
  isFile,
  readText,
  skipUnlessMissing,
  unchanged,
  type Found,
  type SeenFolder,
} from "./files.ts";
import type { Allowed } from "./roots.ts";
import type { OpenClawSkill, OpenClawSkillSource, Skipped } from "./types.ts";

/** A place skills are kept: the folder `rel` inside `root`. Earlier places win a name. */
export type SkillPlace = {
  from: OpenClawSkillSource;
  root: Pick<Allowed, "path" | "folders">;
  rel: string;
};

const MAX_SKILL_BYTES = 1024 * 1024;

/** One that is another by now, that can't be opened, or that comes behind such a one: the next import looks again. */
export const changedSkill = (what: string, where: string): Skipped => ({
  what,
  where,
  why: WHY.changed,
  left: "skillsUnreadable",
  count: 1,
});

/** A link where a skill's folder belongs: never followed, so the person is told. */
export const linkedSkill = (where: string): Skipped => ({
  what: "skill",
  where,
  why: WHY.link,
  left: "linkedFiles",
  count: 1,
});

/** Records a whole folder of skills that isn't read, and says whether it may be on the next look. */
export function leaveSkills(skipped: Skipped[], where: string, found: Found): boolean {
  const why = "why" in found ? found.why : undefined;
  if (why === WHY.unreadable) skipped.push(changedSkill("skills", where));
  else if (why === WHY.link) skipped.push({ ...linkedSkill(where), what: "skills" });
  else skipUnlessMissing(skipped, "skills", where, found);
  return why === WHY.unreadable;
}

/** The person's skills in `places`, in order; a later skill with a name already taken is skipped. */
export function readSkills(
  places: SkillPlace[],
  skipped: Skipped[],
  project?: {
    limit: number;
    allowed: (path: string) => boolean;
    read: (path: string, folders: readonly SeenFolder[]) => string | undefined;
  },
): OpenClawSkill[] {
  const skills: OpenClawSkill[] = [];
  // Skills that changed as they were read: one of a later place doesn't come over instead.
  const changed = new Set<string>();
  // A whole place did: whether it has a skill of the same name can't be told until the next import.
  let lost = false;
  for (const { from, root, rel } of places) {
    const folder = findInside(root.path, rel);
    if (!isDir(folder)) {
      lost = leaveSkills(skipped, join(root.path, rel), folder) || lost;
      continue;
    }
    if (project && !project.allowed(folder.path)) {
      skipped.push({ what: "skills", where: folder.path, why: WHY.neverRead });
      continue;
    }
    // Each folder on the way to the skills, the place's own root first.
    let folders: readonly SeenFolder[] | undefined = root.folders;
    const steps = relative(root.path, folder.path).split(sep);
    for (const at of steps.keys())
      folders = folders && andFolder(folders, join(root.path, ...steps.slice(0, at + 1)));
    const found = folders && entriesOf(folders);
    if (folders === undefined || found === undefined) {
      skipped.push(changedSkill("skills", folder.path));
      lost = true;
      continue;
    }
    if (project && found.length > project.limit)
      skipped.push({ what: "skills", where: folder.path, why: WHY.tooMany });
    for (const entry of project ? found.slice(0, project.limit) : found) {
      const dir = join(folder.path, entry.name);
      if (!entry.isDirectory()) {
        skipped.push(
          entry.isSymbolicLink()
            ? linkedSkill(dir)
            : { what: "skill", where: dir, why: WHY.notTaken },
        );
        continue;
      }
      if (project && !project.allowed(dir)) {
        skipped.push({ what: "skill", where: dir, why: WHY.neverRead });
        continue;
      }
      const own = andFolder(folders, dir);
      const main = project ? undefined : findInside(dir, "SKILL.md");
      const body =
        own && (project ? project.read(dir, own) : readText(dir, "SKILL.md", MAX_SKILL_BYTES, own));
      if (project && own && body === undefined) continue;
      const wasThere =
        main !== undefined &&
        (isFile(main)
          ? main.stat.size <= MAX_SKILL_BYTES
          : "why" in main && main.why === WHY.unreadable);
      if (own === undefined || !unchanged(own) || (body === undefined && wasThere)) {
        skipped.push(changedSkill("skill", dir));
        changed.add(entry.name);
        continue;
      }
      if (body === undefined) {
        skipped.push({ what: "skill", where: dir, why: "no SKILL.md" });
        continue;
      }
      if (lost) {
        skipped.push(changedSkill("skill", dir));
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
        from,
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
