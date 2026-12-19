// A person's own changes to a bot's skills from its settings: a new skill in `skills/<name>/`, one
// removed to the bot's archive, and one put back from there. Nothing is deleted: Remove moves the
// folder to `archive/skills/<name>-<time>` as Undo of a learned skill does, and its Undo moves it
// back. Only the bot's own `skills/` changes, and the engine's links to it where the agents'
// programs look; nothing outside the bot's folder is opened.
import { readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { addSkillFile, linkBotSkills, ownSkillFiles, readBotFile } from "./index.ts";
import { asMessage, BotError, entryAt, walk } from "./files.ts";
import { undoLearned } from "./learned.ts";
import { agentSkillFiles, folded, isSkillName } from "./skills.ts";
import { BOT_FILE_MAX_BYTES, hasForbiddenControlCharacter } from "../wire/frames.ts";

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

/** The `SKILL.md` a new skill starts with: its name and description, then its instructions. */
export const skillText = (name: string, description: string, text: string): string =>
  // A JSON string is a quoted YAML string: a description with a colon or a quote stays one value.
  `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${text.trimEnd()}\n`;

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
 * open can load it.
 */
export function addSkill(
  root: string,
  id: string,
  skill: { name: string; description: string; text: string },
  taken: readonly string[],
): void {
  const { name, description, text } = skill;
  if (!isSkillName(name)) throw new BotError("invalid", asMessage(SKILL_NAME_REFUSED));
  const chars = [...description.trim()].length;
  if (chars < 1 || chars > SKILL_DESCRIPTION_MAX_CHARS || /[\r\n]/.test(description)) {
    throw new BotError("invalid", asMessage(SKILL_DESCRIPTION_REFUSED));
  }
  if (hasForbiddenControlCharacter(description) || hasForbiddenControlCharacter(text)) {
    throw new BotError("invalid", "a skill's text has no control characters");
  }
  const file = skillText(name, description.trim(), text);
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
  linkBotSkills(root, id);
}

/**
 * Archives the bot's skill `name` of its `skills/` at `at`, as Undo of a made skill does: its folder
 * to `archive/skills/<name>-<time>`, and the engine's links to it go. Answers the archived folder's
 * name, which `restoreSkill` takes.
 */
export function removeSkill(root: string, id: string, name: string, at: number): string {
  const path = `skills/${name}/SKILL.md`;
  if (!isSkillName(name) || ownSkillFiles(root, id, [name])[0] !== path) {
    throw new BotError("not-found", "that bot has no such skill in its skills folder");
  }
  const { hash } = readBotFile(root, id, path);
  if (hash === null) throw new BotError("not-found", "that bot has no such skill");
  undoLearned(root, id, { name, path, change: "made", hash, before: null }, at);
  return `${name}-${Math.floor(at)}`;
}

const ARCHIVED = /^(.+)-(\d+)$/;

/**
 * Puts the folder `archive/skills/<archived>` back as `skills/<name>`, and links it again. Refused
 * when the bot has a skill of that name again, in any case or form, or the folder is gone.
 */
export function restoreSkill(root: string, id: string, archived: string): string {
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
  linkBotSkills(root, id);
  return name;
}

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** The `description:` line of a skill's front matter, unquoted; undefined when it has none. */
export function descriptionOf(text: string): string | undefined {
  const front = FRONT.exec(text)?.[1];
  const value =
    front === undefined ? undefined : /^description:[ \t]*(.*?)[ \t]*$/m.exec(front)?.[1];
  if (value === undefined || value === "") return undefined;
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return String(JSON.parse(value));
    } catch {
      return value;
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  return value;
}
