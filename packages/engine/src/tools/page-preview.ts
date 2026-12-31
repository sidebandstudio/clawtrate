import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { refuse, ToolRefusal, type ToolResult } from "./tool.ts";

interface PageInput {
  frame: string;
  worker: string;
  page: string;
  width: number;
  offset: number;
  dark: boolean;
  check: string;
}

// Only fixed system locations. Never run a path from a message, the working
// directory or the bot's PATH. The browser keeps its platform sandbox.
export function browserPath() {
  const paths =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ]
      : process.platform === "win32"
        ? [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/google-chrome-stable",
          ];
  return paths.find((path) => existsSync(path));
}

interface Reply {
  targetId: string;
  sessionId: string;
  result: { objectId?: string; value?: unknown };
  exceptionDetails?: {
    lineNumber?: number;
    columnNumber?: number;
    exception?: { className?: string };
  };
  data: string;
}

/** A blank tab in the temporary browser, set to one size and look. */
export interface Tab {
  call(method: string, params: object): Promise<Reply>;
  /** Runs a fixed function in the tab. What it returns has a `key`, or the tab lost it. */
  run<T>(source: string, input: object, key: keyof T & string): Promise<T>;
}

/**
 * The browser the engine can look at a page with, or why there is none: `none` for a page its bot
 * asked to look at, `app` for an app, whose bot tells the person.
 */
export function pageBrowser(): { path: string } | { none: string; app: string } {
  // On Linux, Chrome will not start as root with its sandbox on, and the sandbox stays on.
  if (process.platform === "linux" && process.getuid?.() === 0)
    return {
      none: "Preview needs the engine to run as an ordinary user. As root, the browser refuses to start with its sandbox on.",
      app: "The app is there. It wasn't tried out, because the engine runs as root on this computer. Say so. Don't mention browsers or files. Ask the person to try it and tell you what to change.",
    };
  const path = browserPath();
  return path
    ? { path }
    : {
        none: "Preview needs Chrome, Chromium or Edge installed on the engine.",
        app: "The app is there. It couldn't be tried out on this computer. Don't mention browsers or files. Ask the person to try it and tell you what to change.",
      };
}

/** A missing browser rules out only the private look. Publishing is still a separate call. */
export const PAGE_WITHOUT_BROWSER =
  "If no browser is available for preview, check the layout and controls in the source, fix what you can and publish once with render_page. Don't ask for a browser. Say only what you couldn't try.";

let active = 0;
export const previewsRunning = () => active;

export async function previewInChrome(
  preview: string,
  input: PageInput,
  signal: AbortSignal,
  log?: (line: string) => void,
): Promise<ToolResult> {
  if (signal.aborted) return refuse("Cancelled.");
  const browser = pageBrowser();
  if ("none" in browser)
    throw new ToolRefusal(`${browser.none} No page was sent. ${PAGE_WITHOUT_BROWSER}`, {
      forPerson: "This computer couldn't preview the page.",
    });
  if (active >= 2) return refuse("Two page previews are running. Try again shortly.");
  const { width, dark } = input;
  const look = { width, height: 960, dark };
  const work = async ({ call, run }: Tab): Promise<ToolResult> => {
    const report = await run<{ height: number; errors: string[] }>(preview, input, "height");
    const offset = Math.min(input.offset ?? 0, Math.max(0, report.height - 1));
    const height = Math.min(report.height - offset, 1800);
    const text = JSON.stringify({ ...report, offset, capturedHeight: height });
    if (!height || report.errors.length) return { text };
    // Chrome redraws the page to capture beyond the viewport. That redraw can place a canvas
    // at the wrong scale and leave the end of a tall page unpainted. Move the viewport to the
    // part asked for and capture only that.
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await call("Runtime.evaluate", { expression: `scrollTo(0, ${offset})` });
    const { data } = await call("Page.captureScreenshot", { format: "png" });
    if (data.length > 4 * 1024 * 1024)
      return { text: text + "\nImage too large. Preview at a narrower width." };
    return { text, png: data };
  };
  return inTab(browser.path, look, signal, work, log);
}

export interface TabLook {
  width: number;
  height: number;
  dark: boolean;
}

/**
 * Does `work` in a tab of a browser started for it alone, and once more in a fresh one when the
 * first failed. `log` is told how each browser that failed ended, with nothing of the page.
 */
export async function inTab<T>(
  path: string,
  look: TabLook,
  signal: AbortSignal,
  work: (tab: Tab) => Promise<T>,
  log?: (line: string) => void,
  purpose: "page" | "app" = "page",
): Promise<T> {
  active++;
  // A page preview shares one deadline across attempts. An app has to pass before it can
  // ship. Give it a whole page check after startup, and spend its one retry on the same
  // browser if it is still starting. Starting over would lose the work it has already done.
  const starts = purpose === "app" ? 2 : 1;
  const deadline = Date.now() + starts * START_MS + PAGE_MS;
  let retried = false;
  const retry = () => {
    if (retried || signal.aborted) return false;
    retried = true;
    return true;
  };
  const attempt = async () => {
    const folder = await mkdtemp(join(tmpdir(), "clawtrate-preview-"));
    try {
      if (signal.aborted) return refuse("Canceled.");
      return await capture(
        path,
        folder,
        look,
        work,
        signal,
        deadline,
        log,
        purpose === "app" ? retry : undefined,
      );
    } finally {
      await rm(folder, { force: true, recursive: true, maxRetries: 3 });
    }
  };
  try {
    let first: Failed;
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof Failed) || !retry()) throw error;
      first = error;
    }
    // A browser can fail on a machine that has just started or is loaded, through no fault of
    // the page. One fresh browser, never more. A page's own errors come back as its report.
    try {
      return await attempt();
    } catch (error) {
      if (signal.aborted) throw error;
      // The bot receives only the refusal. Test reports can show which step failed
      // in each browser without printing page data, command arguments or Chrome's text.
      const second =
        error instanceof Failed || error instanceof TimedOut
          ? error.message
          : "Capture did not finish";
      throw new NotLookedAt(
        !first.crashed
          ? NOT_CAPTURED
          : error instanceof Failed && error.crashed
            ? "The temporary browser crashed twice while capturing the page. Nothing was published."
            : "The temporary browser crashed while capturing the page, and a fresh one could not finish it. Nothing was published.",
        { cause: new Error(`${first.message}. ${second}.`) },
      );
    }
  } catch (error) {
    if (error instanceof ToolRefusal) throw error;
    const cause = error instanceof TimedOut || error instanceof Failed ? error : undefined;
    throw new NotLookedAt(NOT_CAPTURED, { cause });
  } finally {
    active--;
  }
}

/** No browser could look at the page, through no fault found in it. */
export class NotLookedAt extends ToolRefusal {}
const NOT_CAPTURED = "Could not capture the page in a temporary browser. Nothing was published.";

// The browser or its tab ended, or it could not do what it was asked, without the preview stopping
// it: a fresh one may. A time limit, a cancel or an oversized answer is none of these.
class Failed extends Error {
  /** Whether the browser or its tab ended. Only then is anyone told that it crashed. */
  readonly crashed: boolean;
  /** More on it for the engine's log, never a word of the page's or of the browser's own. */
  readonly detail: string | undefined;
  constructor(message: string, crashed: boolean, detail?: string) {
    super(message);
    this.crashed = crashed;
    this.detail = detail;
  }
}
/** The browser answered a command with an error. */
class Refused extends Failed {}
/** The preview stopped the browser itself. Keep the step for the log and tests, without a retry. */
class TimedOut extends Error {}

// The tab answers before its blank page is there: in the empty document it starts with, with an
// error while one takes the other's place, or before the page has its body. This gives the page
// itself once it is whole, and nothing until then.
const LOADED =
  'location.protocol === "data:" && document.readyState === "complete" ? globalThis : null';

// The browser's output can repeat what a page logs, so the engine's log gets only what is matched
// here: where in Chrome's own source an error was, the signal it died of, and its fixed refusals.
const SOURCE_LINE =
  /^\[\d+:\d+:[\d/.]+:(ERROR|FATAL):(?:[\w./-]*\/)?([a-z0-9_]{1,60}\.(?:cc|mm|h))(?::(\d+)|\((\d+)\))\]/;
const DIED_OF = /^Received signal (\d{1,2})\b/;
const REFUSALS = [
  "Cannot find context with specified id",
  "Cannot find default execution context",
  "Could not find object with given id",
  "Inspected target navigated or closed",
  "Internal error",
  "Not attached to an active page",
  "Session with given id not found.",
  "Target crashed",
  "Unable to capture screenshot",
];
/** How many of the browser's last lines are told, and how long its end may take to give them. */
const LAST_LINES = 5;
const LAST_LINES_MS = 250;

function refusalOf({ code, message }: { code?: unknown; message?: unknown }): string {
  const known = REFUSALS.find((each) => each === message) ?? "another reason";
  return Number.isInteger(code) ? `${code}, ${known}` : known;
}

/** Where the preview's own function failed, and with what kind of error. */
function thrownAt(details: NonNullable<Reply["exceptionDetails"]>): string {
  const name = details.exception?.className ?? "";
  const { lineNumber: line, columnNumber: column } = details;
  return (
    (/^(?:Type|Reference|Range|Syntax)?Error$/.test(name) ? name : "another error") +
    (Number.isInteger(line) && Number.isInteger(column) ? ` at ${line! + 1}:${column! + 1}` : "")
  );
}

const START_MS = 30_000;
const PAGE_MS = 14_000;

// A private Chromium DevTools pipe, with no listening port and a disposable
// profile. One command at a time. The browser never sees a real task or token.
async function capture<T>(
  path: string,
  folder: string,
  look: TabLook,
  work: (tab: Tab) => Promise<T>,
  signal: AbortSignal,
  deadline: number,
  log: ((line: string) => void) | undefined,
  keepStarting: (() => boolean) | undefined,
): Promise<T> {
  const began = performance.now();
  // Helpers can keep the pipes open on Mac or write to the profile on Linux
  // after Chrome exits. Stop the preview's own group before removing its folder.
  const privateGroup = process.platform === "darwin" || process.platform === "linux";
  const child = spawn(
    path,
    [
      "--headless",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      // A container's /dev/shm is often 64 MB, too small for a large capture. Chrome then keeps
      // its shared memory in TMPDIR, the disposable folder, and the page gains no access.
      ...(process.platform === "linux" ? ["--disable-dev-shm-usage"] : []),
      // The disposable folder is also the browser's home. macOS finds no keychain in it and opens a
      // "Keychain Not Found" window. The preview keeps nothing, so it needs none. Chrome, Chromium
      // and Edge share this switch, on a Mac only.
      ...(process.platform === "darwin" ? ["--use-mock-keychain"] : []),
      // At every start on a Mac, the browser copies its own app, so that an update can't disturb it
      // while it runs, and links the copy to the installed program. macOS refuses that link when
      // another app started the browser, and tells the person that Clawtrate tried to modify apps.
      // This browser is gone in seconds and needs no copy.
      ...(process.platform === "darwin" ? ["--disable-features=MacAppCodeSignClone"] : []),
      "--remote-debugging-pipe",
      "--user-data-dir=" + folder,
      "about:blank",
    ],
    {
      cwd: folder,
      env: {
        HOME: folder,
        TMPDIR: folder,
        PATH: "/usr/bin:/bin",
        ...(process.platform === "win32"
          ? { SystemRoot: process.env.SystemRoot, TEMP: folder, TMP: folder }
          : {}),
      },
      stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
      detached: privateGroup,
      windowsHide: true,
    },
  );
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const write = child.stdio[3]!;
  const read = child.stdio[4]!;
  if (!("write" in write) || !("setEncoding" in read)) throw Error();
  interface Message {
    method?: string;
    params?: { targetId?: string; sessionId?: string };
  }
  const pipe = write;
  // Read to its end whatever it says, so a full pipe never holds the browser up.
  const stderr = child.stderr;
  const last: string[] = [];
  let unread = "";
  stderr?.setEncoding("utf8");
  stderr?.on("error", () => {});
  stderr?.on("data", (chunk: string) => {
    const lines = (unread + chunk).split("\n");
    // A line that never ends is none of Chrome's.
    unread = lines.pop()!.slice(0, 4096);
    for (const line of lines) {
      const [, level, file, at, inBrackets] = SOURCE_LINE.exec(line) ?? [];
      const died = DIED_OF.exec(line)?.[1];
      if (level) last.push(`${level} ${file}:${at ?? inBrackets}`);
      else if (died) last.push(`signal ${died}`);
    }
    last.splice(0, last.length - LAST_LINES);
  });
  let seq = 0;
  let pending: PromiseWithResolvers<Reply> | undefined;
  // The first reason the capture ended is the one it reports.
  let ended: Error | undefined;
  const stop = (reason: Error = Error("Preview ended.")) => {
    if (ended) return;
    ended = reason;
    // A child's close event waits for its pipes, even after its own exit.
    pipe.destroy();
    read.destroy();
    if (child.exitCode === null && !child.signalCode && !child.killed) {
      child.kill("SIGKILL");
    }
    // A helper can outlive the browser, even when its exit triggered this stop.
    if (privateGroup && child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The browser may have been the last process in the group.
      }
    }
    pending?.reject(ended);
  };
  let command = "Startup";
  const crash = (reason: string) => new Failed(command + ": " + reason, true);
  const failure = (reason: string, detail?: string) =>
    new Failed(command + ": " + reason, false, detail);
  const later = (ms: number, phase: "startup" | "page"): ReturnType<typeof setTimeout> => {
    const left = deadline - Date.now();
    const limit = left < ms ? "overall" : phase;
    return setTimeout(
      () => {
        if (limit === "startup" && !ended && keepStarting?.()) {
          timer = later(START_MS, "startup");
          return;
        }
        stop(new TimedOut(`${command}: ${limit} time limit`));
      },
      Math.min(ms, left),
    );
  };
  // A browser's first start after boot reads it from a cold disk: 7 s on a CI runner, where later
  // starts take 0.4 s. The start has its own deadline, and the page's 14 s begin once it answers.
  let timer = later(START_MS, "startup");
  const cancel = () => stop();
  signal.addEventListener("abort", cancel, { once: true });
  child.on("error", () => stop(failure("browser error")));
  child.on("exit", (code, signal) => stop(crash(`browser exited (${signal ?? code})`)));
  read.on("error", () => stop(crash("read failed")));
  write.on("error", () => stop(crash("write failed")));
  let targetId: string | undefined;
  let sessionId: string | undefined;
  // A crashed tab answers nothing more, so the command waiting on it would wait out the limit.
  // Chrome says the page is gone in several ways, and a build need not send each of them.
  const gone = ({ method, params }: Message) =>
    method === "Inspector.targetCrashed" ||
    method === "Inspector.detached" ||
    (targetId !== undefined &&
      (method === "Target.targetCrashed" || method === "Target.targetDestroyed") &&
      params?.targetId === targetId) ||
    (sessionId !== undefined &&
      method === "Target.detachedFromTarget" &&
      params?.sessionId === sessionId);
  let buffer = "";
  read.setEncoding("utf8");
  read.on("data", (chunk: string) => {
    buffer += chunk;
    if (buffer.length > 12 * 1024 * 1024) return stop();
    let at;
    while ((at = buffer.indexOf("\0")) !== -1) {
      try {
        const message = JSON.parse(buffer.slice(0, at));
        if (gone(message)) {
          // A tab the browser only let go of may still be there.
          const left = /detached/i.test(message.method);
          stop(left ? failure(message.method) : crash(message.method));
        } else if (message.id === seq && pending) {
          // An error answer is the browser losing its page ("Cannot find context with specified
          // id"). A page's own errors arrive inside the report, never as one.
          if (message.error) {
            const why = refusalOf(message.error);
            pending.reject(new Refused(command + ": command rejected", false, why));
          } else if (!message.result) pending.reject(Error("Preview failed."));
          else pending.resolve(message.result);
        }
      } catch {
        return stop();
      }
      buffer = buffer.slice(at + 1);
    }
  });
  function call(method: string, params: object) {
    if (ended || signal.aborted) throw ended ?? Error();
    command = method;
    pending = Promise.withResolvers<Reply>();
    pipe.write(JSON.stringify({ id: ++seq, method, params, sessionId }) + "\0");
    return pending.promise;
  }
  let failed: Failed | TimedOut | undefined;
  try {
    // Chrome's own word on the tab: a crash or its end, as the browser sees it.
    await call("Target.setDiscoverTargets", { discover: true });
    // No scrollbar on the top document, so a tall page is measured and captured at one width.
    ({ targetId } = await call("Target.createTarget", {
      url: 'data:text/html,<!doctype html><html style="overflow:hidden"><body>',
    }));
    clearTimeout(timer);
    timer = later(PAGE_MS, "page");
    sessionId = (await call("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    let objectId: string | undefined;
    while (objectId === undefined) {
      try {
        ({ objectId } = (await call("Runtime.evaluate", { expression: LOADED })).result);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
      }
      if (objectId === undefined) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    // And the tab's own word, which Chrome sends once its domain is on.
    await call("Inspector.enable", {});
    const { width, height, dark } = look;
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await call("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }],
    });
    return await work({
      call,
      async run<R>(functionDeclaration: string, input: object, key: keyof R & string) {
        const report = await call("Runtime.callFunctionOn", {
          objectId,
          functionDeclaration,
          arguments: [{ value: input }],
          returnByValue: true,
          awaitPromise: true,
        });
        // The fixed function catches every error of the page, which runs in its own frame. If it
        // fails itself, the browser lost its document, and its empty answer is no report.
        if (report.exceptionDetails)
          throw failure("preview threw", thrownAt(report.exceptionDetails));
        const value = report.result.value as R | undefined;
        if (value?.[key] === undefined) throw failure("missing report");
        return value;
      },
    });
  } catch (error) {
    if (error instanceof Failed || error instanceof TimedOut) failed = error;
    throw error;
  } finally {
    const after = Math.round(performance.now() - began);
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    stop();
    // Its last words can still be on their way once it has gone, and a helper can hold them open.
    if (failed instanceof Failed && stderr)
      await Promise.race([finished(stderr).catch(() => {}), sleep(LAST_LINES_MS)]);
    stderr?.destroy();
    await closed;
    if (failed) {
      const how = child.signalCode ?? child.exitCode ?? "unknown";
      const detail = failed instanceof Failed && failed.detail ? ` (${failed.detail})` : "";
      const stopped = child.killed ? ", after the engine stopped it" : "";
      try {
        log?.(
          `A page's temporary browser failed after ${after} ms. ${failed.message}${detail}. Its exit: ${how}${stopped}. Its last errors: ${last.join(", ") || "none"}.`,
        );
      } catch {
        // A log that can't take the line changes nothing for the page.
      }
    }
  }
}
