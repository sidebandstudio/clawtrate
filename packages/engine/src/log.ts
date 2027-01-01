import type { DatabaseSync } from "node:sqlite";
import { REMOVED_THROUGH } from "./earlier-answers.ts";
import { pageCalls } from "./calls/record.ts";
import { readMeta, writeMeta } from "./schema.ts";
import { stmt } from "./statements.ts";
import { fittingMessages, SIZED } from "./tasks/page-size.ts";
import { ANYONES } from "./tasks/shown.ts";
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
import type { FollowCursor, FollowResult, Message, Snapshot, StoredEvent, Turn } from "./types.ts";

/** A follower this far behind gets a snapshot instead of the events. */
export const FOLLOW_MAX_EVENTS = 128;
export const FOLLOW_MAX_BYTES = 1024 * 1024;
/** A task is followed with at most this many of its messages. */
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

/** The last sequence whose events were pruned: any after it is still kept. */
export const prunedThrough = (db: DatabaseSync): number =>
  Number(readMeta(db, PRUNED_THROUGH) ?? 0);

// The mark without a number was set by an engine that passed over thoughts: all is looked at once more.
const THINNED_THROUGH = "events_thinned_through_2";

/** The last streamed piece `thin` met of each reply and thought, and whether it is the first it met. */
export type ThinnedReplies = Map<string, { sequence: number; first: boolean }>;

/**
 * Takes the pieces in between out of streamed replies and thoughts older than the retention: each
 * piece holds all of it so far, so the ones after it hold its words too. The first stays, as it dates
 * and places it, and the last, which after a crash is all that says the bot said something. So a
 * follower that reads the rest ends with the same chat, and no cursor has to move. One small batch a
 * call; false once there is nothing old left to look at.
 *
 * A piece of a thought has six fields. One with more is of a call its agent named so, and carries
 * what comes only once, such as the call's input: it stays.
 *
 * `replies` is what the calls before met last of each reply still under way. An engine started again
 * begins with none, and leaves a piece or two more of a reply it was in the middle of.
 */
export function thin(db: DatabaseSync, now: number, replies: ThinnedReplies): boolean {
  const old = now - EVENT_RETENTION_MS;
  const after = Number(readMeta(db, THINNED_THROUGH) ?? 0);
  // The id as JSON writes it: read as text, two ids with halves of a character could look the same.
  const rows = stmt(
    db,
    `SELECT sequence, occurred_at, octet_length(payload_json) AS bytes,
       CASE WHEN kind = 'bot.message' THEN task_id || (payload_json -> '$.messageId')
         WHEN kind = 'item.changed' AND payload_json ->> '$.kind' = 'thinking'
           AND (SELECT count(*) FROM json_each(payload_json)) = 6
           THEN (payload_json -> '$.turnId') || (payload_json -> '$.itemId') END AS reply,
       CASE WHEN kind IN ('bot.message', 'item.changed') THEN payload_json ->> '$.status' END
         AS status
     FROM events WHERE sequence > ? ORDER BY sequence LIMIT 64`,
  ).iterate(after);
  const drop = stmt(db, "DELETE FROM events WHERE sequence = ? AND occurred_at < ?");
  // Replies a crash cut off are never ended. Forgetting any is as safe as a restart.
  if (replies.size > 1000) replies.clear();
  let through = after;
  let bytes = 0;
  const dropped: number[] = [];
  for (const row of rows) {
    const at = Number(row.occurred_at);
    // One dated far ahead, by a clock since set right, is passed over: it would hold up the rest.
    if (at >= old && at < now + EVENT_RETENTION_MS) break;
    bytes += Number(row.bytes);
    if (through > after && bytes > 128 * 1024) break;
    through = Number(row.sequence);
    if (row.reply === null || at >= old) continue;
    const reply = String(row.reply);
    const met = replies.get(reply);
    // One at or past this row was met in a call that was rolled back.
    const before = met !== undefined && met.sequence < through ? met : undefined;
    if (before !== undefined && !before.first) dropped.push(before.sequence);
    if (row.status === "streaming" || row.status === "running")
      replies.set(reply, { sequence: through, first: before === undefined });
    else replies.delete(reply);
  }
  if (through === after) return false;
  for (const sequence of dropped) drop.run(sequence, old);
  writeMeta(db, THINNED_THROUGH, through);
  return true;
}

const CHECKED = "purges-checked";
const LAST = "purges-last";
const THROUGH = "purges-through";
const AFTER = "purges-after";

/**
 * Removes a batch of the events of chats and routines whose bots are purged; whether more are left.
 * It finds every purge first, then goes through the record once for all of them. Inside the same
 * write as its progress, so even a creation already erased still names its owner.
 */
export function clearPurged(db: DatabaseSync): boolean {
  const through = Number(readMeta(db, THROUGH) ?? 0);
  if (!through) {
    // The task index puts all the bot events together, even in a record with years of chats.
    const rows = stmt(
      db,
      `SELECT sequence, CASE WHEN kind = 'bot.purged' THEN payload_json ->> '$.botId' END AS bot
       FROM events WHERE task_id IS NULL AND sequence > ? ORDER BY sequence LIMIT 128`,
    ).all(Number(readMeta(db, CHECKED) ?? 0));
    for (const row of rows) {
      if (typeof row.bot !== "string") continue;
      writeMeta(db, "purge:bot:" + row.bot, Number(row.sequence));
      writeMeta(db, LAST, Number(row.sequence));
    }
    if (rows.length) writeMeta(db, CHECKED, Number(rows.at(-1)!.sequence));
    if (rows.length === 128) return true;
    const last = readMeta(db, LAST);
    if (last !== undefined) writeMeta(db, THROUGH, last);
    return last !== undefined;
  }

  const after = Number(readMeta(db, AFTER) ?? 0);
  if (after === through) {
    const cleared = stmt(
      db,
      "DELETE FROM meta WHERE key IN (SELECT key FROM meta WHERE key GLOB 'purge:*' LIMIT 128)",
    ).run();
    if (cleared.changes < 128)
      db.prepare("DELETE FROM meta WHERE key IN (?, ?, ?)").run(LAST, THROUGH, AFTER);
    return true;
  }

  const rows = stmt(
    db,
    `SELECT sequence, task_id, kind, octet_length(payload_json) AS bytes,
       CASE kind WHEN 'task.created' THEN payload_json ->> '$.botId'
         WHEN 'checkin.created' THEN payload_json ->> '$.checkIn.botId' END AS bot,
       CASE WHEN kind = 'checkin.created' THEN payload_json ->> '$.checkIn.id'
         WHEN task_id IS NULL AND kind GLOB 'checkin.*' THEN payload_json ->> '$.checkInId' END AS routine
     FROM events WHERE sequence > ? AND sequence <= ? ORDER BY sequence LIMIT 32`,
  ).all(after, through);
  const drop = stmt(db, "DELETE FROM events WHERE sequence = ?");
  let bytes = 0;
  let cursor = after;
  for (const row of rows) {
    bytes += Number(row.bytes);
    if (cursor > after && bytes > 128 * 1024) break;
    cursor = Number(row.sequence);
    if (row.kind === "task.deleted") continue;
    const task = row.task_id;
    if (task === null && typeof row.routine !== "string") continue;
    const key = task === null ? "purge:routine:" + row.routine : "purge:task:" + task;
    // A later bot can have the same id. Only creations before its predecessor's purge belong to it.
    if (typeof row.bot === "string") {
      const end = Number(readMeta(db, "purge:bot:" + row.bot) ?? 0);
      if (cursor >= end) continue;
      if (
        task === null
          ? stmt(db, "SELECT 1 FROM check_ins WHERE id = ?").get(row.routine!)
          : stmt(db, "SELECT 1 FROM tasks WHERE id = ?").get(task!)
      )
        continue;
      writeMeta(db, key, end);
    }
    if (cursor < Number(readMeta(db, key) ?? 0)) drop.run(cursor);
  }
  writeMeta(db, AFTER, rows.length ? cursor : through);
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

/** What a bot may read, the same for a page and a single message: never a line only some are sent. */
const GIVEN = `AND NOT (role = 'person' AND source IS NULL AND handed_at IS NULL)
  AND ${ANYONES}`;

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
  const { limit, before = Number.MAX_SAFE_INTEGER, given = false } = options;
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
  return pageOf(db, taskId, messages, { ...options, before, earlier: rows.length > limit });
}

/**
 * The oldest `limit` messages of the task below the ordinal `below`, as `page` gives them: `later`
 * when there are more below them, and `through`, the ordinal of the last one read.
 */
export function pageBelow(
  db: DatabaseSync,
  taskId: string,
  options: { limit: number; below: number; steps?: boolean },
): Page & { later: boolean; through: number; order: string[] } {
  const { limit, below } = options;
  const rows = db
    .prepare("SELECT * FROM messages WHERE task_id = ? AND ordinal > ? ORDER BY ordinal LIMIT ?")
    .all(taskId, below, limit + 1);
  const later = rows.length > limit;
  const messages = toMessages(db, rows.slice(0, limit));
  const through = messages.at(-1)?.ordinal ?? below;
  const above = db
    .prepare(
      "SELECT id FROM messages WHERE task_id = ? AND ordinal <= ? ORDER BY ordinal DESC LIMIT 1",
    )
    .get(taskId, below);
  const earlier = above !== undefined;
  const before = later ? through + 1 : Number.MAX_SAFE_INTEGER;
  const read = pageOf(db, taskId, messages, { ...options, before, earlier });
  const from = { id: String(above?.id), ordinal: below };
  return { ...read, later, through, order: orderOf(db, taskId, read.turns, from, true) };
}

/** A page of `messages` with all that belongs to them. */
function pageOf(
  db: DatabaseSync,
  taskId: string,
  messages: Message[],
  options: {
    before: number;
    earlier: boolean;
    atWork?: boolean;
    given?: boolean | keyof typeof PARTS;
    steps?: boolean;
  },
): Page {
  const { before, earlier, atWork = false, given = false, steps = true } = options;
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
 * The ids of the task's turns from those of a page to the one it was read before, whichever way, in
 * their order: a message sent ahead leaves it other than the messages'. `from` is the message the
 * page was read before, and its ordinal; with `below`, the one the page was read after.
 */
export function orderOf(
  db: DatabaseSync,
  taskId: string,
  turns: readonly Turn[],
  from: { id: string; ordinal: number },
  below = false,
): string[] {
  return stmt(
    db,
    `WITH ends AS (
       SELECT rowid AS place FROM turns WHERE id IN (SELECT value FROM json_each(?2))
       UNION ALL
       -- The app's messages can begin or end inside a run, with none past them that starts another.
       SELECT rowid FROM turns WHERE id = (SELECT turn_id FROM messages WHERE id = ?3)
       UNION ALL
       SELECT * FROM (SELECT turns.rowid FROM turns JOIN messages ON messages.id = turns.message_id
         WHERE turns.task_id = ?1 AND messages.ordinal ${below ? "<=" : ">="} ?4
         ORDER BY messages.ordinal ${below ? "DESC" : "ASC"} LIMIT 1))
     SELECT id FROM turns WHERE task_id = ?1
       AND rowid BETWEEN (SELECT MIN(place) FROM ends) AND (SELECT MAX(place) FROM ends)
     ORDER BY rowid`,
  )
    .all(taskId, JSON.stringify(turns.map((turn) => turn.id)), from.id, from.ordinal)
    .map((row) => String(row.id));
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
  const from = page.earlier
    ? (messages[0]?.createdAt ?? Number.MAX_SAFE_INTEGER)
    : Number.MIN_SAFE_INTEGER;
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

/**
 * The person's own messages before the place `before` that still wait for their turn. Found by those
 * turns: `+` keeps SQLite from going through every message of the chat for them.
 */
const waitsAbove = (db: DatabaseSync, taskId: string, before: number): Message[] =>
  toMessages(
    db,
    stmt(
      db,
      `SELECT * FROM messages WHERE +task_id = ?1 AND +ordinal < ?2 AND ${ownWords("messages")}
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
  if (limit !== undefined && limit > 1) {
    const rows = stmt(
      db,
      `SELECT ${SIZED} FROM messages WHERE task_id = ? ORDER BY ordinal DESC LIMIT ?`,
    ).all(taskId, limit);
    if (rows.length) limit = fittingMessages(db, taskId, rows);
  }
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
  const removed = Number(readMeta(db, REMOVED_THROUGH) ?? -1);
  if (
    gone ||
    cursor.after < prunedThrough(db) ||
    cursor.after <= removed ||
    cursor.after > headSequence(db)
  ) {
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
  if (through <= prunedThrough(db)) return 0;
  writeMeta(db, PRUNED_THROUGH, through);
  return Number(db.prepare("DELETE FROM events WHERE sequence <= ?").run(through).changes);
}
