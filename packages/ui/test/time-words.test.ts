import { afterEach, expect, it, vi } from "vitest";
import { clockTime, fullDate, rowTime, stampTime } from "../src/format.ts";
import { dueWords } from "../src/routines/words.ts";

const own = process.env.TZ;
afterEach(() => {
  vi.useRealTimers();
  if (own === undefined) delete process.env.TZ;
  else process.env.TZ = own;
});

it("#9325: times follow a device that moved to another time zone within a minute", () => {
  const at = Date.UTC(2027, 0, 5);
  vi.useFakeTimers({ now: at });
  process.env.TZ = "America/New_York";
  vi.setSystemTime(at + 60_000);
  expect(clockTime(at)).toBe("7:00 PM");
  process.env.TZ = "Asia/Tokyo";
  vi.setSystemTime(at + 120_000);
  expect(clockTime(at)).toBe("9:00 AM");
  expect(stampTime(at)).toBe("Today 9:00 AM");
});

it("#9326: a date of another year says its year", () => {
  const now = new Date(2027, 0, 20, 12).getTime();
  const old = new Date(2026, 0, 12, 9).getTime();
  expect(rowTime(old, now)).toBe("Jan 12, 2026");
  expect(stampTime(old, now)).toBe("Mon, Jan 12, 2026 9:00 AM");
  expect(fullDate(old, now)).toBe("Jan 12, 2026, 9:00 AM");
  const recent = new Date(2027, 0, 11, 9).getTime();
  expect(rowTime(recent, now)).toBe("Jan 11");
  expect(stampTime(recent, now)).toBe("Mon, Jan 11 9:00 AM");
  // Weeks ago, in another year, nobody takes it for this one.
  const before = new Date(2026, 11, 28, 9).getTime();
  expect(rowTime(before, now)).toBe("Dec 28");
  // Days ago, across the turn of the year: the weekday is enough.
  const eve = new Date(2026, 11, 31, 9).getTime();
  expect(rowTime(eve, new Date(2027, 0, 2, 12).getTime())).toBe("Thu");
});

it("#9323: a routine in the viewer's zone by its other name names no other place", () => {
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 4, 12) });
  process.env.TZ = "Asia/Calcutta";
  const schedule = {
    kind: "cron",
    expr: "0 8 * * *",
    everyMs: null,
    at: null,
    name: null,
  } as const;
  const due = (tz: string) =>
    dueWords({ nextRunAt: Date.UTC(2027, 0, 5, 2, 30), schedule: { ...schedule, tz } }, Date.now());
  expect(due("Asia/Kolkata")).toBe("tomorrow at 8:00 AM");
  expect(due("Asia/Dhaka")).toBe("tomorrow at 8:30 AM Dhaka time");
});
