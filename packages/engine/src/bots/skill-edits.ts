// A person's own changes to a bot's skills from its settings: a new skill in `skills/<name>/`, one
// removed to the bot's archive, and one put back from there. Nothing is deleted: Remove moves the
// folder to `archive/skills/` as Undo of a learned skill does. Only the bot's own skills and
// the links to them change. Nothing outside the bot's folder is opened.
import { readdirSync, renameSync, rmdirSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import {
  addSkillFile,
  linkAfterSkillEdit,
  ownSkillFiles,
  readBotFile,
  skillMade,
} from "./index.ts";
import {
  asMessage,
  BotError,
  entryAt,
  type Folder,
  isFolderAt,
  isNewPlainName,
  walk,
} from "./files.ts";
import { installedCopies, undoLearned } from "./learned.ts";
import { joinSkill } from "./skill-file.ts";
import {
  agentSkillFiles,
  folded,
  isEngineSkillEntry,
  isSkillName,
  SKILL_PLACES,
} from "./skills.ts";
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
 * its `skills/`, and the skills its agent wrote where its program looks. Not `made`, a folder there
 * that the save asking made itself.
 */
function namesOf(folder: string, made?: Folder): Set<string> {
  const skills = join(folder, "skills");
  const listed = entryAt(skills)?.isDirectory() === true ? readdirSync(skills) : [];
  const own = made && isFolderAt(made) ? listed.indexOf(basename(made.path)) : -1;
  if (own >= 0) listed.splice(own, 1);
  const placed = agentSkillFiles(folder).map((path) => path.split("/")[2] as string);
  return new Set([...listed, ...placed].map(folded));
}

/**
 * Makes `skills/<name>/SKILL.md`. Refused for a name that is not plain, a description that is not
 * one line, text past `BOT_FILE_MAX_BYTES`, or a name in `taken` or already in the bot's folder, in
 * any case or Unicode form. Links it where the agents' programs look at once, so a session already
 * open can load it. `from`: the reference its steps came from, kept in its front matter. `noLinkAt`:
 * where no link goes, as `linkBotSkills` takes it. `tried`: holds the folder an earlier try of this save
 * made and couldn't remove (`addSkillFile`).
 */
export function addSkill(
  root: string,
  id: string,
  skill: { name: string; description: string; text: string },
  taken: readonly string[],
  from?: ReferenceOrigin,
  noLinkAt?: () => readonly string[],
  tried: { folder?: Folder } = {},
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
  const own = namesOf(join(root, id), tried.folder);
  if (own.has(folded(name)) || taken.some((each) => folded(each) === folded(name))) {
    throw new BotError("invalid", asMessage(skillTaken(name)));
  }
  const parts = ["skills", name, "SKILL.md"];
  const bytes = new TextEncoder().encode(file);
  if (!addSkillFile(root, id, parts, bytes, undefined, false, tried)) {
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

/** With two real installations, the one shown is always the first place (.claude).
 * The archive name remembers which destinations Undo needs, even after a restart. */
export function removeSkill(
  root: string,
  id: string,
  name: string,
  at: number,
  listed?: ListedSkillRemoval,
  before?: (archived: string) => void,
): string {
  const { path, hash } = skillToArchive(root, id, name, listed);
  const shown = { name, path, hash, change: "made" as const, before: null };
  const fileIn = (place: readonly string[]) => [...place, name, "SKILL.md"].join("/");
  const other = fileIn(SKILL_PLACES[1]);
  if (path === fileIn(SKILL_PLACES[0]) && agentSkillFiles(join(root, id)).includes(other)) {
    const pair = installedCopies(root, id, shown, other, at);
    before?.(pair.archived);
    pair.move();
    return pair.archived;
  }
  const archived = `${name}-${Math.floor(at)}`;
  before?.(archived);
  undoLearned(root, id, shown, at);
  return archived;
}

/** The second of a pair (-other) is never offered for a separate Undo. */
export const ARCHIVED = /^(.+)-(\d+)(-claude|-both|c|b)?$/;

/** Both archive folders have one receipt. A stop between moves can leave either one alone. */
export const archiveKeys = (key: string) =>
  key.endsWith("-both")
    ? [key, key.replace(/-both$/, "-other")]
    : /\db$/.test(key)
      ? [key, key.slice(0, -1) + "o"]
      : [key];

export const removalResult = (archived: string) => ({
  archived,
  ...(/(-claude|\dc)$/.test(archived) && { keptOther: true as const }),
});

/** The command that records that the archive's folder `archived` is a skill removed whole. */
export const removalId = (botId: string, archived: string): string =>
  `skill-removed:${botId}:${archived}`;

/**
 * An ordinary archive goes back into skills/. With two installations, check each original
 * place before restoring either. A different copy left in the second place stays there.
 */
export function restoreSkill(
  root: string,
  id: string,
  archived: string,
  noLinkAt?: () => readonly string[],
): string {
  const [, name, , installed] = ARCHIVED.exec(archived) ?? [];
  if (name === undefined || !isSkillName(name) || !isSkillName(archived)) {
    throw new BotError("invalid", asMessage(NO_REMOVED_SKILL));
  }
  const folder = join(root, id);
  const missing = () => new BotError("invalid", asMessage(NO_REMOVED_SKILL));
  const sources = archiveKeys(archived).map((key) => {
    const kept = walk(folder, ["archive", "skills", key], false)?.at(-1)?.path;
    if (kept && !entryAt(join(kept, "SKILL.md"))?.isFile()) throw missing();
    return kept;
  });
  if (!sources.some(Boolean)) throw missing();
  const taken = () => new BotError("invalid", asMessage(skillBackTaken(name)));
  if (!installed) {
    if (namesOf(folder).has(folded(name))) throw taken();
    const skills = walk(folder, ["skills"], true)!;
    renameSync(sources[0]!, join(skills.at(-1)!.path, name));
  } else {
    const own = walk(folder, ["skills"], false)?.at(-1)?.path;
    if (own && readdirSync(own).some((item) => folded(item) === folded(name))) throw taken();
    const moves = sources.flatMap((from, i) => {
      const place = SKILL_PLACES[i]!;
      // Remove or Undo stopped between moves. Leave the copy still in place exactly as it is.
      if (!from) {
        const there = walk(folder, [...place, name], false)?.at(-1)?.path;
        if (!there || !entryAt(join(there, "SKILL.md"))?.isFile()) throw missing();
        return [];
      }
      const dir = walk(folder, place, true)!.at(-1)!.path;
      const to = join(dir, name);
      // A run since Remove may have linked the remaining copy into the empty place.
      const linked = () =>
        (removalResult(archived).keptOther || sources.includes(undefined)) &&
        isEngineSkillEntry(dir, place, name, "other");
      if (readdirSync(dir).some((item) => folded(item) === folded(name)) && !linked())
        throw taken();
      return [{ from, to, linked }];
    });
    const done: typeof moves = [];
    try {
      for (const move of moves) {
        if (move.linked()) {
          // Remove just the junction on Windows, never the folder it points to.
          if (process.platform === "win32") rmdirSync(move.to);
          else unlinkSync(move.to);
        }
        if (entryAt(move.to)) throw taken();
        renameSync(move.from, move.to);
        done.push(move);
      }
    } catch (error) {
      for (const { from, to } of done.reverse()) if (!entryAt(from)) renameSync(to, from);
      throw error;
    }
  }
  linkAfterSkillEdit(root, id, noLinkAt);
  return name;
}
