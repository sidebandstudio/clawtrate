// The words for when a routine runs, against the engine's own runs of the same schedule: a card or
// the Routines page never says other days than the ones it runs on.
import { describe, expect, it } from "vitest";
import { nextRun, timeOnDays } from "../src/checkins/schedule.ts";
import { cronWords } from "../src/checkins/schedule-words.ts";

/** Sunday 20 December 2026, 00:00 UTC, and the week after it. */
const SUNDAY = Date.UTC(2026, 11, 20);
const NEXT_SUNDAY = Date.UTC(2026, 11, 27);

/** The days of that week the engine runs `expression` on, 0 for Sunday, each at 9:00. */
function runsOn(expression: string): number[] {
  const days: number[] = [];
  const schedule = { kind: "cron", expression, timeZone: "UTC" } as const;
  let at = nextRun(schedule, SUNDAY - 1);
  while (at !== null && at < NEXT_SUNDAY) {
    const time = new Date(at);
    expect(time.toISOString().slice(11)).toBe("09:00:00.000Z");
    days.push(time.getUTCDay());
    at = nextRun(schedule, at);
  }
  return days;
}

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

describe("a schedule in words (#4345)", () => {
  it.each([
    ["*", "every day", EVERY_DAY],
    ["?", "every day", EVERY_DAY],
    ["0-6", "every day", EVERY_DAY],
    ["1-7", "every day", EVERY_DAY],
    ["0-sun", "every day", EVERY_DAY],
    ["sun-sun", "every day", EVERY_DAY],
    ["mon-SUN", "every day", EVERY_DAY],
    ["1-5", "weekdays", [1, 2, 3, 4, 5]],
    ["mon-fri", "weekdays", [1, 2, 3, 4, 5]],
    ["0,6", "weekends", [0, 6]],
    ["sat-sun", "weekends", [0, 6]],
    ["sun", "Sundays", [0]],
    ["7", "Sundays", [0]],
    ["sun-mon", "Sundays and Mondays", [0, 1]],
    ["mon,thu", "Mondays and Thursdays", [1, 4]],
    ["fri-sun", "Sundays, Fridays and Saturdays", [0, 5, 6]],
    ["mon-fri/2", "Mondays, Wednesdays and Fridays", [1, 3, 5]],
    ["*/2", "Sundays, Tuesdays, Thursdays and Saturdays", [0, 2, 4, 6]],
  ])("#4345: days written %s are said as %s, the days the engine runs on", (days, words, runs) => {
    const expression = `0 9 * * ${days}`;
    expect(runsOn(expression)).toEqual(runs);
    expect(cronWords(expression)).toBe(`${words} at 9:00 AM`);
    // What the bot is told of its own routine names the same days.
    expect(timeOnDays(expression)?.days).toEqual(runs);
  });
});
