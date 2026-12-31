// A person's files, put with the `file.put` calls before a message carries them. These kinds are
// not in the scope table: the engine commits them for the calls that take the bytes in.
import { nameRefusal } from "@clawtrate/core";
import type { DatabaseSync } from "node:sqlite";
import { speakerColumns, type From } from "../turns/speaker.ts";
import type { Decider, NewEvent, Projector, StateView, StoredEvent, TaskFile } from "../types.ts";
import {
  MAX_MESSAGE_FILES,
  MAX_SENT_FILE_BYTES,
  MAX_TASK_FILE_BYTES,
  TOO_MUCH_WAITING,
} from "../wire/frames.ts";
import { NO_ROOM } from "./no-room.ts";
import type { OutgoingFile } from "./outgoing.ts";
/**
 * The files put and not sent with a message add up to at most this many bytes, across the engine.
 * One kept for its message (`file.keep`, or a message taken back) isn't counted: it was the task's
 * already, and `MAX_TASK_FILE_BYTES` bounds those of each task.
 */
export const MAX_UNSENT_FILE_BYTES = 512 * 1024 * 1024;
/** A file put and not sent with a message is removed after this long. */
export const PUT_FILE_KEEP_MINUTES = 60;
/** A file kept for its message, which was taken back or refused, is removed after this long. */
export const KEPT_FILE_DAYS = 30;
/** The files of one email add up to at most this many bytes. */
export const MAX_MAIL_FILE_BYTES = 25 * 1024 * 1024;

/** A file of a task, a person's put or sent, or a bot's handed over. */
export interface StoredFile extends TaskFile {
  taskId: string;
  /** The message that carries it; null while it is put and not sent, and for an email card's. */
  messageId: string | null;
  /** The email card it is kept for: no message carries it, and it is no upload. */
  requestId: string | null;
  /** Who put it, or was given it back since: null for nobody the engine knows. */
  person: string | null;
  /** Put for a routine's save, and in no message or draft since: that save takes it. */
  forRoutine?: true;
  createdAt: number;
}

const HASH = /^[0-9a-f]{64}$/;

export { nameRefusal };

export const toStored = (row: Record<string, unknown>): StoredFile => ({
  id: String(row.id),
  taskId: String(row.task_id),
  messageId: row.message_id == null ? null : String(row.message_id),
  requestId: row.request_id == null ? null : String(row.request_id),
  name: String(row.name),
  type: String(row.type),
  size: Number(row.size),
  person: row.person_id == null ? null : String(row.person_id),
  ...(row.for_routine === 1 && { forRoutine: true as const }),
  createdAt: Number(row.created_at),
});

/** A file put and sent with no message: never one kept for an email's card. */
const UNSENT = "message_id IS NULL AND request_id IS NULL";
const SQL_SENT_FROM = `SELECT json_extract(events.payload_json, '$.speaker.device') AS device
           FROM messages JOIN events ON events.command_id = messages.command_id
             AND events.kind = 'message.sent'
           WHERE messages.id = ? LIMIT 1`;
const SQL_IN_TWO_DRAFTS = `SELECT 1 FROM events
           WHERE task_id = ? AND kind = 'files.returned' AND EXISTS (
             SELECT 1 FROM json_each(payload_json, '$.twoDrafts') WHERE value = ?) LIMIT 1`;

export function putView(
  db: DatabaseSync,
): Pick<
  StateView,
  | "storedFile"
  | "sentFrom"
  | "inTwoDrafts"
  | "fileHash"
  | "unsentFiles"
  | "unsentFileBytes"
  | "waitingCardBytes"
> {
  return {
    waitingCardBytes(taskId) {
      const row = db
        .prepare(
          `SELECT COALESCE(SUM(files.size), 0) AS bytes FROM files JOIN requests
             ON requests.task_id = files.task_id AND requests.id = files.request_id
           WHERE files.task_id = ? AND requests.status = 'open'
             AND json_extract(requests.action_json, '$.mail.state') = 'waiting'`,
        )
        .get(taskId);
      return Number(row?.bytes ?? 0);
    },
    fileHash(id) {
      const row = db.prepare("SELECT hash FROM files WHERE id = ?").get(id);
      return row === undefined ? undefined : String(row.hash);
    },
    unsentFileBytes() {
      const row = db
        .prepare(
          `SELECT COALESCE(SUM(size), 0) AS bytes FROM files WHERE ${UNSENT} AND kept_at IS NULL`,
        )
        .get();
      return Number(row?.bytes ?? 0);
    },
    storedFile(id) {
      const row = db.prepare("SELECT * FROM files WHERE id = ?").get(id);
      return row === undefined ? undefined : toStored(row);
    },
    sentFrom(messageId) {
      const device = db.prepare(SQL_SENT_FROM).get(messageId)?.device;
      return typeof device === "string" ? device : null;
    },
    inTwoDrafts({ taskId, id }) {
      return db.prepare(SQL_IN_TWO_DRAFTS).get(taskId, id) !== undefined;
    },
    unsentFiles(before, keptBefore) {
      return db
        .prepare(
          `SELECT * FROM files WHERE ${UNSENT}
             AND CASE WHEN kept_at IS NULL THEN created_at < ? ELSE kept_at < ? END
           ORDER BY rowid`,
        )
        .all(before, keptBefore)
        .map(toStored);
    },
  };
}

/**
 * Why a message's file is refused when it is neither put in its task and not sent nor held there
 * (`StateView.heldFile`): the one answer, whatever the id is, so it never says where an id is.
 */
export const FILE_NOT_HERE = "That file is not in this task.";

/**
 * With a team, whether a file that waits to be sent, put by `person` or given back to them, is
 * `who`'s to see and to send. Someone's is theirs alone, whatever the other's role; nobody's is for
 * all but Members.
 */
export const waitsFor = (
  state: StateView,
  person: string | null,
  who: { member: boolean; owner: boolean; person: string | null },
): boolean =>
  person === null ? !who.member : person === (who.owner ? state.ownerPerson() : who.person);

/** A file a message carries as its own copy of a held file: its new id and the file it copies. */
export interface FileCopy {
  id: string;
  from: string;
}

/** A file a message names: put and not sent, or, with `from`, a held file it carries a copy of. */
export type NamedFile = TaskFile & { from?: string };

/**
 * The files a message sent to the task names, from their ids, or why they are refused. With
 * `sending` (`message.send`'s), an id may also name a held file (`StateView.heldFile`), which counts
 * against the task's room and the files waiting as a file of its size put now does; with `keeping`
 * (`file.keep`'s) none may. With `again` they are all those of a run sent again, however many. Every
 * waiting file a message takes is named here, so here alone, with a team, it takes none of someone
 * else's.
 */
export function messageFiles(
  state: StateView,
  taskId: string,
  ids: unknown,
  sending?: { from: From | undefined; keeping?: true; again?: true },
): { files: NamedFile[] } | { refused: string } {
  if (ids === undefined) return { files: [] };
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
    return { refused: "A message's files are named by their ids." };
  }
  if (ids.length > MAX_MESSAGE_FILES && !sending?.again) {
    return { refused: `A message carries at most ${MAX_MESSAGE_FILES} files.` };
  }
  if (new Set(ids).size !== ids.length) return { refused: "A file is named twice." };
  const from = sending?.from;
  const person = from?.person ?? null;
  const member = person !== null && state.person(person)?.role === "member";
  const who = from && state.team() ? { member, owner: from.owner, person } : undefined;
  const files: NamedFile[] = [];
  let copied = 0;
  for (const id of ids as string[]) {
    const stored = state.storedFile(id);
    const unsent = stored?.messageId === null && stored.requestId === null;
    const waits = unsent && stored.taskId === taskId;
    const theirs = waits && (who === undefined || waitsFor(state, stored.person, who));
    const put = theirs ? stored : undefined;
    const held =
      put === undefined && sending && !sending.keeping ? state.heldFile(taskId, id) : undefined;
    const found = put ?? held;
    if (found === undefined) return { refused: FILE_NOT_HERE };
    const file = { id: found.id, name: found.name, type: found.type, size: found.size };
    files.push(held === undefined ? file : { ...file, from: held.id });
    if (held !== undefined) copied += held.size;
  }
  if (copied > 0 && state.taskFileBytes(taskId) + copied > MAX_TASK_FILE_BYTES) {
    return { refused: NO_ROOM };
  }
  if (copied > 0 && state.unsentFileBytes() + copied > MAX_UNSENT_FILE_BYTES) {
    return { refused: TOO_MUCH_WAITING };
  }
  return { files };
}

/**
 * A message's own files from those it names: each held one a copy under a new id, made after the
 * message's own ids, and the copies to make.
 */
export function ownFiles(
  named: readonly NamedFile[] | undefined,
  newId: () => string,
): { files?: TaskFile[]; copies?: FileCopy[] } {
  if (named === undefined) return {};
  const copies: FileCopy[] = [];
  const files = named.map(({ from, ...file }) => {
    if (from === undefined) return file;
    const id = newId();
    copies.push({ id, from });
    return { ...file, id };
  });
  return copies.length === 0 ? { files } : { files, copies };
}

/**
 * Files already kept in the engine's store, each to be put under a new id; `Bad files.` when they
 * aren't whole, or are none, too many or over `maxBytes` together.
 */
export function newFiles(
  given: unknown,
  maxBytes: number,
  newId: () => string,
): { puts: { file: TaskFile; hash: string }[] } | { refused: string } {
  const list = Array.isArray(given) ? (given as Partial<OutgoingFile>[]) : [];
  const total = list.reduce((sum, { size }) => sum + Number(size), 0);
  const whole = list.every(
    ({ name, type, size, hash }) =>
      nameRefusal(name) === undefined &&
      typeof type === "string" &&
      Number.isSafeInteger(size) &&
      size! >= 0 &&
      size! <= MAX_SENT_FILE_BYTES &&
      HASH.test(String(hash)),
  );
  if (!whole || list.length === 0 || list.length > MAX_MESSAGE_FILES || total > maxBytes) {
    return { refused: "Bad files." };
  }
  return {
    puts: (list as OutgoingFile[]).map(({ hash, name, type, size }) => ({
      file: { id: newId(), name, type, size },
      hash,
    })),
  };
}

/**
 * The files of an email's card, as `turn.request` opens it: the engine's own copies, whose bytes
 * are in its store before the command, each a new file of the task tied to this card alone.
 */
export function mailFiles(
  state: StateView,
  taskId: string,
  requestId: string,
  given: unknown,
  newId: () => string,
): { files: (TaskFile & { hash: string })[]; events: NewEvent[] } | { refused: string } {
  const made = newFiles(given, MAX_MAIL_FILE_BYTES, newId);
  if ("refused" in made) return made;
  const files = made.puts.map(({ file, hash }) => ({ ...file, hash }));
  const bytes = files.reduce((sum, { size }) => sum + size, 0);
  // A newer email voids the task's one still waiting (`send_gmail`): its files make no room short.
  const kept = state.taskFileBytes(taskId) - state.waitingCardBytes(taskId);
  if (kept + bytes > MAX_TASK_FILE_BYTES) return { refused: NO_ROOM };
  const events = made.puts.map((put) => ({
    kind: "file.put",
    taskId,
    payload: { ...put, requestId },
  }));
  return { files, events };
}

/** The events that can end an email's card, or say what became of its email. */
const CARD_ENDS = new Set(["request.changed", "request.closed", "request.skipped", "turn.ended"]);

/**
 * The files whose email card no longer needs them once `events` are in the record, each to be
 * dropped in the same commit. A card keeps its files while it waits and while its email is on its
 * way, and for good once the email was sent or may have been. One rule for every way a card ends:
 * declined, skipped, closed with its turn, its task or a restart, voided, refused or not sent.
 */
export function endedCardFiles(db: DatabaseSync, events: readonly StoredEvent[]): NewEvent[] {
  const ended = events.flatMap(({ kind, taskId }) =>
    CARD_ENDS.has(kind) && taskId !== null ? [taskId] : [],
  );
  return [...new Set(ended)].flatMap((taskId) =>
    db
      .prepare(
        `SELECT id, request_id FROM files WHERE task_id = ? AND request_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM requests
           WHERE requests.task_id = files.task_id AND requests.id = files.request_id
             AND (json_extract(action_json, '$.mail.state') IN ('sending', 'sent', 'unconfirmed')
               OR (json_extract(action_json, '$.mail.state') = 'waiting' AND status = 'open')))
         ORDER BY rowid`,
      )
      .all(taskId)
      .map(({ id, request_id: requestId }) => ({
        kind: "file.dropped",
        taskId,
        payload: { fileId: String(id), requestId: String(requestId) },
      })),
  );
}

export const PUT_DECIDERS: Record<string, Decider> = {
  /** A file the `file.put` calls have stored, in its task and sent with no message yet. */
  "file.put"(state, command, newId) {
    const { taskId, name, type, size, hash, forRoutine } = command.payload;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (task === undefined) return { refused: "That task does not exist." };
    const refusedName = nameRefusal(name);
    if (refusedName !== undefined) return { refused: refusedName };
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
      return { refused: "Bad file." };
    }
    if (typeof type !== "string" || typeof hash !== "string" || !HASH.test(hash)) {
      return { refused: "Bad file." };
    }
    if (size > MAX_SENT_FILE_BYTES) {
      return { refused: `A file is at most ${MAX_SENT_FILE_BYTES / (1024 * 1024)} MB.` };
    }
    if (state.taskFileBytes(task.id) + size > MAX_TASK_FILE_BYTES) return { refused: NO_ROOM };
    if (state.unsentFileBytes() + size > MAX_UNSENT_FILE_BYTES)
      return { refused: TOO_MUCH_WAITING };
    const file = { id: newId(), name: name as string, type, size };
    return {
      events: [
        {
          kind: "file.put",
          taskId: task.id,
          payload: { file, hash, ...(forRoutine === true && { forRoutine }) },
        },
      ],
      effects: [],
    };
  },

  /**
   * A file put and not sent, removed. One that two devices may have in a draft stays: whichever asks
   * only lets go of its own, and the file goes in its time (`files.expire`).
   */
  "file.drop"(state, command) {
    const { fileId } = command.payload;
    const found = typeof fileId === "string" ? state.storedFile(fileId) : undefined;
    // An email card's file is the engine's own: only the card's end drops it.
    if (found === undefined || found.requestId !== null)
      return { refused: "That file does not exist." };
    if (found.messageId !== null) return { refused: "That file was sent with a message." };
    if (state.inTwoDrafts(found))
      return { refused: "That file may be in a draft on another device." };
    const event = { kind: "file.dropped", taskId: found.taskId, payload: { fileId: found.id } };
    return { events: [event], effects: [] };
  },

  /**
   * The files of a message that was refused, put and not sent: kept with its words from now, as a
   * taken-back message's are.
   */
  "file.keep"(state, { payload: given, from }) {
    const { taskId, fileIds } = given;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (task === undefined) return { refused: "That task does not exist." };
    const named = messageFiles(state, task.id, fileIds, { from, keeping: true });
    if ("refused" in named) return named;
    if (named.files.length === 0) return { events: [], effects: [] };
    const payload = { fileIds: named.files.map((file) => file.id) };
    return { events: [{ kind: "files.kept", taskId: task.id, payload }], effects: [] };
  },

  /** Each file not sent and put before `before`, or kept for its message before `keptBefore`, removed. */
  "files.expire"(state, command) {
    const { before, keptBefore } = command.payload;
    const events = state.unsentFiles(Number(before), Number(keptBefore)).map((file) => ({
      kind: "file.dropped",
      taskId: file.taskId,
      payload: { fileId: file.id },
    }));
    return { events, effects: [] };
  },
};

export const PUT_PROJECTORS: Record<string, Projector> = {
  "file.put"(db, event) {
    const { file, hash, requestId, forRoutine } = event.payload as {
      file: TaskFile;
      hash: string;
      requestId?: string;
      forRoutine?: true;
    };
    db.prepare(
      `INSERT INTO files
         (id, task_id, message_id, name, type, size, hash, created_at, request_id, person_id,
          for_routine)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      file.id,
      event.taskId,
      file.name,
      file.type,
      file.size,
      hash,
      event.occurredAt,
      requestId ?? null,
      speakerColumns(db, event.payload.speaker)[0],
      forRoutine === true ? 1 : null,
    );
  },
  /**
   * A taken-back message's files, put and not sent again under the same ids, kept from now, and
   * theirs who took it back: a draft has them, so no routine's save takes them.
   */
  "files.returned"(db, event) {
    db.prepare(
      `UPDATE files SET message_id = NULL, created_at = ?1, kept_at = ?1, person_id = ?2,
         for_routine = NULL
       WHERE message_id = ?3`,
    ).run(
      event.occurredAt,
      speakerColumns(db, event.payload.speaker)[0],
      String(event.payload.messageId),
    );
  },
  "files.kept"(db, event) {
    const keep = db.prepare(
      "UPDATE files SET kept_at = ?, for_routine = NULL WHERE id = ? AND message_id IS NULL",
    );
    for (const id of event.payload.fileIds as string[]) keep.run(event.occurredAt, id);
  },
  "file.dropped"(db, event) {
    db.prepare("DELETE FROM files WHERE id = ? AND message_id IS NULL").run(
      String(event.payload.fileId),
    );
  },
};

/**
 * The rows of the copies a `message.sent` event's message carries: each its own row of the same
 * kept bytes, so removing either message leaves the other's whole. The bytes go once no row holds
 * them (`sweepUnused`).
 */
export function copyFiles(db: DatabaseSync, event: StoredEvent): void {
  const copies = Array.isArray(event.payload.copies) ? (event.payload.copies as FileCopy[]) : [];
  // Only a handoff between two tasks of the same bot sets this, from its recorded binding.
  const { copiedFromRoutine } = event.payload;
  const source =
    typeof event.payload.copiedFromTask === "string" ? event.payload.copiedFromTask : event.taskId;
  // A routine's run is given the copies its routine keeps, which are in no task.
  const held =
    typeof copiedFromRoutine === "string"
      ? { where: "check_in_files WHERE id = ? AND check_in_id = ?", of: copiedFromRoutine }
      : { where: "files WHERE id = ? AND task_id = ?", of: source };
  for (const { id, from } of copies) {
    const made = db
      .prepare(
        `INSERT INTO files (id, task_id, message_id, name, type, size, hash, created_at)
         SELECT ?, ?, ?, name, type, size, hash, ? FROM ${held.where}`,
      )
      .run(id, event.taskId, String(event.payload.messageId), event.occurredAt, from, held.of);
    if (made.changes !== 1) throw new Error(`${event.kind} copies no file`);
  }
}

/** The message's files are its own from now on, kept with it until it or its task is removed. */
export function linkFiles(db: DatabaseSync, messageId: string, files: readonly TaskFile[]): void {
  for (const file of files) {
    db.prepare(
      "UPDATE files SET message_id = ?, kept_at = NULL WHERE id = ? AND message_id IS NULL",
    ).run(messageId, file.id);
  }
}
