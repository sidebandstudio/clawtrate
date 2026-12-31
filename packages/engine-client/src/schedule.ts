// A schedule as the engine keeps it, and as the app does: read by Routines and by a chat's own line.
import type { RoutineSchedule } from "@clawtrate/core";

export type Schedule =
  | { kind: "once"; at: number }
  | { kind: "every"; ms: number; anchor: number }
  | { kind: "cron"; expression: string; timeZone: string };

const NO_FIELDS = { expr: null, tz: null, everyMs: null, at: null, name: null };

/** `schedule` as the app keeps every routine's. */
export function scheduleOf(schedule: Schedule): RoutineSchedule {
  if (schedule.kind === "cron")
    return { ...NO_FIELDS, kind: "cron", expr: schedule.expression, tz: schedule.timeZone };
  if (schedule.kind === "every")
    return { ...NO_FIELDS, kind: "every", everyMs: schedule.ms, anchorMs: schedule.anchor };
  return { ...NO_FIELDS, kind: "at", at: new Date(schedule.at).toISOString() };
}
