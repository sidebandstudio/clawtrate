// Schedules from the shared database's `cron_jobs`: the ones that send the bot a message at a
// time, on an interval or on a cron expression. Every other job is reported with its kind.
import type { DatabaseSync } from "node:sqlite";
import { WHY } from "./files.ts";
import type { OpenClawSchedule, OpenClawScheduleWhen, Skipped } from "./types.ts";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

const count = (value: unknown): number | undefined =>
  Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined;

function when(schedule: unknown): OpenClawScheduleWhen | string {
  if (typeof schedule === "string") return "a schedule in an older form";
  const { kind, at, everyMs, anchorMs, expr, tz } = record(schedule);
  const every = count(everyMs);
  const anchor = count(anchorMs);
  const zone = text(tz);
  if (kind === "at" && text(at)) return { kind, at: at as string };
  if (kind === "every" && every)
    return { kind, everyMs: every, ...(anchor === undefined ? {} : { anchorMs: anchor }) };
  if (kind === "cron" && text(expr))
    return { kind, expr: (expr as string).trim(), ...(zone ? { tz: zone } : {}) };
  return `schedule kind ${typeof kind === "string" ? kind : "unknown"}`;
}

export function readSchedules(
  db: DatabaseSync,
  home: string,
  where: string,
  skipped: Skipped[],
): OpenClawSchedule[] {
  const schedules: OpenClawSchedule[] = [];
  let rows: Record<string, unknown>[];
  try {
    rows = db
      .prepare(
        `SELECT job_id, name, description, enabled, owner_agent_id, agent_id, job_json
           FROM cron_jobs ORDER BY store_key, sort_order, updated_at, job_id`,
      )
      .all();
  } catch {
    skipped.push({ what: "schedules", where, why: WHY.unreadable });
    return schedules;
  }
  for (const row of rows) {
    const job = String(row.job_id);
    const name = String(row.name);
    const at = `${where} (${name})`;
    let definition: Record<string, unknown>;
    try {
      definition = record(JSON.parse(String(row.job_json)));
    } catch {
      skipped.push({ what: "schedule", where: at, why: WHY.unreadable });
      continue;
    }
    const schedule = when(definition.schedule);
    const payload = record(definition.payload);
    const message = text(payload.message);
    if (typeof schedule === "string") {
      skipped.push({ what: "schedule", where: at, why: schedule });
      continue;
    }
    if (payload.kind !== "agentTurn" || definition.pluginCommand !== undefined || !message) {
      const kind = typeof payload.kind === "string" ? payload.kind : "unknown";
      skipped.push({ what: "schedule", where: at, why: `job kind ${kind}` });
      continue;
    }
    const agentId = text(row.owner_agent_id) ?? text(row.agent_id) ?? text(definition.agentId);
    const description = text(row.description);
    schedules.push({
      source: { home, job },
      ...(agentId === undefined ? {} : { agentId }),
      name,
      ...(description === undefined ? {} : { description }),
      enabled: Number(row.enabled) === 1,
      when: schedule,
      message,
    });
  }
  return schedules;
}
