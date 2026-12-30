import type { DatabaseSync } from "node:sqlite";
import { pageCalls } from "./calls/record.ts";
import { readMeta, writeMeta } from "./schema.ts";
import { stmt } from "./statements.ts";
import { ownWords, stateView, toMessages } from "./state.ts";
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

export const toEvent = (row: Record<string, unknown>): StoredEvent => ({
  sequence: Number(row.sequence),
  eventId: String(row.event_id),
  commandId: String(row.command_id),
  taskId: row.task_id === null ? null : String(row.task_id),
  kind: String(row.kind),
  occurredAt: Number(row.occurred_at),
  payload: JSON.parse(String(row.payload_json)) as StoredEvent["payload"],
});

// Older engines must see the replay gap too. Lists and delete guards still have all
// their evidence, so keep the last full prune separate from the replay cursor.
const BEFORE_THINNING = "events_before_thinning";
const SCANNED = "events_scanned_through";
const replayAfter = (db: DatabaseSync): number => Number(readMeta(db, PRUNED_THROUGH) ?? 0);
export const prunedThrough = (db: DatabaseSync): number =>
  Number(readMeta(db, BEFORE_THINNING) ?? replayAfter(db));

export function thin(db: DatabaseSync, now: number): boolean {
  const after = Math.max(Number(readMeta(db, SCANNED) ?? 0), replayAfter(db));
  const rows = stmt(
    db,
    `SELECT sequence, occurred_at, octet_length(payload_json) AS bytes
    FROM events WHERE sequence > ? ORDER BY sequence LIMIT 64`,
  ).all(after);
  let through = after;
  let bytes = 0;
  for (const row of rows) {
    if (Number(row.occurred_at) >= now - EVENT_RETENTION_MS) break;
    bytes += Number(row.bytes);
    // A larger event has to fit on its own or the sweep would stop there forever.
    if (through > after && bytes > 128 * 1024) break;
    through = Number(row.sequence);
  }
  if (through === after) return false;
  // A crash can leave the last piece as the only evidence for newsAfter and saidAfter.
  // Ending the turn makes its message whole without writing another bot.message.
  const removed = stmt(
    db,
    `DELETE FROM events
    WHERE sequence > ? AND sequence <= ? AND kind = 'bot.message'
      AND json_extract(payload_json, '$.status') = 'streaming'
      AND EXISTS (SELECT 1 FROM messages WHERE id = json_extract(events.payload_json, '$.messageId')
        AND messages.task_id = events.task_id
        AND (octet_length(text) <> octet_length(json_extract(events.payload_json, '$.text'))
          OR text <> json_extract(events.payload_json, '$.text')))
    RETURNING sequence`,
  ).all(after, through);
  if (removed.length) {
    if (readMeta(db, BEFORE_THINNING) === undefined)
      writeMeta(db, BEFORE_THINNING, replayAfter(db));
    writeMeta(db, PRUNED_THROUGH, Math.max(...removed.map((row) => Number(row.sequence))));
  }
  writeMeta(db, SCANNED, through);
  return true;
}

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
  if (gone || cursor.after < replayAfter(db) || cursor.after > headSequence(db)) {
    return { mode: "snapshot", snapshot: snapshot(db, cursor.taskId, cursor.limit) };
  }
  const gap = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(octet_length(payload_json)), 0) AS bytes,
              MIN(kind IN ('item.changed', 'task.pinned')) AS keeps_earlier
       FROM events WHERE sequence > ? AND task_id = ?`,
    )
    .get(cursor.after, cursor.taskId);
  if (Number(gap?.count) > FOLLOW_MAX_EVENTS || Number(gap?.bytes) > FOLLOW_MAX_BYTES) {
    // A pin changes only the task. With just steps and pins, every changed run is still live.
    return {
      mode: "snapshot",
      snapshot: snapshot(db, cursor.taskId, cursor.limit),
      ...(gap?.keeps_earlier === 1 && { keepsEarlier: true }),
    };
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
  if (through <= replayAfter(db)) return 0;
  writeMeta(db, BEFORE_THINNING, through);
  writeMeta(db, PRUNED_THROUGH, through);
  return Number(db.prepare("DELETE FROM events WHERE sequence <= ?").run(through).changes);
}
