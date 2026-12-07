import type { DatabaseSync } from "node:sqlite";
import { BOT_PROJECTORS, botView } from "./bots/record.ts";
import type { Message, Projector, StateView, StoredEvent, Task } from "./types.ts";

type Row = Record<string, unknown>;

const toTask = (row: Row): Task => ({
  id: String(row.id),
  botId: String(row.bot_id),
  title: String(row.title),
  status: String(row.status),
  createdAt: Number(row.created_at),
  updatedAt: Number(row.updated_at),
  lastSequence: Number(row.last_sequence),
});

const toMessage = (row: Row): Message => ({
  id: String(row.id),
  taskId: String(row.task_id),
  role: String(row.role),
  text: String(row.text),
  status: String(row.status),
  createdAt: Number(row.created_at),
  ordinal: Number(row.ordinal),
});

/** Reads the state rows; it has no way to write them. */
export function stateView(db: DatabaseSync): StateView {
  return {
    task(id) {
      const row = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
      return row === undefined ? undefined : toTask(row);
    },
    messages(taskId) {
      return db
        .prepare("SELECT * FROM messages WHERE task_id = ? ORDER BY ordinal")
        .all(taskId)
        .map(toMessage);
    },
    ...botView(db),
  };
}

/** Every task, newest first. */
export function listTasks(db: DatabaseSync): Task[] {
  return db.prepare("SELECT * FROM tasks ORDER BY created_at DESC, rowid DESC").all().map(toTask);
}

const text = (event: StoredEvent, key: string): string => {
  const value = event.payload[key];
  if (typeof value !== "string") throw new Error(`${event.kind} has no ${key}`);
  return value;
};

function touchTask(db: DatabaseSync, event: StoredEvent): void {
  const changed = db
    .prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?")
    .run(event.occurredAt, event.sequence, event.taskId);
  if (changed.changes !== 1) throw new Error(`${event.kind} names no task`);
}

/** Built-in projectors, one an event kind. */
export const PROJECTORS: Record<string, Projector> = {
  "task.created"(db, event) {
    db.prepare(
      `INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
       VALUES (?, ?, ?, 'open', ?, ?, ?)`,
    ).run(
      event.taskId,
      text(event, "botId"),
      text(event, "title"),
      event.occurredAt,
      event.occurredAt,
      event.sequence,
    );
  },
  "message.sent"(db, event) {
    db.prepare(
      `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
       VALUES (?, ?, ?, ?, 'sent', ?, ?)`,
    ).run(
      text(event, "messageId"),
      event.taskId,
      text(event, "role"),
      text(event, "text"),
      event.occurredAt,
      Number(event.payload.ordinal),
    );
    touchTask(db, event);
  },
  ...BOT_PROJECTORS,
};
