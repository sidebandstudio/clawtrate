import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { previewInChrome } from "../src/tools/page-preview.ts";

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
  spawned: Promise.withResolvers<void>(),
  /** When it first answered, on the test's clock, and whether the preview ended it before then. */
  answeredAt: undefined as number | undefined,
  endedEarly: false,
}));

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
  vi.useRealTimers();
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
