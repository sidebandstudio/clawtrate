// The engine's own record of each message a bot sent to T3 Code, or thread it started there (#49):
// one row a call, written before T3 Code is asked, as `unknown`, and told how it ended after. A
// card is drawn from it after a reload: the thread, the project, the computer, what was sent and how
// it ended. The row goes with its task and its bot.
import type { DatabaseSync } from "node:sqlite";
import type { Decider, NewEvent, Payload, Projector, StateView } from "../types.ts";
import {
  MAX_ASKED_CHARS,
  type T3Call,
  type T3CallOutcome,
  type T3Watch,
  type Turn,
} from "../wire/frames.ts";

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
  /** What it last heard of the thread; undefined too once it asks no more without an end. */
  readonly watch?: T3Watch;
  /** Its bot heard that the thread waits for the person. */
  readonly toldWaiting: boolean;
  /** When the call was made. */
  readonly at: number;
}

export interface T3View {
  t3Call(id: string): T3CallRow | undefined;
  /** What the turn sent to T3 Code or started there, oldest first. */
  t3CallsOf(turnId: string): T3CallRow[];
  /** The calls whose thread the engine still asks T3 Code about, oldest first. */
  t3Watched(): T3CallRow[];
  /** The turn's items that may be calls of the engine's two tools and that no proof named yet. */
  t3ItemsOf(turnId: string): { id: string; title: string }[];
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
const WATCHES: ReadonlySet<string> = new Set<T3Watch>([
  "working",
  "waiting",
  "finished",
  "failed",
  "stopped",
  "expired",
]);
/** T3 Code took it. */
const GOT_THERE: ReadonlySet<string> = new Set<T3CallOutcome>(["sent", "queued", "answered"]);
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
  ...(WATCHES.has(String(row.watch)) ? { watch: row.watch as T3Watch } : {}),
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
    toldWaiting: row.told_waiting === 1,
    at: Number(row.at),
  };
}

/** What a row is now, whole, as every change of one is: a client takes it in place of what it had. */
export function t3Changed(
  { taskId, at: _at, toldWaiting: _told, ...row }: T3CallRow,
  now: Payload,
): NewEvent {
  return { kind: "t3.call.changed", taskId, payload: { ...row, ...now } };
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
  t3Watched: () =>
    db
      .prepare("SELECT * FROM t3_calls WHERE watch IN ('working', 'waiting') ORDER BY at, rowid")
      .all()
      .map(toRow),
  t3ItemsOf: (turnId) =>
    db
      .prepare(
        `SELECT id, title FROM items WHERE turn_id = ? AND kind = 'tool_call'
           AND engine_tool IS NULL AND title LIKE '%\\_t3\\_thread' ESCAPE '\\'
           AND NOT EXISTS (SELECT 1 FROM t3_calls c
             WHERE c.turn_id = items.turn_id AND c.item_id = items.id)
         ORDER BY ordinal`,
      )
      .all(turnId)
      .map((row) => ({ id: String(row.id), title: String(row.title) })),
});

/** Which of the two tools a call's title names, with its server's name before it or not. */
const TOOL_IN_TITLE = /(?:^|__|: )(?:(send_to_t3_thread)|start_t3_thread)$/u;
const toolIn = (title: unknown): T3Call["tool"] | undefined => {
  const named = typeof title === "string" ? TOOL_IN_TITLE.exec(title) : null;
  return named === null ? undefined : named[1] === undefined ? "start" : "send";
};
const messageIn = (input: unknown): unknown =>
  typeof input === "object" && input !== null && "message" in input ? input.message : undefined;

/** A row told its item. */
const tied = (row: T3CallRow, itemId: string): NewEvent => t3Changed(row, { itemId });

/**
 * The turn's rows whose call never came back with its receipt, as when the run was stopped or the
 * engine ended in the middle: each with the turn's one item of the same tool and message, or none
 * where that can't be told. `closing` is an item that is done now, as its event has it.
 */
function untied(
  state: StateView,
  turnId: string,
  closing?: { id: string; title: string; input: unknown },
): { row: T3CallRow; itemId?: string }[] {
  const rows = state.t3CallsOf(turnId).filter((row) => row.itemId === undefined);
  if (rows.length === 0) return [];
  const items = [
    ...state
      .t3ItemsOf(turnId)
      .filter(({ id }) => id !== closing?.id)
      .map((item) => ({ ...item, input: state.itemInput(turnId, item.id) })),
    ...(closing === undefined ? [] : [closing]),
  ];
  return rows.map((row) => {
    const same = items.filter(
      ({ title, input }) => toolIn(title) === row.tool && messageIn(input) === row.sent,
    );
    const alike = rows.filter(({ tool, sent }) => tool === row.tool && sent === row.sent);
    return same.length === 1 && alike.length === 1 ? { row, itemId: same[0]!.id } : { row };
  });
}

/** What an item that is done with no receipt says of the turn's untied rows. */
export function t3ClosedItem(
  state: StateView,
  turnId: string,
  item: { id: string; title: unknown; input: () => unknown },
): NewEvent[] {
  if (toolIn(item.title) === undefined) return [];
  const closing = { id: item.id, title: String(item.title), input: item.input() };
  return untied(state, turnId, closing).flatMap(({ row, itemId }) =>
    itemId === undefined ? [] : [tied(row, itemId)],
  );
}

/**
 * The untied rows of a turn that ends, so nothing it sent is left out of the chat: each on its own
 * item, or where that can't be told, on one made here from the row alone, at the turn's end.
 */
export function t3LeftCalls(state: StateView, turn: Pick<Turn, "id" | "taskId">): NewEvent[] {
  return untied(state, turn.id).flatMap(({ row, itemId }) => {
    if (itemId !== undefined) return [tied(row, itemId)];
    const own = `t3-call:${row.id}`;
    const tool = row.tool === "start" ? "start_t3_thread" : "send_to_t3_thread";
    const where = row.tool === "start" ? { project: row.project } : { thread: row.threadId };
    const item: NewEvent = {
      kind: "item.changed",
      taskId: turn.taskId,
      payload: {
        turnId: turn.id,
        itemId: own,
        kind: "tool_call",
        status: ITEM_STATUS[row.outcome],
        title: tool,
        detail: null,
        input: { ...where, message: row.sent },
        engineTool: tool,
      },
    };
    return [item, tied(row, own)];
  });
}
const ITEM_STATUS: Record<T3CallOutcome, string> = {
  unknown: "interrupted",
  sent: "completed",
  queued: "completed",
  answered: "completed",
  refused: "failed",
  failed: "failed",
};

/** The row as `ITEMS` joins it to its item, as JSON for `toT3Call`. */
export const T3_CALL_OF_ITEM = `(SELECT json_object('tool', c.tool, 'thread_id', c.thread_id,
    'title', c.title, 'project', c.project, 'computer', c.computer, 'sent', c.sent, 'outcome', c.outcome,
    'run_id', c.run_id, 'reason', c.reason, 'watch', c.watch)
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
    // Got there now: from here the engine asks T3 Code what becomes of the thread (`heard.ts`).
    const there = fields.threadId ?? kept.threadId;
    if (kept.outcome === "unknown" && GOT_THERE.has(String(outcome)) && there !== undefined)
      fields.watch = "working";
    const now = { ...(outcome === undefined ? {} : { outcome }), ...fields };
    return { events: [t3Changed(kept, now)], effects: [] };
  },
};

export const T3_PROJECTORS: Record<string, Projector> = {
  "t3.call.changed"(db, event) {
    const p = event.payload;
    const or = (value: unknown) => (value === undefined ? null : String(value));
    db.prepare(
      `INSERT INTO t3_calls (id, turn_id, task_id, bot_id, item_id, tool, thread_id, title, project,
         computer, sent, outcome, run_id, reason, watch, told_waiting, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         item_id = COALESCE(excluded.item_id, t3_calls.item_id),
         thread_id = COALESCE(excluded.thread_id, t3_calls.thread_id),
         computer = COALESCE(excluded.computer, t3_calls.computer),
         outcome = COALESCE(?, t3_calls.outcome),
         run_id = COALESCE(excluded.run_id, t3_calls.run_id),
         reason = COALESCE(excluded.reason, t3_calls.reason),
         watch = COALESCE(excluded.watch, t3_calls.watch),
         told_waiting = MAX(excluded.told_waiting, t3_calls.told_waiting)`,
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
      or(p.watch),
      p.toldWaiting === true ? 1 : 0,
      event.occurredAt,
      or(p.outcome),
    );
  },
};
