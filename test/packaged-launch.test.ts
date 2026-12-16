// How the launch check waits for a packaged app's first screen (e2e-packaged/window-ready.ts). The
// app opens its window only once its engine has started, so the check's debugging connection can
// have no page for as long as that start takes: a stand-in connection here, whose page comes when a
// test says, and stand-ins for Playwright's waits, which take as long as a test says.
import type { Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reportedExit, type AppExit } from "../e2e-packaged/overlay-diagnostics.ts";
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

describe("the launch check's wait for the app's first screen", () => {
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
    await vi.advanceTimersByTimeAsync(1_800);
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
    await vi.advanceTimersByTimeAsync(30_500);
    expect(attached.error?.message).toBe(
      "the app's debugging connection was ready 500 ms after its first screen was due",
    );
    expect(held).toBe(app.browser);
  });

  it("#311: refuses a window found only after the deadline, as when the runner is held up", async () => {
    const deadline = machineNow() + 5;
    let looks = 0;
    const late = {
      contexts: () => {
        // The first look comes too late: this process was busy past the deadline.
        looks += 1;
        const until = deadline + 20;
        while (machineNow() <= until);
        return [{ pages: () => [{ name: "window" }] }] as never;
      },
      isConnected: () => true,
    };
    await expect(firstScreen(deadline, notReported).window(late)).rejects.toThrow(
      /^the app's window was ready \d+ ms after its first screen was due$/,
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
    await expect(screen.step("bot list", run)).rejects.toThrow(
      "the app's first screen was due before its bot list was asked for",
    );
    expect(run).toHaveBeenCalledTimes(2);
    expect(() => firstScreen(Number(undefined), notReported)).toThrow(
      "the app's first screen has no deadline",
    );
  });

  it("#311: fails at its deadline, and not before, when no window ever opens", async () => {
    stopClocks();
    const app = connection();
    const screen = firstScreen(machineNow() + FIRST_SCREEN_MS, notReported);
    const shown = watch(screen.window(app.browser));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(shown).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(shown.error?.message).toBe("the app opened no window in 30000 ms, and had not exited");
    expect(shown.settledAt).toBe(30_000);
    expect(vi.getTimerCount(), "no timer left behind").toBe(0);
  });

  it("#311: fails at once, saying how, when the app exits before its window", async () => {
    stopClocks();
    const app = connection();
    let exit: AppExit = "not reported";
    const shown = watch(
      firstScreen(machineNow() + FIRST_SCREEN_MS, () => exit).window(app.browser),
    );
    await vi.advanceTimersByTimeAsync(1_200);
    exit = { code: 1, signal: null };
    await vi.advanceTimersByTimeAsync(100);
    expect(shown.error?.message).toBe("the app exited with 1 before it opened its window");
    expect(shown.settledAt).toBe(1_300);

    const killed = watch(
      firstScreen(machineNow() + FIRST_SCREEN_MS, () => ({ code: null, signal: "SIGKILL" })).window(
        connection().browser,
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(killed.error?.message).toBe("the app ended by SIGKILL before it opened its window");
  });

  it("#311: fails at once when the debugging connection closes before the window", async () => {
    stopClocks();
    const app = connection();
    const shown = watch(
      firstScreen(machineNow() + FIRST_SCREEN_MS, notReported).window(app.browser),
    );
    await vi.advanceTimersByTimeAsync(800);
    app.close();
    await vi.advanceTimersByTimeAsync(100);
    expect(shown.error?.message).toBe(
      "the app's debugging connection closed before it opened its window",
    );
    expect(shown.settledAt).toBe(900);
  });

  it("#311: hears the first app's exit from the file its runner writes, and nothing before it", async () => {
    stopClocks();
    // As global-setup.ts's reportExit writes it: a whole file, renamed into place.
    const file = join(tempDir("packaged-launch-"), "app-exit.json");
    const app = connection();
    const shown = watch(
      firstScreen(machineNow() + FIRST_SCREEN_MS, () => reportedExit(file)).window(app.browser),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(shown).toEqual({});
    writeFileSync(`${file}.tmp`, JSON.stringify({ code: 3221225477, signal: null }));
    renameSync(`${file}.tmp`, file);
    await vi.advanceTimersByTimeAsync(100);
    expect(shown.error?.message).toBe("the app exited with 3221225477 before it opened its window");
  });
});
