// The skills bots share, as an app reads and changes them (`library.*`). The bytes of each version's
// files go in the engine's own `library/` folder first, once per content, by the code that keeps
// handed-over files (`tools/files.ts`); then one commit records the version (`rows.ts`). A crash
// between the two leaves bytes no row names, which the next cleaning removes, and nothing a person
// sees. Nothing here writes in a bot's folder: `copies.ts` does, as the bot's next run starts.
import { join } from "node:path";
import { BOT_FILE_MAX_BYTES, hasForbiddenControlCharacter, type Payload } from "../wire/frames.ts";
import type { EngineRecord } from "../record.ts";
import type { Caller } from "../devices/devices.ts";
import type { FileStore } from "../tools/files.ts";
import { BotError, inTurns, isNewPlainName, walk } from "../bots/files.ts";
import { SKILL_MAX_BYTES } from "../bots/index.ts";
import { isSkillName } from "../bots/skills.ts";
import { isOther, readSkillFiles } from "../bots/skill-files.ts";
import { joinSkill, splitSkill } from "../bots/skill-file.ts";
import {
  SKILL_DESCRIPTION_MAX_CHARS,
  SKILL_DESCRIPTION_REFUSED,
  SKILL_NAME_REFUSED,
} from "../bots/skill-edits.ts";
import { createCopies, type LibraryCopies } from "./copies.ts";
import {
  LIBRARY_SKILL_FILES_MAX,
  givesWay,
  LibraryRefusal,
  versionHash,
  type LibraryFile,
  type LibraryRows,
} from "./rows.ts";

/** How often text past its time is looked for, besides at start and at each change. */
export const LIBRARY_CLEAN_EVERY_MS = 60 * 60 * 1000;

export const LIBRARY_SKILL_TOO_LARGE = `A shared skill holds at most ${LIBRARY_SKILL_FILES_MAX} files and 8 MB in all, and this one holds more.`;
export const LIBRARY_MAIN_TOO_LARGE =
  "A skill's SKILL.md holds at most 1 MB, and this one holds more.";
export const LIBRARY_UNREADABLE =
  "Part of this skill couldn't be copied: a file changed while it was read, or isn't a plain file. Try again.";
export const LIBRARY_CONTROL_CHARACTER = "A skill's text can't hold control characters.";
export const LIBRARY_DISK_FULL = "This computer's disk is full, so the skill wasn't saved.";
export const LIBRARY_BOT_ELSEWHERE =
  "A shared skill can't reach a bot that works on another computer yet.";
export const libraryNoOwnSkill = (name: string): string =>
  `That bot has no skill named ${name} in its skills folder.`;
export const libraryOwnSkill = (bots: readonly string[], name: string): string => {
  const several = bots.length > 1;
  const names = several ? `${bots.slice(0, -1).join(", ")} and ${bots.at(-1)}` : bots[0]!;
  return `${names} already ${several ? "have their" : "has its"} own skill named ${name}. A bot can have only one skill of that name.`;
};
const NO_SUCH_BOT = "No such bot.";
const BAD_REQUEST = "Bad request.";
const MAIN = "SKILL.md";

type Answer = { value: unknown } | { refused: string; kind?: "own-skill"; botIds?: string[] };
type LibraryCall = (payload: Payload, signal?: AbortSignal, caller?: Caller) => Answer;
type LibraryLook = (payload: Payload) => Promise<Answer>;

/** Refused until a person says the bots' own skills of that name go to their archives. */
class OwnSkillRefusal extends LibraryRefusal {
  readonly botIds: string[];
  constructor(sentence: string, botIds: string[]) {
    super(sentence);
    this.botIds = botIds;
  }
}

/** How a shared skill stands with a bot it is on for, or whose folder still holds a copy. */
export interface SkillStanding {
  botId: string;
  on: boolean;
  /** Its folder was given the current version: until then the bot has it from its next run. */
  current: boolean;
  /** It changed its copy, which it keeps: null when that isn't known. */
  changed: boolean | null;
}

/** A file to keep: its path in the skill, its bytes and whether it runs. */
interface GivenFile {
  path: string;
  bytes: Uint8Array;
  executable: boolean;
}

const text = (payload: Payload, key: string): string => {
  const value = payload[key];
  if (typeof value !== "string") throw new LibraryRefusal(BAD_REQUEST);
  return value;
};

const skillName = (payload: Payload): string => {
  const name = text(payload, "name");
  if (!isSkillName(name) || !isNewPlainName(name)) throw new LibraryRefusal(SKILL_NAME_REFUSED);
  return name;
};

/** A `SKILL.md`: at most `BOT_FILE_MAX_BYTES`, as a bot's own is when it's edited. */
const mainFile = (written: string): GivenFile => {
  const bytes = new TextEncoder().encode(written);
  if (bytes.byteLength > BOT_FILE_MAX_BYTES) throw new LibraryRefusal(LIBRARY_MAIN_TOO_LARGE);
  return { path: MAIN, bytes, executable: false };
};

/** One a person wrote, which has no control characters. */
const writtenFile = (written: string): GivenFile => {
  if (hasForbiddenControlCharacter(written)) throw new LibraryRefusal(LIBRARY_CONTROL_CHARACTER);
  return mainFile(written);
};

/** Every file of a skill fits the limits of a shared one. */
const withinLimits = (files: readonly { size: number }[]): void => {
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  if (files.length > LIBRARY_SKILL_FILES_MAX || bytes > SKILL_MAX_BYTES) {
    throw new LibraryRefusal(LIBRARY_SKILL_TOO_LARGE);
  }
};

/** Every file of the bot's own `skills/<name>/`, read whole, or why it can't be shared. */
function readOwnSkill(botsRoot: string, botId: string, name: string): GivenFile[] {
  if (!isSkillName(name)) throw new LibraryRefusal(libraryNoOwnSkill(name));
  let folders;
  try {
    folders = walk(join(botsRoot, botId), ["skills", name], false);
  } catch (error) {
    if (error instanceof BotError) throw new LibraryRefusal(libraryNoOwnSkill(name));
    throw error;
  }
  if (folders === undefined) throw new LibraryRefusal(libraryNoOwnSkill(name));
  const bytes = new Map<string, Uint8Array>();
  let seen;
  try {
    seen = readSkillFiles(folders, undefined, (path, read) => bytes.set(path, read));
  } catch (error) {
    if (error instanceof BotError) throw new LibraryRefusal(LIBRARY_UNREADABLE);
    throw error;
  }
  if (seen.whole === "large") throw new LibraryRefusal(LIBRARY_SKILL_TOO_LARGE);
  if (seen.whole === "other") throw new LibraryRefusal(LIBRARY_UNREADABLE);
  const files = [...seen.whole.files];
  if (!seen.whole.files.has(MAIN)) throw new LibraryRefusal(libraryNoOwnSkill(name));
  if (files.some(([, file]) => isOther(file))) throw new LibraryRefusal(LIBRARY_UNREADABLE);
  const given = files.map(([path, file]) => ({
    path,
    bytes: bytes.get(path)!,
    executable: (file.mode & 0o111) !== 0,
  }));
  withinLimits(given.map((file) => ({ size: file.bytes.byteLength })));
  if (bytes.get(MAIN)!.byteLength > BOT_FILE_MAX_BYTES) {
    throw new LibraryRefusal(LIBRARY_MAIN_TOO_LARGE);
  }
  return given;
}

/** `SKILL.md`'s `name:` line, when its front matter has one, set to `name`. */
const renamed = (written: string, name: string): string =>
  written.replace(/^(---\r?\n(?:(?!---)[^\n]*\n)*?)name:[^\r\n]*/, `$1name: ${name}`);

export interface Library {
  readers: Record<"library.skill" | "library.history", LibraryCall> &
    Record<"library.skills" | "library.own", LibraryLook>;
  callers: Record<string, LibraryCall>;
  /** Runs the one rule for old text now, and removes the bytes no version holds. */
  clean(): void;
  /** The shared skills in the bots' own folders. */
  copies: LibraryCopies;
  close(): void;
}

export function createLibrary(options: {
  record: EngineRecord;
  botsRoot: string;
  /** The store of the bytes: `library/` in the engine's home. */
  store: FileStore;
  now: () => number;
}): Library {
  const { record, botsRoot, store, now } = options;
  const rows: LibraryRows = record.libraryRows();
  /** Bytes that can't be removed now wait for the next cleaning, and fail nothing. */
  const sweep = () => {
    try {
      store.sweep((hash) => rows.used(hash));
    } catch {
      // Looked for again at the next change, start or hour.
    }
  };
  const clean = () => {
    rows.clean(now());
    sweep();
  };
  /** A bot this engine runs: ready, and on its own computer. */
  const hereBot = (botId: unknown): string => {
    if (typeof botId !== "string") throw new LibraryRefusal(BAD_REQUEST);
    const bot = record.view((state) => state.bot(botId));
    if (bot?.status !== "ready") throw new LibraryRefusal(NO_SUCH_BOT);
    if (bot.worksOn !== null) throw new LibraryRefusal(LIBRARY_BOT_ELSEWHERE);
    return botId;
  };
  /** The bots an answer names: ready and on this computer, or the one asked about. */
  const botsHere = (botId?: string): string[] =>
    record
      .view((state) => state.bots())
      .filter((bot) => bot.status === "ready" && bot.worksOn === null)
      .map((bot) => bot.id)
      .filter((id) => botId === undefined || id === botId);
  /**
   * The bots whose own skill of the name gives way, or a refusal naming those a person hasn't said it
   * for. One that is the shared one in every file asks nothing.
   */
  const givingWay = (
    botIds: readonly string[],
    skill: { id?: string; name: string; hash: string },
    archiveOwn: boolean,
  ): string[] => {
    const own = botIds.map((botId) => ({ botId, has: copies.ownAt(botId, skill, archiveOwn) }));
    const asks = own.filter(({ has }) => has === "another").map(({ botId }) => botId);
    if (asks.length > 0 && !archiveOwn) {
      const names = asks.map((botId) => record.view((state) => state.bot(botId))!.name);
      throw new OwnSkillRefusal(libraryOwnSkill(names, skill.name), asks);
    }
    return own.filter(({ has }) => has !== undefined).map(({ botId }) => botId);
  };
  /** The bytes kept, then `commit` with their rows; the bytes a refused commit held go at once. */
  const keep = <T>(given: readonly GivenFile[], commit: (files: LibraryFile[]) => T): T => {
    const held: string[] = [];
    try {
      const files = given.map(({ path, bytes, executable }) => {
        let hash: string;
        try {
          hash = store.hold(bytes);
        } catch (error) {
          const { code } = error as NodeJS.ErrnoException;
          if (code === "ENOSPC" || code === "EDQUOT") throw new LibraryRefusal(LIBRARY_DISK_FULL);
          throw error;
        }
        held.push(hash);
        return { path, hash, size: bytes.byteLength, executable };
      });
      return commit(files);
    } finally {
      for (const hash of held) store.release(hash);
      sweep();
    }
  };
  /** The bytes of a kept file, read whole: a file's are at most `SKILL_MAX_BYTES`. */
  const bytesOf = (file: LibraryFile): Uint8Array => store.read(file.hash, 0, file.size);
  /** `SKILL.md`'s text, or null once its version lost its text. */
  const mainText = (files: readonly LibraryFile[]): string | null => {
    const main = files.find((file) => file.path === MAIN);
    if (main === undefined) return null;
    try {
      return new TextDecoder().decode(bytesOf(main));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  const refusalOf = (error: unknown): Answer => {
    if (error instanceof OwnSkillRefusal) {
      return { refused: error.message, kind: "own-skill", botIds: error.botIds };
    }
    if (error instanceof LibraryRefusal) return { refused: error.message };
    throw error;
  };
  const answer =
    (fn: (payload: Payload, caller: Caller | undefined) => unknown): LibraryCall =>
    (payload, _signal, caller) => {
      try {
        return { value: fn(payload, caller) };
      } catch (error) {
        return refusalOf(error);
      }
    };
  /** A read that looks in the bots' folders: one skill a step, so other work goes on between two. */
  const looking =
    (fn: (payload: Payload) => Generator<void, unknown>): LibraryLook =>
    async (payload) => {
      try {
        return { value: await inTurns(fn(payload)) };
      } catch (error) {
        return refusalOf(error);
      }
    };
  /** The new `SKILL.md` in place of the old one, the other files as they were. */
  const withMain = (files: LibraryFile[], main: LibraryFile): LibraryFile[] => {
    const next = [...files.filter((file) => file.path !== MAIN), main];
    withinLimits(next);
    return next;
  };

  /** A cleaning by itself: one that fails is tried again in an hour, and stops nothing. */
  const tidy = () => {
    try {
      clean();
    } catch {
      // Nothing was changed: the record's part is one transaction.
    }
  };
  // What a crash left between bytes and record, and text past its time.
  tidy();
  const timer = setInterval(tidy, LIBRARY_CLEAN_EVERY_MS);
  timer.unref();
  const copies = createCopies({ record, rows, botsRoot, store, now });

  return {
    clean,
    copies,
    close() {
      clearInterval(timer);
      copies.close();
    },
    readers: {
      // The skills, by name, with their files and how each stands with each bot; `deleted` lists the
      // deleted, with the bots each was on for.
      "library.skills": looking(function* (payload) {
        const deleted = payload.deleted === true;
        const bots = botsHere();
        const [listed, switched] = [rows.list(deleted), rows.switchedOn()];
        const room = copies.lookRoom();
        const skills = [];
        for (const { files, ...skill } of listed) {
          const main = mainText(files);
          const on = bots.filter((botId) => switched.get(skill.id)?.includes(botId));
          const standing: SkillStanding[] = [];
          for (const botId of deleted ? [] : bots) {
            // Asked in the step that looks in the folder: the bot's run may start between two.
            const copy = rows.copy(skill.id, botId);
            const none = copy.has === null && copy.placing === null;
            if (!copy.on && none) continue;
            const own = rows.owns(botId)[skill.id];
            // A changed copy a person said gives way, or takes back, is so at the bot's next run.
            const { itsCopy, keepsName } = copies.returning(botId, copy);
            const itsChanged = itsCopy !== undefined;
            const moves = givesWay(own, copy) || keepsName || (itsChanged && own!.had === false);
            const changed = itsChanged || (!moves && !none && copies.isChanged(botId, copy, room));
            const current = !moves && copy.has?.id === copy.now.id;
            standing.push({ botId, on: copy.on, current, changed });
            yield;
          }
          skills.push({
            ...skill,
            files: files.map(({ path, size, executable }) => ({ path, size, executable })),
            on: deleted ? [] : on,
            ...(deleted ? { wasOn: on } : { bots: standing }),
            description: main === null ? "" : splitSkill(main).description,
          });
          yield;
        }
        return { skills };
      }),
      // Each bot's own skills, or one bot's: none that is a copy of a shared one.
      "library.own": looking(function* (payload) {
        const botId = payload.botId === undefined ? undefined : text(payload, "botId");
        const bots = botsHere(botId);
        if (botId !== undefined && bots.length === 0) throw new LibraryRefusal(NO_SUCH_BOT);
        const room = copies.lookRoom();
        const skills = [];
        for (const each of bots) skills.push(...(yield* copies.own(each, room)));
        return { skills };
      }),
      // One skill as a version holds it, its current one unless named: `text` is its `SKILL.md`.
      "library.skill": answer((payload) => {
        const versionId = payload.versionId === undefined ? undefined : text(payload, "versionId");
        const skill = rows.skill(text(payload, "skillId"), versionId);
        const files = skill.files as LibraryFile[];
        const on = rows.switchedOn().get(String(skill.id));
        return {
          ...skill,
          files: files.map(({ path, size, executable }) => ({ path, size, executable })),
          text: mainText(files),
          on: skill.deleted ? [] : botsHere().filter((botId) => on?.includes(botId)),
        };
      }),
      // Every change and switch of a skill, newest first, with who and when.
      "library.history": answer((payload) => ({ entries: rows.history(text(payload, "skillId")) })),
    },
    callers: {
      /**
       * Shares a skill and switches it on for `botIds`: one written here (`description`, `text`), or
       * the bot `botId`'s own `skills/<name>/`, every file, which stays on for it too. Refused when one
       * of `botIds` has another skill of that name, unless `archiveOwn` says it goes to its archive.
       */
      "library.share": answer((payload, caller) => {
        const name = skillName(payload);
        const { botIds = [] } = payload;
        if (!Array.isArray(botIds)) throw new LibraryRefusal(BAD_REQUEST);
        const on = botIds.map(hereBot);
        let given: GivenFile[];
        let fromBotId: string | undefined;
        if (payload.text === undefined) {
          fromBotId = hereBot(payload.botId);
          given = readOwnSkill(botsRoot, fromBotId, name);
        } else {
          const description = text(payload, "description");
          const chars = [...description.trim()].length;
          if (chars < 1 || chars > SKILL_DESCRIPTION_MAX_CHARS || /[\r\n]/.test(description)) {
            throw new LibraryRefusal(SKILL_DESCRIPTION_REFUSED);
          }
          const body = text(payload, "text");
          given = [writtenFile(joinSkill("", name, { description, body }))];
        }
        const others = on.filter((botId) => botId !== fromBotId);
        return keep(given, (files) =>
          rows.share({
            name,
            files,
            ...(fromBotId !== undefined && { fromBotId }),
            botIds: on,
            gives: givingWay(
              others,
              { name, hash: versionHash(files) },
              payload.archiveOwn === true,
            ),
            ...(caller?.from && { from: caller.from }),
            at: now(),
          }),
        );
      }),
      // A new `SKILL.md`, whole, for the version `versionId`: refused once the skill changed since.
      "library.edit": answer((payload, caller) => {
        const skillId = text(payload, "skillId");
        const versionId = text(payload, "versionId");
        const { name } = rows.current(skillId);
        const main = writtenFile(text(payload, "text"));
        return keep([main], ([kept]) =>
          rows.change(
            skillId,
            versionId,
            "edited",
            { name, files: (files) => withMain(files, kept!) },
            caller?.from,
            now(),
          ),
        );
      }),
      // A new name, in the library and on `SKILL.md`'s `name:` line, for the version `versionId`.
      "library.rename": answer((payload, caller) => {
        const skillId = text(payload, "skillId");
        const versionId = text(payload, "versionId");
        const name = skillName(payload);
        const current = rows.current(skillId);
        const written = mainText(current.files);
        if (written === null) throw new LibraryRefusal(LIBRARY_UNREADABLE);
        const main = mainFile(renamed(written, name));
        return keep([main], ([kept]) =>
          rows.change(
            skillId,
            versionId,
            "renamed",
            { name, files: (files) => withMain(files, kept!) },
            caller?.from,
            now(),
          ),
        );
      }),
      "library.switch": answer((payload, caller) => {
        const skillId = text(payload, "skillId");
        if (typeof payload.on !== "boolean") throw new LibraryRefusal(BAD_REQUEST);
        // Off is for any bot the record has; on only for one that runs here.
        const botId = payload.on ? hereBot(payload.botId) : text(payload, "botId");
        let gives = false;
        if (payload.on) {
          const { name, files } = rows.current(skillId);
          const skill = { id: skillId, name, hash: versionHash(files) };
          gives = givingWay([botId], skill, payload.archiveOwn === true).length > 0;
        }
        rows.switchBot(skillId, botId, payload.on, caller?.from, now(), gives);
        return {};
      }),
      // A switch with `archiveOwn` as if it never was, or, without `botId`, a whole share of a bot's
      // own skill: each bot has its own again, one in the archive from its next run.
      "library.undo": answer((payload, caller) => {
        const skillId = text(payload, "skillId");
        if (payload.botId === undefined) rows.undoShare(skillId, caller?.from, now());
        else rows.undoSwitch(skillId, text(payload, "botId"), caller?.from, now());
        return {};
      }),
      // Off every bot at once, kept with its switches until `library.restore` or its text goes.
      "library.delete": answer((payload, caller) => {
        rows.remove(text(payload, "skillId"), caller?.from, now());
        return {};
      }),
      "library.restore": answer((payload, caller) => {
        rows.restore(text(payload, "skillId"), caller?.from, now());
        sweep();
        return {};
      }),
    },
  };
}
