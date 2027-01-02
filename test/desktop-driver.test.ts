import { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { debuggingPort, ownWindow } from "../e2e-packaged/desktop-driver.ts";
import type { AppExit } from "../e2e-packaged/overlay-diagnostics.ts";

vi.mock("node:fs", () => ({ existsSync: () => true, readFileSync: vi.fn() }));

beforeEach(() => {
  vi.mocked(readFileSync).mockReset();
});

it.each(["EBUSY", "ENOENT"])(
  "retries a %s read of Chromium's debugging port file",
  async (code) => {
    vi.mocked(readFileSync).mockImplementationOnce(() => {
      throw Object.assign(new Error(code), { code });
    });
    vi.mocked(readFileSync).mockReturnValueOnce("42000\n/devtools/browser/fixture");
    await expect(debuggingPort("profile", new ChildProcess())).resolves.toBe(42000);
  },
);

it("propagates other debugging port read errors immediately", async () => {
  const denied = Object.assign(new Error("permission denied"), { code: "EACCES" });
  vi.mocked(readFileSync).mockImplementationOnce(() => {
    throw denied;
  });
  await expect(debuggingPort("profile", new ChildProcess())).rejects.toBe(denied);
});

it("#6985: stops waiting for the debugging port once a signal has ended the app", async () => {
  vi.mocked(readFileSync).mockImplementation(() => {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
  // As Chromium ends itself on Linux when it finds no sandbox it can use.
  const app = new ChildProcess();
  Object.defineProperty(app, "signalCode", { value: "SIGTRAP" });
  await expect(debuggingPort("profile", app)).rejects.toThrow("the app exited with SIGTRAP");
  expect(readFileSync).toHaveBeenCalledTimes(1);
});

it("waits while Chromium's debugging port file is empty or partly written", async () => {
  vi.mocked(readFileSync)
    .mockReturnValueOnce("")
    .mockReturnValueOnce("420")
    .mockReturnValueOnce("42000\n/devtools/browser/fixture");
  await expect(debuggingPort("profile", new ChildProcess())).resolves.toBe(42000);
  expect(readFileSync).toHaveBeenCalledTimes(3);
});

/** A debugging connection to an app whose pages are at `urls`, which a test changes as they open. */
function connection(...urls: string[]) {
  const pages = () => urls.map((url) => ({ url: () => url }) as Page);
  return { urls, contexts: () => [{ pages }] as never, isConnected: () => true };
}
const OWN = "file:///app/out/renderer/index.html";
/** As a slow start's small window has it (apps/desktop/src/main/small-window.ts). */
const SMALL = "data:text/html;charset=utf-8;base64,PHA+";
const notReported = (): AppExit => "not reported";
/** The wait's clock, moved only by a test. */
const stopClock = () => vi.useFakeTimers({ toFake: ["Date"] });

vi.mock("node:timers/promises", () => ({
  // With the clock stopped, a pause moves it on; else it takes no time.
  setTimeout: async (ms: number) => void (vi.isFakeTimers() && vi.advanceTimersByTime(ms)),
}));
afterEach(() => void vi.useRealTimers());

it.each([
  ["before", [SMALL, OWN]],
  ["after", [OWN, SMALL]],
])(
  "#311: a launch check takes the app's own window with a slow start's small window listed %s it",
  async (_order, urls) => {
    expect((await ownWindow(connection(...urls), notReported)).url()).toBe(OWN);
  },
);

it("#311: a launch check waits for the app's own window past five seconds of a slow start", async () => {
  stopClock();
  const app = connection("", SMALL);
  const start = Date.now();
  const exit = () => {
    if (Date.now() - start > 20_000) app.urls[0] = OWN;
    return notReported();
  };
  expect((await ownWindow(app, exit)).url()).toBe(OWN);
  expect(Date.now() - start).toBeGreaterThan(20_000);
});

it.each([
  ["code", { code: 1, signal: null }, "1"],
  ["signal", { code: null, signal: "SIGABRT" }, "SIGABRT"],
])(
  "#311: an app that ends before its window opens fails the launch check at once with its exit %s",
  async (_kind, ended, said) => {
    stopClock();
    const start = Date.now();
    await expect(ownWindow(connection(SMALL), () => ended)).rejects.toThrow(
      `the app exited with ${said} before its window opened`,
    );
    expect(Date.now()).toBe(start);
  },
);

it("#311: a start that never opens the app's own window still fails the launch check, naming what it showed", async () => {
  stopClock();
  await expect(ownWindow(connection("", SMALL), notReported)).rejects.toThrow(
    "the app did not open its own window in 30 seconds: its pages are blank, data, and its debugging connection is open",
  );
});
