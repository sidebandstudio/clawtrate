import { join } from "node:path";
import {
  WHY,
  findInside,
  isDir,
  listInside,
  readInside,
  skipUnlessMissing,
  stillLeads,
} from "./files.ts";
import type { OpenClawSkill, OpenClawSkillSource, RootSeen, Skipped } from "./types.ts";

/**
 * A place skills are kept: the folder `rel` inside `root`, a folder seen as `seen`. Earlier
 * places win a name.
 */
export type SkillPlace = { from: OpenClawSkillSource; root: string; seen: RootSeen; rel: string };

const MAX_SKILL_BYTES = 1024 * 1024;

/** The person's skills in `places`, in order; a later skill with a name already taken is skipped. */
export function readSkills(places: SkillPlace[], skipped: Skipped[]): OpenClawSkill[] {
  const skills: OpenClawSkill[] = [];
  for (const place of places) {
    const folder = join(place.root, place.rel);
    // Listed only while the place is the folder below its root it was (`listInside`).
    const listed = listInside(place.root, place.seen, place.rel);
    if (!Array.isArray(listed)) {
      skipUnlessMissing(skipped, "skills", folder, listed);
      continue;
    }
    for (const entry of listed) {
      const dir = join(folder, entry.name);
      if (!entry.isDirectory()) {
        skipped.push({
          what: "skill",
          where: dir,
          why: entry.isSymbolicLink() ? WHY.link : WHY.notTaken,
        });
        continue;
      }
      // Read from the place's root down, so a folder on the way a link took the place of since the
      // listing is refused.
      const found = stillLeads(place.root, place.seen)
        ? findInside(place.root, join(place.rel, entry.name), place.seen)
        : { why: WHY.outside };
      if (!isDir(found)) {
        skipped.push({ what: "skill", where: dir, why: "why" in found ? found.why : WHY.notTaken });
        continue;
      }
      const read = readInside(
        place.root,
        { ...place.seen, child: { path: dir, id: found.fileId } },
        join(place.rel, entry.name, "SKILL.md"),
        MAX_SKILL_BYTES,
      );
      if ("why" in read) {
        skipped.push({
          what: "skill",
          where: dir,
          why: read.why === WHY.missing ? "no SKILL.md" : read.why,
        });
        continue;
      }
      const front = frontMatter(read.toString("utf8"));
      const name = front.name ?? entry.name;
      if (skills.some((each) => each.name === name)) {
        skipped.push({ what: "skill", where: dir, why: "a skill of the same name comes first" });
        continue;
      }
      skills.push({
        name,
        dir,
        dirId: found.fileId,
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
