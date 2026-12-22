import { afterEach, describe, expect, it, vi } from "vitest";
import { createRailClock, railAge, runDuration } from "../src/railTime.ts";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const now = 500 * day;

describe("rail times", () => {
  it.each([
    [-minute, "now"],
    [0, "now"],
    [59_000, "now"],
    [minute - 1, "now"],
    [minute, "1m"],
    [59 * minute, "59m"],
    [hour - 1, "59m"],
    [hour, "1h"],
    [23 * hour, "23h"],
    [day - 1, "23h"],
    [day, "1d"],
    [6 * day, "6d"],
    [7 * day, "7d"],
    [365 * day, "365d"],
  ] as const)("shows an age of %i ms as %s", (age, label) => {
    expect(railAge(now - age, now)).toBe(label);
  });

  it("leaves an unknown time blank", () => {
    expect(railAge(null, now)).toBe("");
    expect(railAge(NaN, now)).toBe("");
  });

  it.each([
    [-1, "0s"],
    [0, "0s"],
    [minute - 1, "59s"],
    [minute, "1m"],
    [hour - 1, "59m"],
    [hour, "1h 0m"],
    [day + minute, "24h 1m"],
  ] as const)("shows %i ms of work as %s", (age, label) => {
    expect(runDuration(now - age, now)).toBe(label);
  });
});

describe("the rail clock", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("uses one aligned timer, pauses when hidden and catches up when shown", () => {
    vi.useFakeTimers({ now: now - 250 });
    const page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("document", page);
    const clock = createRailClock();
    const tick = vi.fn();
    const stop = clock.minutes(tick);
    const other = clock.minutes(vi.fn());
    expect(vi.getTimerCount()).toBe(1);
    expect(clock.minute()).toBe(now - minute);
    tick.mockClear();
    vi.advanceTimersByTime(249);
    expect(tick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(tick).toHaveBeenCalledOnce();
    expect(clock.minute()).toBe(now);

    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(hour + 123);
    expect(tick).toHaveBeenCalledOnce();
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(clock.minute()).toBe(now + hour);
    expect(tick).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);

    const finish = clock.seconds(vi.fn());
    const finishOther = clock.seconds(vi.fn());
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(877);
    expect(clock.second()).toBe(now + hour + 1000);
    finish();
    finishOther();
    tick.mockClear();
    vi.advanceTimersByTime(58_999);
    expect(tick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(tick).toHaveBeenCalledOnce();
    stop();
    other();
    expect(vi.getTimerCount()).toBe(0);
  });
});
