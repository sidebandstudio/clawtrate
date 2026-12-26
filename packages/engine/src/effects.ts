import type { DatabaseSync } from "node:sqlite";
import type { Effect, EffectStatus, NewEffect } from "./types.ts";

/** Attempts before an effect is marked failed. */
export const MAX_ATTEMPTS = 3;
/** The wait before the second attempt; it doubles for each one after. */
export const RETRY_BASE_MS = 1000;

const toEffect = (row: Record<string, unknown>): Effect => ({
  effectId: String(row.effect_id),
  commandId: String(row.command_id),
  taskId: row.task_id === null ? null : String(row.task_id),
  kind: String(row.kind),
  payload: JSON.parse(String(row.payload_json)) as Effect["payload"],
  status: String(row.status) as EffectStatus,
  attemptCount: Number(row.attempt_count),
  availableAt: Number(row.available_at),
  diesWithAgent: row.dies_with_agent === 1,
  lastError: row.last_error === null ? null : String(row.last_error),
});

export function enqueueEffect(
  db: DatabaseSync,
  effectId: string,
  commandId: string,
  effect: NewEffect,
  at: number,
): void {
  db.prepare(
    `INSERT INTO effects (effect_id, command_id, task_id, kind, payload_json, status,
       available_at, created_at, updated_at, dies_with_agent)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
  ).run(
    effectId,
    commandId,
    effect.taskId ?? null,
    effect.kind,
    JSON.stringify(effect.payload),
    effect.availableAt ?? at,
    at,
    at,
    effect.diesWithAgent === true ? 1 : 0,
  );
}

/** An effect's lane: its task's, or one of its own when it has no task. */
export const laneOf = (effect: Effect): string => effect.taskId ?? `effect:${effect.effectId}`;

/**
 * The first pending effect of each lane, in the order they were queued. Later ones of a lane wait
 * behind it, even while it waits to retry.
 */
export function laneHeads(db: DatabaseSync): Effect[] {
  const heads = new Map<string, Effect>();
  for (const row of db
    .prepare("SELECT * FROM effects WHERE status = 'pending' ORDER BY rowid")
    .all()) {
    const effect = toEffect(row);
    const lane = laneOf(effect);
    if (!heads.has(lane)) heads.set(lane, effect);
  }
  // Leave a deleting bot's queued turns in their lanes without taking a worker slot.
  const ready = [...heads.values()];
  if (!ready.some((effect) => effect.kind === "turn.start")) return ready;
  const removals = db
    .prepare(`SELECT json_extract(payload_json, '$.botId') AS bot FROM effects
    WHERE kind = 'bot.remove' AND status IN ('pending', 'running')`)
    .all();
  if (!removals.length) return ready;
  const held = new Set(removals.map((row) => String(row.bot)));
  const task = db.prepare("SELECT bot_id FROM tasks WHERE id = ?");
  return ready.filter(
    (effect) => effect.kind !== "turn.start" || !held.has(String(task.get(effect.taskId)?.bot_id)),
  );
}

export function hasUnsettled(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT 1 FROM effects WHERE status IN ('pending', 'running')").get();
  return row !== undefined;
}

/** Marks the effect running and counts the attempt; returns it as claimed. */
export function claim(db: DatabaseSync, effectId: string, now: number): Effect | undefined {
  const row = db
    .prepare(
      `UPDATE effects SET status = 'running', attempt_count = attempt_count + 1, updated_at = ?
       WHERE effect_id = ? AND status = 'pending' RETURNING *`,
    )
    .get(now, effectId);
  return row === undefined ? undefined : toEffect(row);
}

/** A settled effect keeps its kind and outcome; its payload is cleared in the same write. */
export function settle(
  db: DatabaseSync,
  effectId: string,
  status: "succeeded" | "failed",
  now: number,
  error: string | null = null,
): void {
  db.prepare(
    `UPDATE effects SET status = ?, completed_at = ?, updated_at = ?, last_error = ?,
       payload_json = '{}'
     WHERE effect_id = ? AND status = 'running'`,
  ).run(status, now, now, error, effectId);
}

/**
 * Cancels the unsettled effects of the tasks `tasks` selects (SQL over one `?`, given as `value`):
 * those in a task's lane and those that name it only in their payload. Their payloads are cleared
 * in the same write.
 */
export function cancelTaskEffects(
  db: DatabaseSync,
  tasks: string,
  value: string,
  now: number,
  why: string,
): void {
  db.prepare(
    `UPDATE effects SET status = 'cancelled', payload_json = '{}', completed_at = ?,
       updated_at = ?, last_error = ?
     WHERE status IN ('pending', 'running')
       AND (task_id IN (${tasks}) OR json_extract(payload_json, '$.taskId') IN (${tasks}))`,
  ).run(now, now, why, value, value);
}

/** Back to pending after a failed attempt, or failed once the attempts are spent. `effect` is as claimed. */
export function retryOrFail(db: DatabaseSync, effect: Effect, now: number, error: string): void {
  const attempts = effect.attemptCount;
  if (attempts >= MAX_ATTEMPTS) return settle(db, effect.effectId, "failed", now, error);
  db.prepare(
    `UPDATE effects SET status = 'pending', available_at = ?, updated_at = ?, last_error = ?
     WHERE effect_id = ? AND status = 'running'`,
  ).run(now + RETRY_BASE_MS * 2 ** (attempts - 1), now, error, effect.effectId);
}

/** Back to pending, due now, as if it had not been tried: its work waits for the next start. */
export function putBack(db: DatabaseSync, effectId: string, now: number): void {
  db.prepare(
    `UPDATE effects SET status = 'pending', attempt_count = attempt_count - 1, available_at = ?,
       updated_at = ?
     WHERE effect_id = ? AND status = 'running'`,
  ).run(now, now, effectId);
}

/**
 * At start: what was running when the last process ended is cancelled if it died with it, failed
 * if it has used its attempts, else run again. A turn's start that waited is due.
 */
export function recoverRunning(db: DatabaseSync, now: number): void {
  db.prepare(
    `UPDATE effects SET status = 'cancelled', completed_at = ?, updated_at = ?,
       last_error = 'The agent process ended before it finished.', payload_json = '{}'
     WHERE status = 'running' AND dies_with_agent = 1`,
  ).run(now, now);
  db.prepare(
    `UPDATE effects SET status = 'failed', completed_at = ?, updated_at = ?,
       last_error = COALESCE(last_error, 'The process ended during each of its attempts.'),
       payload_json = '{}'
     WHERE status = 'running' AND attempt_count >= ?`,
  ).run(now, now, MAX_ATTEMPTS);
  db.prepare(
    `UPDATE effects SET status = 'pending', available_at = ?, updated_at = ?
     WHERE status = 'running'`,
  ).run(now, now);
  // What waited after an agent program's end (`PROGRAM_ENDED_WAIT_MS`) waited for this start.
  db.prepare(
    `UPDATE effects SET available_at = ?, updated_at = ?
     WHERE kind = 'turn.start' AND status = 'pending' AND available_at > ?`,
  ).run(now, now, now);
}
