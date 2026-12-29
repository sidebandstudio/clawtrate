// When a used-up card ends: at the earlier reset still ahead, the turn's or its subscription's
// own mark's, waited for in steps no timer overflows, never before it, and never after it was
// stopped (the card gone, or its reset changed).
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  MAX_WAIT_MS,
  nextReset,
  useNowUntil,
  wakeAt,
  type WakeClock,
} from "../src/bots/UsedUp.tsx";
import { act, create, type Renderer } from "./rail-harness.ts";

it("#6513: a skipped run offers Undo again after the clock moves back across its time", async () => {
  const slot = 100_000;
  vi.useFakeTimers({ now: slot - 1000 });
  onTestFinished(() => void vi.useRealTimers());
  let tree!: Renderer;
  let now = 0;
  function Clock() {
    now = useNowUntil([slot]);
    return null;
  }
  await act(() => {
    tree = create(createElement(Clock));
  });
  onTestFinished(() => act(() => tree.unmount()));
  const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  await advance(1000);
  expect(now).toBe(slot);
  vi.setSystemTime(slot - 60_000);
  await advance(30_000);
  expect(now).toBeLessThan(slot);
  await advance(30_000);
  expect(now).toBe(slot);
});

/** A clock the test moves; `early` ends each wait at that share of what it was asked for. */
function clock(early = 1) {
  let time = 1_000;
  const waits: { at: number; fn: () => void }[] = [];
  const asked: number[] = [];
  const own: WakeClock = {
    now: () => time,
    after(ms, fn) {
      asked.push(ms);
      const wait = { at: time + Math.max(1, Math.floor(ms * early)), fn };
      waits.push(wait);
      return () => waits.splice(waits.indexOf(wait), 1);
    },
  };
  const advance = (ms: number) => {
    const until = time + ms;
    for (;;) {
      const due = waits.filter((each) => each.at <= until).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      waits.splice(waits.indexOf(due), 1);
      time = Math.max(time, due.at);
      due.fn();
    }
    time = until;
  };
  return { own, advance, asked, now: () => time, waiting: () => waits.length };
}

describe("a used-up card's reset", () => {
  it("is the earlier of the turn's and the mark's still ahead; with neither, nothing waits", () => {
    expect(nextReset([5_000, 3_000], 1_000)).toBe(3_000);
    expect(nextReset([3_000, 5_000], 1_000)).toBe(3_000);
    expect(nextReset([5_000, null], 1_000)).toBe(5_000);
    expect(nextReset([undefined, 5_000], 1_000)).toBe(5_000);
    expect(nextReset([500, 5_000], 1_000)).toBe(5_000);
    expect(nextReset([null, undefined], 1_000)).toBeNull();
    expect(nextReset([], 1_000)).toBeNull();
  });

  it("a month away: waited for in steps no timer overflows, and not a moment early", () => {
    const { own, advance, asked, now } = clock();
    const at = now() + 30 * 24 * 60 * 60_000;
    let woke: number | null = null;
    wakeAt(at, () => (woke = now()), own);
    expect(asked[0]).toBe(MAX_WAIT_MS);
    advance(at - now() - 1);
    expect(woke).toBeNull();
    expect(Math.max(...asked)).toBeLessThanOrEqual(MAX_WAIT_MS);
    advance(1);
    expect(woke).toBe(at);
  });

  it("a timer that ends early waits on to the reset itself", () => {
    const { own, advance, now } = clock(0.9);
    const at = now() + 12_345;
    let woke: number | null = null;
    wakeAt(at, () => (woke = now()), own);
    advance(12_344);
    expect(woke).toBeNull();
    advance(1);
    expect(woke).toBe(at);
  });

  it("stopped, as when the card goes or its reset changes, it never wakes", () => {
    const { own, advance, now, waiting } = clock();
    let woke = false;
    const stop = wakeAt(now() + 12_345, () => (woke = true), own);
    advance(6_000);
    stop();
    expect(waiting()).toBe(0);
    advance(60_000);
    expect(woke).toBe(false);
  });

  it("a reset already come wakes at once, with nothing left waiting", () => {
    const { own, now, waiting } = clock();
    let woke = false;
    wakeAt(now(), () => (woke = true), own);
    expect(woke).toBe(true);
    expect(waiting()).toBe(0);
  });
});
