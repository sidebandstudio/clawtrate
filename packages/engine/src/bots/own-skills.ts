// A bot's own skills for `remove_skill` and its Undo (#3873): what Remove and its Undo in Settings do,
// never to a copy of a shared skill, which the person switches off, and each kept with who made it, as
// a change from Settings is (`changes.ts`).
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { LibraryCopies } from "../library/copies.ts";
import type { EngineRecord } from "../record.ts";
import { type By, keepChanges, lookOutside } from "./changes.ts";
import { BotError, entryAt, walk } from "./files.ts";
import { ownSkillFiles } from "./index.ts";
import { archiveKey } from "./learned.ts";
import { notOwnFolder } from "./own-folder.ts";
import { sentence } from "./record.ts";
import {
  ARCHIVED,
  archiveKeys,
  removalId,
  removalResult,
  removeSkill,
  restoreSkill,
} from "./skill-edits.ts";

/** What records a removal: a bot's own or an Undo of one it learned, and a person's Remove. */
const REMOVALS: ReadonlySet<string | undefined> = new Set(["skill.removing", "bot.skill.removed"]);

export interface OwnSkills {
  /** Whether the bot's `skills/<name>` is a copy of a skill it shares. */
  isShared(botId: string, name: string): boolean;
  /** Whether it is a skill of the bot's own, there or where its agent's program looks. */
  has(botId: string, name: string): boolean;
  /**
   * The archive's newest folder recorded as the bot's own skill `name`, removed whole: Undo of a
   * change to a skill leaves a folder named alike there, with only the files it replaced.
   */
  lastRemoved(botId: string, name: string): string | undefined;
  /** Archives the bot's own skill `name`, as `archived` when given: its folder in the archive. */
  remove(
    botId: string,
    name: string,
    by: By,
    archived?: string,
  ): { archived: string; keptOther?: true } | { refused: string };
  /** Whether the archive has the folder of a removed skill. */
  inArchive(botId: string, archived: string): boolean;
  /** Puts a folder of the archive back. */
  putBack(botId: string, archived: string, by: By): { name: string } | { refused: string };
}

export function createOwnSkills(options: {
  record: EngineRecord;
  botsRoot: string;
  shared: Pick<LibraryCopies, "isShared" | "tookOut" | "waiting">;
  /** Tells the bot's running turns that its skill `name` moved, so none takes it as its own. */
  moved(botId: string, name: string): void;
}): OwnSkills {
  const { record, botsRoot, shared } = options;
  const has = (botId: string, name: string) =>
    !shared.isShared(botId, name) && ownSkillFiles(botsRoot, botId, [name])[0] !== undefined;
  /** Moves a skill's folder, and keeps that `by` did. */
  const move = <T>(botId: string, by: By, removed: boolean, work: () => T & { name: string }) => {
    const refused = notOwnFolder(record, botsRoot, botId);
    if (refused !== undefined) return { refused };
    const before = lookOutside(record, botsRoot, botId);
    let moved: T & { name: string };
    try {
      moved = work();
    } catch (error) {
      if (!(error instanceof BotError)) throw error;
      return { refused: sentence(error.message) };
    }
    options.moved(botId, moved.name);
    keepChanges(record, botsRoot, before, by, Date.now(), { name: moved.name, removed });
    return moved;
  };
  const present = (botId: string, key: string) => {
    const kept = walk(join(botsRoot, botId), ["archive", "skills", key], false);
    return kept !== undefined && entryAt(join(kept.at(-1)!.path, "SKILL.md"))?.isFile() === true;
  };
  return {
    isShared: (botId, name) => shared.isShared(botId, name),
    has,
    lastRemoved(botId, name) {
      const kept = walk(join(botsRoot, botId), ["archive", "skills"], false);
      if (kept === undefined) return undefined;
      return readdirSync(kept.at(-1)!.path)
        .map((key) => key.replace(/-other$/, "-both").replace(/(\d)o$/, "$1b"))
        .map((archived) => ({ archived, parts: ARCHIVED.exec(archived) }))
        .filter(
          ({ archived, parts }) =>
            parts?.[1] === name &&
            !shared.tookOut(botId, archived) &&
            REMOVALS.has(record.view((state) => state.receipt(removalId(botId, archived)))?.kind),
        )
        .sort((a, b) => Number(b.parts![2]) - Number(a.parts![2]))[0]?.archived;
    },
    inArchive(botId, archived) {
      try {
        return archiveKeys(archived).some((key) => present(botId, key));
      } catch {
        return false; // A link in the way: the move itself says why it is refused.
      }
    },
    remove(botId, name, by, as) {
      const at = as === undefined ? Date.now() : Number(ARCHIVED.exec(as)?.[2]);
      // Undo can choose a different suffix if the installations changed after restoration.
      let partial: string | undefined;
      if (as !== undefined) {
        try {
          for (const suffix of ["-claude", "-both", ""]) {
            const key = archiveKey(name, at, suffix);
            const found = archiveKeys(key).map((part) => present(botId, part));
            if (found.every(Boolean)) return removalResult(key);
            if (found.some(Boolean)) partial = key;
          }
        } catch (error) {
          if (!(error instanceof BotError)) throw error;
          return { refused: sentence(error.message) };
        }
      }
      return move(botId, by, true, () => {
        // Reunite an interrupted pair before comparing again. Newer edits must stay installed.
        if (!has(botId, name)) throw new BotError("not-found", "that bot has no such skill");
        if (partial) restoreSkill(botsRoot, botId, partial, () => shared.waiting(botId));
        // Recorded first, so a folder that moved as the engine stopped is known for what it is.
        const archived = removeSkill(botsRoot, botId, name, at, undefined, (key) => {
          const id = removalId(botId, key);
          record.commit({ id, kind: "skill.removing", payload: { botId, name }, at });
        });
        return { name, ...removalResult(archived) };
      });
    },
    putBack: (botId, archived, by) =>
      move(botId, by, false, () => ({
        name: restoreSkill(botsRoot, botId, archived, () => shared.waiting(botId)),
      })),
  };
}
