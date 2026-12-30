// A person's own changes to a bot's skills from its settings: a new skill in `skills/<name>/`, one
// removed to the bot's archive, and one put back from there. Nothing is deleted: Remove moves the
// folder to `archive/skills/<name>-<time>` as Undo of a learned skill does, and its Undo moves it
// back into `skills/`. Only the bot's own `skills/` changes, and where the agents' programs look the
// engine's links to it and a skill removed from there; nothing outside the bot's folder is opened.
import { readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import {
  addSkillFile,
  linkAfterSkillEdit,
  ownSkillFiles,
  readBotFile,
  skillMade,
} from "./index.ts";
import { asMessage, BotError, entryAt, isNewPlainName, walk } from "./files.ts";
import { undoLearned } from "./learned.ts";
import { joinSkill } from "./skill-file.ts";
import { agentSkillFiles, folded, isSkillName } from "./skills.ts";
import { withSkillFrom } from "./references.ts";
import {
  BOT_FILE_MAX_BYTES,
  hasForbiddenControlCharacter,
  type ReferenceOrigin,
} from "../wire/frames.ts";

/** The longest description a new skill takes: what the agents' programs read of one. */
export const SKILL_DESCRIPTION_MAX_CHARS = 1024;

export const SKILL_NAME_REFUSED =
  "A skill's name starts with a letter or digit and has only letters, digits, dots, dashes and underscores.";
export const SKILL_DESCRIPTION_REFUSED = `A skill's description is one line of 1 to ${SKILL_DESCRIPTION_MAX_CHARS} characters.`;
export const skillTaken = (name: string): string =>
  `This bot already has a skill named ${name}. Choose another name.`;
/** Why Undo of a removal leaves the skill in the archive. */
export const skillBackTaken = (name: string): string =>
  `This bot has a skill named ${name} again, so the removed one was left in its archive.`;
export const NO_REMOVED_SKILL = "That skill is no longer in the bot's archive.";

/**
 * Names already the bot's, folded as a file system that ignores case may take them: the folders in
 * its `skills/`, and the skills its agent wrote where its program looks.
 */
function namesOf(folder: string): Set<string> {
  const skills = join(folder, "skills");
  const listed = entryAt(skills)?.isDirectory() === true ? readdirSync(skills) : [];
  const placed = agentSkillFiles(folder).map((path) => path.split("/")[2] as string);
  return new Set([...listed, ...placed].map(folded));
}

/**
 * Makes `skills/<name>/SKILL.md`. Refused for a name that is not plain, a description that is not
 * one line, text past `BOT_FILE_MAX_BYTES`, or a name in `taken` or already in the bot's folder, in
 * any case or Unicode form. Links it where the agents' programs look at once, so a session already
 * open can load it. `from`: the reference its steps came from, kept in its front matter. `noLinkAt`:
 * where no link goes, as `linkBotSkills` takes it.
 */
export function addSkill(
  root: string,
  id: string,
  skill: { name: string; description: string; text: string },
  taken: readonly string[],
  from?: ReferenceOrigin,
  noLinkAt?: () => readonly string[],
): void {
  const { name, description, text } = skill;
  // A new skill's folder is made under its name: one short enough to be made.
  if (!isSkillName(name) || !isNewPlainName(name)) {
    throw new BotError("invalid", asMessage(SKILL_NAME_REFUSED));
  }
  const chars = [...description.trim()].length;
  if (chars < 1 || chars > SKILL_DESCRIPTION_MAX_CHARS || /[\r\n]/.test(description)) {
    throw new BotError("invalid", asMessage(SKILL_DESCRIPTION_REFUSED));
  }
  if (hasForbiddenControlCharacter(description) || hasForbiddenControlCharacter(text)) {
    throw new BotError("invalid", "a skill's text has no control characters");
  }
  const made = joinSkill("", name, { description, body: text });
  // Where its steps came from, when a person made it from a reference (#3857).
  const file = from === undefined ? made : withSkillFrom(made, from);
  if (Buffer.byteLength(file) > BOT_FILE_MAX_BYTES) {
    throw new BotError("too-large", "the skill is too large");
  }
  const own = namesOf(join(root, id));
  if (own.has(folded(name)) || taken.some((each) => folded(each) === folded(name))) {
    throw new BotError("invalid", asMessage(skillTaken(name)));
  }
  const parts = ["skills", name, "SKILL.md"];
  if (!addSkillFile(root, id, parts, new TextEncoder().encode(file))) {
    throw new BotError("invalid", asMessage(skillTaken(name)));
  }
  linkAfterSkillEdit(root, id, noLinkAt);
}

/** The steps as the person saw them, with the folder's identity where the disk gives it. */
export type ListedSkillRemoval = { hash: string; made?: string };

export function skillToArchive(
  root: string,
  id: string,
  name: string,
  listed?: ListedSkillRemoval,
) {
  const [path] = isSkillName(name) ? ownSkillFiles(root, id, [name]) : [];
  if (path === undefined) throw new BotError("not-found", "that bot has no such skill");
  const { hash } = readBotFile(root, id, path);
  if (hash === null) throw new BotError("not-found", "that bot has no such skill");
  if (
    listed &&
    (listed.hash !== hash ||
      (listed.made !== undefined && listed.made !== skillMade(root, id, path)))
  ) {
    throw new BotError("changed", "the skill changed");
  }
  return { path, hash };
}

/**
 * Archives the bot's skill `name` at `at`, as Undo of a made skill does: its folder to
 * `archive/skills/<name>-<time>`, and the engine's links to it go. It is the one in `skills/`, or one
 * its agent or an installer put where its program looks (#7432): then a folder of that name in the
 * other of those places goes too, archived a millisecond after it. Answers the name of the first
 * one's folder there, which `restoreSkill` takes.
 */
export function removeSkill(
  root: string,
  id: string,
  name: string,
  at: number,
  listed?: ListedSkillRemoval,
): string {
  const { path: first, hash: firstHash } = skillToArchive(root, id, name, listed);
  const others = agentSkillFiles(join(root, id)).filter(
    (path) => path !== first && path.split("/")[2] === name,
  );
  const copies = [first, ...others].map((path) => {
    const hash = path === first ? firstHash : readBotFile(root, id, path).hash;
    if (hash === null) throw new BotError("not-found", "that bot has no such skill");
    return { path, change: "made" as const, hash, before: null };
  });
  undoLearned(root, id, { name, ...copies[0]!, copies }, at);
  return `${name}-${Math.floor(at)}`;
}

/** A folder of the archive a removed skill is in: its name, and when it went there. */
export const ARCHIVED = /^(.+)-(\d+)$/;

/** The command that records that the archive's folder `archived` is a skill removed whole. */
export const removalId = (botId: string, archived: string): string =>
  `skill-removed:${botId}:${archived}`;

/**
 * Puts the folder `archive/skills/<archived>` back as `skills/<name>`, and links it again. Refused
 * when the bot has a skill of that name again, in any case or form, or the folder is gone. `noLinkAt`:
 * where no link goes, as `linkBotSkills` takes it.
 */
export function restoreSkill(
  root: string,
  id: string,
  archived: string,
  noLinkAt?: () => readonly string[],
): string {
  const name = ARCHIVED.exec(archived)?.[1];
  if (name === undefined || !isSkillName(name) || !isSkillName(archived)) {
    throw new BotError("invalid", asMessage(NO_REMOVED_SKILL));
  }
  const folder = join(root, id);
  const kept = walk(folder, ["archive", "skills", archived], false);
  if (kept === undefined || entryAt(join(kept.at(-1)!.path, "SKILL.md"))?.isFile() !== true) {
    throw new BotError("invalid", asMessage(NO_REMOVED_SKILL));
  }
  if (namesOf(folder).has(folded(name))) {
    throw new BotError("invalid", asMessage(skillBackTaken(name)));
  }
  const skills = walk(folder, ["skills"], true)!;
  renameSync(kept.at(-1)!.path, join(skills.at(-1)!.path, name));
  linkAfterSkillEdit(root, id, noLinkAt);
  return name;
}
