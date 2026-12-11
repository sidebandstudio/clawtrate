// Schedules from the shared database's `cron_jobs`: the jobs of the store OpenClaw runs that send
// the bot a message at a time, on an interval or on a cron expression. Every other job is
// reported with its kind, when the kind is one OpenClaw defines.
// The kind inference and number rules follow OpenClaw's src/cron/schedule-identity.ts and
// src/cron/stagger.ts; the store choice follows src/cron/store/paths.ts (commit 82cdef4).
import type { DatabaseSync } from "node:sqlite";
import { isAbsolute, join, resolve } from "node:path";
import { normalizeAgentId } from "./agent-id.ts";
import { WHY } from "./files.ts";
import type { OpenClawSchedule, OpenClawScheduleWhen, Skipped } from "./types.ts";

const SCHEDULE_KINDS = new Set([
  "at",
  "every",
  "cron",
  "on-exit",
  "stream",
  "event",
  "sandbox-stream",
]);
const PAYLOAD_KINDS = new Set([
  "systemEvent",
  "agentTurn",
  "command",
  "script",
  "accessAgentTurn",
  "operatorScript",
  "pluginCommand",
]);
const MAX_DATE_MS = 8.64e15;
const UNKNOWN = "unknown kind";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/** A whole number of milliseconds, given as a number or a number in a string. */
function millis(value: unknown, min = -MAX_DATE_MS): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\s*-?\d+\s*$/.test(value)
        ? Number(value)
        : NaN;
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= MAX_DATE_MS
    ? parsed
    : undefined;
}

function when(schedule: unknown): OpenClawScheduleWhen | string {
  if (typeof schedule === "string") return "a schedule in an older form";
  const fields = record(schedule);
  const raw = text(fields.kind)?.toLowerCase();
  const at = text(fields.at);
  const everyMs = millis(fields.everyMs);
  const anchorMs = millis(fields.anchorMs);
  const expr = text(fields.expr);
  const tz = text(fields.tz);
  const staggerMs = millis(fields.staggerMs, 0);
  if (raw && raw !== "at" && raw !== "every" && raw !== "cron") {
    return SCHEDULE_KINDS.has(raw) ? `schedule kind ${raw}` : UNKNOWN;
  }
  // An older job may have no kind: OpenClaw infers it from its fields.
  const kind = raw ?? (at ? "at" : everyMs !== undefined ? "every" : expr ? "cron" : undefined);
  if (kind === "at" && at) return { kind, at };
  if (kind === "every" && everyMs !== undefined && everyMs >= 1) {
    return { kind, everyMs, ...(anchorMs === undefined ? {} : { anchorMs }) };
  }
  if (kind === "cron" && expr) {
    return { kind, expr, ...(tz ? { tz } : {}), ...(staggerMs === undefined ? {} : { staggerMs }) };
  }
  return UNKNOWN;
}

export type StoreChoice = {
  /** `cron.store` from openclaw.json. */
  configured?: string;
  /** The person's home folder, for a store named with `~`. */
  userHome?: string;
};

/** The store OpenClaw runs, or undefined while OpenClaw has paused schedules until one is chosen. */
function liveStore(db: DatabaseSync, dir: string, choice: StoreChoice): string | undefined {
  const machine = (key: string): { value?: unknown } | undefined => {
    const row = db
      .prepare("SELECT value_json FROM config_machine_state WHERE state_key = ?")
      .get(key);
    if (!row) return undefined;
    try {
      return { value: JSON.parse(String(row.value_json)) };
    } catch {
      return {};
    }
  };
  const selected = text(choice.configured) ?? text(machine("cron.store")?.value);
  const defaultPath = join(dir, "cron", "jobs.json");
  if (selected) {
    const path = selected.startsWith("~")
      ? choice.userHome && join(choice.userHome, selected.slice(1))
      : isAbsolute(selected)
        ? resolve(selected)
        : undefined;
    if (path !== defaultPath) return path;
  }
  const binding = machine("cron.defaultStoreKey");
  if (binding)
    return typeof binding.value === "string" && binding.value ? binding.value : undefined;
  const keys = db
    .prepare("SELECT DISTINCT store_key FROM cron_jobs")
    .all()
    .map((row) => String(row.store_key));
  return keys.length === 0 || keys.includes(defaultPath) ? defaultPath : undefined;
}

export function readSchedules(
  db: DatabaseSync,
  dir: string,
  home: string,
  where: string,
  choice: StoreChoice,
  skipped: Skipped[],
): OpenClawSchedule[] {
  const schedules: OpenClawSchedule[] = [];
  const store = liveStore(db, dir, choice);
  const rows = db
    .prepare(
      `SELECT store_key, job_id, name, description, enabled, owner_agent_id, agent_id, job_json
         FROM cron_jobs ORDER BY store_key, sort_order, updated_at, job_id`,
    )
    .all();
  for (const row of rows) {
    const job = String(row.job_id);
    const name = String(row.name);
    const at = `${where} (${name})`;
    if (String(row.store_key) !== store) {
      const why =
        store === undefined
          ? "paused in OpenClaw until one store is chosen"
          : "in a store OpenClaw no longer runs";
      skipped.push({ what: "schedule", where: at, why });
      continue;
    }
    let definition: Record<string, unknown>;
    try {
      definition = record(JSON.parse(String(row.job_json)));
    } catch {
      skipped.push({ what: "schedule", where: at, why: WHY.unreadable });
      continue;
    }
    const owner = text(row.owner_agent_id) ?? text(row.agent_id) ?? text(definition.agentId);
    const agentId = owner === undefined ? undefined : normalizeAgentId(owner);
    // A kind that does not come over, counted for the bot it was for.
    const leave = (why: string) =>
      skipped.push({
        what: "schedule",
        where: at,
        why,
        left: "scheduleKinds",
        count: 1,
        ...(agentId === undefined ? {} : { bot: agentId }),
        name,
      });
    const schedule = when(definition.schedule);
    if (typeof schedule === "string") {
      leave(schedule);
      continue;
    }
    const payload = record(definition.payload);
    const kind = definition.pluginCommand !== undefined ? "pluginCommand" : payload.kind;
    const message =
      typeof payload.message === "string" && payload.message.trim() ? payload.message : undefined;
    if (kind !== "agentTurn" || !message) {
      const why =
        typeof kind === "string" && PAYLOAD_KINDS.has(kind) && kind !== "agentTurn"
          ? `job kind ${kind}`
          : UNKNOWN;
      leave(why);
      continue;
    }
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
