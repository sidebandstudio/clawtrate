// Low Power Mode from `pmset -g` (#3406): read from the settings in use only, in either shape macOS
// prints it, and off whenever it can't be read. The outputs here are written by hand in the shapes
// `pmset -g` prints, one of them as a Mac with High Power Mode prints it.
import { describe, expect, it, vi } from "vitest";
import {
  lowPowerIn,
  PMSET,
  PMSET_TIME_LIMIT_MS,
  POWER_STATE_CHANGED,
  readLowPower,
  watchLowPower,
  type RunPmset,
} from "../src/main/low-power.ts";

/** A Mac with High Power Mode: `powermode N`, and no `lowpowermode` line. */
const withPowerMode = (mode: number) => `System-wide power settings:
 SleepDisabled\t\t1
Currently in use:
 standby              1
 Sleep On Power Button 1
 hibernatefile        /var/vm/sleepimage
 powernap             1
 disksleep            10
 sleep                0 (sleep prevented by powerd)
 hibernatemode        3
 displaysleep         10
 tcpkeepalive         1
 powermode            ${mode}
 womp                 1
`;

/** Any other Mac: `lowpowermode 0` or `1`. */
const withLowPowerMode = (on: number) => `Currently in use:
 standby              1
 halfdim              1
 hibernatefile        /var/vm/sleepimage
 proximitywake        1
 powernap             0
 disksleep            10
 sleep                1
 hibernatemode        3
 lowpowermode         ${on}
 displaysleep         2
 tcpkeepalive         1
`;

describe("#3406: Low Power Mode in pmset's output", () => {
  it("#3406: is on with lowpowermode 1, off with lowpowermode 0", () => {
    expect(lowPowerIn(withLowPowerMode(1))).toBe(true);
    expect(lowPowerIn(withLowPowerMode(0))).toBe(false);
  });

  it("#3406: is on with powermode 1 alone: 0 is Automatic and 2 is High Power, neither low", () => {
    expect(lowPowerIn(withPowerMode(1))).toBe(true);
    expect(lowPowerIn(withPowerMode(0))).toBe(false);
    expect(lowPowerIn(withPowerMode(2))).toBe(false);
  });

  it("#3406: is on when either line says 1, in whichever order a section prints both", () => {
    const both = (low: number, power: number) =>
      `Currently in use:\n lowpowermode         ${low}\n powermode            ${power}\n`;
    expect(lowPowerIn(both(0, 1))).toBe(true);
    expect(lowPowerIn(both(1, 2))).toBe(true);
    expect(lowPowerIn(both(0, 2))).toBe(false);
    expect(lowPowerIn(both(0, 0))).toBe(false);
  });

  it("#3406: is read from the settings in use only, never from the Battery Power or AC Power sections", () => {
    const sections = `Battery Power:
 lowpowermode         1
 displaysleep         2
AC Power:
 powermode            1
 displaysleep         10
Currently in use:
 lowpowermode         0
 displaysleep         10
`;
    expect(lowPowerIn(sections)).toBe(false);
    // A line of another section after the settings in use is not theirs either.
    expect(
      lowPowerIn(`Currently in use:\n displaysleep 10\nBattery Power:\n lowpowermode 1\n`),
    ).toBe(undefined);
  });

  it("#3406: says nothing when the output is unreadable or has neither line", () => {
    for (const output of [
      "",
      "pmset: command not found",
      "Currently in use:\n displaysleep 10\n",
      " lowpowermode 1\n",
      "Currently in use:\n lowpowermode on\n",
    ])
      expect(lowPowerIn(output), JSON.stringify(output)).toBeUndefined();
  });
});

describe("#3406: reading Low Power Mode", () => {
  /** A stand-in for running the tool: what it was asked, and the answer it gives. */
  const answering = (error: Error | null, stdout: string) => {
    const asked: unknown[][] = [];
    const run: RunPmset = (file, args, options, done) => {
      asked.push([file, args, options]);
      done(error, stdout);
    };
    return { asked, run };
  };

  it("#3406: runs pmset -g by its full path, with no shell and a short time limit, and reads it", async () => {
    const { asked, run } = answering(null, withPowerMode(1));
    expect(await readLowPower("darwin", run)).toBe(true);
    expect(asked).toEqual([
      [PMSET, ["-g"], { timeout: PMSET_TIME_LIMIT_MS, shell: false, windowsHide: true }],
    ]);
    expect(PMSET).toBe("/usr/bin/pmset");
    expect(PMSET_TIME_LIMIT_MS).toBeLessThanOrEqual(5_000);
  });

  it("#3406: is off when the tool fails, times out, throws or prints neither line", async () => {
    expect(await readLowPower("darwin", answering(new Error("timed out"), "").run)).toBe(false);
    expect(await readLowPower("darwin", answering(null, "Currently in use:\n sleep 1\n").run)).toBe(
      false,
    );
    const throws: RunPmset = () => {
      throw new Error("ENOENT");
    };
    expect(await readLowPower("darwin", throws)).toBe(false);
  });

  it("#3406: runs nothing and is off anywhere but a Mac", async () => {
    for (const platform of ["win32", "linux"] as const) {
      const { asked, run } = answering(null, withLowPowerMode(1));
      expect(await readLowPower(platform, run)).toBe(false);
      expect(asked).toEqual([]);
    }
  });
});

describe("#3406: watching Low Power Mode", () => {
  /** A stand-in notification center: what is subscribed, and a post of the change. */
  function center() {
    const callbacks = new Map<number, () => void>();
    let next = 0;
    return {
      callbacks,
      names: [] as string[],
      subscribeLocalNotification(event: string, callback: () => void) {
        this.names.push(event);
        callbacks.set(++next, callback);
        return next;
      },
      unsubscribeLocalNotification(id: number) {
        callbacks.delete(id);
      },
      post() {
        for (const callback of callbacks.values()) callback();
      },
    };
  }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("#3406: reads once at start and once per change macOS posts, and tells only a change", async () => {
    const notifications = center();
    const answers = [false, true, true, false];
    const read = vi.fn(async () => answers.shift() ?? false);
    const told: boolean[] = [];
    const stop = watchLowPower((on) => told.push(on), {
      platform: "darwin",
      notifications,
      read,
    });
    expect(notifications.names).toEqual([POWER_STATE_CHANGED]);
    await settled();
    expect(told).toEqual([false]);
    for (let n = 0; n < 3; n += 1) {
      notifications.post();
      await settled();
    }
    // Read four times, never on a timer; told only when it changed.
    expect(read).toHaveBeenCalledTimes(4);
    expect(told).toEqual([false, true, false]);
    stop();
    expect(notifications.callbacks.size).toBe(0);
  });

  it("#3406: never tells a read that ended after a later one began, or one after the watch stopped", async () => {
    const notifications = center();
    const pending: ((on: boolean) => void)[] = [];
    const read = () => new Promise<boolean>((resolve) => pending.push(resolve));
    const told: boolean[] = [];
    const stop = watchLowPower((on) => told.push(on), { platform: "darwin", notifications, read });
    notifications.post();
    // The later read answers first; the earlier one, ending after, is not told.
    pending[1]!(true);
    await settled();
    pending[0]!(false);
    await settled();
    expect(told).toEqual([true]);
    notifications.post();
    stop();
    pending[2]!(false);
    await settled();
    expect(told).toEqual([true]);
  });

  it("#3406: subscribes to nothing and reads nothing anywhere but a Mac", () => {
    const notifications = center();
    const read = vi.fn(async () => true);
    watchLowPower(() => {}, { platform: "win32", notifications, read });
    expect(notifications.names).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});
