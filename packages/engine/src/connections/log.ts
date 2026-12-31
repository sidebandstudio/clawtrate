import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { readMeta, writeMeta } from "../schema.ts";
import { dayOf } from "../turns/run-limit.ts";
import type { Reader } from "../types.ts";
import type {
  BotAccess,
  ConnectionAccess,
  ConnectionCapability,
  DeviceMarkAccess,
  MailState,
  UnknownAccess,
} from "../wire/frames.ts";
import { markGoogleRead, markGoogleReadIn } from "./google-models.ts";
import { isCapability } from "./record.ts";

const RETENTION_MS = 30 * 86_400_000;
export const MAX_ENTRIES = 1000;
/** Of the tries on an account that isn't connected, kept apart so they push none of the others out. */
const MAX_UNKNOWN = 100;
/** The same bot refused the same access to the same account again within this is one entry. */
const REPEAT_MS = 3_600_000;
const PAGE = 100;

/** Only engine-issued references can reach the log. An external identifier stays outside it. */
export class ConnectionItem {
  readonly #id = randomUUID();

  static idOf(item: ConnectionItem): string {
    return item.#id;
  }
}

export type AccessTarget = Pick<BotAccess, "connectionId" | "botId" | "capability"> & {
  /** For a `send`: the id of the card that asks for the email, once one opens. */
  requestId?: string;
};
export interface AccessReport {
  outcome: Exclude<ConnectionAccess["outcome"], "pending">;
  count: number;
  itemIds: readonly ConnectionItem[];
  /**
   * With `blocked`: refused before it did anything, so with its last entry the same, it takes that
   * one's place. One held back once under way keeps its own.
   */
  atOnce?: true;
  /** With `failed`, for an email: Gmail didn't confirm the send, so it may have gone. */
  unconfirmed?: true;
}

export function pruneAccess(db: DatabaseSync, now: number): void {
  for (const table of ["connection_log", "unknown_account_log"])
    db.prepare(`DELETE FROM ${table} WHERE occurred_at < ?`).run(now - RETENTION_MS);
}

function trimAccess(db: DatabaseSync, now: number) {
  pruneAccess(db, now);
  db.prepare(`DELETE FROM connection_log WHERE id <=
    (SELECT id FROM connection_log ORDER BY id DESC LIMIT 1 OFFSET ?)`).run(MAX_ENTRIES);
}

/** One row per affected account, in the same transaction as the successful move. */
export function logRemoval(db: DatabaseSync, botId: string, removedBy: string) {
  const now = Date.now();
  db.prepare(`INSERT INTO connection_log
    (connection_id, bot_id, bot_sequence, agent, capability, outcome, occurred_at, item_count, item_ids_json, removed_by)
    SELECT g.connection_id, b.id, b.bot_sequence, b.agent, 'bot.remove', 'ok', ?, count(*), '[]', ?
    FROM connection_grants g JOIN bots b ON b.id = g.bot_id WHERE b.id = ? GROUP BY g.connection_id`).run(
    now,
    removedBy,
    botId,
  );
  trimAccess(db, now);
}

/**
 * A bot's try on an account that isn't connected, which was refused: never what the bot called it.
 * A bot that is gone has none.
 */
export function logUnknown(db: DatabaseSync, botId: string, capability: ConnectionCapability) {
  const now = Date.now();
  db.prepare(`INSERT INTO unknown_account_log (bot_id, bot_sequence, agent, capability, occurred_at)
    SELECT id, bot_sequence, agent, ?, ? FROM bots WHERE id = ?`).run(capability, now, botId);
  pruneAccess(db, now);
  db.prepare(`DELETE FROM unknown_account_log WHERE id <=
    (SELECT id FROM unknown_account_log ORDER BY id DESC LIMIT 1 OFFSET ?)`).run(MAX_UNKNOWN);
}

/**
 * One line in each account's log, in the same transaction as the mark: `deviceId` was marked as the
 * owner's own, or with `marked` false no longer is. It names no bot.
 */
export function logMark(db: DatabaseSync, deviceId: string, marked: boolean) {
  const now = Date.now();
  db.prepare(`INSERT INTO connection_log
    (connection_id, device_id, capability, outcome, occurred_at, item_count, item_ids_json)
    SELECT id, ?, ?, 'ok', ?, 0, '[]' FROM connections ORDER BY id`).run(
    deviceId,
    marked ? "device.mark" : "device.unmark",
    now,
  );
  trimAccess(db, now);
}

/** The devices marked as the owner's own at `at` or later, as far as the log still says. */
export function markedSince(db: DatabaseSync, at: number): string[] {
  return db
    .prepare(`SELECT device_id FROM connection_log WHERE capability = 'device.mark'
      AND occurred_at >= ? GROUP BY device_id ORDER BY MAX(id)`)
    .all(at)
    .map((row) => String(row.device_id));
}

/** Record the attempt before checking access or waiting for any result. */
export function beginAccess(
  db: DatabaseSync,
  { connectionId, botId, capability, requestId }: AccessTarget,
) {
  if (typeof botId !== "string" || typeof connectionId !== "string" || !isCapability(capability))
    throw new Error("Invalid account access.");
  const now = Date.now();
  const row = db
    .prepare(`INSERT INTO connection_log
    (connection_id, bot_id, bot_sequence, agent, capability, outcome, occurred_at, item_count, item_ids_json, request_id)
    SELECT ?, id, bot_sequence, agent, ?, 'pending', ?, 0, '[]', ? FROM bots WHERE id = ?
    RETURNING id, bot_sequence`)
    .get(connectionId, capability, now, requestId ?? null, botId);
  if (!row) throw new Error("Unknown bot.");
  trimAccess(db, now);

  // A repeated result cannot overwrite the first or recreate an expired entry.
  return ({ outcome, count, itemIds, atOnce, unconfirmed }: AccessReport) => {
    if (
      (atOnce && outcome !== "blocked") ||
      (unconfirmed && outcome !== "failed") ||
      !["ok", "blocked", "asked", "denied", "failed"].includes(outcome) ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      !Array.isArray(itemIds) ||
      itemIds.length > 50 ||
      itemIds.length > count
    )
      throw new Error("Invalid account access.");
    const ids = Array.from(itemIds, ConnectionItem.idOf);
    const id = Number(row.id);
    const { changes } = db
      .prepare(`UPDATE connection_log SET outcome = ?, item_count = ?, item_ids_json = ?, at_once = ?,
        unconfirmed = ? WHERE id = ? AND outcome = 'pending'`)
      .run(outcome, count, JSON.stringify(ids), atOnce ? 1 : 0, unconfirmed ? 1 : 0, id);
    if (!atOnce || changes === 0) return;
    db.prepare(`DELETE FROM connection_log WHERE at_once = 1 AND occurred_at > ? AND id =
      (SELECT MAX(id) FROM connection_log WHERE connection_id = ? AND bot_id = ?
        AND bot_sequence = ? AND capability = ? AND id < ?)`).run(
      now - REPEAT_MS,
      connectionId,
      botId,
      Number(row.bot_sequence),
      capability,
      id,
    );
  };
}

/** At most this many calendar reads go to Google in a day for one account, for all its bots. */
export const MAX_CALENDAR_READS = 100;

/** The day Google counts by, wherever this computer is: from midnight Pacific time to the next. */
export const googleDay = (at: number) => dayOf(at, "America/Los_Angeles");

/**
 * Counts a calendar read about to go to Google, whatever comes back, and marks its bot and the chat
 * it is made in as having read one (`google-models.ts`); false, with neither, once the account has
 * had the day's. Kept apart from the log, which is trimmed and doesn't say whether a failed read
 * ever went.
 */
export function countCalendarRead(
  db: DatabaseSync,
  connectionId: string,
  botId: string,
  taskId?: string,
): boolean {
  const key = `calendar_reads:${connectionId}`;
  const { from } = googleDay(Date.now());
  const [day, count] = JSON.parse(readMeta(db, key) ?? "[0,0]") as [number, number];
  const before = day === from ? count : 0;
  if (before >= MAX_CALENDAR_READS) return false;
  writeMeta(db, key, JSON.stringify([from, before + 1]));
  markGoogleRead(db, botId, ["calendar"]);
  if (taskId !== undefined) markGoogleReadIn(db, taskId, ["calendar"]);
  return true;
}

/** A press on Send that was refused: whose email and card it was, and who pressed. */
export interface RefusedPress extends Pick<BotAccess, "connectionId" | "botId"> {
  requestId: string;
  /** The paired device, or `owner` for the owner's own app. */
  pressedBy: string;
}

/**
 * One finished entry for each email and device: the same press again finds it (the index
 * `connection_log_by_press`), also after a restart or a rename of the account.
 */
export function logPress(
  db: DatabaseSync,
  { connectionId, botId, requestId, pressedBy }: RefusedPress,
) {
  const now = Date.now();
  db.prepare(`INSERT INTO connection_log
    (connection_id, bot_id, bot_sequence, agent, capability, outcome, occurred_at, item_count, item_ids_json, request_id, pressed_by)
    SELECT ?, id, bot_sequence, agent, 'send', 'blocked', ?, 0, '[]', ?, ? FROM bots WHERE id = ?
    ON CONFLICT DO NOTHING`).run(connectionId, now, requestId, pressedBy, botId);
  trimAccess(db, now);
}

/** How an email's entry ends for each state its card can be in: as `send_gmail` itself ends it. */
const ENDED: Readonly<
  Record<MailState, Pick<AccessReport, "outcome" | "unconfirmed"> & { count?: 1 }>
> = {
  sent: { outcome: "ok", count: 1 },
  "not-sent": { outcome: "failed" },
  // One on its way when its engine stopped is never known to have gone or not.
  unconfirmed: { outcome: "failed", unconfirmed: true },
  sending: { outcome: "failed", unconfirmed: true },
  refused: { outcome: "blocked" },
  declined: { outcome: "denied" },
  voided: { outcome: "denied" },
  // Closed with nobody's answer.
  waiting: { outcome: "asked" },
};

const PENDING_SENDS = `SELECT l.id, json_extract(r.action_json, '$.mail.state') AS state
  FROM connection_log l LEFT JOIN requests r ON r.id = l.request_id
  WHERE l.outcome = 'pending' AND l.request_id IS NOT NULL`;

/** Whether an email's entry is still under way: at a start, one its process left so. */
export const sendsPending = (db: DatabaseSync): boolean =>
  db.prepare(`${PENDING_SENDS} LIMIT 1`).get() !== undefined;

/**
 * At a start, in the commit that settles the emails' cards (`mail.restarted`): each email's entry
 * still under way ends as its card did. The card decides, and nothing is asked of Gmail. One with no
 * card failed: none had opened yet, or it was deleted with its chat (`keepMayHaveGone`). An entry
 * from before `MAIL_HISTORY_MIGRATION` names no card and stays as it is.
 */
export function settleSends(db: DatabaseSync) {
  const end = db.prepare(`UPDATE connection_log SET outcome = ?, item_count = ?,
    unconfirmed = MAX(unconfirmed, ?) WHERE id = ?`);
  for (const row of db.prepare(PENDING_SENDS).all()) {
    const { outcome, count, unconfirmed } =
      row.state === null ? ENDED["not-sent"] : ENDED[row.state as MailState];
    end.run(outcome, count ?? 0, unconfirmed ? 1 : 0, Number(row.id));
  }
}

/**
 * Right before a chat is deleted with its cards: an email of it that went, or was on its way, and
 * whose entry is still under way may have gone.
 */
export function keepMayHaveGone(db: DatabaseSync, taskId: string) {
  db.prepare(`UPDATE connection_log SET unconfirmed = 1 WHERE outcome = 'pending' AND request_id IN
    (SELECT id FROM requests WHERE task_id = ?
      AND json_extract(action_json, '$.mail.state') IN ('sending', 'sent', 'unconfirmed'))`).run(
    taskId,
  );
}

/**
 * At most one timer per open record, only while there is history to expire. With `held` nothing of
 * it goes before `begin`.
 */
export function expireAccess(db: DatabaseSync, held = false) {
  let timer: NodeJS.Timeout | undefined;
  function schedule() {
    if (timer || held) return;
    const oldest = db
      .prepare(`SELECT MIN(occurred_at) AS at FROM
        (SELECT occurred_at FROM connection_log UNION ALL SELECT occurred_at FROM unknown_account_log)`)
      .get()?.at;
    if (oldest == null) return;
    // A 30-day wait exceeds the platform's maximum timeout.
    const delay = Math.min(
      2_147_483_647,
      Math.max(1, Number(oldest) + RETENTION_MS + 1 - Date.now()),
    );
    timer = setTimeout(() => {
      timer = undefined;
      if (!db.isOpen) return;
      pruneAccess(db, Date.now());
      schedule();
    }, delay).unref();
  }
  function begin() {
    held = false;
    if (!db.isOpen) return;
    pruneAccess(db, Date.now());
    schedule();
  }
  if (!held) begin();
  return { schedule, begin, close: () => clearTimeout(timer) };
}

/** Each kept try on an account that isn't connected, newest first: at most `MAX_UNKNOWN`. */
const readUnknown = (db: DatabaseSync): UnknownAccess[] =>
  db
    .prepare("SELECT * FROM unknown_account_log WHERE occurred_at >= ? ORDER BY id DESC")
    .all(Date.now() - RETENTION_MS)
    .map((row) => ({
      id: Number(row.id),
      at: Number(row.occurred_at),
      botId: String(row.bot_id),
      botSequence: Number(row.bot_sequence),
      agent: row.agent as UnknownAccess["agent"],
      capability: row.capability as UnknownAccess["capability"],
      outcome: "blocked",
    }));

export const readAccess: Reader = (db, { connectionId, before }) => {
  if (connectionId === undefined && before === undefined)
    return { value: { entries: readUnknown(db) } };
  if (
    typeof connectionId !== "string" ||
    (before !== undefined &&
      (typeof before !== "number" || !Number.isSafeInteger(before) || before < 1)) ||
    !db.prepare("SELECT 1 FROM connections WHERE id = ?").get(connectionId)
  )
    return { refused: "Invalid account log request." };
  const rows = db
    .prepare(`SELECT * FROM connection_log WHERE connection_id = ? AND id < ?
    AND occurred_at >= ? ORDER BY id DESC LIMIT ?`)
    .all(connectionId, before ?? Number.MAX_SAFE_INTEGER, Date.now() - RETENTION_MS, PAGE + 1);
  const entries: ConnectionAccess[] = rows.slice(0, PAGE).map((row): ConnectionAccess => {
    const said = { id: Number(row.id), connectionId, at: Number(row.occurred_at) };
    if (row.device_id !== null) {
      const capability = row.capability as DeviceMarkAccess["capability"];
      const deviceId = String(row.device_id);
      return { ...said, capability, deviceId, outcome: "ok", count: 0, itemIds: [] };
    }
    return {
      ...said,
      outcome: row.outcome as BotAccess["outcome"],
      count: Number(row.item_count),
      itemIds: JSON.parse(String(row.item_ids_json)) as string[],
      botId: String(row.bot_id),
      botSequence: Number(row.bot_sequence),
      agent: row.agent as BotAccess["agent"],
      capability: row.capability as BotAccess["capability"],
      ...(row.removed_by !== null && { removedBy: String(row.removed_by) }),
      ...(row.pressed_by !== null && { pressedBy: String(row.pressed_by) }),
      ...(row.outcome === "failed" && row.unconfirmed === 1 && { unconfirmed: true as const }),
    };
  });
  return { value: { entries, ...(rows.length > PAGE && { before: entries.at(-1)!.id }) } };
};
