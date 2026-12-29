import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

it("#7050: hidden apps stop their timers and resume without replaying missed ticks", () => {
  const source = readFileSync(new URL("../../engine/pages/worker.js", import.meta.url), "utf8");
  const from = source.indexOf("function appTimers(");
  const to = source.indexOf("const restTimers =", from);
  expect(from).toBeGreaterThan(0);
  vi.useFakeTimers();
  try {
    const env = { setTimeout, setInterval, clearTimeout, clearInterval };
    const rest = runInNewContext(source.slice(from, to) + "appTimers(env)", { env, Date }) as (
      on: boolean,
    ) => void;
    const tick = vi.fn();
    const once = vi.fn();
    const cancelled = vi.fn();
    const interval = env.setInterval(tick, 100);
    vi.advanceTimersByTime(100);
    expect(tick).toHaveBeenCalledTimes(1);
    env.setTimeout(once, 100);
    rest(true);
    const id = env.setTimeout(cancelled, 50);
    vi.advanceTimersByTime(60000);
    expect(tick).toHaveBeenCalledTimes(1);
    expect(once).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    env.clearTimeout(id);
    rest(false);
    vi.advanceTimersByTime(100);
    expect(cancelled).not.toHaveBeenCalled();
    expect(once).toHaveBeenCalledTimes(1);
    expect(tick).toHaveBeenCalledTimes(2);
    env.clearInterval(interval);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
