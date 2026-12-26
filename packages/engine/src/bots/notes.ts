// The notes in the `memory/` of a bot that works on another computer. That computer has them; the
// home keeps a copy, taken after each run there (`keepNotes`), and nobody changes the copy at home.
// A task's own notes, `memory/tasks/`, are the home's and never among them.
import { readdirSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import type { EngineRecord } from "../record.ts";
import {
  BotError,
  entryAt,
  type Folder,
  hashText,
  isOwnName,
  readBytes,
  walk,
  writeNewFile,
} from "./files.ts";
import {
  BOT_FILE_MAX_BYTES,
  type DiskNames,
  diskNames,
  keyOn,
  readBotFileBytes,
  writeBotFile,
} from "./index.ts";
import type { NotesTaken, Taken } from "./note-rows.ts";

/** The most notes a computer lists: with more, none is taken. */
export const NOTES_MAX = 5000;
/** The most bytes the notes a computer lists have in all, as a move takes at most. */
const NOTES_BYTES_MAX = 1024 * 1024 * 1024;
/** The longest part of a note's name, which is first made under one 42 bytes longer. */
const NAME_BYTES_MAX = 213;

/** A note as the computer it is on lists it. */
export interface Note {
  /** Its path in the bot's folder, such as `memory/plan.md`. */
  name: string;
  size: number;
  /** Of its bytes; null for one that is too large or can't be read. */
  hash: string | null;
}

/** Whether a file of the bot is one of these notes, by its path in the bot's folder. */
export function isNote(name: string): boolean {
  const [top, below, ...rest] = name.split("/");
  return (
    top === "memory" &&
    below !== undefined &&
    !(isTasks(below) && rest.length > 0) &&
    name.endsWith(".md") &&
    [below, ...rest].every((part) => isOwnName(part) && Buffer.byteLength(part) <= NAME_BYTES_MAX)
  );
}

/** Whether a disk may take this name in `memory/` for the folder of the tasks' own notes. */
const isTasks = (name: string): boolean =>
  name.normalize("NFKC").toLowerCase().toUpperCase() === "TASKS";

/** The note at `name` in `folder`, a bot's, never through a link; undefined when it is not there. */
export function readNote(folder: string, name: string): Uint8Array | undefined {
  if (!isNote(name)) throw new BotError("invalid", "not a note");
  const parts = name.split("/");
  const folders = walk(folder, parts.slice(0, -1), false);
  return folders && readBytes(folders, parts.at(-1)!, BOT_FILE_MAX_BYTES)?.bytes;
}

/** A bot's notes, in the order of their names; `all` when nothing beside them may be another one. */
export interface Notes {
  notes: Note[];
  all: boolean;
}

/** Every note in `folder`, a bot's; throws when they can't be listed. A link may hold others. */
export function listNotes(folder: string): Notes {
  const notes: Note[] = [];
  let all = true;
  const look = (parts: string[]): void => {
    const folders = walk(folder, parts, false);
    if (folders === undefined) return;
    for (const entry of readdirSync(folders.at(-1)!.path, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || (parts.length === 1 && isTasks(entry.name))) continue;
      const path = [...parts, entry.name];
      const name = path.join("/");
      if (entry.isDirectory() && isOwnName(entry.name)) look(path);
      else if (entry.isFile() && isNote(name)) {
        if (notes.length === NOTES_MAX) throw new BotError("too-large", "too many notes");
        notes.push({ name, ...factsOf(folders, entry.name) });
      } else if (!entry.isFile() || name.endsWith(".md")) all = false;
    }
  };
  look(["memory"]);
  return { notes: notes.sort((a, b) => (a.name < b.name ? -1 : 1)), all };
}

export const notesIn = (folder: string): Note[] => listNotes(folder).notes;

/** A note that can't be read now is still there, so it is listed. */
function factsOf(folders: readonly Folder[], name: string): Pick<Note, "size" | "hash"> {
  try {
    const read = readBytes(folders, name, BOT_FILE_MAX_BYTES);
    if (read !== undefined) return { size: read.bytes.byteLength, hash: hashText(read.bytes) };
  } catch {
    // Listed without its hash.
  }
  return { size: 0, hash: null };
}

/**
 * The notes another computer said it has, or undefined when that isn't a list of them. One whose
 * name can't be a note's here is left out, and `all` is false.
 */
export function notesOf(said: unknown): Notes | undefined {
  const { notes: list, all } = (said ?? {}) as Record<string, unknown>;
  if (!Array.isArray(list) || list.length > NOTES_MAX) return undefined;
  const notes = new Map<string, Note>();
  let isLeft = false;
  let bytes = 0;
  for (const each of list as unknown[]) {
    const { name, size, hash } = (each ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || notes.has(name)) return undefined;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return undefined;
    if (hash !== null && (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash))) {
      return undefined;
    }
    bytes += size;
    if (isNote(name)) notes.set(name, { name, size, hash });
    else isLeft = true;
  }
  if (bytes > NOTES_BYTES_MAX) return undefined;
  return { notes: [...notes.values()], all: all === true && !isLeft };
}

/** The folder in `memory/` for notes another took the place of: a hidden one, so none in it is a note. */
const ASIDE_FOLDER = ".earlier";

/** Puts a note into the hidden folder, beside an earlier one of that name: itself, or `copy` of it. */
function setAside(folder: string, note: string, copy?: Uint8Array): void {
  const [, ...above] = note.split("/");
  const file = above.pop()!;
  const to = walk(folder, ["memory", ASIDE_FOLDER, ...above], true)!.at(-1)!.path;
  let name = file;
  for (let n = 2; entryAt(join(to, name)) !== undefined; n += 1) {
    name = `${file.slice(0, -".md".length)} (${n}).md`;
  }
  if (copy !== undefined) return writeNewFile(to, name, copy);
  renameSync(join(folder, note), join(to, name));
  try {
    for (; above.length > 0; above.pop()) rmdirSync(join(folder, "memory", ...above));
  } catch {
    // Something else is in it.
  }
}

/** Whether the file `name` is a note of a bot that works on another computer, changed only there. */
export const isNoteElsewhere = (record: EngineRecord, botId: string, name: string): boolean =>
  isNote(name) && record.view((state) => state.bot(botId)?.worksOn ?? null) !== null;

/** Why such a note isn't changed at home; with `asked`, the bot has it there and can change it. */
export const noteElsewhere = (bot: string, computer = "another computer", asked = false): string =>
  `${bot} works on ${computer}, so its notes change only there.` +
  (asked ? ` You can ask ${bot} to change this one.` : "");

/** A bot that has just moved to another computer: its notes there are those the home has. */
export function movedWithNotes(record: EngineRecord, botsRoot: string, botId: string, at: number) {
  let notes: Note[] = [];
  try {
    notes = notesIn(join(botsRoot, botId));
  } catch {
    // Its first list from there is compared with none.
  }
  record.noteRows().keep(botId, { at, notes: takenAt(notes, at) });
}

const takenAt = (notes: readonly Note[], at: number): Map<string, Taken> =>
  new Map(notes.flatMap(({ name, hash }) => (hash === null ? [] : [[name, { hash, at }]])));

/** What the home needs to take a bot's notes from the computer it works on. */
export interface NotesThere {
  botId: string;
  machineId: string;
  /** Whether the link the run was on is still the computer's one link. */
  linked(): boolean;
  /** Whether a run ended whole just before: only then does a note gone there go here. */
  whole: boolean;
  /** Asks that computer what notes the bot has there. */
  list(): Promise<unknown>;
  /** Asks that computer for the bytes of one of them. */
  read(name: string): Promise<Uint8Array>;
}

export interface NoteKeeper {
  /** After a run of the bot there. */
  take(there: NotesThere): Promise<void>;
}

/**
 * `take` keeps the home's copy of a bot's notes as `there` lists them. Takes each the home hasn't as
 * it is there. Once all are home, one it took that is gone there is set aside here. Nothing of the
 * home's is lost: a note that isn't as it was last taken is set aside before another takes its
 * place. Nothing is changed of a bot still arriving, or one that no longer works on that computer.
 * What comes once the bot was moved away is dropped, also when it is back there. One bot's lists are
 * taken one after another.
 */
export function noteKeeper(options: {
  record: EngineRecord;
  botsRoot: string;
  now(): number;
  /** Which names the home's disk holds: found out once. */
  disk?: DiskNames;
}): NoteKeeper {
  const { record, botsRoot, now } = options;
  const rows = record.noteRows();
  const under = new Map<string, Promise<void>>();
  let { disk } = options;
  const keyOf = (name: string): string => keyOn((disk ??= diskNames(botsRoot)), name);

  /** Whether the bot still works on that computer as it did when `before` was read, over that link. */
  const isTheirs = ({ botId, machineId, linked }: NotesThere, before: NotesTaken | undefined) => {
    const bot = record.view((state) => state.bot(botId));
    if (bot?.status !== "ready" || bot.arriving || bot.worksOn !== machineId) return false;
    // Moved away and back meanwhile, it has a new row.
    const row = rows.of(botId);
    return row?.at === before?.at && !row?.notes === !before?.notes && linked();
  };

  const take = async (there: NotesThere) => {
    const { botId, whole, read } = there;
    const before = rows.of(botId);
    const theirs = () => isTheirs(there, before);
    // None of a bot sent there from here.
    if (!before?.notes || !theirs()) return;
    const at = now();
    const list = notesOf(await there.list());
    if (list === undefined || !theirs()) return;
    const { notes } = before;
    const folder = join(botsRoot, botId);
    const here = new Map(notesIn(folder).map((note) => [keyOf(note.name), note]));
    const keep = (last = before.at) => rows.keep(botId, { at: last, notes });
    /** Puts `note` as it is there at `name` here; false when it didn't come or can't be here. */
    const bring = async (note: Note, name: string): Promise<boolean> => {
      // Something else by this name on this disk is never written over.
      if (note.hash === null || (!here.has(keyOf(name)) && isThere(join(folder, name))))
        return false;
      try {
        const bytes = await read(note.name);
        if (!theirs() || bytes.byteLength !== note.size || hashText(bytes) !== note.hash) {
          return false;
        }
        const old = readBotFileBytes(botsRoot, botId, name);
        const isAside = old.bytes !== null && hashText(old.bytes) !== notes.get(name)?.hash;
        writeBotFile(botsRoot, botId, name, bytes, old.hash, () => {
          if (isAside) setAside(folder, name, old.bytes!);
        });
        return true;
      } catch {
        return false;
      }
    };
    // None at all where some were: their folder may have been cleared.
    let all = list.all && (list.notes.length > 0 || notes.size === 0);
    const listed = Map.groupBy(list.notes, ({ name }) => keyOf(name));
    for (const [key, alike] of listed) {
      const held = here.get(key);
      const note = alike.find(({ name }) => name === held?.name) ?? alike[0]!;
      const name = held?.name ?? note.name;
      // The others are one file with it on this disk.
      if (alike.length > 1) all = false;
      if (note.hash !== null && held?.hash === note.hash) notes.set(name, { hash: note.hash, at });
      else if (await bring(note, name)) {
        notes.set(name, { hash: note.hash!, at });
        keep();
      } else if (theirs()) all = false;
      else return;
    }
    if (all && whole && !record.view((state) => state.botTurnRunning(botId))) {
      for (const [name, { hash }] of [...notes]) {
        if (listed.has(keyOf(name))) continue;
        const bytes = bytesOf(folder, name);
        try {
          // One changed here by hand stays, as the home's own.
          if (bytes !== undefined && hashText(bytes) === hash) setAside(folder, name);
          notes.delete(name);
        } catch {
          // It goes after a later run.
        }
      }
    }
    keep(all ? at : before.at);
  };

  return {
    take(there) {
      const { botId } = there;
      const taking = (under.get(botId) ?? Promise.resolve()).then(() => take(there));
      const settled = taking
        .catch(() => {})
        .then(() => {
          if (under.get(botId) === settled) under.delete(botId);
        });
      under.set(botId, settled);
      return taking;
    },
  };
}

/** Whether anything is at `path`, or on the way there as no folder is. */
function isThere(path: string): boolean {
  try {
    return entryAt(path) !== undefined;
  } catch {
    return true;
  }
}

/** The note's bytes, or undefined when it isn't there or can't be read. */
function bytesOf(folder: string, name: string): Uint8Array | undefined {
  try {
    return readNote(folder, name);
  } catch {
    return undefined;
  }
}
