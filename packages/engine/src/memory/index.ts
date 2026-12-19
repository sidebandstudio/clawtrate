// A bot's memory in three scopes, kept in files, which stay the truth: the person's profile in the
// engine's home (`profile/USER.md`, outside every bot's folder), the bot's own `USER.md` and
// `MEMORY.md`, and a task's notes in its bot's folder (`memory/tasks/<taskId>.md`). Who saved each
// item and when is found by comparing a file's items with those kept at the last look (`rows.ts`),
// whenever the engine looks: as a turn starts and ends, as a tool or the app writes, and as the app
// lists them. A change seen at a turn's end is that turn's.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { addMemoryItem, changeMemoryItem, memoryItems } from "./items.ts";
import type { KeptItem } from "./rows.ts";
import {
  MEMORY_ARCHIVE_FILE,
  PROFILE_FILE,
  readBotFile,
  removeTaskNotes,
  taskNotesFile,
  writeBotFile,
} from "../bots/index.ts";
import {
  BotError,
  codeOf,
  hashText,
  PLAIN_NAME,
  readFile,
  walk,
  writeFile,
} from "../bots/files.ts";
import type { EngineRecord } from "../record.ts";
import {
  BOT_FILE_MAX_BYTES,
  type MemoryEntry,
  type MemoryScope,
  type MemorySource,
  type MemoryUnread,
} from "../wire/frames.ts";

/** The folder of the engine's home that holds the person's profile. */
export const PROFILE_FOLDER = "profile";
/** One saved item is at most this many characters. */
export const MEMORY_ITEM_MAX_CHARS = 2000;

/** Where memory is: the bots' folders, and the profile's folder when this engine keeps one. */
export interface MemoryPlace {
  readonly record: EngineRecord;
  readonly botsRoot: string;
  readonly profile?: string;
}

interface MemoryFile {
  readonly scope: MemoryScope;
  /** In the bot's folder, or the profile's file. */
  readonly path: string;
  readonly taskId?: string;
}

const PERSON: MemorySource = { by: "person" };
const PROFILE: MemoryFile = { scope: "personal", path: PROFILE_FILE };
/** What a bot forgot from the profile, beside it in the engine's home, outside every bot's folder. */
const PROFILE_ARCHIVE: MemoryFile = { scope: "personal", path: "archive.md" };
const BOT_ARCHIVE: MemoryFile = { scope: "bot", path: MEMORY_ARCHIVE_FILE };
const BOT_FILES: readonly MemoryFile[] = [
  { scope: "bot", path: "USER.md" },
  { scope: "bot", path: "MEMORY.md" },
];

const keyOf = (botId: string, file: MemoryFile): string =>
  file.scope === "personal" ? "profile" : `bot/${botId}/${file.path}`;

const itemId = (key: string, text: string): string =>
  createHash("sha256").update(`${key}\n${text}`).digest("base64url").slice(0, 16);

/** A task's notes; undefined for a task whose id cannot name a file. */
const notesOf = (taskId: string): MemoryFile | undefined =>
  PLAIN_NAME.test(taskId) ? { scope: "task", path: taskNotesFile(taskId), taskId } : undefined;

/** The memory file a path in a bot's folder is, if it is one. */
function memoryFileAt(path: string): MemoryFile | undefined {
  const bot = BOT_FILES.find((file) => file.path === path);
  if (bot !== undefined) return bot;
  const taskId = /^memory\/tasks\/(.+)\.md$/.exec(path)?.[1];
  return taskId === undefined ? undefined : notesOf(taskId);
}

const timeOf = (path: string): number => lstatSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

/** The file's text and hash (empty and null when it is not there) and when it last changed. */
function read(
  place: MemoryPlace,
  botId: string,
  file: MemoryFile,
): { text: string; hash: string | null; time: number } {
  if (file.scope !== "personal") {
    const { text, hash } = readBotFile(place.botsRoot, botId, file.path);
    return { text, hash, time: timeOf(join(place.botsRoot, botId, file.path)) };
  }
  const profile = profileOf(place);
  let folders;
  try {
    folders = walk(profile, [], false)!;
  } catch (error) {
    if (codeOf(error) === "not-found") return { text: "", hash: null, time: 0 };
    throw error;
  }
  const found = readFile(folders, file.path, BOT_FILE_MAX_BYTES);
  return {
    text: found?.text ?? "",
    hash: found === undefined ? null : hashText(found.text),
    time: timeOf(join(profile, file.path)),
  };
}

function profileOf(place: MemoryPlace): string {
  if (place.profile === undefined) throw new BotError("invalid", "this engine keeps no profile");
  return place.profile;
}

/** Writes the file, held to the `hash` it was read with, as `writeBotFile` holds a bot's. */
function write(
  place: MemoryPlace,
  botId: string,
  file: MemoryFile,
  text: string,
  hash: string | null,
): void {
  if (file.scope !== "personal") {
    writeBotFile(place.botsRoot, botId, file.path, text, hash);
    return;
  }
  if (Buffer.byteLength(text) > BOT_FILE_MAX_BYTES) {
    throw new BotError("too-large", "the file is too large");
  }
  const profile = profileOf(place);
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const unchanged = () => {
    if (read(place, botId, file).hash !== hash) {
      throw new BotError("changed", "the file changed since it was read");
    }
  };
  unchanged();
  writeFile(walk(profile, [], false)!, file.path, text, unchanged);
}

/** Reads the file and takes in what changed since the last look, as `by`'s or "earlier". */
function look(
  place: MemoryPlace,
  botId: string,
  file: MemoryFile,
  by?: { source: MemorySource; at: number },
) {
  const found = read(place, botId, file);
  place.record.memoryRows().seen(keyOf(botId, file), found.text, found.time, by);
  return found;
}

/**
 * Changes one file as `source`, from its text as looked at now: `edit` gives the new text, or
 * undefined to leave it. Refused, with nothing written, when the file changed meanwhile.
 */
function change(
  place: MemoryPlace,
  botId: string,
  file: MemoryFile,
  edit: (content: string) => string | undefined,
  source: MemorySource,
  at: number,
): void {
  const before = look(place, botId, file);
  const next = edit(before.text);
  if (next === undefined || next === before.text) return;
  write(place, botId, file, next, before.hash);
  place.record.memoryRows().seen(keyOf(botId, file), next, at, { source, at });
}

/** A text as one line: how an item is saved, and how a text is matched to an item. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The text an item is saved with: one line, or a refusal the bot or the app reads. */
export function itemText(text: string): string {
  const line = oneLine(text);
  if (line === "") throw new BotError("invalid", "a memory needs some text");
  if (line.length > MEMORY_ITEM_MAX_CHARS) {
    throw new BotError("invalid", `a memory is at most ${MEMORY_ITEM_MAX_CHARS} characters`);
  }
  return line;
}

const refuseNotes = (): never => {
  throw new BotError("invalid", "this task's id cannot name a notes file");
};

/** The file a scope's new item goes to: the profile, `MEMORY.md`, or the task's notes. */
function fileFor(scope: MemoryScope, taskId: string): MemoryFile {
  if (scope === "personal") return PROFILE;
  if (scope === "bot") return { scope: "bot", path: "MEMORY.md" };
  return notesOf(taskId) ?? refuseNotes();
}

/**
 * Adds `text` to the scope's file as `source`: the item's text as saved, and `existed` when the
 * same item was already there, which then stays as it was.
 */
export function remember(
  place: MemoryPlace,
  botId: string,
  taskId: string,
  scope: MemoryScope,
  text: string,
  source: MemorySource,
  at: number,
): { text: string; existed: boolean } {
  const line = itemText(text);
  let saved = { text: line, existed: false };
  change(
    place,
    botId,
    fileFor(scope, taskId),
    (content) => {
      const items = memoryItems(content);
      const next = addMemoryItem(content, line);
      const after = memoryItems(next);
      // Compared as it would be saved: `**Likes tea.**` is saved as `Likes tea.`.
      const added = after.length === items.length + 1 ? after.at(-1)!.text : undefined;
      const there = items.find((item) => oneLine(item.text) === oneLine(added ?? line));
      if (there !== undefined) {
        saved = { text: there.text, existed: true };
        return undefined;
      }
      // Appended inside an open comment or fence, it would be no item at all.
      if (added === undefined) {
        throw new BotError("invalid", "the end of that file would hide a new item");
      }
      saved = { text: added, existed: false };
      return next;
    },
    source,
    at,
  );
  return saved;
}

/** One item a bot forgot, as its archive keeps it: what it was, where, who forgot it and who saved it. */
interface Archived {
  text: string;
  scope: MemoryScope;
  /** In the bot's folder, or the profile's file. */
  file: string;
  forgotAt: number;
  by: MemorySource;
  saved: KeptItem;
}

const ARCHIVE_HEAD = "# Archive\n\nWhat a bot forgot, kept here. None of it goes into a turn.\n\n";
const ARCHIVE_MARK = "<!-- archived ";

/**
 * Each entry is one line: the item's text for a person reading it in Files, then the entry whole
 * in a comment, its `<` and `>` escaped so nothing in it can end the comment.
 */
const archiveLine = (entry: Archived): string =>
  `- ${oneLine(entry.text)} ${ARCHIVE_MARK}${JSON.stringify(entry).replace(/[<>]/g, (c) => (c === "<" ? "\\u003c" : "\\u003e"))} -->`;

function archived(content: string): { line: string; entry: Archived }[] {
  return content.split("\n").flatMap((line) => {
    const at = line.lastIndexOf(ARCHIVE_MARK);
    const end = line.trimEnd();
    if (at === -1 || !end.endsWith("-->")) return [];
    try {
      return [{ line, entry: JSON.parse(end.slice(at + ARCHIVE_MARK.length, -3)) as Archived }];
    } catch {
      // A line a person changed so it no longer reads: no entry.
      return [];
    }
  });
}

/** The archive a scope's forgotten items go to. */
const archiveOf = (file: MemoryFile): MemoryFile =>
  file.scope === "personal" ? PROFILE_ARCHIVE : BOT_ARCHIVE;

/** Changes the archive, held to the hash it was read with. */
function changeArchive(
  place: MemoryPlace,
  botId: string,
  archive: MemoryFile,
  edit: (content: string) => string,
): void {
  const { text, hash } = read(place, botId, archive);
  const next = edit(text);
  if (next !== text) write(place, botId, archive, next, hash);
}

const withoutLine = (content: string, line: string): string => {
  const at = content.indexOf(`${line}\n`);
  return at === -1 ? content : content.slice(0, at) + content.slice(at + line.length + 1);
};

/**
 * Moves from the scope's files to its archive the item whose id or text is `item`, as `source`:
 * the text it had, or undefined when none is there. Scope `bot` looks in `MEMORY.md`, then
 * `USER.md`. The archive is written first, so a failure never loses the item.
 */
export function forget(
  place: MemoryPlace,
  botId: string,
  taskId: string,
  scope: MemoryScope,
  item: string,
  source: MemorySource,
  at: number,
): string | undefined {
  const wanted = oneLine(item);
  const files = scope === "bot" ? [...BOT_FILES].reverse() : [fileFor(scope, taskId)];
  for (const file of files) {
    const key = keyOf(botId, file);
    let gone: string | undefined;
    let line: string | undefined;
    try {
      change(
        place,
        botId,
        file,
        (content) => {
          const found = memoryItems(content).find(
            (each) => oneLine(each.text) === wanted || itemId(key, each.text) === wanted,
          );
          if (found === undefined) return undefined;
          const saved = place.record.memoryRows().kept(key).get(found.text) ?? {
            source: { by: "earlier" },
            updatedAt: at,
          };
          const entry = {
            text: found.text,
            scope,
            file: file.path,
            forgotAt: at,
            by: source,
            saved,
          };
          const archived = archiveLine(entry);
          changeArchive(place, botId, archiveOf(file), (text) => {
            const head = text === "" ? ARCHIVE_HEAD : text.endsWith("\n") ? text : `${text}\n`;
            return `${head}${archived}\n`;
          });
          line = archived;
          gone = found.text;
          return changeMemoryItem(content, found, null);
        },
        source,
        at,
      );
    } catch (error) {
      // The item stayed where it was: its entry goes again, so the archive holds only what went.
      if (line !== undefined) {
        try {
          changeArchive(place, botId, archiveOf(file), (text) => withoutLine(text, line!));
        } catch {
          // Left in the archive, its Undo answers that the item is already there.
        }
      }
      throw error;
    }
    if (gone !== undefined) return gone;
  }
  return undefined;
}

/**
 * Puts back the item the bot forgot in its turn `turnId`, `title` being its text, or the start of
 * it, as the call's row has it: where it was, as whoever saved it then. Returns its text. Refused
 * when its entry is no longer in the archive, or the item is already back.
 */
export function restore(place: MemoryPlace, botId: string, turnId: string, title: string): string {
  const archives = [BOT_ARCHIVE, ...(place.profile === undefined ? [] : [PROFILE_ARCHIVE])];
  for (const archive of archives) {
    const turns = archived(read(place, botId, archive).text).filter(
      ({ entry }) =>
        entry.by.by === "bot" && entry.by.botId === botId && entry.by.turnId === turnId,
    );
    // A row's title can be the start of the text alone: the engine and the app each cut a long one.
    const found =
      turns.find(({ entry }) => entry.text === title) ??
      turns.find(({ entry }) => title !== "" && entry.text.startsWith(title));
    if (found === undefined) continue;
    const { entry } = found;
    // The bot can edit its own archive: where an entry goes back follows the archive it is in,
    // never what the entry says, so a bot's entry never reaches the profile.
    const toProfile = archive === PROFILE_ARCHIVE;
    const file = toProfile ? PROFILE : memoryFileAt(entry.file);
    if (file === undefined) break;
    if (toProfile && !place.record.view((state) => state.bot(botId)?.usesProfile === true)) {
      throw new BotError("invalid", "this bot no longer uses your profile");
    }
    const { taskId } = file;
    if (taskId !== undefined && place.record.view((state) => state.task(taskId)) === undefined) {
      throw new BotError("not-found", "that memory's task was deleted, and its notes with it");
    }
    const text = oneLine(entry.text);
    let back = false;
    change(
      place,
      botId,
      file,
      (content) => {
        back = memoryItems(content).some((each) => oneLine(each.text) === text);
        if (back) return undefined;
        const next = addMemoryItem(content, text);
        if (memoryItems(next).length !== memoryItems(content).length + 1) {
          throw new BotError("invalid", "the end of that file would hide it");
        }
        return next;
      },
      entry.saved.source,
      entry.saved.updatedAt,
    );
    if (back) throw new BotError("invalid", "that memory is already back");
    try {
      changeArchive(place, botId, archive, (content) => withoutLine(content, found.line));
    } catch {
      // The item is back; its entry left in the archive answers a second Undo as already back.
    }
    return entry.text;
  }
  throw new BotError("not-found", "that memory is no longer in the archive");
}

/** Every memory file of the bot: the profile when kept, its own, and each task's notes. */
function filesOf(place: MemoryPlace, botId: string): MemoryFile[] {
  let names: string[] = [];
  try {
    names = readdirSync(join(place.botsRoot, botId, "memory", "tasks"));
  } catch {
    // No task has notes yet.
  }
  const notes = names.flatMap((name) => {
    const file = name.endsWith(".md") ? notesOf(name.slice(0, -3)) : undefined;
    // Only a task of this bot the record still has: a deleted task's notes are not its memory.
    const kept = place.record.view((state) => state.task(file?.taskId ?? "")?.botId === botId);
    return file === undefined || !kept ? [] : [file];
  });
  return [...(place.profile === undefined ? [] : [PROFILE]), ...BOT_FILES, ...notes];
}

/**
 * The bot's memory items in every scope, each with who saved it and when, and each file that could
 * not be read with why, so one file too large leaves the others listed. While a turn of the bot
 * runs, its own files are read without being taken in, so what the turn edits is its at its end.
 */
export function listMemory(
  place: MemoryPlace,
  botId: string,
): { items: MemoryEntry[]; unread: MemoryUnread[] } {
  const turning = place.record.turnRunningFor(botId);
  const unread: MemoryUnread[] = [];
  const items = filesOf(place, botId).flatMap((file) => {
    const key = keyOf(botId, file);
    let found;
    try {
      found =
        turning && file.scope !== "personal" ? read(place, botId, file) : look(place, botId, file);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      unread.push({
        scope: file.scope,
        ...(file.taskId === undefined ? {} : { taskId: file.taskId }),
        file: file.path,
        reason: `${why.charAt(0).toUpperCase()}${why.slice(1)}.`,
      });
      return [];
    }
    const { text, time } = found;
    const kept = place.record.memoryRows().kept(key);
    return memoryItems(text).map((item): MemoryEntry => {
      const known = kept.get(item.text);
      return {
        id: itemId(key, item.text),
        scope: file.scope,
        ...(file.taskId === undefined ? {} : { taskId: file.taskId }),
        file: file.path,
        text: item.text,
        source: known?.source ?? { by: "earlier" },
        updatedAt: Math.floor(known?.updatedAt ?? time),
      };
    });
  });
  return { items, unread };
}

/**
 * Adds the person's `text` to the scope's file as `remember` does: the profile, `MEMORY.md`, or the
 * notes of `taskId`, which has to be one of the bot's tasks.
 */
export function addItem(
  place: MemoryPlace,
  botId: string,
  scope: MemoryScope,
  text: string,
  taskId: string | undefined,
  at: number,
): void {
  const own = (id: string) => place.record.view((state) => state.task(id)?.botId === botId);
  if (scope === "task" && (taskId === undefined || !own(taskId))) {
    throw new BotError("not-found", "that conversation is gone");
  }
  remember(place, botId, taskId ?? "", scope, text, PERSON, at);
}

/**
 * Changes the item `id` of the bot's memory to `text`, or removes it for null, as the person's.
 * Refused when no item has that id: it changed or went since it was listed.
 */
export function changeItem(
  place: MemoryPlace,
  botId: string,
  id: string,
  text: string | null,
  at: number,
): void {
  const line = text === null ? null : itemText(text);
  for (const file of filesOf(place, botId)) {
    const key = keyOf(botId, file);
    let found = false;
    change(
      place,
      botId,
      file,
      (content) => {
        const item = memoryItems(content).find((each) => itemId(key, each.text) === id);
        found = item !== undefined;
        return item && changeMemoryItem(content, item, line);
      },
      PERSON,
      at,
    );
    if (found) return;
  }
  throw new BotError("not-found", "that memory changed since it was listed");
}

/**
 * Looks at the bot's memory files, the task's notes among them when `taskId` is given, and takes
 * in what changed: as `by`'s, or with no `by` as "earlier" together with the profile. A file that
 * cannot be read is left as last seen.
 */
export function seeMemory(
  place: MemoryPlace,
  botId: string,
  taskId?: string,
  by?: { source: MemorySource; at: number },
): void {
  const notes = taskId === undefined ? undefined : notesOf(taskId);
  const files = [
    ...(by === undefined && place.profile !== undefined ? [PROFILE] : []),
    ...BOT_FILES,
    ...(notes === undefined ? [] : [notes]),
  ];
  for (const file of files) {
    try {
      look(place, botId, file, by);
    } catch {
      // Too large, or its folder is gone: looked at again next time.
    }
  }
}

/**
 * Writes one of the bot's own files for the app with `write`: a memory file's new items are the
 * person's, what changed before it "earlier".
 */
export function writtenByPerson<T>(
  place: MemoryPlace,
  botId: string,
  path: string,
  text: string,
  at: number,
  write: () => T,
): T {
  const file = memoryFileAt(path);
  if (file === undefined) return write();
  try {
    look(place, botId, file);
  } catch {
    // The write says why, if it fails too.
  }
  const written = write();
  place.record.memoryRows().seen(keyOf(botId, file), text, at, { source: PERSON, at });
  return written;
}

/**
 * Takes in, at each turn's end, what the turn's bot changed in its memory files by editing them:
 * that turn's. A deleted task's notes and records go, and a purged bot's records. Returns what
 * stops it.
 */
export function watchMemory(place: MemoryPlace, now: () => number): () => void {
  const { record } = place;
  const dropNotes = (botId: string, taskId: string, notes: MemoryFile) => {
    record.memoryRows().forget(keyOf(botId, notes));
    try {
      removeTaskNotes(place.botsRoot, botId, taskId);
      // What the bot forgot from them goes too: the person deleted the task with its notes.
      changeArchive(place, botId, BOT_ARCHIVE, (text) =>
        archived(text)
          .filter(({ entry }) => entry.file === notes.path)
          .reduce((rest, { line }) => withoutLine(rest, line), text),
      );
    } catch {
      // Its bot's folder is gone: nothing there to remove.
    }
  };
  // Notes the engine recorded for a task deleted while it stopped before they went.
  for (const key of record.memoryRows().files()) {
    const [, botId, taskId = ""] = /^bot\/([^/]+)\/memory\/tasks\/(.+)\.md$/.exec(key) ?? [];
    const notes = notesOf(taskId);
    const gone = record.view((state) => state.task(taskId)) === undefined;
    if (botId !== undefined && notes !== undefined && gone) dropNotes(botId, taskId, notes);
  }
  return record.subscribe((event) => {
    if (event.kind === "bot.purged") {
      record.memoryRows().forget(`bot/${String(event.payload.botId)}/`);
      return;
    }
    const taskId = event.taskId;
    if (event.kind === "task.deleted" && taskId != null) {
      const { botId } = event.payload;
      const notes = notesOf(taskId);
      if (typeof botId === "string" && notes !== undefined) dropNotes(botId, taskId, notes);
      return;
    }
    if (event.kind !== "turn.ended" || taskId == null) return;
    const botId = record.view((state) => state.task(taskId)?.botId);
    if (botId === undefined) return;
    const turnId = typeof event.payload.turnId === "string" ? event.payload.turnId : null;
    // shortcut: two tasks of one bot running at once each take the other's edits as theirs when
    // they end; a tool's own saves are exact. Upgrade if bots edit memory files in parallel a lot.
    seeMemory(place, botId, taskId, {
      source: { by: "bot", botId, taskId, turnId },
      at: now(),
    });
  });
}
