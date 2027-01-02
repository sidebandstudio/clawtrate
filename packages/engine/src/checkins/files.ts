// The files a routine keeps: each its own row, holding the hash of the exact bytes the person chose,
// so a run is given that copy whatever becomes of the chat it came from. A file is only ever named
// by its id, never by a path, and never replaced by another of the same name.
import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { shownName } from "../bots/index.ts";
import { googleStartRefused, passGoogleRead } from "../connections/google-models.ts";
import { isTheirs, routinePerson, writesIn } from "../devices/writes.ts";
import { waitsFor } from "../tools/put.ts";
import { servedType } from "../tools/send-file.ts";
import type { From } from "../turns/speaker.ts";
import type { NewEvent, Payload, StateView } from "../types.ts";
import {
  MAX_MESSAGE_FILES,
  MAX_TASK_FILE_BYTES,
  type ChatFile,
  type FilesForRoutine,
  type RoutineFile,
} from "../wire/frames.ts";

/** A routine's file with the bytes it holds. */
export interface KeptFile extends RoutineFile {
  checkInId: string;
  hash: string;
}

/** A file of a chat, as a routine may be given it. */
export interface KnownFile extends ChatFile {
  hash: string;
}

/** A file a routine has from now on: `from` is the file it copies, or itself when it had it. */
interface Chosen {
  id: string;
  from: string;
}

export interface RoutineFileView {
  /** The files the routine keeps, in order, with their hashes. */
  keptFiles(checkInId: string): KeptFile[];
  /** A routine's file, by its own id. */
  keptFile(id: string): KeptFile | undefined;
  /** The files of the chat's messages, newest first; the same bytes under the same name once. */
  chatFiles(taskId: string): KnownFile[];
}

type Row = Record<string, unknown>;

const toKept = (row: Row): KeptFile => ({
  id: String(row.id),
  checkInId: String(row.check_in_id),
  name: String(row.name),
  type: servedType(String(row.type)),
  size: Number(row.size),
  hash: String(row.hash),
  ...(row.lost_at !== null && { lost: true as const }),
  ...(typeof row.from_id === "string" && { from: row.from_id }),
});

const keptFiles = (db: DatabaseSync, checkInId: string): KeptFile[] =>
  db
    .prepare("SELECT * FROM check_in_files WHERE check_in_id = ? ORDER BY ordinal")
    .all(checkInId)
    .map(toKept);

/** The routine's files as a client is shown them, under `files`; nothing for a routine without. */
export function filesOf(db: DatabaseSync, checkInId: string): { files?: RoutineFile[] } {
  const files = keptFiles(db, checkInId).map(
    ({ checkInId: _, hash: __, ...file }): RoutineFile => file,
  );
  return files.length === 0 ? {} : { files };
}

export function chatFiles(db: DatabaseSync, taskId: string): KnownFile[] {
  const seen = new Set<string>();
  return db
    .prepare(
      `SELECT files.*, messages.role = 'bot' OR messages.from_bot IS NOT NULL AS by_bot
       FROM files JOIN messages ON messages.id = files.message_id
         AND messages.task_id = files.task_id
       WHERE files.task_id = ? ORDER BY messages.ordinal DESC, files.rowid DESC`,
    )
    .all(taskId)
    .flatMap((row) => {
      const file: KnownFile = {
        id: String(row.id),
        name: String(row.name),
        type: servedType(String(row.type)),
        size: Number(row.size),
        at: Number(row.created_at),
        by: row.by_bot === 1 ? "bot" : "person",
        hash: String(row.hash),
      };
      const same = `${file.hash} ${file.name}`;
      if (seen.has(same)) return [];
      seen.add(same);
      return [file];
    });
}

export const routineFileView = (db: DatabaseSync): RoutineFileView => ({
  keptFiles: (checkInId) => keptFiles(db, checkInId),
  keptFile(id) {
    const row = db.prepare("SELECT * FROM check_in_files WHERE id = ?").get(id);
    return row === undefined ? undefined : toKept(row);
  },
  chatFiles: (taskId) => chatFiles(db, taskId),
});

/**
 * Those of the files `ids` from a chat, or another routine, that may have seen a Google account, and
 * why the bot, on what it runs on now, can't have them (`googleStartRefused`); undefined when it can.
 * `runsIn`: the one chat the routine runs in, if it has one.
 */
export function heldFiles(
  state: StateView,
  botId: string,
  ids: readonly string[],
  runsIn: string | null = null,
): FilesForRoutine["held"] {
  const files = ids.filter((id) => {
    const from = state.storedFile(id)?.taskId ?? state.keptFile(id)?.checkInId;
    return from !== undefined && state.googleReadIn(from).length > 0;
  });
  const why = files.length === 0 ? undefined : googleStartRefused(state, botId, runsIn);
  return why === undefined ? undefined : { why, files };
}

/** Files of one name in a chat that aren't the same file. */
export interface SameName<T> {
  name: string;
  files: T[];
}

const LETTER = /[\p{L}\p{N}_]/u;

/**
 * The files of a chat that `text` names in full, whatever its case: `uses`, those of a name only one
 * file has, and `choose`, each name several do, which only the person can settle. A name inside a
 * longer one isn't named: with "Old plan.pdf" in the chat, those words don't name "plan.pdf".
 */
export function namedFiles<T extends { name: string }>(
  text: string,
  files: readonly T[],
): { uses: T[]; choose: SameName<T>[] } {
  const byName = new Map<string, T[]>();
  for (const file of files) {
    const key = file.name.normalize("NFC").toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), file]);
  }
  let left = text.normalize("NFC").toLowerCase();
  const found: { at: number; same: T[] }[] = [];
  for (const [name, same] of [...byName].sort(([a], [b]) => b.length - a.length)) {
    let first = -1;
    for (let at = left.indexOf(name); at !== -1; at = left.indexOf(name, at + name.length)) {
      const before = left[at - 1] ?? " ";
      const [after = " ", next = " "] = left.slice(at + name.length);
      const inside =
        LETTER.test(before) ||
        "-./\\".includes(before) ||
        LETTER.test(after) ||
        ("-.".includes(after) && LETTER.test(next));
      if (inside) continue;
      if (first === -1) first = at;
      left = left.slice(0, at) + "\0".repeat(name.length) + left.slice(at + name.length);
    }
    if (first !== -1) found.push({ at: first, same });
  }
  found.sort((a, b) => a.at - b.at);
  return {
    uses: found.flatMap(({ same }) => (same.length === 1 ? same : [])),
    choose: found.flatMap(({ same }) =>
      same.length === 1 ? [] : [{ name: same[0]!.name, files: same }],
    ),
  };
}

/**
 * The files `ids` give a routine of the bot's, or why they are refused: each one it has already
 * (`current`), one of another routine of the bot's, one sent in a chat of the bot's, or one put there
 * for a routine (`forRoutine`). One that waits for a message, or went back to a draft with one taken
 * back since it was chosen, stays there: it is named, to be chosen again. With a team, the chat or the routine must be the sender's own. A chat from
 * Slack or Discord gives none, as no routine runs there. Nor is one the bot couldn't run with taken
 * (`heldFiles`, with `runsIn`). `drops` lets go of what was put for this alone.
 */
export function chosenFiles(
  state: StateView,
  botId: string,
  ids: unknown,
  newId: () => string,
  sender: {
    from?: From | undefined;
    current?: readonly RoutineFile[] | undefined;
    runsIn?: string | null | undefined;
  } = {},
): { files: Chosen[]; drops: NewEvent[] } | { refused: string } {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string"))
    return { refused: "A routine's files are named by their ids." };
  if (ids.length > MAX_MESSAGE_FILES)
    return { refused: `A routine keeps at most ${MAX_MESSAGE_FILES} files.` };
  if (new Set(ids).size !== ids.length) return { refused: "A file is named twice." };
  const { from, current = [], runsIn } = sender;
  const person = from?.person ?? null;
  const writer = { owner: from?.owner === true, person };
  // The engine's own command, a bot's, has no sender: its caller holds it to the task it is in.
  const checks = from !== undefined && state.team();
  const member = person !== null && state.person(person)?.role === "member";
  const files: Chosen[] = [];
  const drops: NewEvent[] = [];
  let bytes = 0;
  for (const id of ids as string[]) {
    const had = current.find((file) => file.id === id);
    const other = had === undefined ? state.keptFile(id) : undefined;
    const stored = had === undefined && other === undefined ? state.storedFile(id) : undefined;
    let size = had?.size;
    if (other !== undefined) {
      const { checkInId } = other;
      const routine = state.checkIn(checkInId) ?? state.removedCheckIn(checkInId);
      const theirs = routine && (!checks || isTheirs(writer, routinePerson(state, routine)));
      if (theirs && routine.botId === botId && other.lost === undefined) size = other.size;
    } else if (stored !== undefined && stored.requestId === null) {
      const task = state.task(stored.taskId);
      const waits = stored.messageId === null;
      const theirs =
        !checks ||
        (writesIn(state, writer, stored.taskId) &&
          (!waits || waitsFor(state, stored.person, { ...writer, member })));
      if (task?.botId === botId && theirs && state.chatService(task.id) === undefined) {
        if (waits && !stored.forRoutine) return { refused: goneBack(stored.name) };
        size = stored.size;
        if (waits)
          drops.push({ kind: "file.dropped", taskId: stored.taskId, payload: { fileId: id } });
      }
    }
    if (size === undefined) return { refused: NOT_HERE };
    bytes += size;
    files.push({ id: had === undefined ? newId() : id, from: id });
  }
  if (bytes > MAX_TASK_FILE_BYTES)
    return { refused: `A routine's files are at most ${MAX_TASK_FILE_BYTES / 1024 / 1024} MB.` };
  const chosen = files.flatMap(({ id, from: source }) => (id === source ? [] : [source]));
  const held = heldFiles(state, botId, chosen, runsIn);
  return held === undefined ? { files, drops } : { refused: held.why };
}

/**
 * One put for a routine goes after an hour without a save (`PUT_FILE_KEEP_MINUTES`). The same words
 * for an id that never was one of theirs, so they tell nothing of it.
 */
const NOT_HERE = "A file chosen for this routine isn't here any more. Remove it and add it again.";

const goneBack = (name: string): string =>
  `${shownName(name)} isn't in this chat any more. Choose it again or remove it.`;

/** Whether the files chosen are the ones the routine has, in the same order. */
export const sameFiles = (current: readonly RoutineFile[] = [], chosen: readonly Chosen[]) =>
  current.length === chosen.length && chosen.every(({ id }, at) => current[at]!.id === id);

/** Why a routine doesn't run: the files it kept that are gone, by name, and what to do with `it`. */
export function lostLine(
  files: readonly RoutineFile[],
  way = (it: string) => `Choose ${it} again`,
): string {
  const names = files.map((file) => shownName(file.name));
  const last = names.at(-1)!;
  return names.length === 1
    ? `${last} is missing. ${way("it")}.`
    : `${names.slice(0, -1).join(", ")} and ${last} are missing. ${way("them")}.`;
}

/**
 * The ids of the routine's files whose bytes are no longer in the store, of those not known to be
 * gone yet. An interrupted check returns nothing. An inaccessible file fails at the turn's start.
 */
export async function newlyLost(
  files: readonly KeptFile[],
  path: (hash: string) => string,
  signal: AbortSignal,
): Promise<string[] | undefined> {
  const gone = async ({ hash, size }: KeptFile): Promise<boolean> => {
    try {
      const source = path(hash);
      const found = statSync(source, { throwIfNoEntry: false });
      if (!found?.isFile() || found.size !== size) return true;
      const digest = createHash("sha256");
      for await (const chunk of createReadStream(source, { signal, end: size }))
        digest.update(chunk as Buffer);
      return digest.digest("hex") !== hash;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
  };
  // Different names can share one copy. Check it once for this start alone.
  const checked = new Map<string, boolean>();
  const lost: string[] = [];
  for (const file of files) {
    if (signal.aborted) return;
    if (file.lost) continue;
    if (!checked.has(file.hash)) checked.set(file.hash, await gone(file));
    if (checked.get(file.hash)) lost.push(file.id);
  }
  return signal.aborted ? undefined : lost;
}

/**
 * What an event says of a routine's files, kept: those it has from now on, and those found gone. What
 * was read of a Google account where a file is from counts as read in the routine, for good.
 */
export function keepFiles(db: DatabaseSync, checkInId: string, payload: Payload, at: number): void {
  const { files, lostFiles, lost } = payload as {
    files?: Chosen[];
    lostFiles?: RoutineFile[];
    lost?: string[];
  };
  const add = db.prepare(
    `INSERT INTO check_in_files (id, check_in_id, ordinal, name, type, size, hash, lost_at, from_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  if (files !== undefined) {
    const rows = files.map(({ id, from }) => {
      const row =
        db.prepare("SELECT * FROM check_in_files WHERE id = ?").get(from) ??
        db.prepare("SELECT * FROM files WHERE id = ?").get(from);
      if (row === undefined) throw new Error("A routine keeps no such file");
      passGoogleRead(db, row.task_id ?? row.check_in_id, checkInId);
      return [id, row, id === from ? (row.from_id as string | null) : from] as const;
    });
    db.prepare("DELETE FROM check_in_files WHERE check_in_id = ?").run(checkInId);
    for (const [ordinal, [id, row, from]] of rows.entries()) {
      const { name, type, size, hash } = toKept({ ...row, lost_at: null });
      add.run(id, checkInId, ordinal, name, type, size, hash, orNull(row.lost_at), from);
    }
  }
  // A routine that came without the bytes of its files: each is to be chosen again.
  for (const [ordinal, { id, name, type, size }] of (lostFiles ?? []).entries())
    add.run(id, checkInId, ordinal, name, type, size, "", at, null);
  for (const id of lost ?? [])
    db.prepare("UPDATE check_in_files SET lost_at = ? WHERE id = ? AND check_in_id = ?").run(
      at,
      id,
      checkInId,
    );
}

const orNull = (value: unknown): number | null => (value == null ? null : Number(value));

export const forgetFiles = (db: DatabaseSync, checkInId: string): void => {
  db.prepare("DELETE FROM check_in_files WHERE check_in_id = ?").run(checkInId);
};
