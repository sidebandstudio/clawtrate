// A run's time on a routine's page on iPhone (#1649): the person's own time, with no zone, except
// in the hour the clocks repeat when they go back.

import { afterEach, expect, it, vi } from "vitest";
import { runTime } from "../src/presentation/routines.ts";

const ZONE = "America/New_York";
// 12:53 PM in New York on Dec 24, 2026.
const NOON = Date.UTC(2026, 11, 24, 17, 53);

// Some ICU versions put a narrow space before AM and PM.
const shown = (at: number, now: number) => runTime(at, now, ZONE).replaceAll("\u202f", " ");

afterEach(() => vi.restoreAllMocks());

it("#1649: a run today starts its row with Today and its time, with no zone", () => {
  expect(shown(NOON, NOON + 60_000)).toBe("Today 12:53 PM");
});

it("#1649: a run yesterday starts its row with Yesterday", () => {
  expect(shown(NOON, NOON + 24 * 3_600_000)).toBe("Yesterday 12:53 PM");
});

it("#1649: the two runs at 1:30 AM on the night the clocks go back show their own offsets", () => {
  const parts = Intl.DateTimeFormat.prototype.formatToParts;
  // Hermes splits "GMT-4" at its sign and gives "GMT" as the zone's name.
  vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts").mockImplementation(function (
    this: Intl.DateTimeFormat,
    date,
  ) {
    return parts
      .call(this, date)
      .map((part) => (part.type === "timeZoneName" ? { ...part, value: "GMT" } : part));
  });
  const first = Date.UTC(2026, 10, 1, 5, 30);
  const second = Date.UTC(2026, 10, 1, 6, 30);
  expect([shown(first, second), shown(second, second)]).toEqual([
    "Today 1:30 AM GMT-4",
    "Today 1:30 AM GMT-5",
  ]);
  expect(shown(Date.UTC(2026, 10, 1, 7, 30), second)).toBe("Today 2:30 AM");
});
