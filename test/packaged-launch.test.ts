// How the launch check waits for a packaged app's window (e2e-packaged/window-ready.ts). The app
// opens it only once its engine has started, so the check's debugging connection can have no page
// for as long as that start takes: a stand-in connection here, whose page comes when a test says.
import type { Page } from "@playwright/test";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reportedExit, type AppExit } from "../e2e-packaged/overlay-diagnostics.ts";
import { firstPage, msUntil } from "../e2e-packaged/window-ready.ts";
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

const running = (): AppExit => "not reported";

/** Where a wait stands: the page, its error, or still waiting; and when it settled, from now. */
function watch(waiting: Promise<Page>) {
  const from = performance.now();
  const state: { page?: Page; error?: Error; settledAt?: number } = {};
  waiting.then(
    (page) => Object.assign(state, { page, settledAt: performance.now() - from }),
    (error: Error) => Object.assign(state, { error, settledAt: performance.now() - from }),
  );
  return state;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the launch check's wait for the app's window", () => {
  it("#311: waits past five seconds for a window that opens late, as on a slow first start", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const app = connection();
    const wait = watch(firstPage(app.browser, running, performance.now() + 30_000));
    // A copy capped at 1% of the processor opened its window 9.4 s after its debugging port.
    await vi.advanceTimersByTimeAsync(9_400);
    expect(wait).toEqual({});
    app.open();
    await vi.advanceTimersByTimeAsync(100);
    expect(wait.page).toEqual({ name: "window" });
    expect(wait.settledAt).toBeLessThanOrEqual(9_500);
  });

  it("#311: takes a window that is already open without waiting", async () => {
    const app = connection();
    app.open();
    await expect(firstPage(app.browser, running, performance.now())).resolves.toEqual({
      name: "window",
    });
  });

  it("#311: fails at its deadline, and not before, when no window ever opens", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const app = connection();
    const wait = watch(firstPage(app.browser, running, performance.now() + 30_000));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(wait).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(wait.error?.message).toBe("the app opened no window in 30000 ms, and had not exited");
    expect(wait.settledAt).toBe(30_000);
  });

  it("#311: fails at once, saying how, when the app exits before its window", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const app = connection();
    let exit: AppExit = "not reported";
    const wait = watch(firstPage(app.browser, () => exit, performance.now() + 30_000));
    await vi.advanceTimersByTimeAsync(1_200);
    exit = { code: 1, signal: null };
    await vi.advanceTimersByTimeAsync(100);
    expect(wait.error?.message).toBe("the app exited with 1 before it opened its window");
    expect(wait.settledAt).toBeLessThanOrEqual(1_300);

    const killed = connection();
    const ended = watch(
      firstPage(
        killed.browser,
        () => ({ code: null, signal: "SIGKILL" }),
        performance.now() + 30_000,
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(ended.error?.message).toBe("the app ended by SIGKILL before it opened its window");
  });

  it("#311: fails at once when the debugging connection closes before the window", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const app = connection();
    const wait = watch(firstPage(app.browser, running, performance.now() + 30_000));
    await vi.advanceTimersByTimeAsync(800);
    app.close();
    await vi.advanceTimersByTimeAsync(100);
    expect(wait.error?.message).toBe(
      "the app's debugging connection closed before it opened its window",
    );
    expect(wait.settledAt).toBeLessThanOrEqual(900);
  });

  it("#311: hears the first app's exit from the file its runner writes, and nothing before it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    // As global-setup.ts's reportExit writes it: a whole file, renamed into place.
    const file = join(tempDir("packaged-launch-"), "app-exit.json");
    const app = connection();
    const wait = watch(
      firstPage(app.browser, () => reportedExit(file), performance.now() + 30_000),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(wait).toEqual({});
    writeFileSync(`${file}.tmp`, JSON.stringify({ code: 3221225477, signal: null }));
    renameSync(`${file}.tmp`, file);
    await vi.advanceTimersByTimeAsync(100);
    expect(wait.error?.message).toBe("the app exited with 3221225477 before it opened its window");
  });

  it("#311: gives Playwright a timeout of at least 1 ms at or past the deadline, never 0", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const deadline = performance.now() + 250;
    expect(msUntil(deadline)).toBe(250);
    vi.advanceTimersByTime(250);
    expect(msUntil(deadline)).toBe(1);
    vi.advanceTimersByTime(5_000);
    expect(msUntil(deadline)).toBe(1);
  });
});
