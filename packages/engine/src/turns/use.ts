// What runs used over a span, by hour or by day in a person's time zone (`usage.buckets`), from
// `run_use`: one row for each run given to its program or that reported something, kept apart from
// its task so a deleted task's, bot's or subscription's use stays: a bot deleted for good leaves its
// numbers with no bot. A run's use is its bot's, the bot whose task ran it, and its subscription's,
// whoever asked for the work. A run a restart cut that reported nothing has no row: what it used
// is in the next report on its conversation, which counts it once.
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { nextRun } from "../checkins/schedule.ts";
import { readMeta, USAGE_COUNTED_FROM } from "../schema.ts";
import type { Reader, StoredEvent } from "../types.ts";
import type { RunUsed } from "./usage.ts";
import {
  MAX_ANSWER_BYTES,
  MAX_NAME_CHARS,
  type UsageBucketRow,
  type UsageBuckets,
  type UsageRange,
} from "../wire/frames.ts";

/** The most rows one answer has: the newest whole buckets are kept, and `cut` says where they start. */
export const USAGE_ROWS_MAX = 10_000;

const HOUR = 60 * 60 * 1000;
const RANGES: Readonly<Record<UsageRange, { every: "hour" | "day"; count: number }>> = {
  "24h": { every: "hour", count: 24 },
  "7d": { every: "day", count: 7 },
  "30d": { every: "day", count: 30 },
  "90d": { every: "day", count: 90 },
};

/**
 * Keeps the run `turn.ended` ends, after its `turn_usage` row: nothing for one never handed over,
 * nor for one a restart cut that reported nothing. A subscription removed while it ran gives its
 * last name, as its removal kept it.
 */
export function keepRunUse(db: DatabaseSync, event: StoredEvent): void {
  db.prepare(
    `INSERT OR REPLACE INTO run_use (turn_id, ended_at, bot_id, agent, subscription_id,
       subscription_name, model, reported, part, tokens_read, tokens_reread, tokens_written, cost,
       cost_unit)
     SELECT turns.id, turns.ended_at, tasks.bot_id, bots.agent, turns.subscription_id,
       CASE WHEN NOT EXISTS (SELECT 1 FROM subscriptions WHERE id = turns.subscription_id)
         THEN (SELECT name FROM subscription_removals
           WHERE subscription_removals.subscription_id = turns.subscription_id) END,
       COALESCE((SELECT model FROM turn_attempts WHERE turn_attempts.turn_id = turns.id
         ORDER BY generation DESC LIMIT 1), ?),
       turn_usage.turn_id IS NOT NULL, COALESCE(turn_usage.part, 0),
       turn_usage.tokens_read, turn_usage.tokens_reread, turn_usage.tokens_written,
       turn_usage.cost, turn_usage.cost_unit
     FROM turns JOIN tasks ON tasks.id = turns.task_id
       JOIN bots ON bots.id = tasks.bot_id
       LEFT JOIN messages ON messages.id = turns.message_id
       LEFT JOIN turn_usage ON turn_usage.turn_id = turns.id
     WHERE turns.id = ? AND turns.ended_at IS NOT NULL
       AND (messages.id IS NULL OR messages.source IS NULL)
       AND (turn_usage.turn_id IS NOT NULL OR (messages.handed_at IS NOT NULL
         AND turns.failure_kind IS NOT 'engine-restarted'))`,
  ).run(ranOn(event), String(event.payload.turnId));
}

/** The model the run's program said it ran on, as `turn.ended` keeps it with its use. */
const ranOn = (event: StoredEvent): string | null => {
  const { model } = (event.payload.used ?? {}) as RunUsed;
  return typeof model === "string" ? model : null;
};

/** A bot deleted for good: what its runs used stays, with nothing left of the bot. */
export function forgetRunsBot(db: DatabaseSync, botId: string): void {
  db.prepare("UPDATE run_use SET bot_id = NULL WHERE bot_id = ?").run(botId);
}

/** Before a subscription is removed: its runs keep its last name. */
export function keepSubscriptionName(db: DatabaseSync, subscriptionId: string): void {
  db.prepare(
    `UPDATE run_use SET subscription_name = (SELECT name FROM subscriptions WHERE id = ?)
     WHERE subscription_id = ? AND subscription_name IS NULL`,
  ).run(subscriptionId, subscriptionId);
}

/**
 * Where each bucket starts, oldest first, and where the last ends, the last holding `now`: days
 * from midnight to midnight in `timeZone`, 23 or 25 hours long where its clocks change; or hours
 * from the start of `now`'s hour on its clock, each a real hour, so an hour said twice is two.
 */
export function bucketStarts(range: UsageRange, timeZone: string, now: number): number[] {
  const { every, count } = RANGES[range];
  const cron = { kind: "cron", expression: every === "hour" ? "0 * * * *" : "0 0 * * *", timeZone };
  const next = (after: number) => nextRun(cron as Parameters<typeof nextRun>[0], after)!;
  /** The last boundary at or before `at`: one starts in the 26 hours before it, or the hour. */
  const atOrBefore = (at: number) => {
    let start = next(at - (every === "hour" ? HOUR : 26 * HOUR) - 1);
    while (next(start) <= at) start = next(start);
    return start;
  };
  const current = atOrBefore(now);
  if (every === "hour") {
    return Array.from({ length: count + 1 }, (_, index) => current + (index - count + 1) * HOUR);
  }
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    timeStyle: "medium",
    hourCycle: "h23",
  });
  const starts = [current];
  while (starts.length < count) {
    const end = starts[0]!;
    const previous = end - 24 * HOUR;
    // A midnight can occur twice. Check the start of the same 26-hour search window too,
    // leaving shifted or repeated midnights to the scheduler.
    const ordinary =
      clock.format(previous) === "00:00:00" && clock.format(end - 26 * HOUR) === "22:00:00";
    starts.unshift(ordinary ? previous : atOrBefore(end - 1));
  }
  return [...starts, next(current)];
}

/** Each bucket's rows: by `run_use_by_end`, so no more than the span is looked at. */
export const BUCKETS = `WITH buckets (bucket, start, end) AS (
    SELECT key, value, json_extract(:starts, '$[' || (key + 1) || ']')
    FROM json_each(:starts) WHERE key < json_array_length(:starts) - 1
  )
  SELECT buckets.bucket AS bucket, bot_id, agent, subscription_id, subscription_name, model,
    COUNT(*) AS runs, SUM(reported) AS counted,
    COUNT(CASE WHEN reported = 1 AND tokens_read IS NULL THEN 1 END) AS cost_only,
    SUM(part) AS partly, COALESCE(SUM(tokens_read), 0) AS read,
    COALESCE(SUM(tokens_reread), 0) AS reread, COALESCE(SUM(tokens_written), 0) AS written,
    COUNT(CASE WHEN cost_unit = 'USD' THEN 1 END) AS costed, SUM(CASE WHEN cost_unit = 'USD'
      THEN cost END) AS usd,
    COALESCE(SUM(CASE WHEN cost_unit = 'USD' THEN tokens_read END), 0) AS costed_read,
    COALESCE(SUM(CASE WHEN cost_unit = 'USD' THEN tokens_reread END), 0) AS costed_reread,
    COALESCE(SUM(CASE WHEN cost_unit = 'USD' THEN tokens_written END), 0) AS costed_written
  FROM buckets JOIN run_use ON run_use.ended_at >= buckets.start
    AND run_use.ended_at < buckets.end
  WHERE :kinds IS NULL OR run_use.agent IN (SELECT value FROM json_each(:kinds))
  GROUP BY 1, 2, 3, 4, 5, 6
  ORDER BY 1 DESC, 2, 3, 4, 5, 6
  LIMIT :limit`;

const isRange = (value: unknown): value is UsageRange =>
  typeof value === "string" && Object.hasOwn(RANGES, value);

const usableZone = (zone: unknown): zone is string => {
  if (typeof zone !== "string" || zone === "") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

type Row = Record<string, SQLOutputValue>;

const bucketRow = (row: Row): UsageBucketRow => ({
  bucket: Number(row.bucket),
  botId: row.bot_id == null ? null : String(row.bot_id),
  agent: String(row.agent),
  subscriptionId: row.subscription_id == null ? null : String(row.subscription_id),
  ...(row.subscription_name != null && { subscriptionName: String(row.subscription_name) }),
  model: row.model == null ? null : String(row.model),
  runs: Number(row.runs),
  counted: Number(row.counted),
  ...(Number(row.cost_only) > 0 && { costOnly: Number(row.cost_only) }),
  partly: Number(row.partly),
  unreported: Number(row.runs) - Number(row.counted),
  tokens: { read: Number(row.read), reread: Number(row.reread), written: Number(row.written) },
  ...(Number(row.costed) > 0 && {
    costed: {
      usd: Number(row.usd),
      tokens: {
        read: Number(row.costed_read),
        reread: Number(row.costed_reread),
        written: Number(row.costed_written),
      },
    },
  }),
});

/**
 * Whether anything ever ran here. The runs' own rows count too: `run_use` begins when this record
 * began to keep what runs use, and a run from before that is in none of it.
 */
const everRan = (db: DatabaseSync): boolean =>
  ["SELECT 1 FROM run_use LIMIT 1", "SELECT 1 FROM turns WHERE ended_at IS NOT NULL LIMIT 1"].some(
    (sql) => db.prepare(sql).get() !== undefined,
  );

// The reader doesn't see the request id. Each UTF-16 unit can take six bytes in JSON.
const longestId = "\u0000".repeat(MAX_NAME_CHARS);
const answerBytes = (value: UsageBuckets) =>
  Buffer.byteLength(JSON.stringify({ t: "answer", id: longestId, ok: true, value }));

export const USE_READERS: Record<string, Reader> = {
  /**
   * What runs used in each hour of the last 24, or each day of the last 7, 30 or 90, in `zone`:
   * one row for each bucket, bot, subscription and model with a run. Read by `run_use_by_end`, so
   * no more than the span is looked at.
   */
  "usage.buckets"(db, payload) {
    const { range, zone, now = Date.now() } = payload;
    if (!isRange(range) || !usableZone(zone) || typeof now !== "number" || !Number.isFinite(now))
      return { refused: "Bad read." };
    const starts = bucketStarts(range, zone, now);
    const from = Number(readMeta(db, USAGE_COUNTED_FROM));
    const value: UsageBuckets = {
      range,
      zone,
      starts,
      countedFrom: Number.isFinite(from) ? from : null,
      ran: true,
      rows: [],
    };
    const { rows } = value;
    const room = MAX_ANSWER_BYTES - answerBytes(value);
    let bytes = 0;
    let keep = 0;
    let cut = starts.at(-1)!;
    const groups = db.prepare(BUCKETS).iterate({
      starts: JSON.stringify(starts),
      // Only the server supplies a Set. Direct reads include every kind.
      kinds: payload.kinds instanceof Set ? JSON.stringify([...payload.kinds]) : null,
      limit: USAGE_ROWS_MAX + 1,
    });
    for (const group of groups) {
      const row = bucketRow(group);
      if (row.bucket !== rows.at(-1)?.bucket) {
        // If this bucket has to go, the answer must also have room to say where it was cut.
        const boundary = starts[row.bucket + 1]!;
        if (bytes + answerBytes({ ...value, rows: [], cut: boundary }) <= MAX_ANSWER_BYTES) {
          keep = rows.length;
          cut = boundary;
        }
      }
      bytes += Buffer.byteLength(JSON.stringify(row)) + (rows.length ? 1 : 0);
      if (rows.length === USAGE_ROWS_MAX || bytes > room) {
        rows.length = keep;
        value.cut = cut;
        return { value };
      }
      rows.push(row);
    }
    if (!rows.length) value.ran = everRan(db);
    return { value };
  },
};
