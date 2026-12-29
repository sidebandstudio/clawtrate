import type { DatabaseSync } from "node:sqlite";
import { pageCalls } from "./calls/record.ts";
import { readMeta, transaction, writeMeta } from "./schema.ts";
import { stmt } from "./statements.ts";
import { ownWords, stateView, toMessages } from "./state.ts";
import type { TurnClock } from "./turns/runner.ts";
import {
  ITEMS,
  itemsOf,
  requestsOf,
  toItem,
  toRequest,
  toTurn,
  TURNS,
  turnsOf,
} from "./turns/state.ts";
import type { FollowCursor, FollowResult, Message, Snapshot, StoredEvent } from "./types.ts";

/** A follower this far behind gets a snapshot instead of the events. */
export const FOLLOW_MAX_EVENTS = 128;
export const FOLLOW_MAX_BYTES = 1024 * 1024;
/** A task is followed with at most this many of its messages, and this many when none is asked. */
export const FOLLOW_PAGE = 100;
/** Events are kept at least this long. */
export const EVENT_RETENTION_MS = 24 * 60 * 60 * 1000;

const PRUNED_THROUGH = "events_pruned_through";
const partialReplyKey = (taskId: string) => `reply_pieces_through:${taskId}`;
const partialRepliesThrough = (db: DatabaseSync, taskId: string) =>
  Number(readMeta(db, partialReplyKey(taskId)) ?? 0);

export const toEvent = (row: Record<string, unknown>): StoredEvent => ({
  sequence: Number(row.sequence),
  eventId: String(row.event_id),
  commandId: String(row.command_id),
  taskId: row.task_id === null ? null : String(row.task_id),
  kind: String(row.kind),
  occurredAt: Number(row.occurred_at),
  payload: JSON.parse(String(row.payload_json)) as StoredEvent["payload"],
});

/** The last sequence whose events were pruned: any after it is still kept. */
export const prunedThrough = (db: DatabaseSync): number =>
  Number(readMeta(db, PRUNED_THROUGH) ?? 0);

/** The last sequence ever given out, including events since pruned. */
export function headSequence(db: DatabaseSync): number {
  const row = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'events'").get();
  return row === undefined ? 0 : Number(row.seq);
}

export function eventsOfCommand(db: DatabaseSync, commandId: string): StoredEvent[] {
  return db
    .prepare("SELECT * FROM events WHERE command_id = ? ORDER BY sequence")
    .all(commandId)
    .map(toEvent);
}

export function eventsAfter(
  db: DatabaseSync,
  sequence: number,
  options: { taskId?: string } = {},
): StoredEvent[] {
  const rows =
    options.taskId === undefined
      ? db.prepare("SELECT * FROM events WHERE sequence > ? ORDER BY sequence").all(sequence)
      : db
          .prepare("SELECT * FROM events WHERE sequence > ? AND task_id = ? ORDER BY sequence")
          .all(sequence, options.taskId);
  return rows.map(toEvent);
}

type Page = Pick<Snapshot, "messages" | "turns" | "items" | "requests" | "earlier" | "calls">;

/** What a bot may read, the same for a page and a single message: never a line only the owner is sent. */
const GIVEN = `AND NOT (role = 'person' AND source IS NULL AND handed_at IS NULL)
  AND COALESCE(json_extract(line_json, '$.kind'), '') <> 'bot-changed'`;

/**
 * The parts of a task that holds a chat brought over (`StateView.broughtFrom`): what was said in it
 * here, and what was brought over.
 */
const PARTS = {
  here: "AND source IS NULL",
  brought: "AND source IS NOT NULL AND source NOT LIKE 'import-line:%'",
};

export function givenMessage(db: DatabaseSync, taskId: string, id: string): Message | undefined {
  const row = db
    .prepare(`SELECT * FROM messages WHERE task_id = ? AND id = ? ${GIVEN}`)
    .get(taskId, id);
  return row === undefined ? undefined : toMessages(db, [row])[0];
}

/** What was brought over into the task from the message `id` on, at most `limit`, oldest first. */
export function broughtSince(
  db: DatabaseSync,
  taskId: string,
  id: string,
  limit: number,
): Message[] {
  const rows = db
    .prepare(
      `SELECT * FROM messages WHERE task_id = ?1 AND role <> 'system' ${GIVEN} ${PARTS.brought}
         AND ordinal >= (SELECT ordinal FROM messages WHERE task_id = ?1 AND id = ?2)
       ORDER BY ordinal LIMIT ?3`,
    )
    .all(taskId, id, limit);
  return toMessages(db, rows);
}

/**
 * The newest `limit` messages of the task before the message at ordinal `before` (or the newest of
 * all), oldest first, with the turns they belong to and those turns' items and requests. With
 * `atWork`, also every turn queued or running and every turn with an open request, whatever page
 * their messages are on. With `steps` false no items, and each turn that has some says so.
 */
/**
 * The opening of a part of the task: its first message a bot's agent program was given, never a
 * system line. Read on its own, so it is known however many messages came after it.
 */
export function opening(
  db: DatabaseSync,
  taskId: string,
  part?: keyof typeof PARTS,
): Message | undefined {
  const row = db
    .prepare(
      `SELECT * FROM messages WHERE task_id = ?1 AND role <> 'system' ${GIVEN} ${part ? PARTS[part] : ""}
       ORDER BY ordinal LIMIT 1`,
    )
    .get(taskId);
  return row === undefined ? undefined : toMessages(db, [row])[0];
}

export function page(
  db: DatabaseSync,
  taskId: string,
  options: {
    limit: number;
    before?: number;
    atWork?: boolean;
    given?: boolean | keyof typeof PARTS;
    steps?: boolean;
  },
): Page {
  const { limit, before = Number.MAX_SAFE_INTEGER, atWork = false, given = false } = options;
  const { steps = true } = options;
  // With `given`, only what a bot's agent program was given: no message of a person's (sent here,
  // not imported) that has no handover mark. With a part's name, of that only the part.
  const ungiven = typeof given === "string" ? `${GIVEN} ${PARTS[given]}` : given ? GIVEN : "";
  const rows = db
    .prepare(
      `SELECT * FROM messages WHERE task_id = ?1 AND ordinal < ?2 ${ungiven}
       ORDER BY ordinal DESC LIMIT ?3`,
    )
    .all(taskId, before, limit + 1);
  const messages = toMessages(db, rows.slice(0, limit).reverse());
  const ids = JSON.stringify(messages.map((message) => message.id));
  const turnIds = JSON.stringify(messages.map((message) => message.turnId));
  const turns = stmt(
    db,
    `${TURNS} WHERE task_id = ? AND (message_id IN (SELECT value FROM json_each(?))
         OR id IN (SELECT value FROM json_each(?))
         OR (? AND (status IN ('queued', 'running') OR id IN
           (SELECT turn_id FROM requests WHERE task_id = turns.task_id AND status = 'open'))))
       ORDER BY rowid`,
  )
    .all(taskId, ids, turnIds, atWork ? 1 : 0)
    .map(toTurn);
  const ofTurns = (rows: string) =>
    stmt(db, `${rows} WHERE turn_id IN (SELECT value FROM json_each(?)) ORDER BY rowid`).all(
      JSON.stringify(turns.map((turn) => turn.id)),
    );
  const earlier = rows.length > limit;
  const leftOut = new Set(
    steps ? [] : ofTurns("SELECT turn_id FROM items").map((row) => String(row.turn_id)),
  );
  return {
    messages,
    turns: steps
      ? turns
      : turns.map((turn) => (leftOut.has(turn.id) ? { ...turn, stepsLeftOut: true } : turn)),
    items: steps ? ofTurns(ITEMS).map(toItem) : [],
    requests: ofTurns("SELECT * FROM requests").map(toRequest),
    earlier,
    // A bot's agent reads no calls: only what is served.
    calls: given ? [] : callsAmong(db, taskId, messages, { before, earlier, atWork }),
  };
}

/**
 * The calls a page of `messages` shows: those its messages were said in, those started from its
 * first message (from the task's start on its first page) up to the message it stops before, and
 * with `atWork` the call on.
 */
function callsAmong(
  db: DatabaseSync,
  taskId: string,
  messages: readonly Message[],
  page: { before: number; earlier: boolean; atWork: boolean },
) {
  const said = [...new Set(messages.flatMap((message) => (message.call ? [message.call.id] : [])))];
  const from = page.earlier ? (messages[0]?.createdAt ?? 0) : Number.MIN_SAFE_INTEGER;
  const next =
    page.before === Number.MAX_SAFE_INTEGER
      ? undefined
      : db
          .prepare(
            "SELECT created_at FROM messages WHERE task_id = ? AND ordinal >= ? ORDER BY ordinal LIMIT 1",
          )
          .get(taskId, page.before);
  const to = next === undefined ? Number.MAX_SAFE_INTEGER : Number(next.created_at);
  return pageCalls(db, taskId, { said, from, to, live: page.atWork });
}

/** The person's own messages before the place `before` that still wait for their turn. */
const waitsAbove = (db: DatabaseSync, taskId: string, before: number): Message[] =>
  toMessages(
    db,
    stmt(
      db,
      `SELECT * FROM messages WHERE task_id = ?1 AND ordinal < ?2 AND ${ownWords("messages")}
         AND id IN (SELECT message_id FROM turns WHERE task_id = ?1 AND status = 'queued')
       ORDER BY ordinal`,
    ).all(taskId, before),
  );

/**
 * The task whole, or with only its newest `limit` messages and what belongs to them, and always
 * what is at work or waiting on the person, and the messages of the person's that wait.
 */
export function snapshot(db: DatabaseSync, taskId: string, limit?: number): Snapshot {
  const view = stateView(db);
  const rest: Page =
    limit === undefined
      ? {
          messages: view.messages(taskId),
          turns: turnsOf(db, taskId),
          items: itemsOf(db, taskId),
          requests: requestsOf(db, taskId),
          earlier: false,
          calls: pageCalls(db, taskId, {
            said: [],
            from: Number.MIN_SAFE_INTEGER,
            to: Number.MAX_SAFE_INTEGER,
            live: true,
          }),
        }
      : page(db, taskId, { limit, atWork: true });
  const waits = rest.earlier ? waitsAbove(db, taskId, rest.messages[0]?.ordinal ?? 0) : [];
  return {
    sequence: headSequence(db),
    task: view.task(taskId),
    ...rest,
    ...(waits.length > 0 && { waits }),
  };
}

/**
 * The events since the cursor when they are few and still kept, else a snapshot. A task that is gone
 * is a snapshot too: a bot's purge takes its tasks without an event that names each.
 */
export function follow(db: DatabaseSync, cursor: FollowCursor): FollowResult {
  const gone = db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(cursor.taskId) === undefined;
  if (gone || cursor.after < prunedThrough(db) || cursor.after > headSequence(db)) {
    return { mode: "snapshot", snapshot: snapshot(db, cursor.taskId, cursor.limit) };
  }
  const gap = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(length(CAST(payload_json AS BLOB))), 0) AS bytes
       FROM events WHERE sequence > ? AND task_id = ?`,
    )
    .get(cursor.after, cursor.taskId);
  if (Number(gap?.count) > FOLLOW_MAX_EVENTS || Number(gap?.bytes) > FOLLOW_MAX_BYTES) {
    return { mode: "snapshot", snapshot: snapshot(db, cursor.taskId, cursor.limit) };
  }
  return { mode: "events", events: eventsAfter(db, cursor.after, { taskId: cursor.taskId }) };
}

/**
 * Deletes the oldest events up to the first one that must stay: one newer than the retention, or
 * one a task row does not reflect yet. Only a run of the oldest is deleted, so a follower whose
 * cursor is at or past the mark never misses an event. Returns how many were deleted.
 */
export function prune(db: DatabaseSync, now: number): number {
  const keep = db
    .prepare(
      `SELECT MIN(sequence) AS sequence FROM events AS event
       WHERE event.occurred_at >= ?
          OR EXISTS (SELECT 1 FROM tasks
                     WHERE tasks.id = event.task_id AND tasks.last_sequence < event.sequence)`,
    )
    .get(now - EVENT_RETENTION_MS);
  const through =
    keep?.sequence === null || keep === undefined ? headSequence(db) : Number(keep.sequence) - 1;
  if (through <= prunedThrough(db)) return 0;
  writeMeta(db, PRUNED_THROUGH, through);
  return Number(db.prepare("DELETE FROM events WHERE sequence <= ?").run(through).changes);
}

/**
 * Walk backwards from each final reply to the start of its turn before removing anything. If
 * another event came between pieces in the same chat, a device could have a snapshot taken
 * there without the reply. It needs the very next piece to recreate it before a playback mark.
 * Only an uninterrupted reply can lose its middle pieces. Its first and last always stay.
 */
export function startReplyCleanup(db: DatabaseSync, clock: TurnClock): () => void {
  type Reply = { task: string; first: number; final: number; next: number };
  const whole = new Map<string, Map<string, Reply>>();
  let ready: MapIterator<Reply> | undefined;
  let clearing: Reply | undefined;
  const progress = "reply_cleanup_before";
  let before: number | undefined;
  let scanned = 0;
  const step = () => {
    // Check the budget between single rows, including events unrelated to replies.
    const until = performance.now() + 3;
    const cutoff = clock.now() - EVENT_RETENTION_MS;
    before ??= Number(readMeta(db, progress) ?? Number.MAX_SAFE_INTEGER);
    const previous = stmt(
      db,
      `SELECT sequence, task_id, kind,
      CASE WHEN kind IN ('bot.message', 'turn.began') AND json_valid(payload_json)
        THEN json_extract(payload_json, '$.turnId', '$.messageId', '$.status') END AS ids
      FROM events WHERE sequence < ? ORDER BY sequence DESC LIMIT 1`,
    );
    // Compare bytes, including embedded zeros. A remote computer may have cut its last frame
    // shorter than an earlier piece even on records made before it could say so.
    const remove = db.prepare(`DELETE FROM events WHERE sequence = ? AND occurred_at < ?
      AND kind = 'bot.message' AND json_extract(payload_json, '$.status') = 'streaming'
      AND json_type(payload_json, '$.text') = 'text'
      AND EXISTS (
        SELECT 1 FROM messages m JOIN events e ON e.task_id = m.task_id
        WHERE m.task_id = events.task_id AND m.turn_id = json_extract(events.payload_json, '$.turnId')
          AND m.id = json_extract(events.payload_json, '$.messageId') AND m.role = 'bot' AND m.status = 'whole'
          AND e.sequence = ? AND e.kind = 'bot.message'
          AND json_extract(e.payload_json, '$.turnId') = m.turn_id
          AND json_extract(e.payload_json, '$.messageId') = m.id
          AND json_extract(e.payload_json, '$.status') = 'whole'
          AND json_type(e.payload_json, '$.unfinished') IS NULL
          AND json_extract(e.payload_json, '$.text') = m.text
          AND substr(CAST(m.text AS BLOB), 1, length(CAST(json_extract(events.payload_json, '$.text') AS BLOB)))
            = CAST(json_extract(events.payload_json, '$.text') AS BLOB))`);
    let removed = 0;
    for (let n = 0; n < 64 && removed < 8; n++) {
      if (n > 0 && performance.now() >= until) break;
      // Revisit proven ranges one row at a time using the task index. Keep only their bounds,
      // never a list of every piece or a database cursor across pauses.
      if (ready) {
        clearing ??= ready.next().value;
        if (!clearing) {
          ready = undefined;
          continue;
        }
        const { task, first, final, next } = clearing;
        const middle = stmt(
          db,
          `SELECT sequence FROM events WHERE task_id = ?
          AND sequence > ? AND sequence < ? ORDER BY sequence DESC LIMIT 1`,
        ).get(task, first, next);
        if (!middle) {
          clearing = undefined;
          continue;
        }
        const piece = Number(middle.sequence);
        clearing.next = piece;
        if (!remove.run(piece, cutoff, final).changes) continue;
        if (piece > partialRepliesThrough(db, task)) writeMeta(db, partialReplyKey(task), piece);
        removed++;
        continue;
      }
      const row: Record<string, unknown> | undefined = previous.get(before);
      if (!row) {
        db.prepare("DELETE FROM meta WHERE key = ?").run(progress);
        return false;
      }
      before = Number(row.sequence);
      // Resume with no remembered replies. Any one straddling a restart waits for another pass.
      if (++scanned === 1024) {
        writeMeta(db, progress, before);
        scanned = 0;
      }
      if (typeof row.ids !== "string" || typeof row.task_id !== "string") continue;
      const [turn, message, status] = JSON.parse(row.ids) as unknown[];
      if (typeof turn !== "string") continue;
      if (row.kind === "turn.began") {
        ready = whole.get(turn)?.values();
        whole.delete(turn);
        continue;
      }
      if (typeof message !== "string") continue;
      const task = row.task_id;
      if (status === "whole") {
        const replies = whole.get(turn) ?? new Map<string, Reply>();
        replies.set(message, { task, first: before, final: before, next: before });
        whole.set(turn, replies);
      } else if (status === "streaming") {
        const replies = whole.get(turn);
        const reply = replies?.get(message);
        if (!reply || reply.task !== task) continue;
        const between = stmt(
          db,
          `SELECT 1 FROM events WHERE task_id = ?
          AND sequence > ? AND sequence < ? LIMIT 1`,
        );
        if (between.get(task, before, reply.first)) replies?.delete(message);
        else reply.first = before;
      }
    }
    return true;
  };

  const minute = 60_000;
  const look = () => {
    let delay = minute;
    try {
      const busy = stmt(
        db,
        `SELECT 1 FROM effects WHERE status IN ('pending', 'running')
        AND (status = 'running' OR available_at <= ?) LIMIT 1`,
      );
      if (busy.get(clock.now())) {
        cancel = clock.after(minute, look);
        return;
      }
      if (transaction(db, step)) {
        cancel = clock.after(250, look);
        return;
      }
      delay = 6 * 60 * minute;
    } catch {
      // A failed write rolls the batch back. Resume from the last committed position.
    }
    before = undefined;
    scanned = 0;
    ready = undefined;
    clearing = undefined;
    whole.clear();
    cancel = clock.after(delay, look);
  };
  let cancel = clock.after(minute, look);
  return () => cancel();
}
