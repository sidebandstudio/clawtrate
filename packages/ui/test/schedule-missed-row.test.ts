// A routine's row under Routines → Schedule says that its last run was missed, or that today's is done.
import type { Routine } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { rowLabel } from "../src/routines/Schedule.tsx";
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
    expect(row.text).toContain("Didn't run today at 8:15 AM.".replace("'", "&#x27;"));
    expect(row.labels).toContain("Runs and details for Daily report, Otto");
    expect(rowLabel(missed, "Otto", NOW)).toBe(
      "Daily report, Otto, Every day, next run tomorrow 8:15 AM, didn't run today at 8:15 AM",
    );
  });

  it("#6706: returning half an hour late distinguishes a miss from paused and completed reports", () => {
    const paused = daily({ id: "pause", name: "Paused report", enabled: false, nextRunAt: null });
    const done = daily({
      id: "done",
      name: "Finished report",
      lastRunAt: missed.lastDueAt!,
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
    expect(list([undated]).text).toContain("Missed its last run.");
  });

  it("#6706: a one-time routine that is off since its miss says so, and one paused since doesn't", () => {
    const once = { ...missed.schedule, kind: "at", expr: null, tz: null } as Routine["schedule"];
    const off = { ...missed, enabled: false, nextRunAt: null };
    const gone = { ...off, schedule: { ...once, at: "2026-11-16T13:15:00Z" } };
    expect(list([gone]).text).toContain("run today at 8:15 AM.");
    expect(rowLabel(gone, "Otto", NOW)).toContain("didn't run today at 8:15 AM");
    expect(list([off]).text).not.toContain("run today at");
  });

  it("#6706: once it ran, the row says today's is done and when, and the miss is gone from it", () => {
    const { lastSkip: _, lastDueAt: __, ...rest } = missed;
    const ran = {
      ...rest,
      lastRunAt: at("2026-11-16T13:47:00Z"),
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
      { ...ran, lastRunAt: at("2026-11-15T13:15:00Z") },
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
      ...{ lastRunAt: NOW - 60_000, lastStatus: "ok", lastTurn: "done" },
    });
    expect(list([hourly]).text).not.toContain("Done today");
  });

  it("#6706: a missed or finished run of a routine in another zone names that zone too", () => {
    const due = { lastRunAt: at("2026-11-16T13:00:00Z"), lastDueAt: at("2026-11-16T08:15:00Z") };
    const missed = inLondon({ ...due, lastStatus: "skipped", lastSkip: "missed" });
    expect(list([missed]).text).toContain("run today at 8:15 AM London time.");
    const { lastDueAt: _, ...ran } = due;
    const done = inLondon({ ...ran, lastStatus: "ok", lastTurn: "done" });
    expect(list([done]).text).toContain("Done today at 1:00 PM London time");
  });
});
