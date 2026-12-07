import type { DatabaseSync } from "node:sqlite";
import { CHECKIN_PROJECTORS, checkInView } from "./checkins/state.ts";
import { queueTurn, refreshTask, TURN_PROJECTORS, turnView } from "./turns/state.ts";
import type { Message, Projector, StateView, StoredEvent, Task } from "./types.ts";

type Row = Record<string, unknown>;

const toTask = (row: Row): Task => ({
  id: String(row.id),
  botId: String(row.bot_id),
  title: String(row.title),
  status: String(row.status),
  waitingFor: row.waiting_for === null ? null : String(row.waiting_for),
  agentSessionId: row.agent_session_id === null ? null : String(row.agent_session_id),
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
  turnId: row.turn_id === null ? null : String(row.turn_id),
  checkInId: row.check_in_id === null ? null : String(row.check_in_id),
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
    message(id) {
      const row = db.prepare("SELECT * FROM messages WHERE id = ?").get(id);
      return row === undefined ? undefined : toMessage(row);
    },
    ...turnView(db),
    ...checkInView(db),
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
       VALUES (?, ?, ?, 'idle', ?, ?, ?)`,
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
      `INSERT INTO messages (id, task_id, role, text, status, turn_id, created_at, ordinal,
         check_in_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      text(event, "messageId"),
      event.taskId,
      text(event, "role"),
      text(event, "text"),
      typeof event.payload.status === "string" ? event.payload.status : "sent",
      typeof event.payload.turnId === "string" ? event.payload.turnId : null,
      event.occurredAt,
      Number(event.payload.ordinal),
      typeof event.payload.checkInId === "string" ? event.payload.checkInId : null,
    );
    touchTask(db, event);
    const { startsTurn } = event.payload;
    if (typeof startsTurn !== "string") return;
    queueTurn(db, event, startsTurn, text(event, "messageId"));
    refreshTask(db, event);
  },
  ...TURN_PROJECTORS,
  ...CHECKIN_PROJECTORS,
};
