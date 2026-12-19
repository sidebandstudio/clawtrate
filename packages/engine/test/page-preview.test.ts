import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { browserPath, previewInChrome } from "../src/tools/page-preview.ts";

/** How late the browser answers: past the page's own 14 s, as a first start after boot can. */
const LATE_MS = 15_000;

/** What the stand-in browser answers each command the preview sends, as Chrome does. */
const ANSWERS: Record<string, object> = {
  "Target.setDiscoverTargets": {},
  "Target.createTarget": { targetId: "tab" },
  "Target.attachToTarget": { sessionId: "session" },
  // A tab whose blank page has committed.
  "Page.getFrameTree": { frameTree: { frame: { url: "data:text/html," } } },
  "Inspector.enable": {},
  "Emulation.setDeviceMetricsOverride": {},
  "Emulation.setEmulatedMedia": {},
  "Runtime.evaluate": { result: { objectId: "global" } },
  "Runtime.callFunctionOn": { result: { value: { height: 100, errors: [] } } },
  "Page.captureScreenshot": { data: "iVBORw0KGgo=" },
};

const browser = vi.hoisted(() => ({
  exists: vi.fn<(path: string) => boolean>(() => true),
  spawned: Promise.withResolvers<void>(),
  /** When it first answered, on the test's clock, and whether the preview ended it before then. */
  answeredAt: undefined as number | undefined,
  endedEarly: false,
}));

vi.mock("node:fs", () => ({ existsSync: browser.exists }));

// A browser on the test's clock: it hears every command at once, and answers none until LATE_MS
// after it was started. Its start takes no real time, so a runner's speed doesn't move the margin.
vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcess>();
  return {
    ...original,
    spawn: () => {
      const child = Object.assign(new EventEmitter(), {
        exitCode: null as number | null,
        killed: false,
        stdio: [null, null, null, new PassThrough(), new PassThrough()] as const,
        kill() {
          if (browser.answeredAt === undefined) browser.endedEarly = true;
          child.killed = true;
          child.exitCode = 0;
          queueMicrotask(() => {
            child.emit("exit", 0, null);
            child.emit("close", 0, null);
          });
          return true;
        },
      });
      const [, , , commands, answers] = child.stdio;
      const queued: { id: number; method: string }[] = [];
      let ready = false;
      const answer = ({ id, method }: { id: number; method: string }) => {
        browser.answeredAt ??= Date.now();
        answers.write(JSON.stringify({ id, result: ANSWERS[method] ?? {} }) + "\0");
      };
      let heard = "";
      commands.setEncoding("utf8");
      commands.on("data", (chunk: string) => {
        heard += chunk;
        let at;
        while ((at = heard.indexOf("\0")) !== -1) {
          const command = JSON.parse(heard.slice(0, at));
          heard = heard.slice(at + 1);
          if (ready) answer(command);
          else queued.push(command);
        }
      });
      setTimeout(() => {
        ready = true;
        queued.splice(0).forEach(answer);
      }, LATE_MS);
      browser.spawned.resolve();
      return child;
    },
  };
});

afterEach(() => {
  browser.exists.mockReset();
  vi.useRealTimers();
});

const chrome64 = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const edge32 = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const chrome32 = "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe";
const edge64 = "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe";

it("#312: Windows previews check only the four fixed locations when no browser is installed", () => {
  browser.exists.mockReturnValue(false);
  expect(browserPath("win32")).toBeUndefined();
  expect(browser.exists.mock.calls.flat()).toEqual([chrome64, edge32, chrome32, edge64]);
});

it("#312: Windows previews still prefer 64-bit Chrome and then x86 Edge", () => {
  expect(browserPath("win32")).toBe(chrome64);
  browser.exists.mockImplementation((path) => path !== chrome64);
  expect(browserPath("win32")).toBe(edge32);
});

it("#312: Windows previews find x86 Chrome or 64-bit Edge installed alone", () => {
  for (const installed of [chrome32, edge64]) {
    browser.exists.mockImplementation((path) => path === installed);
    expect(browserPath("win32")).toBe(installed);
  }
});

it("#312: Mac and Linux previews still prefer their system Chrome", () => {
  expect(browserPath("darwin")).toBe(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  );
  expect(browserPath("linux")).toBe("/usr/bin/google-chrome");
});

it("F-065 a private preview waits for a browser that is slow to start", async ({ skip }) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const started = Date.now();
  const input = { frame: "", worker: "", page: "", width: 360, offset: 0, dark: true, check: "" };
  const result = previewInChrome("() => ({})", input, new AbortController().signal).catch(
    (error: Error) => error,
  );
  // The browser is started once the preview's folder is made, on the disk, in real time.
  await Promise.race([browser.spawned.promise, result]);
  const early = await Promise.race([result, Promise.resolve(undefined)]);
  if (early instanceof Error && /Preview needs Chrome/.test(early.message)) skip();
  await vi.advanceTimersByTimeAsync(LATE_MS);
  expect(await result).toMatchObject({ png: "iVBORw0KGgo=" });
  // It answered only after the page's own 14 s, and the preview waited for it.
  expect(browser.answeredAt! - started).toBeGreaterThanOrEqual(LATE_MS);
  expect(browser.endedEarly).toBe(false);
});
