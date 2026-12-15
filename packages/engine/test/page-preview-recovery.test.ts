import type * as ChildProcess from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";
import { pageRuntime } from "../pages/build.ts";
import { previewInChrome } from "../src/tools/page-preview.ts";
import { compilePage } from "../src/tools/page.ts";

// Each temporary browser can be given one fault, injected when the preview asks the page for
// its report, the moment the logged CI failures happened:
// - exit: the browser's main process ends by SIGTRAP, as on freshly booted runners;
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
const TWICE =
  "The temporary browser crashed twice while capturing the page. Nothing was published.";

/** What happened to one browser: its fault, if reached, and who ended it. */
interface Browser {
  faulted: boolean;
  /** The test ended it (its exit fault) or the preview did; neither means it died on its own. */
  endedBy: "test" | "preview" | undefined;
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
      (child.stdio[2] as Readable).on("data", (chunk) => {
        const lines = (line + String(chunk)).split("\n");
        line = lines.pop()!;
        said(lines.filter(Boolean));
      });
      (child.stdio[2] as Readable).on("end", () => {
        if (line) said([line]);
      });
      const kill = child.kill.bind(child);
      child.kill = (signal) => {
        // The preview also stops a browser already gone, which does not end it.
        if (browser.exit === undefined) browser.endedBy ??= "preview";
        return kill(signal);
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
          else if (id === PROCESSES) {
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
        browser.exit = String(code ?? signal);
        note(`exit ${browser.exit}${onItsOwn(browser) ? ", on its own" : ""}`);
      });
      const pipe = child.stdio[3] as Writable;
      const write = pipe.write.bind(pipe);
      pipe.write = ((chunk: string) => {
        if (!fault || !chunk.includes('"Runtime.callFunctionOn"')) return write(chunk);
        const command = JSON.parse(chunk.slice(0, -1));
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
          kill("SIGTRAP");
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
 * browser, and a real browser can die on its own, as it does on a freshly booted runner: the
 * first browser to fail, by its fault or by itself, gets one fresh browser; when that one fails
 * too, the plain refusal is right, and never a third browser. Anything else is wrong.
 */
function expected() {
  const failed = (browser: Browser | undefined) =>
    browser !== undefined && (browser.faulted || onItsOwn(browser));
  const [first, second] = browsers.all;
  return {
    twice: failed(first) && failed(second),
    started: failed(first) ? 2 : 1,
  };
}

it.skipIf(process.platform === "win32").for<Fault>(["exit", "crash", "context", "throw"])(
  "F-065 a preview survives a temporary browser that fails mid-capture (%s)",
  { timeout: 60_000 },
  async (fault, { skip }) => {
    browsers.faults = [fault];
    const { result, error } = await preview("<p>Ready</p>", skip);
    const { twice, started } = expected();
    // The fault was reached, so the first browser failed.
    expect(started).toBe(2);
    if (twice) expect(error?.message).toBe(TWICE);
    else expect(result, error?.message).toMatchObject({ png: expect.stringMatching(/^iVBOR/) });
    expect(browsers.all).toHaveLength(started);
  },
);

it.skipIf(process.platform === "win32")(
  "F-065 a second failure is reported plainly, after one fresh browser and no more",
  async ({ skip }) => {
    browsers.faults = ["exit", "crash", "exit"];
    const { error } = await preview("<p>Ready</p>", skip);
    expect(expected()).toEqual({ twice: true, started: 2 });
    expect(error?.message).toBe(TWICE);
    expect(browsers.all).toHaveLength(2);
  },
  60_000,
);

it.skipIf(process.platform === "win32")(
  "F-065 a page's own error comes back from the first browser, with no second try",
  async ({ skip }) => {
    const { result, error } = await preview(`<script>throw new Error("Deck broke")</script>`, skip);
    const { twice, started } = expected();
    if (twice) expect(error?.message).toBe(TWICE);
    else {
      expect(JSON.stringify(result), error?.message).toMatch(/Deck broke/);
      expect(result).not.toHaveProperty("png");
    }
    // A second browser only when the first died on its own, never for the page's error.
    expect(browsers.all).toHaveLength(started);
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
      "Preview needs the engine to run as an ordinary user. As root, the browser refuses to start with its sandbox on. No page was sent.";
    expect(await as("linux", 0)).toBe(ROOT);
    expect(browsers.all).toHaveLength(0);
    // Root is known only from the engine's own user id on Linux.
    expect(await as("linux", 1000)).not.toBe(ROOT);
    expect(await as("darwin", 0)).not.toBe(ROOT);
  },
);
