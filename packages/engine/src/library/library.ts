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
import { BotError, entryAt, hashText, inTurns, isNewPlainName, walk } from "../bots/files.ts";
import { SKILL_MAX_BYTES } from "../bots/index.ts";
import { isSkillName, SKILL_PLACES } from "../bots/skills.ts";
import { isOther, readSkillFiles } from "../bots/skill-files.ts";
import { joinSkill, splitSkill } from "../bots/skill-file.ts";
import {
  SKILL_DESCRIPTION_MAX_CHARS,
  SKILL_DESCRIPTION_REFUSED,
  SKILL_NAME_REFUSED,
} from "../bots/skill-edits.ts";
import { keepShared } from "../bots/changes.ts";
import {
  createCopies,
  inShort,
  isOwnReason,
  LIBRARY_OWN_KEPT,
  libraryOnUnchecked,
  type LibraryCopies,
} from "./copies.ts";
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
export const LIBRARY_COPY_CHANGED =
  "That bot changed this skill again since it was opened. Open it again to see the change.";
export const LIBRARY_COPY_AS_GIVEN = "That bot didn't change this skill.";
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
type LibraryLook = (payload: Payload, signal?: AbortSignal, caller?: Caller) => Promise<Answer>;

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
  /** Why the last run could not put the skill in place or remove it. */
  left?: string;
  /** The name on the copy we couldn't remove, if the shared skill has since been renamed. */
  copyName?: string;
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

/** Every file of the bot's own `<place>/<name>/`, read whole, or why it can't be shared. */
function readOwnSkill(
  botsRoot: string,
  botId: string,
  name: string,
  place: readonly string[] = ["skills"],
): GivenFile[] {
  if (!isSkillName(name)) throw new LibraryRefusal(libraryNoOwnSkill(name));
  let folders;
  try {
    folders = walk(join(botsRoot, botId), [...place, name], false);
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

/** The hash of a skill as given, as its version would have it. */
const givenHash = (given: readonly GivenFile[]): string =>
  versionHash(
    given.map(({ path, bytes, executable }) => ({
      ...{ path, hash: hashText(bytes), size: bytes.byteLength, executable },
    })),
  );

/** A file's text, or undefined when it isn't any. */
const textOf = (bytes: Uint8Array): string | undefined => {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
};

/** `SKILL.md`'s `name:` line, when its front matter has one, set to `name`. */
const renamed = (written: string, name: string): string =>
  written.replace(/^(---\r?\n(?:(?!---)[^\n]*\n)*?)name:[^\r\n]*/, `$1name: ${name}`);

export interface Library {
  readers: Record<"library.skill" | "library.files" | "library.history", LibraryCall> &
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
  /** Does what clears away once a copied engine's bots work here (`copied.ts`). */
  later?(work: () => void): void;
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
   * for. One that is the shared one in every file asks nothing. Refused too while a folder can't be
   * looked in: nobody can say yes to what isn't known, and a run may not look again.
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
    for (const { botId, has } of own) {
      if (typeof has !== "object") continue;
      const { name } = record.view((state) => state.bot(botId))!;
      throw new LibraryRefusal(libraryOnUnchecked(name, has.unchecked));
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
  /** The bytes of a kept file, read whole, at most `SKILL_MAX_BYTES`; undefined once they are gone. */
  const bytesOf = (file: LibraryFile): Uint8Array | undefined => {
    try {
      return store.read(file.hash, 0, file.size);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  };
  /** `SKILL.md`'s text, or null once its version lost its text. */
  const mainText = (files: readonly LibraryFile[]): string | null => {
    const main = files.find((file) => file.path === MAIN);
    const bytes = main && bytesOf(main);
    return bytes === undefined ? null : new TextDecoder().decode(bytes);
  };
  /** A bot's copy of a shared skill: its folder's name in `skills/`, and what it is unchanged. */
  const copyOf = (skillId: string, botId: string): { folder: string; given: string[] } => {
    const { has, placing, now: current } = rows.copy(skillId, botId);
    if (has === null) throw new LibraryRefusal(libraryNoOwnSkill(current.name));
    return { folder: has.name, given: [has.hash, ...(placing ? [placing.hash] : [])] };
  };
  /** What a deleted skill held and its history are read with `manage`, which may bring it back. */
  const bringsBack = (caller: Caller | undefined): boolean =>
    (caller?.from?.allowed ?? "operate") !== "operate";
  const mayBringBack = (caller: Caller | undefined): void => {
    if (!bringsBack(caller)) throw new LibraryRefusal("not allowed");
  };
  /** The files `library.files` is asked for, each with what reads it, and the hash of them all. */
  const filesAsked = (payload: Payload, caller: Caller | undefined) => {
    if (payload.botId === undefined) {
      const versionId = payload.versionId === undefined ? undefined : text(payload, "versionId");
      const skill = rows.skill(text(payload, "skillId"), versionId);
      if (skill.deleted) mayBringBack(caller);
      const files = skill.files as LibraryFile[];
      const hash = files.length === 0 ? null : versionHash(files);
      return { hash, files: files.map((file) => ({ ...file, bytes: () => bytesOf(file) })) };
    }
    const botId = hereBot(payload.botId);
    let given: GivenFile[];
    if (payload.skillId !== undefined) {
      given = readOwnSkill(botsRoot, botId, copyOf(text(payload, "skillId"), botId).folder);
    } else {
      const name = text(payload, "name");
      if (!isSkillName(name)) throw new LibraryRefusal(libraryNoOwnSkill(name));
      const place = [["skills"], ...SKILL_PLACES].find(
        (at) => entryAt(join(botsRoot, botId, ...at, name))?.isDirectory() === true,
      );
      given = readOwnSkill(botsRoot, botId, name, place);
    }
    const files = given.map(({ path, bytes, executable }) => ({
      ...{ path, hash: hashText(bytes), size: bytes.byteLength, executable, bytes: () => bytes },
    }));
    return { hash: givenHash(given), files };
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
    (fn: (payload: Payload, caller: Caller | undefined) => Generator<void, unknown>): LibraryLook =>
    async (payload, _signal, caller) => {
      try {
        return { value: await inTurns(fn(payload, caller)) };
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
  let timer: NodeJS.Timeout | undefined;
  const keepTidy = () => {
    if (!record.isOpen) return;
    tidy();
    timer = setInterval(tidy, LIBRARY_CLEAN_EVERY_MS).unref();
  };
  if (options.later) options.later(keepTidy);
  else keepTidy();
  const copies = createCopies({ record, rows, botsRoot, store, now });
  /**
   * A call that changes what bots share: with a team, kept as a change of each bot it reaches, but
   * for the one whose own skill or copy becomes the shared one, or is its own again (`sharerOf`).
   */
  const changeFrom = (
    sharerOf: (payload: Payload) => unknown,
    fn: (payload: Payload, caller: Caller | undefined) => unknown,
  ): LibraryCall =>
    answer((payload, caller) => {
      const by = { from: caller?.from, at: now(), sharer: sharerOf(payload) };
      return keepShared(record, rows, () => fn(payload, caller), by);
    });
  const change = (fn: (payload: Payload, caller: Caller | undefined) => unknown): LibraryCall =>
    changeFrom(() => undefined, fn);
  const copyFrom = ({ botId }: Payload): unknown => botId;
  const sharedFrom = ({ text: written, botId }: Payload): unknown =>
    written === undefined ? botId : undefined;
  /** The bot whose skill or copy the version an undo takes back was made from. */
  const undoneFrom = ({ skillId, versionId, botId }: Payload): unknown => {
    if (botId !== undefined || typeof skillId !== "string") return undefined;
    return rows
      .history(skillId)
      .find((each) => each.fromBotId && (versionId === undefined || each.versionId === versionId))
      ?.fromBotId;
  };

  return {
    clean,
    copies,
    close() {
      clearInterval(timer);
      copies.close();
    },
    readers: {
      // The skills, by name, with their files and how each stands with each bot; `deleted` lists the
      // deleted, with the bots each was on for: none to who may not bring one back, so that an app
      // that reads all its lists at once still gets the others; `left` is told them in short. `botId`
      // tells of that bot alone.
      "library.skills": looking(function* (payload, caller) {
        const deleted = payload.deleted === true;
        if (deleted && !bringsBack(caller)) return { skills: [] };
        const botId = payload.botId === undefined ? undefined : text(payload, "botId");
        const bots = botsHere(botId);
        if (botId !== undefined && bots.length === 0) throw new LibraryRefusal(NO_SUCH_BOT);
        const [listed, switched] = [rows.list(deleted), rows.switchedOn()];
        const room = copies.lookRoom();
        const skills = [];
        const failures = new Map(bots.map((id) => [id, rows.leftFor(id)]));
        for (const { files, ...skill } of listed) {
          const main = mainText(files);
          const on = bots.filter((botId) => switched.get(skill.id)?.includes(botId));
          const standing: SkillStanding[] = [];
          for (const botId of bots) {
            const removal = failures.get(botId)?.[skill.id];
            if (deleted && !removal) continue;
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
            // On its way now, what kept it out before says nothing.
            const comes = copy.placing?.id === copy.now.id;
            const waits = copy.on && !current && !comes && changed !== true;
            const left = !copy.on ? removal : waits ? copies.leftWhy(botId, copy) : undefined;
            const copyName = !copy.on && left ? copy.has?.name : undefined;
            standing.push({
              botId,
              on: copy.on,
              current,
              changed,
              ...(left && { left: bringsBack(caller) ? left : inShort(left) }),
              // As the run said it. `library.own` says it as it is now.
              ...(left && isOwnReason(left) && { leftOwn: true as const }),
              ...(copyName && copyName !== skill.name && { copyName }),
            });
            yield;
          }
          skills.push({
            ...skill,
            files: files.map(({ path, size, executable }) => ({ path, size, executable })),
            on: deleted ? [] : on,
            ...(deleted && { wasOn: on }),
            ...((!deleted || standing.length > 0) && { bots: standing }),
            description: main === null ? "" : splitSkill(main).description,
          });
          yield;
        }
        return { skills };
      }),
      // Each bot's own skills, or one bot's: none that is a copy of a shared one. `waiting`: those still
      // in its archive though the shared one they stood aside for no longer keeps them there, and why:
      // the paths, and what a deleted skill was called, only for who may bring that one back.
      "library.own": looking(function* (payload, caller) {
        const botId = payload.botId === undefined ? undefined : text(payload, "botId");
        const bots = botsHere(botId);
        if (botId !== undefined && bots.length === 0) throw new LibraryRefusal(NO_SUCH_BOT);
        const room = copies.lookRoom();
        const skills = [];
        const waiting = [];
        for (const each of bots) {
          skills.push(...(yield* copies.own(each, room)));
          for (const one of copies.ownWaiting(each)) {
            if (bringsBack(caller)) {
              waiting.push(one);
              continue;
            }
            const { skillId, name } = one;
            const known = rows.skill(skillId).deleted ? {} : { skillId, name };
            waiting.push({ botId: each, ...known, why: LIBRARY_OWN_KEPT });
          }
        }
        return { skills, ...(waiting.length > 0 && { waiting }) };
      }),
      // One skill as a version holds it, its current one unless named: `text` is its `SKILL.md`.
      "library.skill": answer((payload, caller) => {
        const versionId = payload.versionId === undefined ? undefined : text(payload, "versionId");
        const skill = rows.skill(text(payload, "skillId"), versionId);
        if (skill.deleted) mayBringBack(caller);
        const files = skill.files as LibraryFile[];
        const on = rows.switchedOn().get(String(skill.id));
        return {
          ...skill,
          files: files.map(({ path, size, executable }) => ({ path, size, executable })),
          text: mainText(files),
          on: skill.deleted ? [] : botsHere().filter((botId) => on?.includes(botId)),
        };
      }),
      // Every file of a skill with its text, to show what differs: a version's, the bot `botId`'s copy
      // of it, or that bot's own skill `name`. `text` is null for one that isn't text or no longer
      // fits in what one answer holds, `SKILL.md` first; `hash` still tells two such apart.
      "library.files": answer((payload, caller) => {
        const { hash, files } = filesAsked(payload, caller);
        let left = BOT_FILE_MAX_BYTES;
        const texts = new Map<string, string>();
        for (const file of files.toSorted((a, b) => +(b.path === MAIN) - +(a.path === MAIN))) {
          if (file.size > left) continue;
          const bytes = file.bytes();
          const written = bytes && textOf(bytes);
          if (written === undefined) continue;
          left -= file.size;
          texts.set(file.path, written);
        }
        return {
          hash,
          files: files.map((file) => ({
            ...{ path: file.path, hash: file.hash, size: file.size, executable: file.executable },
            text: texts.get(file.path) ?? null,
          })),
        };
      }),
      // Every change and switch of a skill, newest first, with who and when.
      "library.history": answer((payload, caller) => {
        const skillId = text(payload, "skillId");
        if (rows.skill(skillId).deleted) mayBringBack(caller);
        return { entries: rows.history(skillId) };
      }),
    },
    callers: {
      /**
       * Shares a skill and switches it on for `botIds`: one written here (`description`, `text`), or
       * the bot `botId`'s own `skills/<name>/`, every file, which stays on for it too. Refused when one
       * of `botIds` has another skill of that name, unless `archiveOwn` says it goes to its archive.
       */
      "library.share": changeFrom(sharedFrom, (payload, caller) => {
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
      // With `botId` instead of `text`, every file as that bot changed its copy, which is `hash`.
      "library.edit": changeFrom(copyFrom, (payload, caller) => {
        const skillId = text(payload, "skillId");
        const versionId = text(payload, "versionId");
        const { name } = rows.current(skillId);
        if (payload.botId !== undefined) {
          const botId = hereBot(payload.botId);
          const copy = copyOf(skillId, botId);
          const { folder } = copy;
          const given = readOwnSkill(botsRoot, botId, folder);
          const hash = givenHash(given);
          if (hash !== payload.hash) throw new LibraryRefusal(LIBRARY_COPY_CHANGED);
          // Only out of date: the bot had no run since the skill changed, which this would undo.
          if (copy.given.includes(hash)) throw new LibraryRefusal(LIBRARY_COPY_AS_GIVEN);
          let main: GivenFile | undefined;
          // The skill was renamed since the bot got its copy.
          if (folder !== name) {
            const own = textOf(given.find((file) => file.path === MAIN)!.bytes);
            if (own === undefined) throw new LibraryRefusal(LIBRARY_UNREADABLE);
            main = mainFile(renamed(own, name));
          }
          return keep([...given, ...(main ? [main] : [])], (kept) =>
            rows.take({
              ...{ skillId, versionId, botId, name: folder, files: kept.slice(0, given.length) },
              ...(main && { main: kept.at(-1)! }),
              ...(caller?.from && { from: caller.from }),
              at: now(),
            }),
          );
        }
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
      "library.rename": change((payload, caller) => {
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
      "library.switch": change((payload, caller) => {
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
        record.filesChanged(botId);
        return {};
      }),
      // A switch with `archiveOwn` as if it never was; an edit from a bot's copy, by the version
      // `versionId` it made; or, with neither, a whole share of a bot's own skill. Each bot has its
      // own again, one in the archive from its next run.
      "library.undo": changeFrom(undoneFrom, (payload, caller) => {
        const skillId = text(payload, "skillId");
        const { botId, versionId } = payload;
        if (botId !== undefined) {
          rows.undoSwitch(skillId, text(payload, "botId"), caller?.from, now());
        } else if (versionId !== undefined) {
          rows.undoTake(skillId, text(payload, "versionId"), caller?.from, now());
        } else rows.undoShare(skillId, caller?.from, now());
        return {};
      }),
      // Off every bot at once, kept with its switches until `library.restore` or its text goes.
      "library.delete": change((payload, caller) => {
        rows.remove(
          text(payload, "skillId"),
          caller?.from,
          now(),
          payload.versionId === undefined ? undefined : text(payload, "versionId"),
        );
        return {};
      }),
      "library.delete-checked": change((payload, caller) => {
        rows.remove(text(payload, "skillId"), caller?.from, now(), text(payload, "versionId"));
        return {};
      }),
      "library.restore": change((payload, caller) => {
        rows.restore(text(payload, "skillId"), caller?.from, now());
        sweep();
        return {};
      }),
    },
  };
}
