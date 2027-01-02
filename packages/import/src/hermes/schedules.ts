// Schedules from a profile's `cron/jobs.json`: the jobs that send the bot a prompt once, on an
// interval or on a cron expression. A job that runs a script or watches something is reported
// with its kind. The file's shapes, the job fields and when a job counts as on follow Hermes's
// cron/jobs.py. The job belongs to the profile whose folder holds the file.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WHY, findInside, isFile } from "../files.ts";
import type { OpenClawSchedule, OpenClawScheduleWhen, Skipped } from "../types.ts";
import { HERMES_WHY, record, text } from "./why.ts";

const MAX_JOBS_BYTES = 16 * 1024 * 1024;
/** Fields that make a job something other than a prompt to the bot, in the order they are named. */
const OTHER_KINDS = ["monitor_url", "monitor_script", "no_agent", "script"] as const;

/** `{"jobs": [...]}`, `{"jobs": {<id>: {...}}}`, or a bare list, as Hermes accepts them. */
function jobsOf(data: unknown): Record<string, unknown>[] {
  const isJob = (value: unknown) => Object.keys(record(value)).length > 0;
  if (Array.isArray(data)) return data.filter(isJob).map(record);
  const jobs = record(data).jobs;
  if (Array.isArray(jobs)) return jobs.filter(isJob).map(record);
  return Object.entries(record(jobs))
    .filter(([, value]) => isJob(value))
    .map(([key, value]) => ({ ...record(value), id: record(value).id || key }));
}

function when(schedule: unknown, tz: string | undefined): OpenClawScheduleWhen | string {
  if (typeof schedule === "string") return HERMES_WHY.olderSchedule;
  const fields = record(schedule);
  const runAt = text(fields.run_at);
  const expr = text(fields.expr);
  const minutes = fields.minutes;
  if (fields.kind === "once" && runAt) return { kind: "at", at: runAt };
  if (fields.kind === "interval" && Number.isSafeInteger(minutes) && Number(minutes) >= 1)
    return { kind: "every", everyMs: Number(minutes) * 60_000 };
  if (fields.kind === "cron" && expr) return { kind: "cron", expr, ...(tz ? { tz } : {}) };
  return HERMES_WHY.unknown;
}

export function readHermesSchedules(
  profile: string,
  owner: { home: string; agent: string },
  zone: string | undefined,
  skipped: Skipped[],
): OpenClawSchedule[] {
  const where = join(profile, "cron", "jobs.json");
  const found = findInside(profile, "cron/jobs.json");
  const unread = (why: string) => {
    skipped.push({ what: "schedules", where, why, left: "unreadableSchedules", count: 1 });
    return [];
  };
  if (!isFile(found)) {
    const why = "why" in found ? found.why : WHY.notFile;
    return why === WHY.missing ? [] : unread(why);
  }
  let data: unknown;
  try {
    if (found.stat.size > MAX_JOBS_BYTES) throw new Error("too large");
    data = JSON.parse(readFileSync(found.path, "utf8"));
  } catch {
    return unread(WHY.unreadable);
  }
  const schedules: OpenClawSchedule[] = [];
  for (const job of jobsOf(data)) {
    const read = scheduleOf(job, owner, zone);
    if (typeof read === "string") {
      const name = text(job.name) ?? text(job.id) ?? "a job with no id";
      skipped.push({
        what: "schedule",
        where: `${where} (${name})`,
        why: read,
        // One with no id isn't a job Hermes runs.
        ...(read === WHY.unreadable ? {} : { left: "scheduleKinds", count: 1 }),
      });
    } else schedules.push(read);
  }
  return schedules;
}

/** One job as a schedule, or why it does not come over; a cron runs in its own time zone, else `zone`. */
function scheduleOf(
  job: Record<string, unknown>,
  owner: { home: string; agent: string },
  zone: string | undefined,
): OpenClawSchedule | string {
  const id = text(job.id);
  if (id === undefined) return WHY.unreadable;
  const kind = OTHER_KINDS.find((field) => Boolean(job[field]));
  if (kind) return `job kind ${kind}`;
  const schedule = when(job.schedule, text(job.timezone) ?? zone);
  if (typeof schedule === "string") return schedule;
  if (typeof job.prompt !== "string" || !job.prompt.trim()) return HERMES_WHY.noPrompt;
  // Brought over, it would run for ever. A one-off always has a limit, of one run.
  if (schedule.kind !== "at" && Number(record(job.repeat).times) > 0) return HERMES_WHY.limitedRuns;
  const skills = (Array.isArray(job.skills) ? job.skills : [job.skill]).flatMap(
    (each) => text(each) ?? [],
  );
  // Hermes runs a job when `enabled` (on unless set) is truthy and the job is not paused.
  const state = text(job.state);
  const paused = state === "paused" || Boolean(job.paused_at);
  // A one-off is done when Hermes marked it `completed` (or `error`: only a recurring job recovers
  // from that), or when it has run and its time is past.
  const once = schedule.kind === "at";
  const finished =
    state === "completed" ||
    (once && state === "error") ||
    (once && Boolean(job.last_run_at) && Date.parse(schedule.at) <= Date.now());
  return {
    source: { home: owner.home, agent: owner.agent, job: id },
    agentId: owner.agent,
    name: text(job.name) ?? id,
    enabled: (job.enabled === undefined || Boolean(job.enabled)) && !paused && !finished,
    ...(finished ? { finished } : {}),
    when: schedule,
    // Hermes loads the job's skills into each run; a routine here names them to its bot.
    message:
      skills.length > 0
        ? `Use the ${skills.join(", ")} skill${skills.length > 1 ? "s" : ""}.\n\n${job.prompt}`
        : job.prompt,
  };
}
