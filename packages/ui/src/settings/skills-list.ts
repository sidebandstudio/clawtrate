// Settings › Skills' list, from what the engine answered: the skills bots share, then each bot's
// own, in order, and what each row says. Nothing here guesses: what the engine doesn't know isn't
// said.
import {
  isSkillName,
  type Bot,
  type OwnSkill,
  type SharedSkill,
  type SkillLibrary,
  type SkillStanding,
} from "@clawtrate/core";
import { SKILLS_WORDS as W } from "./skills-words.ts";
import { joinNames } from "../format.ts";

export type SkillRow =
  | { key: string; kind: "shared"; skill: SharedSkill }
  | {
      key: string;
      kind: "own";
      skill: OwnSkill;
      /** Other bots' own skills of the same name. */
      twins: OwnSkill[];
      /** Whether every one of them is alike, in every file. */
      alike: boolean;
      /** A shared skill of the same name, which this bot doesn't follow. */
      shared: SharedSkill | undefined;
    };

export const sharedKey = (skillId: string) => `shared:${skillId}`;
export const ownKey = (botId: string, name: string) => `own:${botId}:${name}`;

/** One skill to a name, whatever its case: a bot's folder can hold no two. */
export const sameName = (a: { name: string }, b: { name: string }) =>
  a.name.toLowerCase() === b.name.toLowerCase();
/** Alike in every file, and known to be. */
export const sameSkill = (a: { hash: string | null }, b: { hash: string | null }) =>
  a.hash !== null && a.hash === b.hash;

export const SKILL_NAME_MAX = 255;

export function skillNameError(name: string, listed: readonly { name: string }[]) {
  if (name && !isSkillName(name)) return W.badName;
  return listed.some((each) => sameName(each, { name })) ? W.taken(name) : null;
}

export function skillStanding(
  away: boolean,
  standing: SkillStanding | undefined,
  theirs: OwnSkill | undefined,
  skill: SharedSkill | OwnSkill,
) {
  const on = standing?.on === true;
  return away
    ? W.away
    : on && standing.changed === true
      ? W.follows
      : on && !standing.current
        ? theirs
          ? W.hasOwn(theirs.name)
          : (standing.left ?? W.nextRun)
        : standing && !on
          ? (standing.left ?? W.offNextRun)
          : !on && theirs
            ? sameSkill(theirs, skill)
              ? W.hasSame
              : W.hasOwn(theirs.name)
            : undefined;
}

export const onIds = (skill: SharedSkill) =>
  skill.bots.filter((each) => each.on).map((each) => each.botId);
/** The bots that changed it for themselves, as far as the engine knows. */
export const changedIds = (skill: SharedSkill) =>
  skill.bots.filter((each) => each.on && each.changed === true).map((each) => each.botId);
/**
 * The bots known to follow the shared text, from their next run at the latest: not one that changed
 * it or may have, nor one with a skill of its own by that name, which it keeps.
 */
export const followerIds = (skill: SharedSkill, own: readonly OwnSkill[]) =>
  skill.bots
    .filter((each) => each.on && each.changed === false)
    .map((each) => each.botId)
    .filter((id) => !own.some((its) => its.botId === id && sameName(its, skill)));

const byName = (a: { skill: { name: string } }, b: { skill: { name: string } }) =>
  a.skill.name.localeCompare(b.skill.name);

/** Bots' names in the app's order: "Wren", "Wren and Otto", or from four on "4 bots". */
export function botsNamed(bots: readonly Bot[], ids: readonly string[]): string {
  const named = bots.filter((bot) => ids.includes(bot.id));
  if (named.length <= 3) return joinNames(named.map((bot) => bot.name));
  return named.length === bots.length ? `all ${named.length} bots` : `${named.length} bots`;
}

/**
 * The rows: shared skills, those a bot changed for itself first, then by name; and each bot's own,
 * the same one on several bots as one row, before skills that only share a name, before the rest.
 */
export function skillRows(
  { shared, own }: Pick<SkillLibrary, "shared" | "own">,
  bots: readonly Bot[],
) {
  const sharedRows = shared
    .map((skill) => ({ key: sharedKey(skill.id), kind: "shared" as const, skill }))
    .sort((a, b) => changedIds(b.skill).length - changedIds(a.skill).length || byName(a, b));
  const place = (skill: OwnSkill) => bots.findIndex((bot) => bot.id === skill.botId);
  const ordered = [...own].sort((a, b) => place(a) - place(b) || a.name.localeCompare(b.name));
  const ownRows = ordered.map((skill) => {
    const twins = ordered.filter((each) => each !== skill && sameName(each, skill));
    return {
      key: ownKey(skill.botId, skill.name),
      kind: "own" as const,
      skill,
      twins,
      alike: twins.length > 0 && twins.every((each) => sameSkill(each, skill)),
      shared: shared.find((each) => sameName(each, skill)),
    };
  });
  const rank = (row: (typeof ownRows)[number]) => (row.alike ? 0 : row.twins.length > 0 ? 1 : 2);
  return {
    shared: sharedRows,
    own: ownRows.sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? 0 : byName(a, b))),
  };
}

/** Rows as they are shown already, the new ones after them: none moves under the pointer. */
export function inOrder(rows: readonly SkillRow[], order: readonly string[]): SkillRow[] {
  const place = ({ key }: SkillRow) => (order.includes(key) ? order.indexOf(key) : order.length);
  return [...rows].sort((a, b) => place(a) - place(b));
}
/** The same skill on several bots as one row, but for those already shown apart. */
export function joinedRows(rows: readonly SkillRow[], order: readonly string[]): SkillRow[] {
  const joined = new Set<string>();
  return rows.filter((row) => {
    if (row.kind === "shared" || !row.alike) return true;
    const name = row.skill.name.toLowerCase();
    const first = !joined.has(name);
    joined.add(name);
    return first || order.includes(row.key);
  });
}

/** Whether what was searched for is in a skill's name, its description or a bot of its. */
export function foundBy(row: SkillRow, bots: readonly Bot[], query: string): boolean {
  const { skill } = row;
  const ids = row.kind === "shared" ? onIds(row.skill) : [row.skill.botId];
  const names = bots.filter((bot) => ids.includes(bot.id)).map((bot) => bot.name);
  return [skill.name, skill.description ?? "", ...names]
    .join("\n")
    .toLowerCase()
    .includes(query.trim().toLowerCase());
}
