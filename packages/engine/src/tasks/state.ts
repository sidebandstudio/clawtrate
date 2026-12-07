import type { DatabaseSync } from "node:sqlite";
import { cancelTaskEffects } from "../effects.ts";
import { page } from "../log.ts";
import type { Payload, Projector, Reader, ShellTask, StoredEvent, Task } from "../types.ts";
import { cutAtWord, graphemes } from "./commands.ts";

/** A list row's preview of its last message is cut to this many characters. */
export const PREVIEW_MAX_CHARS = 120;
/** A search hit's excerpt: this many characters of the message, the match among them. */
export const EXCERPT_CHARS = 120;
/** A page of a read is at most this long, and this long when the reader names none. */
export const MAX_PAGE = 200;
export const DEFAULT_PAGE = 50;

type Row = Record<string, unknown>;

export const toTask = (row: Row): Task => ({
  id: String(row.id),
  botId: String(row.bot_id),
  title: String(row.title),
  status: String(row.status),
  waitingFor: row.waiting_for === null ? null : String(row.waiting_for),
  agentSessionId: row.agent_session_id === null ? null : String(row.agent_session_id),
  titleSource: row.title_source === null ? null : String(row.title_source),
  pinned: row.pinned === 1,
  unread: row.unread === 1,
  archivedAt: row.archived_at === null ? null : Number(row.archived_at),
  createdAt: Number(row.created_at),
  updatedAt: Number(row.updated_at),
  lastSequence: Number(row.last_sequence),
});

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The tasks not archived, pinned first, then by their last message (or creation), newest first. */
export function shellTasks(db: DatabaseSync): ShellTask[] {
  return db
    .prepare(
      `SELECT tasks.*, last.created_at AS last_message_at, last.text AS last_text
       FROM tasks LEFT JOIN messages AS last ON last.task_id = tasks.id
         AND last.ordinal = (SELECT MAX(ordinal) FROM messages WHERE task_id = tasks.id)
       WHERE tasks.archived_at IS NULL
       ORDER BY tasks.pinned DESC, COALESCE(last.created_at, tasks.created_at) DESC,
         tasks.rowid DESC`,
    )
    .all()
    .map((row) => ({
      ...toTask(row),
      lastMessageAt: row.last_message_at === null ? null : Number(row.last_message_at),
      preview:
        row.last_text === null ? "" : cutAtWord(oneLine(String(row.last_text)), PREVIEW_MAX_CHARS),
    }));
}

/** What a person's command does to the task it touches. */
export function markRead(db: DatabaseSync, event: StoredEvent): void {
  db.prepare("UPDATE tasks SET unread = 0 WHERE id = ?").run(event.taskId);
}

/** Sets the task's columns and notes the event on it. */
function setTask(db: DatabaseSync, event: StoredEvent, columns: Record<string, unknown>): void {
  const names = Object.keys(columns);
  const changed = db
    .prepare(
      `UPDATE tasks SET ${names.map((name) => `${name} = ?`).join(", ")}, updated_at = ?,
         last_sequence = ? WHERE id = ?`,
    )
    .run(
      ...(Object.values(columns) as (string | number | null)[]),
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  if (changed.changes !== 1) throw new Error(`${event.kind} names no task`);
}

export const TASK_PROJECTORS: Record<string, Projector> = {
  "task.titled"(db, event) {
    const { title, source } = event.payload as { title: string; source: string };
    // A person's name is the person's doing: the task is read.
    const read = source === "person" ? { unread: 0 } : {};
    setTask(db, event, { title, title_source: source, ...read });
  },
  "task.pinned"(db, event) {
    setTask(db, event, { pinned: event.payload.pinned === true ? 1 : 0, unread: 0 });
  },
  "task.marked"(db, event) {
    setTask(db, event, { unread: event.payload.unread === true ? 1 : 0 });
  },
  "task.archived"(db, event) {
    setTask(db, event, { archived_at: event.occurredAt, unread: 0 });
  },
  "task.restored"(db, event) {
    setTask(db, event, { archived_at: null, unread: 0 });
  },
  /**
   * The task and all of it: its rows, its events before this one, and its work not done, with or
   * without a task column, cancelled with what it carried cleared.
   */
  "task.deleted"(db, event) {
    const taskId = String(event.taskId);
    for (const table of ["items", "requests", "turns", "messages"]) {
      db.prepare(`DELETE FROM ${table} WHERE task_id = ?`).run(taskId);
    }
    cancelTaskEffects(db, "?", taskId, event.occurredAt, "The task was deleted.");
    db.prepare("DELETE FROM events WHERE task_id = ? AND sequence < ?").run(taskId, event.sequence);
    const deleted = db.prepare("DELETE FROM tasks WHERE id = ?").run(taskId);
    if (deleted.changes !== 1) throw new Error(`${event.kind} names no task`);
  },
};

/** The page a read asks for: `limit` up to `MAX_PAGE`, `offset` from 0. */
function paging(payload: Payload): { limit: number; offset: number } | undefined {
  const { limit = DEFAULT_PAGE, offset = 0 } = payload;
  const whole = (value: unknown, min: number) =>
    Number.isSafeInteger(value) && (value as number) >= min;
  if (!whole(limit, 1) || !whole(offset, 0)) return undefined;
  return { limit: Math.min(limit as number, MAX_PAGE), offset: offset as number };
}

const optionalText = (payload: Payload, key: string): string | null | undefined => {
  const value = payload[key];
  if (value === undefined) return null;
  return typeof value === "string" && value !== "" ? value : undefined;
};

/**
 * Lower case one character at a time, so the fold of a piece of text is the same wherever the
 * piece is, and a match in the fold is a match between whole characters of the text.
 */
const fold = (text: string): string => {
  let folded = "";
  for (const char of text) folded += char.toLowerCase();
  return folded;
};

/**
 * `EXCERPT_CHARS` characters of `text` around the first match of `folded` (already folded), cut
 * between whole characters; a match longer than that from its start.
 */
function excerpt(text: string, folded: string): string {
  const chars = graphemes(text);
  // Where each character's fold starts in the fold of the whole text.
  const starts: number[] = [];
  let whole = "";
  for (const char of chars) {
    starts.push(whole.length);
    whole += fold(char);
  }
  const at = Math.max(0, whole.indexOf(folded));
  const within = (offset: number) => starts.findLastIndex((start) => start <= offset);
  const first = within(at);
  const length = within(at + Math.max(folded.length, 1) - 1) - first + 1;
  let start = Math.max(0, first - Math.floor(Math.max(0, EXCERPT_CHARS - length) / 2));
  const end = Math.min(chars.length, start + EXCERPT_CHARS);
  if (length < EXCERPT_CHARS) start = Math.max(0, end - EXCERPT_CHARS);
  const piece = oneLine(chars.slice(start, end).join(""));
  return `${start > 0 ? "…" : ""}${piece}${end < chars.length ? "…" : ""}`;
}

const folding = new WeakSet<DatabaseSync>();

/** SQLite's own lower() folds ASCII only; this folds as the excerpt does. */
function withFold(db: DatabaseSync): DatabaseSync {
  if (!folding.has(db)) {
    db.function("fold", { deterministic: true }, (text) => fold(String(text)));
    folding.add(db);
  }
  return db;
}

/** Each read kind, by name. Each is in the scope table. */
export const TASK_READERS: Record<string, Reader> = {
  "tasks.archived"(db, payload) {
    const botId = optionalText(payload, "botId");
    const pages = paging(payload);
    if (typeof botId !== "string" || pages === undefined) return { refused: "Bad read." };
    const rows = db
      .prepare(
        `SELECT * FROM tasks WHERE bot_id = ? AND archived_at IS NOT NULL
         ORDER BY archived_at DESC, rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(botId, pages.limit + 1, pages.offset);
    const more = rows.length > pages.limit;
    const tasks = rows.slice(0, pages.limit).map(toTask);
    return { value: { tasks, next: more ? pages.offset + pages.limit : null } };
  },

  "messages.search"(db, payload) {
    const text = optionalText(payload, "text");
    const botId = optionalText(payload, "botId");
    const pages = paging(payload);
    if (typeof text !== "string" || botId === undefined || pages === undefined) {
      return { refused: "Bad read." };
    }
    const folded = fold(text);
    const rows = withFold(db)
      .prepare(
        `SELECT messages.*, tasks.bot_id, tasks.title FROM messages
         JOIN tasks ON tasks.id = messages.task_id
         WHERE instr(fold(messages.text), ?) > 0 AND (? IS NULL OR tasks.bot_id = ?)
         ORDER BY messages.created_at DESC, messages.rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(folded, botId, botId, pages.limit + 1, pages.offset);
    const hits = rows.slice(0, pages.limit).map((row) => ({
      taskId: String(row.task_id),
      botId: String(row.bot_id),
      title: String(row.title),
      messageId: String(row.id),
      role: String(row.role),
      createdAt: Number(row.created_at),
      excerpt: excerpt(String(row.text), folded),
    }));
    const more = rows.length > pages.limit;
    return { value: { hits, next: more ? pages.offset + pages.limit : null } };
  },

  "task.history"(db, payload) {
    const taskId = optionalText(payload, "taskId");
    const before = optionalText(payload, "before");
    const pages = paging(payload);
    if (typeof taskId !== "string" || typeof before !== "string" || pages === undefined) {
      return { refused: "Bad read." };
    }
    const from = db
      .prepare("SELECT ordinal FROM messages WHERE id = ? AND task_id = ?")
      .get(before, taskId);
    if (from === undefined) return { refused: "That message is not in the task." };
    return { value: page(db, taskId, { limit: pages.limit, before: Number(from.ordinal) }) };
  },
};
