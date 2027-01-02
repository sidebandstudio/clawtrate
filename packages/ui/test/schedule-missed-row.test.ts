// A routine's row under Routines → Schedule says that its last run was missed, or that today's is done.
import {
  initialState,
  type ClawtrateState,
  type ConnectionState,
  type MissedRun,
  type Routine,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { awayLine } from "../src/background-engine.ts";
import { rowLabel } from "../src/routines/Schedule.tsx";
import { missedRunWords } from "../src/routines/schedule.ts";
import { at, daily, inLondon, list, livesInNewYork, NOW } from "./schedule-harness.ts";

livesInNewYork();

describe("a missed run on its row", () => {
  const missed = daily({
    ...{ lastRunAt: NOW, lastStatus: "skipped", lastSkip: "missed" },
    ...{ lastDueAt: at("2026-11-16T13:15:00Z"), lastError: "Its time was missed." },
  });

  it("#6706: the row shows the missed time beside the next one, with a way to its runs", () => {
    const row = list([missed]);
    expect(row.time).toBe("8:15 AM");
    expect(row.text).toContain("Tomorrow");
    expect(row.text).toContain(
      "Didn't run today at 8:15 AM: this computer was away.".replace("'", "&#x27;"),
    );
    expect(row.labels).toContain("Runs and details for Daily report, Otto");
    expect(rowLabel(missed, "Otto", NOW)).toBe(
      "Daily report, Otto, Every day, next run tomorrow 8:15 AM, didn't run today at 8:15 AM",
    );
  });

  it("#8010: Schedule explains a skip on a disconnected computer even for a one-time reminder", () => {
    const away = daily({
      lastRunAt: NOW,
      lastStatus: "skipped",
      lastSkip: "away",
      lastError: "Studio wasn't connected.",
    });
    const paused = { ...away, enabled: false, nextRunAt: null };
    const once = daily({
      ...paused,
      schedule: { ...away.schedule, kind: "at", at: "2026-11-16T13:15:00Z", expr: null, tz: null },
    });
    for (const routine of [away, once]) {
      const row = list([routine]);
      expect(row.text).toContain("Last run skipped. Studio wasn&#x27;t connected.");
      expect(row.labels).toContain("Runs and details for Daily report, Otto");
      expect(rowLabel(routine, "Otto", NOW)).toContain("last run skipped. Studio wasn't connected");
    }
    const two = "Two computers had connected as Studio.";
    expect(list([{ ...away, lastError: two }]).text).toContain(two);
    expect(list([paused]).text).not.toContain("Last run skipped");
    expect(
      list([daily({ lastRunAt: NOW, lastStatus: "ok", lastTurn: "done" })]).text,
    ).not.toContain("Last run skipped");
  });

  it("#6700: a report that still waits when a later time is missed says both, also in the row's name", () => {
    const due = at("2026-11-15T13:15:00Z");
    const both: Routine = {
      ...missed,
      lastTurn: "running",
      waitsOn: "answer",
      waitsIn: "Shelf counts",
      waitsDue: due,
    };
    const wait = "Waiting for your answer in “Shelf counts”";
    const row = list([both]);
    expect(row.text).toContain(wait);
    expect(row.text).toContain("run today at 8:15 AM: ");
    const named = row.labels.find((label) => label.startsWith("Daily report, Otto,"))!;
    expect(named).toContain("didn't run today at 8:15 AM: this computer was away, due ");
    expect(named).toContain(wait.toLowerCase());
  });

  it("#6706: returning half an hour late distinguishes a miss from paused and completed reports", () => {
    const paused = daily({ id: "pause", name: "Paused report", enabled: false, nextRunAt: null });
    const done = daily({
      id: "done",
      name: "Finished report",
      lastRunAt: missed.lastDueAt!,
      lastEndedAt: missed.lastDueAt! + 20_000,
      lastStatus: "ok",
      lastTurn: "done",
    });
    const row = list([missed, paused, done]);
    expect(row.text).toContain("Finished report Otto · Every day · Done today at 8:15 AM");
    expect(row.text).toContain("Paused report Otto · Every day");
    expect(row.text.match(/run today at 8:15 AM/gu)).toHaveLength(1);
    expect(row.labels.filter((label) => label.startsWith("Runs and details for"))).toEqual([
      "Runs and details for Daily report, Otto",
    ]);
    expect(row.labels.find((label) => label.startsWith("Paused report,"))).toMatch(
      /^Paused report, Otto, paused, Every day( at 8:15 AM)?$/u,
    );
  });

  it("#6706: another day's miss names the day, and one with no time recorded still says so", () => {
    const later = at("2026-11-17T13:00:00Z");
    expect(rowLabel(missed, "Otto", later)).toContain("didn't run yesterday at 8:15 AM");
    const { lastDueAt: _, ...undated } = missed;
    expect(rowLabel(undated, "Otto", NOW)).toContain("missed its last run");
    expect(list([undated]).text).toContain("Missed its last run: this computer was away.");
  });

  it("#6706: a one-time routine that is off since its miss says so, and one paused since doesn't", () => {
    const once = { ...missed.schedule, kind: "at", expr: null, tz: null } as Routine["schedule"];
    const off = { ...missed, enabled: false, nextRunAt: null };
    const gone = { ...off, schedule: { ...once, at: "2026-11-16T13:15:00Z" } };
    expect(list([gone]).text).toContain("run today at 8:15 AM: ");
    expect(rowLabel(gone, "Otto", NOW)).toContain("didn't run today at 8:15 AM");
    expect(list([off]).text).not.toContain("run today at");
  });

  it("#6706: once it ran, the row says today's is done and when, and the miss is gone from it", () => {
    const { lastSkip: _, lastDueAt: __, ...rest } = missed;
    const ran = {
      ...rest,
      lastRunAt: at("2026-11-16T13:46:00Z"),
      lastEndedAt: at("2026-11-16T13:47:00Z"),
      lastStatus: "ok" as const,
      lastTurn: "done" as const,
      lastError: null,
    };
    const back = at("2026-11-16T13:48:00Z");
    const row = list([ran], back);
    expect(row.text).toContain("Otto · Every day · Done today at 8:47 AM");
    expect(row.text).not.toContain("run today at");
    expect(rowLabel(ran, "Otto", back)).toMatch(/, done today at 8:47 AM$/u);
    // Nothing is said to have arrived that hasn't: one still going, one waiting for an answer,
    // yesterday's, one with no word on how it ended, and any other skip.
    for (const other of [
      { ...ran, lastTurn: "running" as const },
      { ...ran, lastTurn: "no-brief" as const },
      { ...ran, enabled: false, nextRunAt: null },
      { ...ran, waitingSessionKey: "task-1" },
      { ...ran, lastRunAt: at("2026-11-15T13:15:00Z"), lastEndedAt: at("2026-11-15T13:16:00Z") },
      { ...ran, lastRunAt: at("2026-11-15T13:15:00Z"), lastEndedAt: null },
      { ...rest, lastStatus: "ok" as const },
      { ...missed, lastSkip: "busy" as const },
    ]) {
      expect(list([other], back).text).not.toMatch(/Done today|run today at/u);
      expect(rowLabel(other, "Otto", back)).not.toMatch(/done today|run today at/u);
    }
  });

  it("#6706: one that repeats through the day has no line for each run", () => {
    const every = { ...daily().schedule, kind: "every", expr: null, tz: null, everyMs: 3_600_000 };
    const hourly = daily({
      schedule: every as Routine["schedule"],
      ...{ lastRunAt: NOW - 60_000, lastEndedAt: NOW, lastStatus: "ok", lastTurn: "done" },
    });
    expect(list([hourly]).text).not.toContain("Done today");
  });

  it("#6706: a missed or finished run of a routine in another zone names that zone too", () => {
    const due = { lastRunAt: at("2026-11-16T13:00:00Z"), lastDueAt: at("2026-11-16T08:15:00Z") };
    const missed = inLondon({ ...due, lastStatus: "skipped", lastSkip: "missed" });
    expect(list([missed]).text).toContain("run today at 8:15 AM London time: ");
    const { lastDueAt: _, ...ran } = due;
    const lastEndedAt = at("2026-11-16T13:05:00Z");
    const done = inLondon({ ...ran, lastEndedAt, lastStatus: "ok", lastTurn: "done" });
    expect(list([done]).text).toContain("Done today at 1:05 PM London time");
    // Away over the weekend: the zone once, after both times.
    const days = { ...missed, lastDueAt: at("2026-11-14T08:15:00Z") };
    expect(list([days]).text).toContain(
      "run between Nov 14 at 8:15 AM and today at 1:00 PM London time: ",
    );
  });

  it("#6706: a finished run gives the time it ended, never the time it started", () => {
    const four = at("2026-11-16T21:00:00Z");
    const ran = daily({
      ...{ lastRunAt: at("2026-11-16T13:15:00Z"), lastEndedAt: four },
      ...{ lastStatus: "ok", lastTurn: "done" },
    });
    const later = four + 60_000;
    expect(list([ran], later).text).toContain("Done today at 4:00 PM");
    expect(rowLabel(ran, "Otto", later)).toMatch(/, done today at 4:00 PM$/u);
    // Begun late yesterday and done today.
    const overnight = {
      ...ran,
      ...{ lastRunAt: at("2026-11-16T04:50:00Z"), lastEndedAt: at("2026-11-16T05:20:00Z") },
    };
    expect(list([overnight], later).text).toContain("Done today at 12:20 AM");
    // An engine that gives no end: no time is said.
    const { lastEndedAt: _, ...unknown } = ran;
    expect(list([unknown], later).text).toMatch(/Done today (?!at)/u);
    expect(rowLabel(unknown, "Otto", later)).toMatch(/, done today$/u);
  });

  // What an engine from before #6703 gives: the first run due while it was away, and when it was
  // back. One since then gives the last run due (packages/engine-client/test/routine-missed-recovery.test.ts).
  it("#6706: a daily routine away from Friday evening to Monday at 9 says so up to today, not Saturday alone", () => {
    const nine = at("2026-11-16T14:00:00Z");
    const away = { ...missed, lastDueAt: at("2026-11-14T13:15:00Z"), lastRunAt: nine };
    const words = "between Nov 14 at 8:15 AM and today at 9:00 AM";
    expect(list([away], nine).text).toContain(`run ${words}: `);
    expect(rowLabel(away, "Otto", nine)).toMatch(new RegExp(`, didn't run ${words}$`, "u"));
    // One that names the last run due instead needs no more than that.
    const today = { ...away, lastDueAt: at("2026-11-16T13:15:00Z") };
    expect(rowLabel(today, "Otto", nine)).toMatch(/, didn't run today at 8:15 AM$/u);
    // Due more than once a day, another could have been due the same morning.
    const twice = { ...today, schedule: { ...away.schedule, expr: "15 8,9 * * *" } };
    const ten = at("2026-11-16T15:00:00Z");
    expect(rowLabel({ ...twice, lastRunAt: ten }, "Otto", ten)).toMatch(
      /, didn't run between today at 8:15 AM and today at 10:00 AM$/u,
    );
  });
});

describe("#9580: a missed run's row says why, and runs it", () => {
  const missed = daily({
    ...{ lastRunAt: NOW, lastStatus: "skipped", lastSkip: "missed" },
    lastDueAt: at("2026-11-16T13:15:00Z"),
  });
  const onThisMac = (over: Partial<ConnectionState> = {}) => ({
    connection: { ...{ computer: "this Mac", scopes: ["owner"] }, ...over } as ConnectionState,
  });
  const runs = (row: { labels: string[] }) =>
    row.labels.filter((label) => /^Run (once )?now: /u.test(label));

  it("#9580: the row gives the reason its line in the chat gives, and a screen reader hears it", () => {
    for (const [lastMissed, why] of [
      ["asleep", "this Mac was asleep"],
      ["closed", "Clawtrate was closed"],
      [undefined, "this Mac was asleep or Clawtrate was closed"],
    ] as const) {
      const routine = { ...missed, ...(lastMissed && { lastMissed }) };
      const row = list([routine], NOW, {}, [], onThisMac());
      expect(row.text).toContain(`Didn&#x27;t run today at 8:15 AM: ${why}.`);
      expect(row.labels).toContain(
        `Daily report, Otto, Every day, next run tomorrow 8:15 AM, didn't run today at 8:15 AM: ${why}`,
      );
      const line = { kind: "routine-missed", routineId: "r1", name: "Daily report" } as const;
      const said = missedRunWords(
        {
          ...line,
          ...{ dueAt: missed.lastDueAt!, timeZone: "America/New_York", wallAt: null },
        } as MissedRun,
        NOW,
        awayLine(onThisMac().connection, lastMissed),
      );
      expect(said).toBe(`“Daily report” didn't run today: ${why} at 8:15 AM.`);
    }
  });

  it("#9580: Run now stands beside Runs and details, also for one skipped on a disconnected computer", () => {
    for (const lastSkip of ["missed", "away"] as const) {
      const row = list([{ ...missed, lastSkip }]);
      expect(runs(row)).toEqual(["Run now: Daily report, Otto"]);
      expect(row.labels).toContain("Runs and details for Daily report, Otto");
    }
    const once = { ...missed.schedule, kind: "at", expr: null, tz: null } as Routine["schedule"];
    const over = { ...missed, enabled: false, nextRunAt: null };
    const gone = { ...over, schedule: { ...once, at: "2026-11-16T13:15:00Z" } };
    expect(runs(list([gone]))).toEqual(["Run once now: Daily report, Otto"]);
  });

  it("#9580: no Run now while it runs, for someone who may not, or while its bot's plan is used up", () => {
    expect(runs(list([{ ...missed, lastTurn: "running" }]))).toEqual([]);
    expect(runs(list([{ ...missed, cantReword: true }]))).toEqual([]);
    expect(runs(list([missed], NOW, {}, [], onThisMac({ canManage: false })))).toEqual([]);
    expect(runs(list([missed], NOW, {}, [], onThisMac({ status: "connecting" })))).toEqual([]);
    const accounts = {
      ...initialState.accounts,
      bindings: [{ botId: "otto", account: "plan" }],
      accounts: [{ id: "plan", out: { until: NOW + 60_000, skips: true } }],
    } as unknown as ClawtrateState["accounts"];
    expect(runs(list([missed], NOW, {}, [], { accounts }))).toEqual([]);
    expect(runs(list([missed], NOW + 60_000, {}, [], { accounts }))).toHaveLength(1);
  });
});

it("#7998: Schedule shows and reads which limit skipped a repeating run until paused or run again", () => {
  for (const [lastSkip, limit] of [
    ["run-limit", "daily run"],
    ["week-limit", "weekly"],
  ] as const) {
    const skipped = daily({ lastRunAt: NOW, lastStatus: "skipped", lastSkip });
    const row = list([skipped]);
    expect(row.text).toContain(`Skipped at its ${limit} limit`);
    const reason = `skipped at its ${limit} limit`;
    expect(row.labels).toContainEqual(expect.stringContaining(reason));
    const busy = { ...skipped, lastTurn: "running" as const };
    expect(rowLabel(busy, "Otto", NOW, null, "Waiting for a computer")).toContain(
      `${reason}, waiting for a computer`,
    );
    for (const changed of [
      { ...skipped, enabled: false, nextRunAt: null },
      daily({ lastRunAt: NOW, lastStatus: "ok", lastTurn: "done" }),
    ]) {
      const clear = list([changed]);
      expect(clear.text).not.toContain("Skipped at");
      expect(clear.labels.join(" ")).not.toContain("skipped at");
    }
  }
});
