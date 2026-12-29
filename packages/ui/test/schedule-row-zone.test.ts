// A routine's row under Routines → Schedule keeps one time, in one named zone, on and paused.
import { describe, expect, it } from "vitest";
import { rowLabel } from "../src/routines/Schedule.tsx";
import { at, daily, inLondon, list, livesInNewYork, NOW } from "./schedule-harness.ts";

livesInNewYork();

describe("a row's time and zone", () => {
  const pausedName = "Daily report, Otto, paused, Every day at 8:15 AM London time";

  it("#6710: pausing a London report hides any previous next run, even before it clears", () => {
    const paused = list([inLondon({ enabled: false, nextRunAt: at("2026-11-17T08:15:00Z") })]);
    expect(paused.time).toBe("8:15 AM");
    expect(paused.text).toContain("London time");
    expect(paused.text).not.toMatch(/your time|next run/iu);
    expect(paused.labels).toContain(pausedName);
  });

  it("#6710: a screen reader hears no next run for a paused report with no fixed time", () => {
    const interval = daily({
      enabled: false,
      nextRunAt: null,
      schedule: { ...daily().schedule, kind: "every", expr: null, tz: null, everyMs: 1_800_000 },
    });
    const paused = list([interval]);
    expect(paused.labels).toContain("Daily report, Otto, paused, Every 30 minutes");
    expect(paused.text).not.toMatch(/your time|next run|\d+:\d+/iu);
  });

  it("#6710: the row and its name keep London time through pause, resume and clock changes", () => {
    // New York changes first in March, London first in October. Use the offset at the next run.
    const weeks = [
      ["2026-03-06", "2026-03-07T08:15:00Z", "3:15 AM"],
      ["2026-03-07", "2026-03-08T08:15:00Z", "4:15 AM"],
      ["2026-03-10", "2026-03-11T08:15:00Z", "4:15 AM"],
      ["2026-03-28", "2026-03-29T07:15:00Z", "3:15 AM"],
      ["2026-10-24", "2026-10-25T08:15:00Z", "4:15 AM"],
      ["2026-10-31", "2026-11-01T08:15:00Z", "3:15 AM"],
    ] as const;
    let current = inLondon({ nextRunAt: at(weeks[0][1]) });
    const active = list([current], at("2026-03-06T12:00:00Z"));
    expect(active.time).toBe("8:15 AM");
    expect(active.text).toContain("London time · 3:15 AM your time");
    expect(active.labels).toContain(
      "Daily report, Otto, Every day, next run tomorrow 8:15 AM London time, tomorrow 3:15 AM your time, no runs yet",
    );
    for (const [day, due, yours] of weeks) {
      const now = at(`${day}T12:00:00Z`);
      const off = { ...current, enabled: false, nextRunAt: null };
      const paused = list([off], now);
      expect(paused.time).toBe("8:15 AM");
      expect(paused.text).toContain("London time");
      expect(paused.text).not.toMatch(/your time|next run/iu);
      expect(paused.labels).toContain(pausedName);

      current = { ...off, enabled: true, nextRunAt: at(due) };
      const resumed = list([current], now);
      expect(resumed.time).toBe("8:15 AM");
      expect(resumed.text).toContain(`London time · ${yours} your time`);
      expect(resumed.labels).toContain(
        `Daily report, Otto, Every day, next run tomorrow 8:15 AM London time, tomorrow ${yours} your time, no runs yet`,
      );
    }
  });

  it("#6710: your day is named where it differs from the routine's", () => {
    const tokyo = daily({
      schedule: { ...daily().schedule, tz: "Asia/Tokyo" },
      nextRunAt: at("2026-11-16T23:15:00Z"),
    });
    const row = list([tokyo]);
    expect(row.text).toContain("Today");
    expect(row.time).toBe("8:15 AM");
    expect(row.text).toContain("Tokyo time · 6:15 PM your time");
    expect(rowLabel(tokyo, "Otto", NOW)).toContain(
      "next run tomorrow 8:15 AM Tokyo time, today 6:15 PM your time",
    );
  });

  it("#6710: a routine in your own zone names none, and one with the same clock only its own", () => {
    for (const mine of [daily(), daily({ enabled: false, nextRunAt: null })])
      expect(`${list([mine]).text} ${rowLabel(mine, "Otto", NOW)}`).not.toMatch(/ time\b/u);
    const toronto = daily({ schedule: { ...daily().schedule, tz: "America/Toronto" } });
    expect(list([toronto]).text).toContain("Toronto time");
    expect(list([toronto]).text).not.toContain("your time");
  });
});
