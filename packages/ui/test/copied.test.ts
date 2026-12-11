// Every Copy in the app shows a check for 1.5 seconds after a press that copied, then goes back
// (`copied.tsx`). The hook's own clock, drawn by a small stand-in for React's: a state and an
// effect, re-run on each change, so the check can be read against fake time.

import { afterEach, describe, expect, it, vi } from "vitest";
import { COPIED_MS, useCopied } from "../src/copied.tsx";

const harness = vi.hoisted(() => {
  const slots: unknown[] = [];
  const deps = new Map<number, unknown[]>();
  const cleanups = new Map<number, () => void>();
  let at = 0;
  let draw: () => void = () => {};
  return {
    slots,
    deps,
    cleanups,
    run(hook: () => void) {
      draw = () => {
        at = 0;
        const effects: Array<() => void> = [];
        harness.pending = effects;
        hook();
        for (const effect of effects) effect();
      };
      draw();
    },
    useState(initial: unknown) {
      const slot = at++;
      if (!(slot in slots)) slots[slot] = initial;
      const set = (next: unknown) => {
        slots[slot] =
          typeof next === "function" ? (next as (was: unknown) => unknown)(slots[slot]) : next;
        draw();
      };
      return [slots[slot], set];
    },
    useEffect(effect: () => void | (() => void), list: unknown[]) {
      const slot = at++;
      const before = deps.get(slot);
      if (before && before.every((value, index) => value === list[index])) return;
      deps.set(slot, list);
      harness.pending.push(() => {
        cleanups.get(slot)?.();
        const cleanup = effect();
        if (cleanup) cleanups.set(slot, cleanup);
      });
    },
    pending: [] as Array<() => void>,
  };
});

vi.mock("react", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useState: (initial: unknown) => harness.useState(initial),
  useEffect: (effect: () => void | (() => void), list: unknown[]) =>
    harness.useEffect(effect, list),
}));

describe("every Copy", () => {
  afterEach(() => vi.useRealTimers());

  it("shows a check for 1.5 seconds after a press, then goes back", () => {
    vi.useFakeTimers();
    expect(COPIED_MS).toBe(1500);
    let now!: ReturnType<typeof useCopied>;
    harness.run(() => {
      now = useCopied();
    });
    expect(now.copied).toBe(false);
    now.mark();
    expect(now.copied).toBe(true);
    vi.advanceTimersByTime(1499);
    expect(now.copied).toBe(true);
    vi.advanceTimersByTime(1);
    expect(now.copied).toBe(false);
    // A second press inside the time starts it again.
    now.mark();
    vi.advanceTimersByTime(1000);
    now.mark();
    vi.advanceTimersByTime(1000);
    expect(now.copied).toBe(true);
    vi.advanceTimersByTime(500);
    expect(now.copied).toBe(false);
  });
});
