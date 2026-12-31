// How long a run has worked, by the time this computer was awake (#6208).
import { uptime } from "node:os";
import { setTimeout as later } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { AWAKE_WAIT_MS, awakeTime, readAwake } from "../src/turns/awake.ts";
import { ranFor } from "../src/turns/recovery.ts";
import type { StateView } from "../src/types.ts";
import { manualClock } from "./socket.ts";

const HOUR = 60 * 60_000;

describe("how long this computer was awake", () => {
  it("#6208: the system says it, in milliseconds that go on while awake", async () => {
    const first = await readAwake();
    await later(100);
    const then = await readAwake();
    expect(first).toBeGreaterThan(0);
    // `uptime` counts sleep too, and is told in whole seconds on some systems.
    expect(first).toBeLessThan(uptime() * 1000 + 60_000);
    expect(then! - first!).toBeGreaterThanOrEqual(90);
  }, 60_000);

  it("#6208: a reading that never comes is given up, and the next one is asked for afresh", async () => {
    const clock = manualClock();
    const readings = [new Promise<number>(() => {}), Promise.resolve(5000)];
    const time = awakeTime({ ...clock, awake: () => readings.shift()! });
    const first = time.look();
    clock.advance(AWAKE_WAIT_MS - 1);
    expect(time.looking()).toBe(true);
    clock.advance(1);
    await first;
    expect(time.looking()).toBe(false);
    expect(time.sinceStart()).toBeUndefined();
    await time.look();
    expect(time.sinceStart()).toMatchObject({ awake: 5000 });
  });

  it.each<[string, number | undefined, { awake: number; up: number } | undefined, number]>([
    [
      "the time awake since it began, however long the sleep",
      HOUR,
      { awake: 1.5 * HOUR, up: 20 * HOUR },
      0.5 * HOUR,
    ],
    [
      "the clock's time once the computer started again",
      HOUR,
      { awake: 0.1 * HOUR, up: 0.1 * HOUR },
      10 * HOUR,
    ],
    [
      "the clock's time once it started again and was up for longer than before",
      HOUR,
      { awake: 9 * HOUR, up: 9 * HOUR },
      10 * HOUR,
    ],
    [
      "the clock's time for a run an older engine began",
      undefined,
      { awake: 1.5 * HOUR, up: 20 * HOUR },
      10 * HOUR,
    ],
    ["the clock's time where the system doesn't say", HOUR, undefined, 10 * HOUR],
  ])("#6208: after a restart a run has worked %s", (_, then, now, worked) => {
    const state = {
      firstAttempt: () => ({ startedAt: 1_000 }),
      awakeAt: () => then,
      awake: { sinceStart: () => now },
    } as unknown as StateView;
    expect(ranFor(state, "t", 1_000 + 10 * HOUR)).toBe(worked);
  });
});
