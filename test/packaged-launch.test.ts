// How the launch check waits for a packaged app's first screen (e2e-packaged/window-ready.ts). The
// app opens its window only once its engine has started, so the check's debugging connection can
// have no page for as long as that start takes: a stand-in connection here, whose page comes when a
// test says, and stand-ins for Playwright's waits, which take as long as a test says.
import type { Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { debuggingPort } from "../e2e-packaged/desktop-driver.ts";
import { exitOf, reportedExit, type AppExit } from "../e2e-packaged/overlay-diagnostics.ts";
import { FIRST_SCREEN_MS, firstScreen, machineNow } from "../e2e-packaged/window-ready.ts";
import { tempDir } from "./temp-dir.ts";

/** A debugging connection with no page until `open`, which `close` ends. */
function connection() {
  const pages: Page[] = [];
  let connected = true;
  return {
    browser: {
      contexts: () => [{ pages: () => [...pages] }] as never,
      isConnected: () => connected,
    },
    open: (page = { name: "window" } as unknown as Page) => pages.push(page),
    close: () => (connected = false),
  };
}

const notReported = (): AppExit => "not reported";

/** Where a wait stands: its value, its error, or still waiting; and when it settled, from now. */
function watch<T>(waiting: Promise<T>) {
  const from = machineNow();
  const state: { value?: T; error?: Error; settledAt?: number } = {};
  waiting.then(
    (value) => Object.assign(state, { value, settledAt: machineNow() - from }),
    (error: Error) => Object.assign(state, { error, settledAt: machineNow() - from }),
  );
  return state;
}

/** The clocks the wait reads, stopped: they move only as a test moves them. */
const stopClocks = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "hrtime"] });

/** Settles with `value` after `ms`, whatever timeout it was given. */
const after = <T>(ms: number, value?: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value as T), ms));

/**
 * A wait like Playwright's expect: a first look at once, then a look every 100 ms until `ready`
 * says yes or `timeout` has passed. Each timeout it was given is noted.
 */
function playwrightWait(ready: () => boolean) {
  const timeouts: number[] = [];
  const wait = (timeout: number) =>
    new Promise<void>((resolve, reject) => {
      timeouts.push(timeout);
      const start = machineNow();
      const look = () => {
        if (ready()) return resolve();
        const left = timeout - (machineNow() - start);
        if (left <= 0) return reject(new Error(`Timeout ${timeout}ms exceeded.`));
        setTimeout(look, Math.min(100, left));
      };
      look();
    });
  return { wait, timeouts };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the spelling copy's cleanup", () => {
  let check: () => Promise<void>;
  const spawn = vi.fn();
  const processesUsing = vi.fn<() => number[]>();
  const connectOverCDP = vi.fn();
  const askToClose = vi.fn();

  // Run F-393 itself with a stand-in Windows copy. Only its final process check
  // needs a real assertion here. No browser or system process is started.
  beforeAll(async () => {
    const test = Object.assign(
      (title: string, run: () => Promise<void>) => {
        if (title.startsWith("F-393:")) check = run;
      },
      {
        describe: { configure: vi.fn() },
        beforeAll: vi.fn(),
        afterAll: vi.fn(),
        afterEach: vi.fn(),
        setTimeout: vi.fn(),
      },
    );
    vi.doMock("@playwright/test", () => ({
      test,
      chromium: { connectOverCDP },
      expect: Object.assign(
        (value: unknown, message?: string) =>
          Object.assign(expect(value, message), {
            toHaveTitle: vi.fn(),
            toBeVisible: vi.fn(),
          }),
        { poll: () => ({ toBe: vi.fn() }) },
      ),
    }));
    vi.doMock("node:child_process", () => ({ spawn }));
    vi.doMock("node:timers/promises", () => ({ setTimeout: async () => {} }));
    vi.doMock("../e2e-packaged/global-setup.ts", () => ({
      CHECKOUT: "",
      launchPlace: () => ({}),
      launchArgs: () => [],
      packagedExecutable: () => "copy",
      processesUsing,
    }));
    vi.doMock("../e2e-packaged/desktop-driver.ts", () => ({ debuggingPort: async () => 1 }));
    vi.doMock("../e2e-packaged/windows.ts", () => ({ askToClose }));
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    try {
      Object.defineProperty(process, "platform", { value: "win32" });
      await import("../e2e-packaged/launch.spec.ts");
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  function run(failure?: Error) {
    vi.stubEnv("CLAWTRATE_PACKAGED_PLACE", tempDir("packaged-copy-"));
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    const copy = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      signalCode: null,
      kill: vi.fn(() => copy.emit("exit")),
    });
    spawn.mockImplementationOnce((_: string, args: string[]) => {
      const log = args
        .find((arg) => arg.startsWith("--log-net-log="))!
        .slice("--log-net-log=".length);
      writeFileSync(log, '{"events":[]}');
      return copy;
    });
    connectOverCDP.mockImplementationOnce(async () => {
      if (failure) throw failure;
      return { contexts: () => [{ pages: () => [{ getByTestId: vi.fn() }] }], close: vi.fn() };
    });
    askToClose.mockImplementationOnce(() => {
      copy.exitCode = 0;
      copy.emit("exit");
      return null;
    });
    return { result: check(), printed, copy };
  }

  const startup = new Error("connectOverCDP failed");
  const lookup = new Error("process list timed out");

  it("#311: keeps the startup failure and reports a failed process lookup", async () => {
    processesUsing.mockImplementationOnce(() => {
      throw lookup;
    });
    const { result, printed, copy } = run(startup);
    await expect(result).rejects.toBe(startup);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(copy.kill.mock.calls).toEqual([["SIGKILL"]]);
    expect(printed).toHaveBeenCalledWith(expect.any(String), lookup);
  });

  it("#311: keeps the startup failure and reports every remaining PID", async () => {
    processesUsing.mockReturnValue([41001, 41002]);
    const { result, printed } = run(startup);
    await expect(result).rejects.toBe(startup);
    expect(printed.mock.calls[0]?.[1]).toMatchObject({
      message: expect.stringMatching(/41001[\s\S]*41002/),
    });
  });

  it("#311: keeps a startup failure alone when the copy is gone", async () => {
    processesUsing.mockReturnValue([]);
    const { result, printed, copy } = run(startup);
    await expect(result).rejects.toBe(startup);
    expect(copy.kill).toHaveBeenCalledWith("SIGKILL");
    expect(printed).not.toHaveBeenCalled();
  });

  it("#311: fails a successful launch if the process lookup fails", async () => {
    processesUsing.mockImplementationOnce(() => {
      throw lookup;
    });
    const { result } = run();
    await expect(result).rejects.toBe(lookup);
  });

  it("#311: fails a successful launch if the copy leaves processes behind", async () => {
    processesUsing.mockReturnValue([41001, 41002]);
    const { result } = run();
    await expect(result).rejects.toThrow(/41001[\s\S]*41002/);
  });

  it("#311: passes when the copy launches and leaves no processes", async () => {
    processesUsing.mockReturnValue([]);
    const { result, printed, copy } = run();
    await expect(result).resolves.toBeUndefined();
    expect(copy.kill).not.toHaveBeenCalled();
    expect(printed).not.toHaveBeenCalled();
  });
});

describe("the launch check's wait for the app's first screen", () => {
  it("#311: reports a signal while waiting for the debugging port, even if a port appears later", async () => {
    const dir = tempDir("packaged-launch-");
    const ended = { exitCode: null, signalCode: "SIGTERM" } as ChildProcess;
    const port = debuggingPort(dir, ended);
    writeFileSync(join(dir, "DevToolsActivePort"), "42000\n");
    await expect(port).rejects.toThrow("the app ended by SIGTERM");
  });

  it("#311: reads one clock in every process, so the runner's deadline holds in its worker", () => {
    const before = machineNow();
    const child = Number(
      execFileSync(process.execPath, ["-e", "console.log(Number(process.hrtime.bigint()) / 1e6)"], {
        encoding: "utf8",
      }),
    );
    const after = machineNow();
    expect(child).toBeGreaterThanOrEqual(before);
    expect(child).toBeLessThanOrEqual(after);
  });

  it("#311: passes a slow app whose window comes after 9.4 s and its bot list after 15 s", async () => {
    stopClocks();
    const app = connection();
    const start = machineNow();
    const botList = playwrightWait(() => machineNow() - start >= 15_000);
    const screen = firstScreen(start + FIRST_SCREEN_MS, notReported);
    const shown = watch(
      (async () => {
        const browser = await screen.step("debugging connection", () => after(50, app.browser));
        const page = await screen.window(browser);
        await screen.step("bot list", botList.wait);
        return page;
      })(),
    );
    // A copy capped at 1% of the processor opened its window 9.4 s after its debugging port.
    await vi.advanceTimersByTimeAsync(9_400);
    expect(shown).toEqual({});
    app.open();
    // Seen at the next look, 100 ms after the last, which followed the connection at 50 ms.
    await vi.advanceTimersByTimeAsync(5_649);
    expect(shown).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(shown.value).toEqual({ name: "window" });
    expect(shown.settledAt).toBe(15_050);
    // The bot list was given what was left once the window had come.
    expect(botList.timeouts).toEqual([20_550]);
    expect(vi.getTimerCount(), "no timer left behind").toBe(0);
  });

  it("#311: takes a window that is already open without waiting", async () => {
    const app = connection();
    app.open();
    const screen = firstScreen(machineNow() + FIRST_SCREEN_MS, notReported);
    await expect(screen.window(app.browser)).resolves.toEqual({ name: "window" });
  });

  it("#311: shares one deadline between the first app's connection, window, title and bot list", async () => {
    stopClocks();
    const app = connection();
    const connect = vi.fn((_timeout: number) => after(1_000, app.browser));
    const title = playwrightWait(() => true);
    const botList = playwrightWait(() => false);
    const screen = firstScreen(machineNow() + FIRST_SCREEN_MS, notReported);
    const shown = watch(
      (async () => {
        const browser = await screen.step("debugging connection", connect);
        const page = await screen.window(browser);
        await after(3_000);
        await screen.step("title", title.wait);
        await screen.step("bot list", botList.wait);
        return page;
      })(),
    );
    await vi.advanceTimersByTimeAsync(19_950);
    app.open();
    await vi.advanceTimersByTimeAsync(10_049);
    expect(shown).toEqual({});
    // At the deadline, then a second for an exit to be reported.
    await vi.advanceTimersByTimeAsync(1_001);
    expect(connect).toHaveBeenCalledWith(30_000);
    // The window came at 20 s, the title 3 s later: 7 s were left for both.
    expect(title.timeouts).toEqual([7_000]);
    expect(botList.timeouts).toEqual([7_000]);
    expect(shown.error?.message).toBe("Timeout 7000ms exceeded.");
  });

  it("#311: refuses a bot list that came after the deadline, though its first look matched", async () => {
    stopClocks();
    const app = connection();
    app.open();
    const start = machineNow();
    const screen = firstScreen(start + FIRST_SCREEN_MS, notReported);
    const page = await screen.window(app.browser);
    await vi.advanceTimersByTimeAsync(29_000);
    // Playwright passes an expect whose first look matches, however late that look came.
    const shown = watch(screen.step("bot list", () => after(1_800)));
    await vi.advanceTimersByTimeAsync(2_800);
    expect(page).toEqual({ name: "window" });
    expect(shown.error?.message).toBe(
      "the app's bot list was ready 800 ms after its first screen was due",
    );
    expect(vi.getTimerCount(), "no timer left behind").toBe(0);
  });

  it("#311: refuses a debugging connection that opened after the deadline, and its caller still holds it to close", async () => {
    stopClocks();
    const app = connection();
    let held: unknown;
    const screen = firstScreen(machineNow() + FIRST_SCREEN_MS, notReported);
    const attached = watch(
      screen.step("debugging connection", async () => {
        held = await after(30_500, app.browser);
      }),
    );
    await vi.advanceTimersByTimeAsync(31_500);
    expect(attached.error?.message).toBe(
      "the app's debugging connection was ready 500 ms after its first screen was due",
    );
    expect(held).toBe(app.browser);
  });

  it("#311: refuses a window found only after the deadline, as when the runner is held up", async () => {
    stopClocks();
    const deadline = machineNow() + 5;
    let looks = 0;
    const late = {
      contexts: () => {
        // The first look comes too late: this process was busy past the deadline.
        looks += 1;
        vi.advanceTimersByTime(25);
        return [{ pages: () => [{ name: "window" }] }] as never;
      },
      isConnected: () => true,
    };
    const shown = watch(firstScreen(deadline, notReported).window(late));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(shown.error?.message).toBe(
      "the app's window was ready 20 ms after its first screen was due",
    );
    expect(looks).toBe(1);
  });

  it("#311: gives each step only the time left, and never starts one once none is", async () => {
    stopClocks();
    const run = vi.fn(async (_timeout: number) => {});
    const screen = firstScreen(machineNow() + 250.4, notReported);
    await screen.step("title", run);
    expect(run).toHaveBeenLastCalledWith(251);
    vi.advanceTimersByTime(250);
    await screen.step("title", run);
    // Less than a millisecond is still a millisecond: Playwright reads 0 as no timeout.
    expect(run).toHaveBeenLastCalledWith(1);
    vi.advanceTimersByTime(1);
    const expired = watch(screen.step("bot list", run));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(expired.error?.message).toBe(
      "the app's first screen was due before its bot list was asked for",
    );
    expect(run).toHaveBeenCalledTimes(2);
    expect(() => firstScreen(Number(undefined), notReported)).toThrow(
      "the app's first screen has no deadline",
    );
  });

  it("#311: reports an exit if the worker starts too late or the title matches too late", async () => {
    stopClocks();
    const connect = vi.fn(async () => {});
    const expired = firstScreen(machineNow(), () => ({ code: 1, signal: null }));
    await expect(expired.step("debugging connection", connect)).rejects.toThrow(
      "the app's first screen was due before its debugging connection was asked for. The app exited with 1",
    );
    expect(connect).not.toHaveBeenCalled();

    let exit: AppExit = "not reported";
    const screen = firstScreen(machineNow() + 50, () => exit);
    const title = watch(screen.step("title", () => after(51)));
    await vi.advanceTimersByTimeAsync(51);
    exit = { code: null, signal: "SIGTERM" };
    await vi.advanceTimersByTimeAsync(100);
    expect(title.error?.message).toBe(
      "the app's title was ready 1 ms after its first screen was due. The app ended by SIGTERM",
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#311: fails at its deadline, and not before, when no window ever opens, claiming no more than it knows", async () => {
    stopClocks();
    const app = connection();
    const screen = firstScreen(machineNow() + FIRST_SCREEN_MS, notReported);
    const shown = watch(screen.window(app.browser));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(shown).toEqual({});
    // At the deadline, then a second for an exit to be reported.
    await vi.advanceTimersByTimeAsync(1_001);
    expect(shown.error?.message).toBe(
      "the app opened no window before its first screen was due; its debugging connection was open, and no exit was reported",
    );
    expect(shown.settledAt).toBe(31_000);
    expect(vi.getTimerCount(), "no timer left behind").toBe(0);

    // A record that can't be read says nothing either way.
    const unread = firstScreen(machineNow() + FIRST_SCREEN_MS, () => reportedExit(""));
    const unknown = watch(unread.window(connection().browser));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(unknown.error?.message).toBe(
      "the app opened no window before its first screen was due; its debugging connection was open, and its exit record could not be read",
    );
  });

  it("#311: says how the app ended, at once, when it exits or is ended before its window", async () => {
    stopClocks();
    const app = connection();
    let exit: AppExit = "not reported";
    const shown = watch(
      firstScreen(machineNow() + FIRST_SCREEN_MS, () => exit).window(app.browser),
    );
    await vi.advanceTimersByTimeAsync(1_200);
    exit = { code: 1, signal: null };
    await vi.advanceTimersByTimeAsync(100);
    expect(shown.error?.message).toBe("the app exited with 1 before its window was ready");
    expect((shown.error?.cause as Error).message).toBe(
      "the app exited with 1 before it opened its window",
    );
    expect(shown.settledAt).toBe(1_300);

    const killed = watch(
      firstScreen(machineNow() + FIRST_SCREEN_MS, () => ({ code: null, signal: "SIGKILL" })).window(
        connection().browser,
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(killed.error?.message).toBe("the app ended by SIGKILL before its window was ready");
  });

  it("#311: keeps a closed connection's own error when no exit is reported, and says how the app ended when one is", async () => {
    stopClocks();
    const closing = connection();
    const closed = watch(
      firstScreen(machineNow() + FIRST_SCREEN_MS, notReported).window(closing.browser),
    );
    await vi.advanceTimersByTimeAsync(800);
    closing.close();
    await vi.advanceTimersByTimeAsync(100);
    expect(closed).toEqual({});
    await vi.advanceTimersByTimeAsync(1_000);
    expect(closed.error?.message).toBe(
      "the app's debugging connection closed before it opened its window",
    );
    expect(closed.settledAt).toBe(1_900);

    // The connection drops as the app ends, and its exit is reported just after.
    const ending = connection();
    let exit: AppExit = "not reported";
    const ended = watch(
      firstScreen(machineNow() + FIRST_SCREEN_MS, () => exit).window(ending.browser),
    );
    await vi.advanceTimersByTimeAsync(800);
    ending.close();
    await vi.advanceTimersByTimeAsync(400);
    exit = { code: 1, signal: null };
    await vi.advanceTimersByTimeAsync(100);
    expect(ended.error?.message).toBe("the app exited with 1 before its window was ready");
    expect((ended.error?.cause as Error).message).toBe(
      "the app's debugging connection closed before it opened its window",
    );
    expect(vi.getTimerCount(), "no timer left behind").toBe(0);
  });

  it("#311: hears the first app's exit from the file its runner writes when its connection fails", async () => {
    stopClocks();
    // As global-setup.ts's reportExit writes it: a whole file, renamed into place.
    const file = join(tempDir("packaged-launch-"), "app-exit.json");
    const refused = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), {
      code: "ECONNREFUSED",
    });
    const screen = firstScreen(machineNow() + FIRST_SCREEN_MS, () => reportedExit(file));
    const attached = watch(
      screen.step("debugging connection", () => after(300).then(() => Promise.reject(refused))),
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(attached).toEqual({});
    writeFileSync(`${file}.tmp`, JSON.stringify({ code: 3221225477, signal: null }));
    renameSync(`${file}.tmp`, file);
    await vi.advanceTimersByTimeAsync(100);
    expect(attached.error?.message).toBe(
      "the app exited with 3221225477 before its debugging connection was ready",
    );
    expect(attached.error?.cause).toBe(refused);
  });

  it("#311: hears the copy's exit or signal from Node when its connection or bot list fails", async () => {
    stopClocks();
    const copy = { exitCode: null, signalCode: null } as {
      exitCode: number | null;
      signalCode: NodeJS.Signals | null;
    };
    const exit = () => exitOf(copy as ChildProcess);
    const reset = new Error("socket hang up");
    const attached = watch(
      firstScreen(machineNow() + FIRST_SCREEN_MS, exit).step("debugging connection", () =>
        after(200).then(() => Promise.reject(reset)),
      ),
    );
    await vi.advanceTimersByTimeAsync(400);
    copy.signalCode = "SIGKILL";
    await vi.advanceTimersByTimeAsync(100);
    expect(attached.error?.message).toBe(
      "the app ended by SIGKILL before its debugging connection was ready",
    );
    expect(attached.error?.cause).toBe(reset);

    copy.signalCode = null;
    const app = connection();
    app.open();
    const screen = firstScreen(machineNow() + FIRST_SCREEN_MS, exit);
    await screen.window(app.browser);
    const botList = playwrightWait(() => false);
    const listed = watch(screen.step("bot list", botList.wait));
    await vi.advanceTimersByTimeAsync(2_000);
    copy.exitCode = 1;
    await vi.advanceTimersByTimeAsync(28_100);
    expect(listed.error?.message).toBe("the app exited with 1 before its bot list was ready");
    expect((listed.error?.cause as Error).message).toBe("Timeout 30000ms exceeded.");
    expect(vi.getTimerCount(), "no timer left behind").toBe(0);
  });

  it("#311: keeps the original error, and adds nothing, when the exit record is missing or can't be read", async () => {
    stopClocks();
    const folder = tempDir("packaged-launch-");
    const unreadable = join(folder, "a-folder");
    mkdirSync(unreadable);
    for (const [record, expected] of [
      [join(folder, "never-written.json"), "not reported"],
      [unreadable, "unavailable"],
      ["", "unavailable"],
    ] as const) {
      expect(reportedExit(record), record).toBe(expected);
      const refused = new Error("connect ECONNREFUSED 127.0.0.1:1");
      const attached = watch(
        firstScreen(machineNow() + FIRST_SCREEN_MS, () => reportedExit(record)).step(
          "debugging connection",
          () => Promise.reject(refused),
        ),
      );
      await vi.advanceTimersByTimeAsync(999);
      expect(attached, record).toEqual({});
      await vi.advanceTimersByTimeAsync(1);
      expect(attached.error, record).toBe(refused);
    }
    expect(vi.getTimerCount(), "no timer left behind").toBe(0);
  });
});
