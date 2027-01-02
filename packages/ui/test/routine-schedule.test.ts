import type { Routine } from "@clawtrate/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cadenceWords } from "../src/brief/Repeat.tsx";
import {
  fullWhen,
  frequent,
  hasOccurrence,
  missedRunWords,
  occurrences,
  runOutcome,
  scheduleWords,
  wallMinutes,
  when,
  zonedTime,
  zoneCity,
  zoneWords,
} from "../src/routines/schedule.ts";

const NY = "America/New_York";
// The person is in New York too, whichever zone the computer running this is in.
beforeEach(() => {
  vi.stubEnv("TZ", NY);
  return () => void vi.unstubAllEnvs();
});
// Wed Nov 18 2026, 10:00 AM in New York.
const NOW = zonedTime(2026, 11, 18, 10, 0, NY);
const schedule = (over: Partial<Routine["schedule"]>): Routine["schedule"] => ({
  kind: "cron",
  expr: null,
  tz: null,
  everyMs: null,
  at: null,
  name: null,
  ...over,
});
const routine = (over: Partial<Routine> = {}): Routine => ({
  id: "r",
  botId: "marlow",
  name: "Morning digest",
  enabled: true,
  schedule: schedule({ expr: "0 8 * * 1-5", tz: NY }),
  payload: "agentTurn",
  text: "",
  textCut: false,
  target: "isolated",
  delivery: "none",
  deliveryChannel: null,
  nextRunAt: zonedTime(2026, 11, 19, 8, 0, NY),
  lastRunAt: null,
  lastStatus: null,
  lastError: null,
  runningAt: null,
  deleteAfterRun: false,
  gated: false,
  updatedAt: null,
  ...over,
});

it("#3612: the day of a missed run follows the routine's calendar across the clock change", () => {
  const line = {
    kind: "routine-missed",
    routineId: "garden",
    name: "Water the seedlings",
    timeZone: NY,
    dueAt: Date.parse("2026-11-01T04:30Z"),
    wallAt: Date.parse("2026-11-01T00:30Z"),
  } as const;
  // The short day in March still crosses midnight.
  expect(
    missedRunWords(
      { ...line, dueAt: Date.parse("2026-03-08T05:30Z"), wallAt: Date.parse("2026-03-08T00:30Z") },
      Date.parse("2026-03-09T04:10Z"),
      "Studio was away",
    ),
  ).toBe("“Water the seedlings” didn't run yesterday: Studio was away at 12:30 AM.");
  // Just over 24 hours later, it is still Sunday in New York.
  expect(missedRunWords(line, Date.parse("2026-11-02T04:50Z"), "Studio was away")).toBe(
    "“Water the seedlings” didn't run today: Studio was away at 12:30 AM.",
  );
  expect(missedRunWords(line, Date.parse("2026-11-02T05:00Z"), "Studio was away")).toBe(
    "“Water the seedlings” didn't run yesterday: Studio was away at 12:30 AM.",
  );
});

it("#6703: the line for several missed days says from which to which, and how many", () => {
  const line = {
    kind: "routine-missed",
    ...{ routineId: "shelf", name: "Shelf count", timeZone: "UTC" },
    ...{ dueAt: Date.parse("2026-12-10T08:15Z"), wallAt: Date.parse("2026-12-10T08:15Z") },
  } as const;
  const words = (since: string, days: number, now = "2026-12-10T18:00Z") =>
    missedRunWords(
      { ...line, sinceWallAt: Date.parse(since), days },
      Date.parse(now),
      "this Mac was asleep",
    );
  expect(words("2026-12-08T08:15Z", 3)).toBe(
    "“Shelf count” didn't run Tue to Thu (3 days): this Mac was asleep.",
  );
  // A week back or more, a weekday alone would be another day's.
  expect(words("2026-12-02T08:15Z", 7)).toBe(
    "“Shelf count” didn't run Dec 2 to Dec 10 (7 days): this Mac was asleep.",
  );
  expect(words("2026-12-08T08:15Z", 3, "2026-12-20T18:00Z")).toBe(
    "“Shelf count” didn't run Dec 8 to Dec 10 (3 days): this Mac was asleep.",
  );
  // Twice on one day: no one time of it.
  expect(words("2026-12-10T06:15Z", 1)).toBe(
    "“Shelf count” didn't run today: this Mac was asleep.",
  );
});

describe("F-191: a schedule in words", () => {
  it("names the common cron schedules and shows any other as written", () => {
    expect(scheduleWords(schedule({ expr: "0 8 * * 1-5", tz: NY }))).toEqual({
      text: "Weekdays at 8:00 AM",
      written: false,
    });
    expect(scheduleWords(schedule({ expr: "30 3 * * *" })).text).toBe("Every day at 3:30 AM");
    expect(scheduleWords(schedule({ expr: "0 17 * * 0" })).text).toBe("Sundays at 5:00 PM");
    expect(scheduleWords(schedule({ expr: "0 9 * * 1,4" })).text).toBe(
      "Mondays and Thursdays at 9:00 AM",
    );
    expect(scheduleWords(schedule({ expr: "0 9 1 * *" }))).toEqual({
      text: "0 9 1 * *",
      written: true,
    });
  });
  it("says repeating and one-off schedules, and the zone each is in", () => {
    expect(scheduleWords(schedule({ kind: "every", everyMs: 1_800_000 })).text).toBe(
      "Every 30 minutes",
    );
    expect(scheduleWords(schedule({ kind: "every", everyMs: 7_200_000 })).text).toBe(
      "Every 2 hours",
    );
    const once = schedule({ kind: "at", at: new Date(2035, 0, 1, 9).toISOString() });
    expect(scheduleWords(once).text).toBe("Once, Jan 1, 2035 at 9:00 AM");
    expect(zoneWords(schedule({ expr: "0 8 * * *", tz: NY }))).toBe("New York");
    expect(zoneWords(schedule({ expr: "0 8 * * *" }))).toBe("gateway's time");
    expect(zoneWords(once)).toBe(zoneCity(Intl.DateTimeFormat().resolvedOptions().timeZone));
    expect(zoneWords(schedule({ kind: "every", everyMs: 60_000 }))).toBe("");
  });
});

it("#7753: a schedule inside a brief's sentence keeps the capital of a day's name alone", () => {
  const said = (expr: string) => cadenceWords(routine({ schedule: schedule({ expr, tz: NY }) }));
  expect(said("0 17 * * 3")).toBe("Wednesdays at 5:00 PM");
  expect(said("0 9 * * 1,4")).toMatch(/^Mon.+Thu.+ at 9:00 AM$/u);
  expect(said("0 8 * * 1-5")).toBe("weekdays at 8:00 AM");
  expect(said("0 8 * * 0,6")).toBe("weekends at 8:00 AM");
  expect(said("30 3 * * *")).toBe("every day at 3:30 AM");
});

describe("F-353: times in a zone", () => {
  it("say the day relative to now in that zone", () => {
    const next = zonedTime(2026, 11, 19, 8, 0, NY);
    expect(when(next, NOW, NY)).toBe("tomorrow 8:00 AM");
    expect(fullWhen(next, NOW, NY)).toBe("Tomorrow, Thu Nov 19, 8:00 AM");
    // The same instant in Berlin is 2:00 PM.
    expect(when(next, NOW, "Europe/Berlin")).toBe("tomorrow 2:00 PM");
    expect(when(zonedTime(2026, 11, 20, 9, 0, NY), NOW, NY)).toBe("Fri 9:00 AM");
  });
  it("cross a daylight-saving change at the wall-clock time", () => {
    // New York leaves daylight time on Nov 1, 2026: 8:00 AM is 12:00 UTC before and 13:00 after.
    expect(new Date(zonedTime(2026, 10, 30, 8, 0, NY)).toISOString()).toBe(
      "2026-10-30T12:00:00.000Z",
    );
    expect(new Date(zonedTime(2026, 11, 2, 8, 0, NY)).toISOString()).toBe(
      "2026-11-02T13:00:00.000Z",
    );
  });
});

it("#6513: neither a calendar time nor a daily band predicts a skipped next run", () => {
  const skipAt = zonedTime(2026, 11, 19, 8, 0, NY);
  for (const [plan, step] of [
    [schedule({ expr: "0 8 * * *", tz: NY }), 86_400_000],
    [schedule({ kind: "every", everyMs: 3_600_000 }), 3_600_000],
  ] as const) {
    const job = routine({ schedule: plan, nextRunAt: skipAt, skipAt });
    const following = skipAt + step;
    expect(occurrences(job, NOW, following + 1, true)).toEqual([following]);
    expect(hasOccurrence(job, NOW, following, true)).toBe(false);
    expect(hasOccurrence(job, NOW, following + 1, true)).toBe(true);
  }
});

it("#6513: the engine calendar leaves out a skipped cron time after the clock goes back", () => {
  const skipAt = zonedTime(2026, 11, 20, 8, 0, NY);
  const daily = routine({ schedule: schedule({ expr: "0 8 * * *", tz: NY }), skipAt });
  const tomorrow = zonedTime(2026, 11, 21, 8, 0, NY);
  expect(occurrences(daily, NOW, tomorrow + 1, true)).toEqual([daily.nextRunAt, tomorrow]);
  expect(hasOccurrence(daily, skipAt, tomorrow, true)).toBe(false);
  expect(hasOccurrence(daily, skipAt, tomorrow + 1, true)).toBe(true);
});

describe("F-197: occurrences", () => {
  const week = [NOW, NOW + 7 * 86_400_000] as const;
  it("follow the cron schedule in the routine's zone", () => {
    const times = occurrences(routine(), ...week).map((ms) => when(ms, NOW, NY));
    expect(times).toEqual([
      "tomorrow 8:00 AM",
      "Fri 8:00 AM",
      "Mon 8:00 AM",
      "Tue 8:00 AM",
      "Nov 25 8:00 AM",
    ]);
  });
  it("step a repeating schedule from its next run, and leave a paused routine out", () => {
    const every = routine({
      schedule: schedule({ kind: "every", everyMs: 30 * 60_000 }),
      nextRunAt: NOW + 10 * 60_000,
    });
    expect(occurrences(every, NOW, NOW + 3_600_000)).toEqual([NOW + 600_000, NOW + 2_400_000]);
    expect(frequent(every)).toBe(true);
    expect(frequent(routine())).toBe(false);
    expect(occurrences(routine({ enabled: false }), ...week)).toEqual([]);
  });
  it("#6513: leave out a skipped time that comes after the next run", () => {
    const skipAt = zonedTime(2026, 11, 20, 8, 0, NY);
    const daily = { schedule: schedule({ expr: "0 8 * * *", tz: NY }), skipAt };
    const steps = { schedule: schedule({ kind: "every", everyMs: 86_400_000 }), skipAt };
    for (const over of [daily, steps]) {
      const skipped = routine(over);
      const days = [19, 20, 21].map((day) => zonedTime(2026, 11, day, 0, 0, NY));
      expect(occurrences(skipped, days[0]!, days[2]! + 86_400_000)).toEqual([
        skipped.nextRunAt,
        zonedTime(2026, 11, 21, 8, 0, NY),
      ]);
      expect(hasOccurrence(skipped, days[1]!, days[2]!)).toBe(false);
      expect(hasOccurrence(skipped, days[1]!, days[2]! + 86_400_000)).toBe(true);
    }
  });
  // The expected instants are what OpenClaw 2026.10.6's own scheduler
  // (`computeNextRunAtMs`, croner) returned for these schedules, one after another.
  const iso = (times: number[]) => times.map((ms) => new Date(ms).toISOString());
  it.each(["0 0 ? * MON", "0 0 1 * ?"])("treats a question mark as all days in %s", (expr) => {
    const daily = routine({
      schedule: schedule({ expr, tz: NY }),
      nextRunAt: Date.parse("2027-03-13T05:00:00Z"),
    });
    expect(
      iso(
        occurrences(daily, Date.parse("2027-03-13T00:00:00Z"), Date.parse("2027-03-16T00:00:00Z")),
      ),
    ).toEqual(["2027-03-13T05:00:00.000Z", "2027-03-14T05:00:00.000Z", "2027-03-15T04:00:00.000Z"]);
  });
  it("leave out a time the clocks skip that day, as the gateway does", () => {
    const daily = routine({
      schedule: schedule({ expr: "30 2 * * *", tz: NY }),
      nextRunAt: Date.parse("2027-03-13T07:30:00Z"),
    });
    expect(
      iso(
        occurrences(daily, Date.parse("2027-03-13T00:00:00Z"), Date.parse("2027-03-17T00:00:00Z")),
      ),
    ).toEqual(["2027-03-13T07:30:00.000Z", "2027-03-15T06:30:00.000Z", "2027-03-16T06:30:00.000Z"]);
    expect(
      hasOccurrence(daily, zonedTime(2027, 3, 14, 0, 0, NY), zonedTime(2027, 3, 15, 0, 0, NY)),
    ).toBe(false);
  });
  it("lists distinct instants in order when spring wall times overlap", () => {
    const overlapping = routine({
      schedule: schedule({ expr: "0,30 1,2,3 14 3 *", tz: NY }),
      nextRunAt: Date.parse("2027-03-14T06:00:00Z"),
    });
    expect(iso(occurrences(overlapping, overlapping.nextRunAt!, Date.parse("2027-03-15")))).toEqual(
      [
        "2027-03-14T06:00:00.000Z",
        "2027-03-14T06:30:00.000Z",
        "2027-03-14T07:00:00.000Z",
        "2027-03-14T07:30:00.000Z",
      ],
    );
  });
  it("run a time the clock passes twice (fall back) once, the first time, as the gateway does", () => {
    const daily = routine({
      schedule: schedule({ expr: "30 1 * * *", tz: NY }),
      nextRunAt: Date.parse("2026-10-31T05:30:00Z"),
    });
    expect(
      iso(
        occurrences(daily, Date.parse("2026-10-31T00:00:00Z"), Date.parse("2026-11-03T00:00:00Z")),
      ),
    ).toEqual(["2026-10-31T05:30:00.000Z", "2026-11-01T05:30:00.000Z", "2026-11-02T06:30:00.000Z"]);
    const halfHours = routine({
      schedule: schedule({ expr: "*/30 1-2 * * *", tz: NY }),
      nextRunAt: Date.parse("2026-11-01T05:00:00Z"),
    });
    expect(
      iso(
        occurrences(
          halfHours,
          Date.parse("2026-11-01T04:10:00Z"),
          Date.parse("2026-11-01T12:00:00Z"),
        ),
      ),
    ).toEqual([
      "2026-11-01T05:00:00.000Z",
      "2026-11-01T05:30:00.000Z",
      "2026-11-01T07:00:00.000Z",
      "2026-11-01T07:30:00.000Z",
    ]);
  });
  it("start at the gateway's next run, even when it is a few minutes after the written time", () => {
    const staggered = routine({ nextRunAt: zonedTime(2026, 11, 19, 8, 3, NY) });
    expect(
      occurrences(staggered, ...week)
        .map((ms) => when(ms, NOW, NY))
        .slice(0, 2),
    ).toEqual(["tomorrow 8:03 AM", "Fri 8:00 AM"]);
    expect(occurrences(routine({ nextRunAt: null }), ...week)).toEqual([]);
  });
  it("sit on the day's hour scale by the wall clock, also on a day of 23 hours", () => {
    // Sun Mar 8 2026 in New York: 8:00 AM is seven hours after midnight, drawn at eight.
    const eight = zonedTime(2026, 3, 8, 8, 0, NY);
    expect(wallMinutes(eight, NY)).toBe(8 * 60);
  });
  it("draw a schedule it cannot compute only at its next run", () => {
    const zoneless = routine({ schedule: schedule({ expr: "0 8 * * *" }) });
    expect(occurrences(zoneless, ...week)).toEqual([zoneless.nextRunAt]);
    const gated = routine({ gated: true });
    expect(occurrences(gated, ...week)).toEqual([gated.nextRunAt]);
  });
});

describe("F-190: a run's outcome", () => {
  const run = {
    jobId: "r",
    runId: "x",
    runAt: NOW,
    status: "ok" as const,
    completion: "succeeded" as const,
    error: null,
    summary: null,
    durationMs: 2_600,
    model: null,
    provider: null,
    inputTokens: null,
    outputTokens: null,
    totalTokens: 200,
    sessionKey: null,
    manual: false,
  };
  it("reads as the design words it", () => {
    expect(runOutcome(run)).toEqual({ text: "Succeeded · 2.6 s · 200 tokens", mark: null });
    expect(runOutcome({ ...run, status: "error", error: "Channel is required.\nmore" })).toEqual({
      text: "Failed: Channel is required.",
      mark: "failed",
    });
    expect(runOutcome({ ...run, status: "skipped" })).toEqual({ text: "Skipped", mark: "stopped" });
    expect(runOutcome({ ...run, completion: "failed" }).text).toBe(
      "Ran, but its result wasn't delivered",
    );
  });
});

it("#3612: a week ago is a weekday and older misses use the date", () => {
  const line = {
    kind: "routine-missed",
    routineId: "a",
    name: "A_B",
    dueAt: Date.UTC(2026, 11, 12, 12, 30),
    wallAt: Date.UTC(2026, 11, 12, 7, 30),
    timeZone: NY,
  } as const;
  expect(missedRunWords(line, Date.UTC(2026, 11, 19, 12), "Studio was away")).toBe(
    "“A_B” didn't run Saturday: Studio was away at 7:30 AM.",
  );
  expect(missedRunWords(line, Date.UTC(2026, 11, 20, 12), "Studio was away")).toBe(
    "“A_B” didn't run Dec 12: Studio was away at 7:30 AM.",
  );
});

it("#3612: an unknown zone or unreadable instant uses the recorded local date and time", () => {
  const line = {
    kind: "routine-missed",
    routineId: "a",
    name: "A_B",
    dueAt: Date.UTC(2026, 11, 12, 12, 30),
    wallAt: Date.UTC(2026, 11, 12, 7, 30),
    timeZone: "Unknown/Zone",
  } as const;
  const now = Date.UTC(2026, 11, 13, 12);
  const words = "“A_B” didn't run Dec 12: Studio was away at 7:30 AM.";
  expect(missedRunWords(line, now, "Studio was away")).toBe(words);
  expect(missedRunWords({ ...line, dueAt: null, timeZone: NY }, now, "Studio was away")).toBe(
    "“A_B” didn't run yesterday: Studio was away at 7:30 AM.",
  );
});

it("#3612: the engine's recorded day and clock win when the viewer's zone rules disagree", () => {
  const line = {
    kind: "routine-missed",
    routineId: "c1",
    name: "A_B",
    timeZone: NY,
    dueAt: Date.UTC(2026, 11, 17, 4, 30),
    wallAt: Date.UTC(2026, 11, 17, 0, 30),
  } as const;
  expect(missedRunWords(line, Date.UTC(2026, 11, 18, 12), "Studio was away")).toBe(
    "“A_B” didn't run yesterday: Studio was away at 12:30 AM.",
  );
});
