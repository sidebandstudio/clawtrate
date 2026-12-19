// Low Power Mode from `pmset -g` (#3406): read from the settings in use only, in either shape macOS
// prints it, and off whenever it can't be read. The outputs here are written by hand in the shapes
// `pmset -g` prints, one of them as a Mac with High Power Mode prints it.
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  lowPowerIn,
  lowPowerLines,
  PMSET,
  PMSET_TIME_LIMIT_MS,
  POWER_STATE_CHANGED,
  readLowPower,
  watchLowPower,
  type RunPmset,
} from "../src/main/low-power.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn, execFile: vi.fn() }));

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

  it("#3406: says nothing for settings in use that name neither line, as some Macs print them, and reads off", async () => {
    const neither = `System-wide power settings:
Currently in use:
 standby              1
 powernap             1
 networkoversleep     0
 disksleep            10
 sleep                1
 hibernatemode        3
 displaysleep         10
 tcpkeepalive         1
 womp                 1
`;
    expect(lowPowerIn(neither)).toBeUndefined();
    expect(lowPowerLines(neither)).toEqual([]);
    expect(
      await readLowPower("darwin", (_file, _args, _options, done) => done(null, neither)),
    ).toBe(false);
  });

  it("#3406: tells a Low Power Mode line it doesn't understand from one it does, and reads neither strange one as on", () => {
    const section = (line: string) => `Currently in use:\n sleep                1\n ${line}\n`;
    expect(lowPowerLines(section("powermode            2"))).toEqual([
      { line: "powermode            2", understood: true },
    ]);
    expect(lowPowerLines(section("lowpowermode         1"))).toEqual([
      { line: "lowpowermode         1", understood: true },
    ]);
    for (const strange of [
      "powermode            3",
      "lowpowermode         2",
      "powermode            1 (low power)",
      "lowpowermode         on",
    ]) {
      expect(lowPowerLines(section(strange)), strange).toEqual([
        { line: strange, understood: false },
      ]);
      expect(lowPowerIn(section(strange)) === true, strange).toBe(false);
    }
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

/** The three shapes `pmset -g` is seen to print, as text. */
const REAL_SHAPES = {
  // A Mac with High Power Mode, as one printed it with a read-only `pmset -g`.
  highPowerMode: `System-wide power settings:
 SleepDisabled\t\t1
Currently in use:
 standby              1
 Sleep On Power Button 1
 hibernatefile        /var/vm/sleepimage
 powernap             1
 networkoversleep     0
 disksleep            10
 sleep                0 (sleep prevented by caffeinate, caffeinate, caffeinate, powerd)
 hibernatemode        3
 ttyskeepawake        1
 displaysleep         0
 tcpkeepalive         1
 powermode            2
 womp                 1
`,
  // A Mac that prints lowpowermode, in the same layout.
  lowPowerMode: `System-wide power settings:
Currently in use:
 standby              1
 Sleep On Power Button 1
 hibernatefile        /var/vm/sleepimage
 powernap             1
 networkoversleep     0
 disksleep            10
 sleep                1
 hibernatemode        3
 lowpowermode         1
 ttyskeepawake        1
 displaysleep         10
 tcpkeepalive         1
`,
  // A Mac that names neither, as the CI runner's does.
  neither: `System-wide power settings:
Currently in use:
 standby              1
 Sleep On Power Button 1
 hibernatefile        /var/vm/sleepimage
 powernap             1
 networkoversleep     0
 disksleep            10
 sleep                1
 hibernatemode        3
 ttyskeepawake        1
 displaysleep         10
 tcpkeepalive         1
`,
};

/** What the real-host check requires of what it reads: each Low Power Mode line understood. */
const understood = (output: string) => lowPowerLines(output).every((line) => line.understood);

describe("#3406: the three shapes pmset -g prints", () => {
  it("#3406: reads High Power Mode's powermode 2 as off, lowpowermode 1 as on, and neither line as off", async () => {
    const read = (output: string) =>
      readLowPower("darwin", (_file, _args, _options, done) => done(null, output));
    expect(lowPowerIn(REAL_SHAPES.highPowerMode)).toBe(false);
    expect(await read(REAL_SHAPES.highPowerMode)).toBe(false);
    expect(lowPowerIn(REAL_SHAPES.lowPowerMode)).toBe(true);
    expect(await read(REAL_SHAPES.lowPowerMode)).toBe(true);
    expect(lowPowerIn(REAL_SHAPES.neither)).toBeUndefined();
    expect(await read(REAL_SHAPES.neither)).toBe(false);
    for (const output of Object.values(REAL_SHAPES)) expect(understood(output)).toBe(true);
  });

  it("#3406: reports an unknown value in either line as not understood, failing the real-host check, and the app reads it as off", async () => {
    for (const [from, to] of [
      ["powermode            2", "powermode            7"],
      ["lowpowermode         1", "lowpowermode         yes"],
    ] as const) {
      const output = (
        from.startsWith("powermode") ? REAL_SHAPES.highPowerMode : REAL_SHAPES.lowPowerMode
      ).replace(from, to);
      expect(output).toContain(to);
      expect(lowPowerLines(output), to).toEqual([{ line: to, understood: false }]);
      expect(understood(output), to).toBe(false);
      expect(
        await readLowPower("darwin", (_file, _args, _options, done) => done(null, output)),
        to,
      ).toBe(false);
    }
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

describe("#312: watching Windows Energy Saver", () => {
  const windowsHelper = "C:\\Program Files\\Clawtrate\\ClawtrateEnergySaver.exe";
  const notifications = {
    subscribeLocalNotification: vi.fn(() => 1),
    unsubscribeLocalNotification: vi.fn(),
  };
  const options = { platform: "win32", windowsHelper, notifications } as const;

  beforeEach(() => {
    vi.useFakeTimers();
    spawn.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  function start() {
    const child = Object.assign(new EventEmitter(), {
      pid: 123,
      stdin: Object.assign(new EventEmitter(), { end: vi.fn(), destroy: vi.fn() }),
      stdout: Object.assign(new EventEmitter(), { destroy: vi.fn() }),
      unref: vi.fn(),
      kill: vi.fn(),
    });
    spawn.mockReturnValueOnce(child);
    const told: boolean[] = [];
    const stop = watchLowPower((on) => told.push(on), options);
    const send = (text: string) => child.stdout.emit("data", Buffer.from(text, "latin1"));
    return { child, told, send, stop };
  }

  it("#312: starts only the supplied absolute Windows helper, hidden with no shell or arguments", () => {
    const read = vi.fn(async () => false);
    const told = vi.fn();
    watchLowPower(told, { platform: "win32", notifications, read })();
    watchLowPower(told, { ...options, windowsHelper: "ClawtrateEnergySaver.exe" })();
    watchLowPower(told, { ...options, platform: "linux", read })();
    expect(spawn).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(told).not.toHaveBeenCalled();

    const { child, stop } = start();
    expect(spawn).toHaveBeenCalledExactlyOnceWith(windowsHelper, [], {
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      env: {},
    });
    expect(notifications.subscribeLocalNotification).not.toHaveBeenCalled();
    stop();
    child.emit("exit");
  });

  it("#312: reports the first state and changes across split or joined lines, ignoring duplicates", () => {
    const { child, send, told, stop } = start();
    send("0\r");
    expect(told).toEqual([]);
    send("\n0\n1\r\n1\n0");
    expect(told).toEqual([false, true]);
    send("\n");
    child.emit("close");
    expect(told).toEqual([false, true, false]);
    stop();
  });

  it("#312: ignores non-ASCII, malformed, overlong and incomplete lines and resumes at a newline", () => {
    const { child, send, told, stop } = start();
    send("\xb1\n\n1 \n 1\n1\0\n01\n2\n1\r\r\ntrue\n");
    send("1".repeat(100_000));
    send("1\n0\n1");
    expect(told).toEqual([false]);
    send("\n0");
    expect(told).toEqual([false, true]);
    stop();
    child.emit("exit");
  });

  it("#312: stays off if the helper cannot start, including a spawn error without pipes", () => {
    spawn.mockImplementationOnce(() => {
      throw new Error("ENOENT");
    });
    const told = vi.fn();
    watchLowPower(told, options)();
    expect(told).toHaveBeenCalledExactlyOnceWith(false);

    const child = new EventEmitter();
    spawn.mockReturnValueOnce(child);
    told.mockClear();
    const stop = watchLowPower(told, options);
    child.emit("error", new Error("ENOENT"));
    child.emit("close");
    stop();
    expect(told).toHaveBeenCalledExactlyOnceWith(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#312: a silent or malformed startup times out, reports off and stops only the owned helper", () => {
    for (const output of ["", "bad\n1\r"]) {
      const { child, send, told, stop } = start();
      vi.advanceTimersByTime(9_000);
      send(output);
      expect(told).toEqual([]);
      vi.advanceTimersByTime(1_000);
      expect(told).toEqual([false]);
      expect(child.stdin.end).toHaveBeenCalledOnce();
      expect(child.kill).not.toHaveBeenCalled();
      send("\n1\n");
      vi.advanceTimersByTime(1_000);
      expect(child.stdin.destroy).toHaveBeenCalledOnce();
      expect(child.unref).toHaveBeenCalledOnce();
      expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
      child.emit("close");
      stop();
      expect(told).toEqual([false]);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("#312: repeated reports keep the watch alive without repeating a motion change", () => {
    const { child, send, told, stop } = start();
    send("0\n");
    for (const line of ["0\n", "0\n", "0\n", "1\n", "1\n", "1\n", "1\n"]) {
      vi.advanceTimersByTime(60_000);
      send(line);
    }
    expect(told).toEqual([false, true]);
    expect(child.stdin.end).not.toHaveBeenCalled();
    stop();
    child.emit("exit");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#312: after a delayed timer the helper has a full minute to report again", () => {
    const { child, send, told, stop } = start();
    send("1\n");
    // The first timer runs on wake. A heartbeat can still arrive one interval later.
    vi.setSystemTime(Date.now() + 8 * 60 * 60 * 1_000);
    vi.advanceTimersToNextTimer();
    vi.advanceTimersByTime(60_000);
    send("1\r\n");
    vi.advanceTimersByTime(60_000);
    expect(told).toEqual([true]);
    expect(child.stdin.end).not.toHaveBeenCalled();
    stop();
    child.emit("exit");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#312: a stalled helper releases paused motion even with malformed or unfinished output", () => {
    const { child, send, told, stop } = start();
    send("1\n");
    vi.advanceTimersByTime(179_000);
    send("01\n1\r");
    expect(told).toEqual([true]);
    vi.advanceTimersByTime(1_000);
    expect(told).toEqual([true, false]);
    expect(child.stdin.end).toHaveBeenCalledOnce();
    send("\n1\n");
    child.emit("exit");
    stop();
    expect(told).toEqual([true, false]);
    expect(vi.getTimerCount()).toBe(0);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("#312: releases paused motion once when the helper exits or either pipe fails", () => {
    for (const failure of ["exit", "close", "error", "stdin", "stdout", "end"] as const) {
      const { child, send, told, stop } = start();
      send("1\n");
      if (failure === "stdin" || failure === "stdout") child[failure].emit("error", new Error());
      else if (failure === "end") child.stdout.emit("end");
      else child.emit(failure);
      expect(told, failure).toEqual([true, false]);
      send("1\n");
      child.emit("close");
      stop();
      expect(told, failure).toEqual([true, false]);
      expect(vi.getTimerCount()).toBe(0);
      expect(child.kill).not.toHaveBeenCalled();
    }
  });

  it("#312: stops once by closing stdin, ignores late events and cancels escalation on exit", () => {
    const { child, send, told, stop } = start();
    send("1\n");
    stop();
    stop();
    expect(child.stdin.end).toHaveBeenCalledOnce();
    expect(child.stdout.listenerCount("data")).toBe(0);
    expect(child.stdout.destroy).toHaveBeenCalledOnce();
    send("0\n");
    child.stdin.emit("error", new Error("EPIPE"));
    child.emit("exit");
    child.emit("error", new Error());
    expect(told).toEqual([true]);
    expect(vi.getTimerCount()).toBe(0);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("#312: gives a stuck helper time to exit on EOF before stopping just that child", () => {
    const { child, stop } = start();
    stop();
    expect(child.stdin.end).toHaveBeenCalledOnce();
    expect(child.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    stop();
    expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
    expect(vi.getTimerCount()).toBe(0);
  });
});
