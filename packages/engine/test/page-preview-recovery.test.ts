import type * as ChildProcess from "node:child_process";
import type { Writable } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";
import { pageRuntime } from "../pages/build.ts";
import { PAGE_WITHOUT_BROWSER, previewInChrome } from "../src/tools/page-preview.ts";
import { compilePage } from "../src/tools/page.ts";
import type { ToolResult } from "../src/tools/tool.ts";

// Each temporary browser can be given one fault, injected when the preview asks the page for
// its report, the moment the logged CI failures happened:
// - exit: the browser's main process ends with a command still pending;
// - crash: the tab's renderer is killed, and the pending command never gets an answer. The
//   browser names its processes but not which tab each draws, so every renderer of this
//   temporary browser is ended, by the id it gives;
// - context: the command answers "Cannot find context with specified id";
// - throw: the preview's own function fails in the browser, so its report is empty.
type Fault = "exit" | "crash" | "context" | "throw";
/** The id of the test's own question to the browser, out of the preview's way. */
const PROCESSES = 1e6;
/** A line of Chrome's standard error that says why it stopped. */
const STOPPED = /FATAL|Check failed|Received signal/;
// The preview's refusals: a time limit on its one browser or a first one that failed without
// ending, a fresh one after a crash that didn't finish, and two crashes.
const LIMIT = "Could not capture the page in a temporary browser. Nothing was published.";
const AFTER =
  "The temporary browser crashed while capturing the page, and a fresh one could not finish it. Nothing was published.";
const TWICE =
  "The temporary browser crashed twice while capturing the page. Nothing was published.";

/** What happened to one browser: its fault, if reached, and who ended it. */
interface Browser {
  faulted: boolean;
  /** The test ended it (its exit fault) or the preview did; neither means it died on its own. */
  endedBy: "test" | "preview" | undefined;
  /** Before the preview ended it, the browser said the tab was gone, as the preview hears it. */
  crashed: boolean;
  /** It or its tab ended, so the preview may say it crashed; else it only failed. */
  ended: boolean;
  /** The preview ended it with a command still unanswered. */
  waiting: boolean;
  exit: string | undefined;
  heard: string[];
  /** The last lines Chrome wrote to its standard error. */
  said: string[];
  /** Every line of it that says why Chrome stopped, which other lines can bury. */
  why: string[];
}
const browsers = vi.hoisted(() => ({ faults: [] as (Fault | undefined)[], all: [] as Browser[] }));

/** Whether a browser died with nobody ending it. */
const onItsOwn = (browser: Browser) => browser.exit !== undefined && browser.endedBy === undefined;
/** Whether a browser failed in a way the preview gives a fresh browser for. */
const failed = (browser: Browser | undefined) =>
  browser !== undefined && (browser.faulted || onItsOwn(browser) || browser.crashed);
/** Whether a browser failed because it or its tab ended. */
const ended = (browser: Browser) =>
  onItsOwn(browser) || browser.endedBy === "test" || browser.ended;
/** Whether the preview's own time limit ended a browser that had not failed. */
const timedOut = (browser: Browser | undefined) =>
  browser !== undefined && browser.endedBy === "preview" && browser.waiting && !failed(browser);

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcess>();
  return {
    ...original,
    spawn: (path: string, args: string[], options: ChildProcess.SpawnOptions) => {
      // Only the test reads Chrome's standard error, to print why a browser died on its own.
      const stdio = [...(options.stdio as ChildProcess.StdioPipeNamed[])];
      stdio[2] = "pipe";
      const child: ChildProcess.ChildProcess = original.spawn(path, args, { ...options, stdio });
      const fault = browsers.faults[browsers.all.length];
      const browser: Browser = {
        faulted: false,
        endedBy: undefined,
        crashed: false,
        ended: false,
        waiting: false,
        exit: undefined,
        heard: [],
        said: [],
        why: [],
      };
      browsers.all.push(browser);
      const begun = Date.now();
      const note = (line: string) => browser.heard.push(`${Date.now() - begun} ms ${line}`);
      const said = (lines: string[]) => {
        browser.said = [...browser.said, ...lines].slice(-20);
        browser.why.push(...lines.filter((each) => STOPPED.test(each)));
      };
      let line = "";
      const stderr = child.stderr!;
      stderr.on("data", (chunk) => {
        const lines = (line + String(chunk)).split("\n");
        line = lines.pop()!;
        said(lines.filter(Boolean));
      });
      stderr.on("close", () => {
        if (line) said([line]);
      });
      /** The preview's commands not yet answered, by id. */
      const asked = new Map<number, string>();
      let targetId: string | undefined;
      let sessionId: string | undefined;
      /** The preview has run its function in the page. */
      let looked = false;
      const kill = child.kill.bind(child);
      child.kill = (signal) => {
        // The preview also stops a browser already gone, which does not end it.
        if (browser.exit === undefined && browser.endedBy === undefined) {
          browser.endedBy = "preview";
          browser.waiting = asked.size > 0;
        }
        return kill(signal);
      };
      const crashed = (why: string, gone = false) => {
        if (browser.endedBy !== undefined) return;
        // The first reason is the one the preview reports.
        browser.ended ||= gone && !browser.crashed;
        browser.crashed = true;
        note(`the preview hears a crash: ${why}`);
      };
      let buffer = "";
      child.stdio[4]!.on("data", (chunk) => {
        buffer += String(chunk);
        let at;
        while ((at = buffer.indexOf("\0")) !== -1) {
          const { id, method, params, error, result } = JSON.parse(buffer.slice(0, at));
          buffer = buffer.slice(at + 1);
          if (method) note(`${method} ${JSON.stringify(params).slice(0, 160)}`);
          else if (error) note(`answer ${id}: ${JSON.stringify(error)}`);
          // The same signals the preview takes as the tab gone.
          if (
            method === "Inspector.targetCrashed" ||
            method === "Inspector.detached" ||
            ((method === "Target.targetCrashed" || method === "Target.targetDestroyed") &&
              params?.targetId === targetId) ||
            (method === "Target.detachedFromTarget" && params?.sessionId === sessionId)
          )
            crashed(method, !/detached/i.test(method));
          const command = asked.get(id);
          if (command !== undefined) {
            asked.delete(id);
            // Until its page is there the preview asks again, whatever it was answered.
            if (error) {
              if (command !== "Runtime.evaluate" || looked)
                crashed(`an error answer to ${command}`);
            } else if (command === "Target.createTarget") targetId = result.targetId;
            else if (command === "Target.attachToTarget") sessionId = result.sessionId;
            else if (
              command === "Runtime.callFunctionOn" &&
              (result.exceptionDetails || typeof result.result?.value?.height !== "number")
            )
              crashed("an empty report");
          } else if (id === PROCESSES) {
            const renderers = (result.processInfo as { type: string; id: number }[])
              .filter((each) => each.type === "renderer")
              .map((each) => each.id)
              .filter((pid) => Number.isInteger(pid) && pid > 1 && pid !== child.pid);
            note(`killing renderers ${renderers.join(", ") || "(none listed)"}`);
            for (const pid of renderers) {
              try {
                process.kill(pid, "SIGKILL");
              } catch (error) {
                note(`renderer ${pid}: ${(error as Error).message}`);
              }
            }
          }
        }
      });
      child.on("exit", (code, signal) => {
        // A helper can inherit this diagnostic pipe. Waiting for it delays the
        // child's close event and spends the next browser's time on the old one.
        stderr.destroy();
        browser.exit = String(code ?? signal);
        note(`exit ${browser.exit}${onItsOwn(browser) ? ", on its own" : ""}`);
      });
      const pipe = child.stdio[3] as Writable;
      const write = pipe.write.bind(pipe);
      pipe.write = ((chunk: string) => {
        const command = JSON.parse(chunk.slice(0, -1));
        asked.set(command.id, command.method);
        looked ||= command.method === "Runtime.callFunctionOn";
        if (!fault || command.method !== "Runtime.callFunctionOn") return write(chunk);
        if (fault === "context") {
          delete command.params.objectId;
          command.params.executionContextId = 987654;
        }
        if (fault === "throw")
          command.params.functionDeclaration = "async () => { throw new Error('Lost.'); }";
        const written = write(JSON.stringify(command) + "\0");
        browser.faulted = true;
        note(`fault ${fault}`);
        if (fault === "exit") {
          browser.endedBy = "test";
          // SIGTRAP can spend the entire page deadline in crash reporting before
          // the process exits. This fault needs the exit itself during capture.
          kill("SIGKILL");
        }
        if (fault === "crash")
          write(JSON.stringify({ id: PROCESSES, method: "SystemInfo.getProcessInfo" }) + "\0");
        return written;
      }) as typeof pipe.write;
      return child;
    },
  };
});

/** Every browser's record, and Chrome's own last words for one that died on its own. */
function printout() {
  return browsers.all
    .flatMap((browser, index) => [
      `Browser ${index + 1}:`,
      ...browser.heard,
      ...(onItsOwn(browser)
        ? [
            "Its standard error, every line that says why it stopped:",
            ...browser.why,
            "Its standard error, last lines:",
            ...browser.said,
          ]
        : []),
    ])
    .join("\n");
}

beforeEach(({ onTestFinished }) => {
  browsers.faults = [];
  browsers.all = [];
  // Printed when a check fails, and whenever a browser died on its own, so its words are seen.
  onTestFinished(({ task }) => {
    if (task.result?.state === "fail" || browsers.all.some(onItsOwn)) console.log(printout());
  });
});

async function preview(html: string, skip: () => never) {
  const { frame, worker, preview } = await pageRuntime();
  const page = await compilePage({ html }, { botId: "example", botsRoot: "" });
  const input = { frame, worker, page, width: 360, offset: 0, dark: true, check: "" };
  return previewInChrome(preview, input, new AbortController().signal).then(
    (result) => ({ result, error: undefined }),
    (error: Error) => {
      if (/Preview needs Chrome/.test(error.message)) skip();
      return { result: undefined, error };
    },
  );
}

/**
 * What the preview must answer, from what its browsers really did. The test drives a real
 * browser, and a real browser can misbehave on its own, as it does on a freshly booted runner: die,
 * lose its tab, or hang at its start. So the answer follows the record. The first browser to fail,
 * by its fault or by itself, gets one fresh browser, and when that one fails too, the plain
 * refusal is right. A browser that ran out of time, before or after its fault would have come,
 * gets the time limit's refusal and no fresh browser. Never a third browser.
 */
function expected(): { started: number; refusal?: string } {
  const [first, second] = browsers.all;
  if (!failed(first)) return { started: 1, ...(timedOut(first) ? { refusal: LIMIT } : {}) };
  if (!failed(second) && !timedOut(second)) return { started: 2 };
  if (!ended(first!)) return { started: 2, refusal: LIMIT };
  return { started: 2, refusal: failed(second) && ended(second!) ? TWICE : AFTER };
}

/** Checks the preview answered exactly what its browsers' record says it must. */
function answered(
  { result, error }: { result: ToolResult | undefined; error: Error | undefined },
  answer: (result: ToolResult | undefined) => void,
) {
  const { started, refusal } = expected();
  expect(browsers.all).toHaveLength(started);
  // A browser given a fault never answers normally: it met its fault, failed or ran out of time.
  browsers.all.forEach((browser, index) => {
    if (browsers.faults[index]) expect(failed(browser) || timedOut(browser)).toBe(true);
  });
  if (refusal) expect(error?.message).toBe(refusal);
  else {
    expect(error?.message).toBeUndefined();
    answer(result);
  }
}

it.skipIf(process.platform === "win32").for<Fault>(["exit", "crash", "context", "throw"])(
  "F-065 a preview survives a temporary browser that fails mid-capture (%s)",
  { timeout: 60_000 },
  async (fault, { skip }) => {
    browsers.faults = [fault];
    answered(await preview("<p>Ready</p>", skip), (result) =>
      expect(result).toMatchObject({ png: expect.stringMatching(/^iVBOR/) }),
    );
  },
);

it.skipIf(process.platform === "win32")(
  "F-065 a second failure is reported plainly, after one fresh browser and no more",
  async ({ skip }) => {
    browsers.faults = ["exit", "crash", "exit"];
    // Each browser has a fault, so a picture is never right.
    answered(await preview("<p>Ready</p>", skip), (result) => expect(result).toBeUndefined());
  },
  60_000,
);

it.skipIf(process.platform === "win32")(
  "F-065 a page's own error comes back from the first browser, with no second try",
  async ({ skip }) => {
    // A second browser only when the first failed by itself, never for the page's error.
    answered(await preview(`<script>throw new Error("Deck broke")</script>`, skip), (result) => {
      expect(JSON.stringify(result)).toMatch(/Deck broke/);
      expect(result).not.toHaveProperty("png");
    });
  },
  60_000,
);

it.skipIf(process.platform === "win32")(
  "F-065 an engine running as root on Linux is told so, before any browser starts",
  { timeout: 60_000 },
  async ({ onTestFinished }) => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const uid = vi.spyOn(process, "getuid");
    onTestFinished(() => {
      Object.defineProperty(process, "platform", platform);
      uid.mockRestore();
    });
    const as = async (system: string, user: number) => {
      Object.defineProperty(process, "platform", { ...platform, value: system });
      uid.mockReturnValue(user);
      const { frame, worker, preview } = await pageRuntime();
      const page = await compilePage({ html: "<p>Ready</p>" }, { botId: "example", botsRoot: "" });
      const input = { frame, worker, page, width: 360, offset: 0, dark: true, check: "" };
      return previewInChrome(preview, input, new AbortController().signal).then(
        () => "",
        (error: Error) => error.message,
      );
    };
    const ROOT =
      "Preview needs the engine to run as an ordinary user. As root, the browser refuses to start with its sandbox on. No page was sent. " +
      PAGE_WITHOUT_BROWSER;
    expect(await as("linux", 0)).toBe(ROOT);
    expect(browsers.all).toHaveLength(0);
    // Root is known only from the engine's own user id on Linux.
    expect(await as("linux", 1000)).not.toBe(ROOT);
    expect(await as("darwin", 0)).not.toBe(ROOT);
  },
);
