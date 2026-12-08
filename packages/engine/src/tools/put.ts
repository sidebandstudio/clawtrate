// A person's files, put with the `file.put` calls before a message carries them. These kinds are
// not in the scope table: the engine commits them for the calls that take the bytes in.
import type { DatabaseSync } from "node:sqlite";
import type { Decider, Projector, StateView, TaskFile } from "../types.ts";
import { MAX_TASK_FILE_BYTES } from "./record.ts";
import { MAX_SENT_FILE_BYTES } from "./send-file.ts";

/** A message carries at most this many files. */
export const MAX_MESSAGE_FILES = 10;
/** A file's name is at most this many bytes in UTF-8. */
export const MAX_FILE_NAME_BYTES = 255;
/** The files put and not sent with a message add up to at most this many bytes, across the engine. */
export const MAX_UNSENT_FILE_BYTES = 512 * 1024 * 1024;
/** Why a file is refused when that many are waiting. */
export const TOO_MUCH_WAITING = "Too many files are waiting to be sent. Send or remove some first.";
/** A file put and not sent with a message is removed after this long. */
export const PUT_FILE_KEEP_MINUTES = 60;

/** A file of a task, a person's put or sent, or a bot's handed over. */
export interface StoredFile extends TaskFile {
  taskId: string;
  /** The message that carries it; null while it is put and not sent. */
  messageId: string | null;
  createdAt: number;
}

const HASH = /^[0-9a-f]{64}$/;

/**
 * Why a file's name is refused, or undefined for one kept as it is. It is a name only: it never
 * holds a separator, a control or format character, a line or paragraph separator, or a name a
 * folder has of its own.
 */
export function nameRefusal(name: unknown): string | undefined {
  if (typeof name !== "string" || name.trim() === "") return "A file needs a name.";
  if (Buffer.byteLength(name) > MAX_FILE_NAME_BYTES) return "That file's name is too long.";
  if (/[/\\:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) || name === "." || name === "..") {
    return "That file's name has a character a name can't have.";
  }
  return undefined;
}

const toStored = (row: Record<string, unknown>): StoredFile => ({
  id: String(row.id),
  taskId: String(row.task_id),
  messageId: row.message_id == null ? null : String(row.message_id),
  name: String(row.name),
  type: String(row.type),
  size: Number(row.size),
  createdAt: Number(row.created_at),
});

export function putView(
  db: DatabaseSync,
): Pick<StateView, "storedFile" | "unsentFiles" | "unsentFileBytes"> {
  return {
    unsentFileBytes() {
      const row = db
        .prepare("SELECT COALESCE(SUM(size), 0) AS bytes FROM files WHERE message_id IS NULL")
        .get();
      return Number(row?.bytes ?? 0);
    },
    storedFile(id) {
      const row = db.prepare("SELECT * FROM files WHERE id = ?").get(id);
      return row === undefined ? undefined : toStored(row);
    },
    unsentFiles(before) {
      return db
        .prepare("SELECT * FROM files WHERE message_id IS NULL AND created_at < ? ORDER BY rowid")
        .all(before)
        .map(toStored);
    },
  };
}

/** The files a message sent to the task carries, from their ids, or why they are refused. */
export function messageFiles(
  state: StateView,
  taskId: string,
  ids: unknown,
): { files: TaskFile[] } | { refused: string } {
  if (ids === undefined) return { files: [] };
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
    return { refused: "A message's files are named by their ids." };
  }
  if (ids.length > MAX_MESSAGE_FILES) {
    return { refused: `A message carries at most ${MAX_MESSAGE_FILES} files.` };
  }
  if (new Set(ids).size !== ids.length) return { refused: "A file is named twice." };
  const files: TaskFile[] = [];
  for (const id of ids as string[]) {
    const found = state.storedFile(id);
    if (found === undefined || found.taskId !== taskId) {
      return { refused: "That file is not in this task." };
    }
    if (found.messageId !== null) return { refused: "That file was sent already." };
    files.push({ id: found.id, name: found.name, type: found.type, size: found.size });
  }
  return { files };
}

export const PUT_DECIDERS: Record<string, Decider> = {
  /** A file the `file.put` calls have stored, in its task and sent with no message yet. */
  "file.put"(state, command, newId) {
    const { taskId, name, type, size, hash } = command.payload;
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
    if (state.taskFileBytes(task.id) + size > MAX_TASK_FILE_BYTES) {
      return { refused: "This task has no room for more files." };
    }
    if (state.unsentFileBytes() + size > MAX_UNSENT_FILE_BYTES)
      return { refused: TOO_MUCH_WAITING };
    const file = { id: newId(), name: name as string, type, size };
    return {
      events: [{ kind: "file.put", taskId: task.id, payload: { file, hash } }],
      effects: [],
    };
  },

  /** A file put and not sent, removed. */
  "file.drop"(state, command) {
    const { fileId } = command.payload;
    const found = typeof fileId === "string" ? state.storedFile(fileId) : undefined;
    if (found === undefined) return { refused: "That file does not exist." };
    if (found.messageId !== null) return { refused: "That file was sent with a message." };
    const event = { kind: "file.dropped", taskId: found.taskId, payload: { fileId: found.id } };
    return { events: [event], effects: [] };
  },

  /** Each file put before `before` and not sent, removed. */
  "files.expire"(state, command) {
    const events = state.unsentFiles(Number(command.payload.before)).map((file) => ({
      kind: "file.dropped",
      taskId: file.taskId,
      payload: { fileId: file.id },
    }));
    return { events, effects: [] };
  },
};

export const PUT_PROJECTORS: Record<string, Projector> = {
  "file.put"(db, event) {
    const { file, hash } = event.payload as { file: TaskFile; hash: string };
    db.prepare(
      `INSERT INTO files (id, task_id, message_id, name, type, size, hash, created_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`,
    ).run(file.id, event.taskId, file.name, file.type, file.size, hash, event.occurredAt);
  },
  "file.dropped"(db, event) {
    db.prepare("DELETE FROM files WHERE id = ? AND message_id IS NULL").run(
      String(event.payload.fileId),
    );
  },
};

/** The message's files are its own from now on, kept with it until it or its task is removed. */
export function linkFiles(db: DatabaseSync, messageId: string, files: readonly TaskFile[]): void {
  for (const file of files) {
    db.prepare("UPDATE files SET message_id = ? WHERE id = ? AND message_id IS NULL").run(
      messageId,
      file.id,
    );
  }
}
