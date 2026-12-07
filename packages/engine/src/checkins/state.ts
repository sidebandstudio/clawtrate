import type { DatabaseSync } from "node:sqlite";
import type { Payload, Projector, Reader, StoredEvent } from "../types.ts";
import type { Schedule } from "./schedule.ts";

export type CheckInTarget = "new-task" | "one-task";
export type PauseReason = "person" | "imported" | "bot-removed";
export type RunStatus = "sent" | "skipped-missed" | "skipped-busy" | "failed";
export type MadeBy = "person" | "bot" | "import";

/** A message sent to a bot by itself at set times. */
export interface CheckIn {
  id: string;
  botId: string;
  name: string;
  text: string;
  schedule: Schedule;
  target: CheckInTarget;
  /** For `one-task`: the task its runs go to, made at the first run. */
  taskId: string | null;
  enabled: boolean;
  /** Why it is off, when it was turned off rather than finished. */
  pausedReason: PauseReason | null;
  /** Null while it is off or has no run left. */
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: RunStatus | null;
  lastError: string | null;
  madeBy: MadeBy;
  /** For an import: the id it had where it came from. */
  sourceId: string | null;
  createdAt: number;
}

export interface CheckInRun {
  id: string;
  checkInId: string;
  /** When it was due. */
  slot: number;
  firedAt: number;
  taskId: string | null;
  turnId: string | null;
  status: RunStatus;
  reason: string | null;
}

/** For each bot with a check-in on, how many are on and when the next one is. */
export interface BotCheckIns {
  botId: string;
  enabled: number;
  nextRunAt: number | null;
}

/** A page of runs is at most this long. */
export const MAX_RUNS_PAGE = 200;
const DEFAULT_RUNS_PAGE = 50;

type Row = Record<string, unknown>;

const orNull = <T>(value: unknown, as: (value: unknown) => T): T | null =>
  value === null || value === undefined ? null : as(value);

const toCheckIn = (row: Row): CheckIn => ({
  id: String(row.id),
  botId: String(row.bot_id),
  name: String(row.name),
  text: String(row.text),
  schedule: JSON.parse(String(row.schedule_json)) as Schedule,
  target: String(row.target) as CheckInTarget,
  taskId: orNull(row.task_id, String),
  enabled: row.enabled === 1,
  pausedReason: orNull(row.paused_reason, String) as PauseReason | null,
  nextRunAt: orNull(row.next_run_at, Number),
  lastRunAt: orNull(row.last_run_at, Number),
  lastStatus: orNull(row.last_status, String) as RunStatus | null,
  lastError: orNull(row.last_error, String),
  madeBy: String(row.made_by) as MadeBy,
  sourceId: orNull(row.source_id, String),
  createdAt: Number(row.created_at),
});

const toRun = (row: Row): CheckInRun => ({
  id: String(row.id),
  checkInId: String(row.check_in_id),
  slot: Number(row.slot),
  firedAt: Number(row.fired_at),
  taskId: orNull(row.task_id, String),
  turnId: orNull(row.turn_id, String),
  status: String(row.status) as RunStatus,
  reason: orNull(row.reason, String),
});

export interface CheckInView {
  checkIn(id: string): CheckIn | undefined;
  checkInOfSource(sourceId: string): CheckIn | undefined;
  /** The check-in's latest run that sent its text. */
  lastSentRun(checkInId: string): CheckInRun | undefined;
  /** The check-in's latest run with a task. */
  lastRunWithTask(checkInId: string): CheckInRun | undefined;
}

export function checkInView(db: DatabaseSync): CheckInView {
  const one = <T>(as: (row: Row) => T, sql: string, value: string): T | undefined => {
    const row = db.prepare(sql).get(value);
    return row === undefined ? undefined : as(row);
  };
  const latest = (where: string) => (checkInId: string) =>
    one(
      toRun,
      `SELECT * FROM check_in_runs WHERE check_in_id = ? AND ${where} ORDER BY rowid DESC LIMIT 1`,
      checkInId,
    );
  return {
    checkIn: (id) => one(toCheckIn, "SELECT * FROM check_ins WHERE id = ?", id),
    checkInOfSource: (sourceId) =>
      one(toCheckIn, "SELECT * FROM check_ins WHERE source_id = ?", sourceId),
    lastSentRun: latest("status = 'sent'"),
    lastRunWithTask: latest("task_id IS NOT NULL"),
  };
}

export function botCheckIns(db: DatabaseSync): BotCheckIns[] {
  return db
    .prepare(
      `SELECT bot_id, COUNT(*) AS enabled, MIN(next_run_at) AS next_run_at FROM check_ins
       WHERE enabled = 1 GROUP BY bot_id ORDER BY bot_id`,
    )
    .all()
    .map((row) => ({
      botId: String(row.bot_id),
      enabled: Number(row.enabled),
      nextRunAt: orNull(row.next_run_at, Number),
    }));
}

/**
 * What a bot's change does to its check-ins, inside the change's transaction. Removed, the ones
 * on are turned off; restored, those come back as they were; purged, they are deleted.
 */
export function botChanged(
  db: DatabaseSync,
  botId: string,
  change: "removed" | "restored" | "purged",
): void {
  if (change === "removed") {
    db.prepare(
      "UPDATE check_ins SET enabled = 0, paused_reason = 'bot-removed' WHERE bot_id = ? AND enabled = 1",
    ).run(botId);
  } else if (change === "restored") {
    db.prepare(
      `UPDATE check_ins SET enabled = 1, paused_reason = NULL
       WHERE bot_id = ? AND paused_reason = 'bot-removed'`,
    ).run(botId);
  } else {
    db.prepare(
      "DELETE FROM check_in_runs WHERE check_in_id IN (SELECT id FROM check_ins WHERE bot_id = ?)",
    ).run(botId);
    db.prepare("DELETE FROM check_ins WHERE bot_id = ?").run(botId);
  }
}

/** The columns an event may set, by their payload names. */
const COLUMNS: Record<string, { column: string; json?: boolean; flag?: boolean }> = {
  name: { column: "name" },
  text: { column: "text" },
  schedule: { column: "schedule_json", json: true },
  target: { column: "target" },
  taskId: { column: "task_id" },
  enabled: { column: "enabled", flag: true },
  pausedReason: { column: "paused_reason" },
  nextRunAt: { column: "next_run_at" },
  lastRunAt: { column: "last_run_at" },
  lastStatus: { column: "last_status" },
  lastError: { column: "last_error" },
};

function setFields(db: DatabaseSync, checkInId: string, fields: Payload): void {
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  for (const [key, value] of Object.entries(fields)) {
    const known = COLUMNS[key];
    if (known === undefined) throw new Error(`A check-in has no ${key}`);
    sets.push(`${known.column} = ?`);
    if (known.json) values.push(JSON.stringify(value));
    else if (known.flag) values.push(value === true ? 1 : 0);
    else values.push((value ?? null) as string | number | null);
  }
  if (sets.length === 0) return;
  const changed = db
    .prepare(`UPDATE check_ins SET ${sets.join(", ")} WHERE id = ?`)
    .run(...values, checkInId);
  if (changed.changes !== 1) throw new Error("That check-in does not exist.");
}

const idOf = (event: StoredEvent): string => {
  const id = event.payload.checkInId;
  if (typeof id !== "string") throw new Error(`${event.kind} has no checkInId`);
  return id;
};

export const CHECKIN_PROJECTORS: Record<string, Projector> = {
  "checkin.created"(db, event) {
    const made = event.payload.checkIn as Omit<CheckIn, "createdAt">;
    db.prepare(
      `INSERT INTO check_ins (id, bot_id, name, text, schedule_json, target, enabled,
         paused_reason, next_run_at, made_by, source_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      made.id,
      made.botId,
      made.name,
      made.text,
      JSON.stringify(made.schedule),
      made.target,
      made.enabled ? 1 : 0,
      made.pausedReason,
      made.nextRunAt,
      made.madeBy,
      made.sourceId,
      event.occurredAt,
    );
  },
  "checkin.changed"(db, event) {
    setFields(db, idOf(event), event.payload.fields as Payload);
  },
  "checkin.removed"(db, event) {
    const id = idOf(event);
    db.prepare("DELETE FROM check_in_runs WHERE check_in_id = ?").run(id);
    db.prepare("DELETE FROM check_ins WHERE id = ?").run(id);
  },
  "checkin.ran"(db, event) {
    const run = event.payload.run as Omit<CheckInRun, "firedAt">;
    db.prepare(
      `INSERT INTO check_in_runs (id, check_in_id, slot, fired_at, task_id, turn_id, status, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      run.id,
      run.checkInId,
      run.slot,
      event.occurredAt,
      run.taskId,
      run.turnId,
      run.status,
      run.reason,
    );
    const last = { lastRunAt: event.occurredAt, lastStatus: run.status, lastError: run.reason };
    setFields(db, run.checkInId, { ...last, ...(event.payload.fields as Payload) });
  },
};

const text = (payload: Payload, key: string): string | undefined => {
  const value = payload[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** A check-in as a client sees it: no next run while it is off. */
const listed = (checkIn: CheckIn): CheckIn =>
  checkIn.enabled ? checkIn : { ...checkIn, nextRunAt: null };

export const CHECKIN_READERS: Record<string, Reader> = {
  /** Every check-in, or one bot's, oldest first. */
  "checkins.list"(db, payload) {
    const botId = text(payload, "botId");
    const rows =
      botId === undefined
        ? db.prepare("SELECT * FROM check_ins ORDER BY created_at, rowid").all()
        : db
            .prepare("SELECT * FROM check_ins WHERE bot_id = ? ORDER BY created_at, rowid")
            .all(botId);
    return { value: rows.map((row) => listed(toCheckIn(row))) };
  },
  /** A page of one check-in's runs, newest first; `before` is the last run id of the page before. */
  "checkin.runs"(db, payload) {
    const checkInId = text(payload, "checkInId");
    if (checkInId === undefined) return { refused: "Which check-in?" };
    const { limit = DEFAULT_RUNS_PAGE } = payload;
    if (
      !Number.isSafeInteger(limit) ||
      (limit as number) < 1 ||
      (limit as number) > MAX_RUNS_PAGE
    ) {
      return { refused: "Bad limit." };
    }
    const before = text(payload, "before");
    const rows = db
      .prepare(
        `SELECT * FROM check_in_runs WHERE check_in_id = ?
           AND rowid < COALESCE((SELECT rowid FROM check_in_runs WHERE id = ?), 9223372036854775807)
         ORDER BY rowid DESC LIMIT ?`,
      )
      .all(checkInId, before ?? null, (limit as number) + 1);
    const runs = rows.slice(0, limit as number).map(toRun);
    return { value: { runs, more: rows.length > (limit as number) } };
  },
};
