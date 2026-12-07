// What only the engine's tools commit and read. None of these kinds is in the scope table, so no
// client can send one; the tool endpoint commits them for the bot its token stands for.
import type { DatabaseSync } from "node:sqlite";
import { titleFrom } from "../tasks/commands.ts";
import { sendToTask } from "../turns/commands.ts";
import type { Decider, NewEvent, Projector, Reader, StateView } from "../types.ts";

/** A bot's message to another bot may lead to at most this many more, one bot to the next. */
export const MAX_BOT_CHAIN = 3;
/** The files handed over in one task add up to at most this many bytes. */
export const MAX_TASK_FILE_BYTES = 256 * 1024 * 1024;

const words = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

export function toolView(db: DatabaseSync): Pick<StateView, "taskFileBytes"> {
  return {
    taskFileBytes(taskId) {
      const row = db
        .prepare("SELECT COALESCE(SUM(size), 0) AS bytes FROM files WHERE task_id = ?")
        .get(taskId);
      return Number(row?.bytes ?? 0);
    },
  };
}

export const TOOL_DECIDERS: Record<string, Decider> = {
  /**
   * A new task of a ready bot with its first message, which starts a turn, all in one commit. The
   * task keeps which bot and task started it; a message from another bot is marked as that bot's
   * and counts one more in the chain. Its name is the one given, else made from the message.
   */
  "task.start"(state, command, newId) {
    const { botId, text, title, startedBy } = command.payload;
    if (typeof botId !== "string" || state.bot(botId)?.status !== "ready") {
      return { refused: "That bot is not ready." };
    }
    const body = words(text);
    if (body === undefined) return { refused: "A message needs text." };
    const by = (startedBy ?? {}) as { botId?: unknown; taskId?: unknown };
    const parent = typeof by.taskId === "string" ? state.task(by.taskId) : undefined;
    if (typeof by.botId !== "string" || parent === undefined) {
      return { refused: "A started task names the task that started it." };
    }
    const fromBot = botId === by.botId ? undefined : by.botId;
    const depth = (parent.startedBy?.depth ?? 0) + (fromBot === undefined ? 0 : 1);
    if (depth > MAX_BOT_CHAIN) {
      return { refused: `Bots have already messaged each other ${MAX_BOT_CHAIN} times in a row.` };
    }
    const taskId = newId();
    const named = words(title);
    const sent = sendToTask(state, taskId, body, newId);
    const [message, ...rest] = sent.events;
    if (message === undefined) throw new Error("A sent message has its event.");
    const events: NewEvent[] = [
      { kind: "task.created", taskId, payload: { botId, title: "" } },
      { kind: "task.origin", taskId, payload: { botId: by.botId, taskId: by.taskId, depth } },
      fromBot === undefined ? message : { ...message, payload: { ...message.payload, fromBot } },
      ...rest,
      {
        kind: "task.titled",
        taskId,
        payload:
          named === undefined
            ? { title: titleFrom(body), source: "first-message" }
            : { title: named, source: "agent" },
      },
    ];
    return { events, effects: sent.effects };
  },

  /** A file the endpoint has stored, handed over in the task as a bot's message. */
  "file.send"(state, command, newId) {
    const { taskId, name, type, size, hash, caption } = command.payload;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (task === undefined) return { refused: "That task does not exist." };
    if (typeof size !== "number" || typeof hash !== "string") return { refused: "Bad file." };
    if (state.taskFileBytes(task.id) + size > MAX_TASK_FILE_BYTES) {
      return { refused: "This task has no room for more files." };
    }
    const file = { id: newId(), name: String(name), type: String(type), size };
    const payload = {
      messageId: newId(),
      text: typeof caption === "string" ? caption : "",
      ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
      file,
      hash,
    };
    return { events: [{ kind: "file.sent", taskId: task.id, payload }], effects: [] };
  },
};

export const TOOL_PROJECTORS: Record<string, Projector> = {
  "task.origin"(db, event) {
    const changed = db
      .prepare(
        `UPDATE tasks SET started_by_bot = ?, started_by_task = ?, chain_depth = ?,
           updated_at = ?, last_sequence = ? WHERE id = ?`,
      )
      .run(
        String(event.payload.botId),
        String(event.payload.taskId),
        Number(event.payload.depth ?? 0),
        event.occurredAt,
        event.sequence,
        event.taskId,
      );
    if (changed.changes !== 1) throw new Error(`${event.kind} names no task`);
  },
  "file.sent"(db, event) {
    const { messageId, text, ordinal, file, hash } = event.payload as {
      messageId: string;
      text: string;
      ordinal: number;
      file: { id: string; name: string; type: string; size: number };
      hash: string;
    };
    db.prepare(
      `INSERT INTO messages (id, task_id, role, text, status, file_json, created_at, ordinal)
       VALUES (?, ?, 'bot', ?, 'whole', ?, ?, ?)`,
    ).run(messageId, event.taskId, text, JSON.stringify(file), event.occurredAt, ordinal);
    db.prepare(
      `INSERT INTO files (id, task_id, message_id, name, type, size, hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      file.id,
      event.taskId,
      messageId,
      file.name,
      file.type,
      file.size,
      hash,
      event.occurredAt,
    );
    const changed = db
      .prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?")
      .run(event.occurredAt, event.sequence, event.taskId);
    if (changed.changes !== 1) throw new Error(`${event.kind} names no task`);
  },
};

/** The endpoint's own reads of the files table; not in the scope table, so no client's. */
export const TOOL_READERS: Record<string, Reader> = {
  "file.stored"(db, payload) {
    const row = db
      .prepare("SELECT name, type, size, hash FROM files WHERE id = ? AND task_id = ?")
      .get(String(payload.fileId), String(payload.taskId));
    return { value: row ?? null };
  },
  "file.used"(db, payload) {
    const row = db.prepare("SELECT 1 FROM files WHERE hash = ?").get(String(payload.hash));
    return { value: row !== undefined };
  },
};
