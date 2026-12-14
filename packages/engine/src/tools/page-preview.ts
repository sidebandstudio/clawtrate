import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refuse, type ToolResult } from "./tool.ts";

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
function browserPath() {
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

let active = 0;
export async function previewInChrome(
  preview: string,
  input: PageInput,
  signal: AbortSignal,
): Promise<ToolResult> {
  const path = browserPath();
  if (!path)
    return refuse(
      "Preview needs Chrome, Chromium or Edge installed on the engine. No page was sent.",
    );
  if (signal.aborted) return refuse("Cancelled.");
  if (active >= 2) return refuse("Two page previews are running. Try again shortly.");
  active++;
  try {
    const folder = await mkdtemp(join(tmpdir(), "clawtrate-preview-"));
    try {
      return await capture(path, folder, preview, input, signal);
    } finally {
      await rm(folder, { force: true, recursive: true, maxRetries: 3 });
    }
  } catch {
    return refuse("Could not capture the page in a temporary browser. Nothing was published.");
  } finally {
    active--;
  }
}

// A private Chromium DevTools pipe, with no listening port and a disposable
// profile. One command at a time. The browser never sees a real task or token.
async function capture(
  path: string,
  folder: string,
  preview: string,
  input: PageInput,
  signal: AbortSignal,
) {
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
      windowsHide: true,
    },
  );
  const t0 = performance.now();
  const marks: string[] = [];
  const mark = (s: string) => marks.push(`${Math.round(performance.now() - t0)}ms ${s}`);
  let err = "";
  (child.stdio[2] as NodeJS.ReadableStream).setEncoding("utf8");
  (child.stdio[2] as NodeJS.ReadableStream).on("data", (c: string) => {
    err += c
      .split("\n")
      .map((l) => (l ? `${Math.round(performance.now() - t0)}ms| ${l}` : l))
      .join("\n");
  });
  child.on("exit", (code, sig) => mark(`exit ${code} ${sig}`));
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const write = child.stdio[3]!;
  const read = child.stdio[4]!;
  if (!("write" in write) || !("setEncoding" in read)) throw Error();
  interface Reply {
    targetId: string;
    sessionId: string;
    result: { objectId: string; value: { height: number; errors: string[] } };
    data: string;
  }
  const pipe = write;
  let seq = 0;
  let pending: PromiseWithResolvers<Reply> | undefined;
  let stopped = false;
  const stop = () => {
    stopped = true;
    if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
    pending?.reject(Error("Preview ended."));
  };
  const timer = setTimeout(() => {
    mark("TIMER");
    stop();
  }, 14000);
  signal.addEventListener("abort", stop, { once: true });
  child.on("error", stop);
  child.on("exit", stop);
  read.on("error", stop);
  write.on("error", stop);
  let buffer = "";
  read.setEncoding("utf8");
  read.on("data", (chunk: string) => {
    buffer += chunk;
    if (buffer.length > 12 * 1024 * 1024) return stop();
    let at;
    while ((at = buffer.indexOf("\0")) !== -1) {
      try {
        const message = JSON.parse(buffer.slice(0, at));
        if (message.method) mark("event " + message.method);
        if (message.id === seq && pending) {
          mark("reply " + seq + (message.error ? " " + JSON.stringify(message.error) : ""));
          if (message.error || !message.result) pending.reject(Error("Preview failed."));
          else pending.resolve(message.result);
        }
      } catch {
        return stop();
      }
      buffer = buffer.slice(at + 1);
    }
  });
  let sessionId: string | undefined;
  function call(method: string, params: object) {
    if (stopped || signal.aborted) throw Error();
    mark("call " + (seq + 1) + " " + method);
    pending = Promise.withResolvers<Reply>();
    pipe.write(JSON.stringify({ id: ++seq, method, params, sessionId }) + "\0");
    return pending.promise;
  }
  try {
    const { targetId } = await call("Target.createTarget", {
      url: "data:text/html,<!doctype html><body>",
    });
    sessionId = (await call("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    const { width } = input;
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height: 960,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await call("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: input.dark ? "dark" : "light" }],
    });
    const { objectId } = (await call("Runtime.evaluate", { expression: "globalThis" })).result;
    const { value } = (
      await call("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: preview,
        arguments: [{ value: input }],
        returnByValue: true,
        awaitPromise: true,
      })
    ).result;
    const offset = Math.min(input.offset ?? 0, Math.max(0, value.height - 1));
    const height = Math.min(value.height - offset, 1800);
    const text = JSON.stringify({ ...value, offset, capturedHeight: height });
    if (!height || value.errors.length) return { text };
    const { data } = await call("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: offset, width, height, scale: 1 },
    });
    if (data.length > 4 * 1024 * 1024)
      return { text: text + "\nImage too large. Preview at a narrower width." };
    return { text, png: data };
  } catch (e) {
    mark("threw " + String(e));
    throw e;
  } finally {
    process.stderr.write(
      "[preview-debug] " +
        path +
        "\n" +
        marks.join("\n") +
        "\n[chrome stderr]\n" +
        err.slice(-6000) +
        "\n[end]\n",
    );
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    stop();
    await closed;
  }
}
