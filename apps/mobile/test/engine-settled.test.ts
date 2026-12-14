// A save on the engine is answered before the engine's list of bots shows it: the read after a fast
// switch's save waits for the list (`settled`), and no longer than its limit.
import { createStore } from "@clawtrate/core";
import { afterEach, expect, it, vi } from "vitest";
import { SETTLE_MS, settled } from "../src/engine.ts";

afterEach(() => {
  vi.useRealTimers();
});

it("waits until the engine's state shows the change", async () => {
  vi.useFakeTimers();
  const store = createStore({ fast: false });
  let done = false;
  void settled({ store } as never, () => store.get().fast).then(() => (done = true));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(done).toBe(false);
  store.set({ fast: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toBe(true);
});

it("goes on at once when the state already shows it, and after its limit when it never does", async () => {
  vi.useFakeTimers();
  const store = createStore({ fast: true });
  let already = false;
  void settled({ store } as never, () => store.get().fast).then(() => (already = true));
  await vi.advanceTimersByTimeAsync(0);
  expect(already).toBe(true);

  let gaveUp = false;
  void settled({ store } as never, () => false).then(() => (gaveUp = true));
  store.set({ fast: false });
  await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
  expect(gaveUp).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(gaveUp).toBe(true);
});
