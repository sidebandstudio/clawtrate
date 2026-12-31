// When notifications off for a while end, by this device's clock, and the words for it. Every time is
// made with the device's own clock, so the tests hold in any time zone.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  endOnWeekday,
  endWords,
  MAX_OFF_MS,
  OFF_FOR_A_WHILE,
  offUntil,
  QUIET_HOURS_DEFAULT,
  quietEnds,
  stillOff,
  untilFirst,
  type QuietHours,
} from "../src/index.ts";

/** Wednesday 23 December 2026, or a later day, by this device's clock. */
const at = (hour: number, minute = 0, day = 23) => new Date(2026, 11, day, hour, minute);
const quiet = (from: number, to: number, on = true): QuietHours => ({
  on,
  from: { hour: from, minute: 0 },
  to: { hour: to, minute: 30 },
});
const US = { locale: "en-US", hour12: true };

afterEach(() => void vi.unstubAllEnvs());

describe("#5081: when notifications off for a while end", () => {
  it("#5081: an hour is an hour", () => {
    expect(offUntil("hour", at(23, 40), QUIET_HOURS_DEFAULT)).toBe(at(0, 40, 24).getTime());
  });

  it("#7234: an end a screen said is that very moment, whatever the clock shows by the press", () => {
    const until = at(18).getTime();
    for (const now of [at(17, 40), at(18, 1)])
      expect(offUntil({ until }, now, QUIET_HOURS_DEFAULT)).toBe(until);
  });

  it("#5081: tomorrow morning is 8 AM, or when quiet hours end while they are on", () => {
    expect(offUntil("morning", at(17, 40), QUIET_HOURS_DEFAULT)).toBe(at(8, 0, 24).getTime());
    expect(offUntil("morning", at(17, 40), quiet(22, 7))).toBe(at(7, 30, 24).getTime());
    expect(offUntil("morning", at(17, 40), quiet(22, 7, false))).toBe(at(8, 0, 24).getTime());
  });

  it("#5081: quiet hours that end in the afternoon or the night don't say when the morning is", () => {
    for (const to of [0, 3, 12, 17])
      expect(offUntil("morning", at(18), quiet(9, to))).toBe(at(8, 0, 24).getTime());
    expect(offUntil("morning", at(18), quiet(22, 4))).toBe(at(4, 30, 24).getTime());
    expect(offUntil("morning", at(18), quiet(22, 11))).toBe(at(11, 30, 24).getTime());
  });

  it("#5081: before 4 AM the morning is the one that comes, and is named so", () => {
    expect(offUntil("morning", at(3, 59), QUIET_HOURS_DEFAULT)).toBe(at(8).getTime());
    expect(offUntil("morning", at(4), QUIET_HOURS_DEFAULT)).toBe(at(8, 0, 24).getTime());
    expect(OFF_FOR_A_WHILE.morning(at(3, 59))).toBe("Until this morning");
    expect(OFF_FOR_A_WHILE.morningNote(at(3, 59), QUIET_HOURS_DEFAULT, US)).toBe("Today, 8 AM");
    expect(OFF_FOR_A_WHILE.morning(at(4))).toBe("Until tomorrow morning");
    expect(OFF_FOR_A_WHILE.morningNote(at(4), quiet(22, 7), US)).toBe("Tomorrow, 7:30 AM");
  });

  it("#5081: a time is the next one the clock shows, so one already past today is tomorrow's", () => {
    const until = (hour: number, minute: number, now: Date) =>
      offUntil({ hour, minute }, now, QUIET_HOURS_DEFAULT);
    expect(until(21, 30, at(17, 40))).toBe(at(21, 30).getTime());
    expect(until(7, 0, at(23))).toBe(at(7, 0, 24).getTime());
    // The very minute it is now is a day away, never nothing.
    expect(until(17, 40, at(17, 40))).toBe(at(17, 40, 24).getTime());
  });

  it("#5081: a time to choose starts at the next full hour at least an hour away", () => {
    expect(untilFirst(at(17, 40))).toEqual({ hour: 19, minute: 0 });
    expect(untilFirst(at(17))).toEqual({ hour: 18, minute: 0 });
    expect(untilFirst(at(22, 1))).toEqual({ hour: 0, minute: 0 });
  });

  it("#5081: the night the clocks go back, a time shown twice ends at the next one, and 8 AM is 8 AM", () => {
    vi.stubEnv("TZ", "America/New_York");
    const utc = (hour: number, minute: number) => Date.UTC(2026, 10, 1, hour, minute);
    const until = (now: number, offFor: Parameters<typeof offUntil>[0]) =>
      offUntil(offFor, new Date(now), QUIET_HOURS_DEFAULT);
    const half = { hour: 1, minute: 30 };
    // 1:15 and 1:45 AM before the change, then 1:45 AM after it: 1:30 is 5:30 and 6:30 UTC.
    expect(until(utc(5, 15), half)).toBe(utc(5, 30));
    expect(until(utc(5, 45), half)).toBe(utc(6, 30));
    expect(until(utc(6, 45), half)).toBe(utc(6, 30) + 24 * 3_600_000);
    expect(until(utc(5, 45), "hour")).toBe(utc(6, 45));
    expect(until(utc(3, 0), "morning")).toBe(utc(13, 0));
    expect(until(utc(5, 45), { hour: 8, minute: 0 })).toBe(utc(13, 0));
  });

  it("#5081: the night they go forward, a time the clock doesn't show is the next day's, and 8 AM is 8 AM", () => {
    vi.stubEnv("TZ", "America/New_York");
    const utc = (hour: number, minute: number, day = 8) => Date.UTC(2026, 2, day, hour, minute);
    const until = (now: number, offFor: Parameters<typeof offUntil>[0]) =>
      offUntil(offFor, new Date(now), QUIET_HOURS_DEFAULT);
    const half = { hour: 2, minute: 30 };
    // 1 AM that night, and 3 AM the night before: 2:30 AM on the 9th is 6:30 UTC.
    expect(until(utc(6, 0), half)).toBe(utc(6, 30, 9));
    expect(until(utc(8, 0, 7), half)).toBe(utc(6, 30, 9));
    expect(until(utc(8, 0, 7), half) - utc(8, 0, 7)).toBeLessThan(MAX_OFF_MS);
    expect(until(utc(4, 0), "morning")).toBe(utc(12, 0));
    expect(until(utc(6, 0), { hour: 8, minute: 0 })).toBe(utc(12, 0));
  });

  it("#5081: an end stands until its moment, and one too far off after a clock was set back is over", () => {
    const now = at(17).getTime();
    expect(stillOff(now + 1, now)).toBe(true);
    expect(stillOff(now, now)).toBe(false);
    expect(stillOff(now + MAX_OFF_MS, now)).toBe(true);
    expect(stillOff(now + MAX_OFF_MS + 1, now)).toBe(false);
    // No choice makes one that far: the longest is from 4 AM to noon the next day.
    expect(offUntil("morning", at(4), quiet(22, 11))).toBeLessThan(at(4).getTime() + MAX_OFF_MS);
  });
});

describe("#95: when quiet hours end", () => {
  it("#95: the last end is the one before now, the very minute included, and the next one a day on", () => {
    const night = quiet(22, 7);
    const ends = (now: Date) => quietEnds(night, now);
    expect(ends(at(7, 29))).toMatchObject({ last: +at(7, 30, 22), next: +at(7, 30) });
    for (const now of [at(7, 30), at(23)])
      expect(ends(now)).toMatchObject({ last: +at(7, 30), next: +at(7, 30, 24) });
  });

  it("#5276: those that ended last began the evening before, or the same day when they don't pass midnight", () => {
    expect(quietEnds(quiet(22, 7), at(12))!.began).toBe(+at(22, 0, 22));
    expect(quietEnds(quiet(22, 7), at(6))!.began).toBe(+at(22, 0, 21));
    expect(quietEnds(quiet(13, 15), at(16))!.began).toBe(+at(13));
    expect(quietEnds(quiet(13, 15), at(14))!.began).toBe(+at(13, 0, 22));
  });

  it("#95: none that are off, or that start as they end, ever end", () => {
    expect(quietEnds(quiet(22, 7, false), at(12))).toBeNull();
    const same = { hour: 22, minute: 0 };
    expect(quietEnds({ on: true, from: same, to: same }, at(12))).toBeNull();
  });
});

describe("#5081: the words for when it ends", () => {
  it("#5081: today by its time, tomorrow as tomorrow, and past that by its weekday", () => {
    const words = (until: Date) => endWords(until.getTime(), at(17, 40), US);
    expect(words(at(18, 40))).toBe("6:40 PM");
    expect(words(at(8, 0, 24))).toBe("tomorrow, 8 AM");
    expect(words(at(8, 0, 25))).toBe("Friday, 8 AM");
    expect(OFF_FOR_A_WHILE.off(at(8, 0, 24).getTime(), at(17, 40), US)).toBe(
      "Off until tomorrow, 8 AM",
    );
  });

  it("#5081: on a 24-hour clock, and by its weekday where the words stay", () => {
    const day = { locale: "en-GB", hour12: false };
    expect(endWords(at(8, 0, 24).getTime(), at(17, 40), day)).toBe("tomorrow, 08:00");
    expect(endOnWeekday(at(8, 0, 24).getTime(), US)).toBe("Thursday, 8 AM");
    // 24 hours chosen where the region writes 12.
    const chosen = { locale: "en-US", hour12: false };
    expect(endWords(at(21, 30).getTime(), at(17, 40), chosen)).toBe("21:30");
    expect(endWords(at(0, 0, 24).getTime(), at(17, 40), chosen)).toBe("tomorrow, 00:00");
  });
});
