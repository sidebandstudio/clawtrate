// The engine's own record of each message a bot sent to T3 Code, or thread it started there (#49):
// one row a call, written before T3 Code is asked, as `unknown`, and told how it ended after. A
// card is drawn from it after a reload: the thread, the project, the computer, what was sent and how
// it ended. The row goes with its task and its bot.
import type { DatabaseSync } from "node:sqlite";
import type { Decider, Payload, Projector } from "../types.ts";
import { MAX_ASKED_CHARS, type T3Call, type T3CallOutcome } from "../wire/frames.ts";

/** A row as the record keeps it, by the names of `t3.call`'s payload. */
export interface T3CallRow {
  readonly id: string;
  readonly turnId: string;
  readonly taskId: string;
  readonly botId: string;
  readonly itemId?: string;
  readonly tool: "send" | "start";
  readonly threadId?: string;
  readonly title?: string;
  readonly project: string;
  readonly computer?: string;
  readonly sent: string;
  readonly outcome: T3CallOutcome;
  readonly runId?: string;
  readonly reason?: string;
}

export interface T3View {
  t3Call(id: string): T3CallRow | undefined;
  /** What the turn sent to T3 Code or started there, oldest first. */
  t3CallsOf(turnId: string): T3CallRow[];
}

const TOOLS = new Set(["send", "start"]);
const OUTCOMES: ReadonlySet<string> = new Set<T3CallOutcome>([
  "unknown",
  "sent",
  "queued",
  "answered",
  "refused",
  "failed",
]);
/** An id, a title, a project or a computer's name, at most. */
const NAME_CHARS = 512;
/** T3 Code's own line (`errorLine`) with the engine's words around it, at most. */
const REASON_CHARS = 1_000;

type Row = Record<string, unknown>;

const orUndefined = (value: unknown): string | undefined =>
  value === null || value === undefined ? undefined : String(value);

/** A row as the wire gives it, on the call's item. */
export const toT3Call = (row: Row): T3Call => ({
  tool: row.tool === "start" ? "start" : "send",
  project: String(row.project),
  sent: String(row.sent),
  outcome: (OUTCOMES.has(String(row.outcome)) ? row.outcome : "unknown") as T3CallOutcome,
  ...(row.thread_id == null ? {} : { threadId: String(row.thread_id) }),
  ...(row.title == null ? {} : { title: String(row.title) }),
  ...(row.computer == null ? {} : { computer: String(row.computer) }),
  ...(row.run_id == null ? {} : { runId: String(row.run_id) }),
  ...(row.reason == null ? {} : { reason: String(row.reason) }),
});

function toRow(row: Row): T3CallRow {
  const itemId = orUndefined(row.item_id);
  return {
    ...toT3Call(row),
    id: String(row.id),
    turnId: String(row.turn_id),
    taskId: String(row.task_id),
    botId: String(row.bot_id),
    ...(itemId === undefined ? {} : { itemId }),
  };
}

export const t3View = (db: DatabaseSync): T3View => ({
  t3Call(id) {
    const row = db.prepare("SELECT * FROM t3_calls WHERE id = ?").get(id);
    return row === undefined ? undefined : toRow(row);
  },
  t3CallsOf: (turnId) =>
    db
      .prepare("SELECT * FROM t3_calls WHERE turn_id = ? ORDER BY at, rowid")
      .all(turnId)
      .map(toRow),
});

/** The row as `ITEMS` joins it to its item, as JSON for `toT3Call`. */
export const T3_CALL_OF_ITEM = `(SELECT json_object('tool', c.tool, 'thread_id', c.thread_id,
    'title', c.title, 'project', c.project, 'computer', c.computer, 'sent', c.sent, 'outcome', c.outcome,
    'run_id', c.run_id, 'reason', c.reason)
    FROM t3_calls c WHERE c.turn_id = items.turn_id AND c.item_id = items.id) AS t3_call`;

const short = (value: unknown, most: number): value is string =>
  typeof value === "string" && value !== "" && value.length <= most;
const shortOrAbsent = (value: unknown, most: number) => value === undefined || short(value, most);

export const T3_DECIDERS: Record<string, Decider> = {
  /**
   * The engine's own, for a call of its T3 Code tools: a new row, `unknown` until told, or what a
   * row it has learnt since. Each field given is kept; one left out stays as it was.
   */
  "t3.call"(state, command) {
    const { id, turnId, botId, tool, project, sent, outcome } = command.payload;
    if (!short(id, NAME_CHARS)) return { refused: "A T3 Code call needs its id." };
    const kept = state.t3Call(id);
    const fields: Payload = {};
    for (const key of ["itemId", "threadId", "title", "computer", "runId"] as const) {
      const value = command.payload[key];
      if (!shortOrAbsent(value, NAME_CHARS))
        return { refused: `A T3 Code call's ${key} is wrong.` };
      if (value !== undefined) fields[key] = value;
    }
    const { reason } = command.payload;
    if (!shortOrAbsent(reason, REASON_CHARS))
      return { refused: "A T3 Code call's reason is wrong." };
    if (reason !== undefined) fields.reason = reason;
    if (outcome !== undefined && !OUTCOMES.has(String(outcome)))
      return { refused: "A T3 Code call's outcome is wrong." };
    if (kept === undefined) {
      const task = command.payload.taskId;
      if (!short(task, NAME_CHARS) || !short(turnId, NAME_CHARS) || !short(botId, NAME_CHARS))
        return { refused: "A T3 Code call needs its task, turn and bot." };
      if (state.task(task) === undefined) return { refused: "That task is gone." };
      if (!TOOLS.has(String(tool)) || !short(project, NAME_CHARS))
        return { refused: "A T3 Code call needs its tool and project." };
      if (typeof sent !== "string" || sent.length > MAX_ASKED_CHARS)
        return { refused: "A T3 Code call needs what it sends." };
      return {
        events: [
          {
            kind: "t3.call.changed",
            taskId: task,
            payload: {
              id,
              turnId,
              botId,
              tool,
              project,
              sent,
              outcome: outcome ?? "unknown",
              ...fields,
            },
          },
        ],
        effects: [],
      };
    }
    // The whole row, as it is now: a client takes it in place of what it had.
    const { taskId, ...row } = kept;
    return {
      events: [
        {
          kind: "t3.call.changed",
          taskId,
          payload: { ...row, ...(outcome === undefined ? {} : { outcome }), ...fields },
        },
      ],
      effects: [],
    };
  },
};

export const T3_PROJECTORS: Record<string, Projector> = {
  "t3.call.changed"(db, event) {
    const p = event.payload;
    const or = (value: unknown) => (value === undefined ? null : String(value));
    db.prepare(
      `INSERT INTO t3_calls (id, turn_id, task_id, bot_id, item_id, tool, thread_id, title, project,
         computer, sent, outcome, run_id, reason, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         item_id = COALESCE(excluded.item_id, t3_calls.item_id),
         thread_id = COALESCE(excluded.thread_id, t3_calls.thread_id),
         computer = COALESCE(excluded.computer, t3_calls.computer),
         outcome = COALESCE(?, t3_calls.outcome),
         run_id = COALESCE(excluded.run_id, t3_calls.run_id),
         reason = COALESCE(excluded.reason, t3_calls.reason)`,
    ).run(
      String(p.id),
      or(p.turnId) ?? "",
      String(event.taskId),
      or(p.botId) ?? "",
      or(p.itemId),
      or(p.tool) ?? "send",
      or(p.threadId),
      or(p.title),
      or(p.project) ?? "",
      or(p.computer),
      or(p.sent) ?? "",
      or(p.outcome) ?? "unknown",
      or(p.runId),
      or(p.reason),
      event.occurredAt,
      or(p.outcome),
    );
  },
};
