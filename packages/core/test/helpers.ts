// Waits, a settle-by-hand promise and in-memory storage, for tests in core and the apps.

import type { KeyValueStore } from "../src/host.ts";

export function memoryStorage(initial: Record<string, string> = {}): KeyValueStore & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => void data.set(key, value),
    delete: async (key) => void data.delete(key),
  };
}

/** Poll until `check` passes or a few seconds elapse. */
export async function until(check: () => boolean, timeoutMs = 4000): Promise<void> {
  // Counted in waits, not read from a clock: a test can pin `Date.now` to one millisecond.
  for (let waits = Math.ceil(timeoutMs / 10); !check(); waits -= 1) {
    if (waits <= 0) throw new Error("condition not met in time");
    await sleep(10);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(() => resolve(), ms));
}

/** A promise a test settles by hand, for calls that wait. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
