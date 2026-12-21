// Routines as the gateway returns them (docs/decisions.md, "Routines: what the gateway
// returns"), and the client applying the `cron` event it sends.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyCronEvent,
  MAX_SHOWN_RUNS,
  parseRoutine,
  parseRun,
  type RoutineRuns,
  withOlderRuns,
} from "../src/routines.ts";

const JOB = "b848f781-dd42-4069-ba05-d104990bec2c";
const SESSION = `agent:marlow:cron:${JOB}:run:eca6999e`;

const job = (overrides: Record<string, unknown> = {}, state: Record<string, unknown> = {}) => ({
  id: JOB,
  agentId: "marlow",
  name: "Morning digest",
  enabled: true,
  schedule: { kind: "cron", expr: "0 8 * * 1-5", tz: "America/New_York" },
  sessionTarget: "isolated",
  wakeMode: "now",
  payload: { kind: "agentTurn", message: "Summarise yesterday's notes.", toolsAllow: ["*"] },
  delivery: { mode: "none" },
  state: { nextRunAtMs: 1_795_093_200_000, ...state },
  updatedAtMs: 1_795_045_912_086,
  ...overrides,
});
const heartbeat = {
  id: "d01dee63",
  declarationKey: "heartbeat:main",
  agentId: "main",
  name: "heartbeat-main",
  enabled: true,
  schedule: { kind: "every", everyMs: 1_800_000 },
  sessionTarget: "main",
  payload: { kind: "heartbeat" },
  state: { nextRunAtMs: 1 },
};
const runEntry = (runAtMs: number, extra: Record<string, unknown> = {}) => ({
  ts: runAtMs + 1815,
  jobId: JOB,
  action: "finished",
  status: "ok",
  completionStatus: "succeeded",
  summary: "Done.",
  runId: `manual:${JOB}:${runAtMs}:1`,
  runAtMs,
  durationMs: 1815,
  model: "dev-1",
  provider: "scripted",
  usage: { input_tokens: 360, output_tokens: 240, total_tokens: 600 },
  sessionKey: SESSION,
  jobName: "Morning digest",
  ...extra,
});

describe("F-191: the routine list", () => {
  it("reads a job as the gateway gave it: schedule, zone, instruction, where it runs and its results", () => {
    expect(parseRoutine(job())).toMatchObject({
      botId: "marlow",
      schedule: { kind: "cron", expr: "0 8 * * 1-5", tz: "America/New_York" },
      payload: "agentTurn",
      text: "Summarise yesterday's notes.",
      target: "isolated",
      delivery: "none",
    });
    // No delivery is the gateway's default, which announces (observed: `{mode: "announce"}`).
    expect(parseRoutine(job({ delivery: undefined }))?.delivery).toBe("announce");
    expect(
      parseRoutine(
        job({ sessionTarget: "main", payload: { kind: "systemEvent", text: "Stretch break" } }),
      ),
    ).toMatchObject({ payload: "systemEvent", text: "Stretch break", target: "main" });
    expect(parseRoutine(heartbeat)).toBeNull();
  });

  it("offers a copy after a deletion only when recovery can write the job again (F-189)", () => {
    expect(parseRoutine(job())?.canRecreate).toBe(true);
    // The gateway anchors every new every-job; the copy carries the phase (below).
    expect(
      parseRoutine(job({ schedule: { kind: "every", everyMs: 3_600_000, anchorMs: 60_000 } }))
        ?.canRecreate,
    ).toBe(true);
    const oneShot = job({
      schedule: { kind: "at", at: "2035-01-01T14:00:00.000Z" },
      deleteAfterRun: true,
      state: {},
    });
    expect(parseRoutine(oneShot)?.canRecreate).toBe(true);
    // A paused routine must not come back running: cron.add takes no enabled.
    expect(parseRoutine(job({ enabled: false }))?.canRecreate).toBe(false);
    // The form writes wakeMode now alone.
    expect(parseRoutine(job({ wakeMode: "next-heartbeat" }))?.canRecreate).toBe(false);
    // The gateway defaults a new one-shot to deleting itself.
    expect(parseRoutine({ ...oneShot, deleteAfterRun: false })?.canRecreate).toBe(false);
  });
});

describe("F-024: the list stays true when events and reads cross", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses the gateway's finish fields when the event has no job snapshot", () => {
    const current = parseRoutine(job({}, { runningAtMs: 20, lastRunStatus: "ok" }))!;
    const finished = applyCronEvent([current], {
      jobId: JOB,
      action: "finished",
      runAtMs: 20,
      durationMs: 5,
      status: "error",
      error: "The job failed.",
      nextRunAtMs: 50,
    });
    expect(finished[0]).toMatchObject({
      runningAt: null,
      lastRunAt: 20,
      lastEndedAt: 25,
      lastStatus: "error",
      lastError: "The job failed.",
      nextRunAt: 50,
    });
  });

  it("an older finish does not clear a newer start, and a start older than the last run marks nothing", () => {
    const running = applyCronEvent([parseRoutine(job({}, { lastRunAtMs: 10 }))!], {
      jobId: JOB,
      action: "started",
      job: job({}, { runningAtMs: 20, lastRunAtMs: 10 }),
      runAtMs: 20,
    });
    expect(running[0]!.runningAt).toBe(20);
    const late = applyCronEvent(running, {
      jobId: JOB,
      action: "finished",
      job: job({}, { lastRunAtMs: 10 }),
      runAtMs: 10,
      status: "ok",
    });
    expect(late).toBe(running);
    const stale = applyCronEvent([parseRoutine(job({}, { lastRunAtMs: 30 }))!], {
      jobId: JOB,
      action: "started",
      job: job({}, { runningAtMs: 20 }),
      runAtMs: 20,
    });
    expect(stale[0]!.runningAt).toBeNull();
  });

  it("a finish never brings back a routine removed while it ran, and an older start or finish replaces nothing newer", () => {
    const listed = [parseRoutine(job({}, { runningAtMs: 20, lastRunAtMs: 10 }))!];
    const gone = applyCronEvent(listed, { jobId: JOB, action: "removed" });
    // OpenClaw finishes a run whose job was removed while it ran, with that job's snapshot.
    expect(
      applyCronEvent(gone, {
        jobId: JOB,
        action: "finished",
        job: job({}, { lastRunAtMs: 20, lastRunStatus: "ok" }),
        runAtMs: 20,
        status: "ok",
      }),
    ).toEqual([]);
    const done = [parseRoutine(job({}, { lastRunAtMs: 30, lastRunStatus: "ok" }))!];
    expect(
      applyCronEvent(done, {
        jobId: JOB,
        action: "finished",
        job: job({}, { lastRunAtMs: 20, lastRunStatus: "error" }),
        runAtMs: 20,
        status: "error",
      }),
    ).toBe(done);
    const running = [parseRoutine(job({}, { runningAtMs: 40, lastRunAtMs: 30 }))!];
    expect(
      applyCronEvent(running, {
        jobId: JOB,
        action: "started",
        job: job({}, { runningAtMs: 35, lastRunAtMs: 30 }),
        runAtMs: 35,
      }),
    ).toBe(running);
  });
});

describe("the cron event", () => {
  const list = [parseRoutine(job())!];
  it("added puts the new routine in the list", () => {
    const next = applyCronEvent(list, {
      jobId: "new",
      action: "added",
      job: job({ id: "new", name: "Plan the week" }),
    });
    expect(next.map((r) => r.name)).toEqual(["Morning digest", "Plan the week"]);
  });
  it("updated replaces it with the job the event carries", () => {
    const next = applyCronEvent(list, {
      jobId: JOB,
      action: "updated",
      job: job({ enabled: false }),
    });
    expect(next[0]!.enabled).toBe(false);
  });
  it("F-024: started marks it running from the event's runAtMs, and finished clears that with its last run", () => {
    const started = applyCronEvent(list, {
      jobId: JOB,
      action: "started",
      job: job({}, { runningAtMs: 1_795_045_912_353 }),
      runAtMs: 1_795_045_912_353,
    });
    expect(started[0]!.runningAt).toBe(1_795_045_912_353);
    const finished = applyCronEvent(started, {
      jobId: JOB,
      action: "finished",
      job: job({}, { lastRunAtMs: 1_795_045_912_353, lastRunStatus: "ok" }),
      status: "ok",
    });
    expect(finished[0]).toMatchObject({
      runningAt: null,
      lastStatus: "ok",
      lastRunAt: 1_795_045_912_353,
    });
  });
  it("removed takes it out", () => {
    expect(applyCronEvent(list, { jobId: JOB, action: "removed" })).toEqual([]);
  });
  it("a check-in job's events change nothing", () => {
    expect(
      applyCronEvent(list, { jobId: heartbeat.id, action: "started", job: heartbeat, runAtMs: 1 }),
    ).toBe(list);
  });
});
describe("F-355: a routine's runs", () => {
  it(`offer no older page past ${MAX_SHOWN_RUNS} runs shown`, () => {
    const page = (from: number, count: number, nextOffset: number | null): RoutineRuns => ({
      runs: Array.from({ length: count }, (_, index) =>
        parseRun(runEntry(10_000_000 - from - index, { runId: `r${from + index}` }))!,
      ),
      nextOffset,
    });
    const shown = withOlderRuns(
      page(0, MAX_SHOWN_RUNS - 10, MAX_SHOWN_RUNS - 10),
      page(MAX_SHOWN_RUNS - 10, 20, MAX_SHOWN_RUNS + 10),
    );
    expect(shown.runs).toHaveLength(MAX_SHOWN_RUNS);
    expect(shown.nextOffset).toBeNull();
  });
});
