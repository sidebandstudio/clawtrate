import { EventEmitter } from "node:events";
import type * as fs from "node:fs";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { inTab, previewInChrome } from "../src/tools/page-preview.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof fs>()),
  existsSync: () => true,
}));

for (const [platform, end] of [
  ["darwin", "cancel"],
  ["darwin", "browser exit"],
  ["linux", "cancel"],
  ["linux", "browser exit"],
  ["win32", "cancel"],
  ["win32", "browser exit"],
] as const) {
  it(`#3202: a preview on ${platform} closes its pipes and stops only its own processes on ${end}`, async ({
    onTestFinished,
  }) => {
    spawn.mockClear();
    const kill = vi.fn();
    vi.stubGlobal(
      "process",
      Object.create(process, {
        platform: { value: platform },
        getuid: { value: () => 1000 },
        kill: { value: kill },
      }),
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    const ready = Promise.withResolvers<void>();
    const input = new PassThrough();
    const output = new PassThrough();
    let closed = false;
    const child = Object.assign(new EventEmitter(), {
      pid: 12345,
      exitCode: null as number | null,
      killed: false,
      stdio: [null, null, null, input, output],
      kill() {
        child.killed = true;
        queueMicrotask(() => {
          child.emit("exit", null, "SIGKILL");
          // Report the state when the browser exits. A real inherited pipe can
          // hold back close indefinitely. Release the stand-in even on failure.
          closed = input.destroyed && output.destroyed;
          child.emit("close", null, "SIGKILL");
        });
        return true;
      },
    });
    spawn.mockImplementation(() => {
      ready.resolve();
      return child;
    });
    const controller = new AbortController();
    const page = { frame: "", worker: "", page: "", width: 360, offset: 0, dark: true, check: "" };
    const result = previewInChrome("() => ({})", page, controller.signal);
    await Promise.race([ready.promise, result]);
    if (end === "browser exit") {
      child.exitCode = 1;
      child.emit("exit", 1, null);
      closed = input.destroyed && output.destroyed;
      child.emit("close", 1, null);
    }
    // Cancel a possible retry as well as exercising cancellation during a capture.
    controller.abort();
    await expect(result).rejects.toThrow("Could not capture the page");
    expect(child.killed).toBe(end === "cancel");
    expect(closed).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]![2]).toMatchObject({ detached: platform !== "win32" });
    expect(kill.mock.calls).toEqual(platform === "win32" ? [] : [[-child.pid, "SIGKILL"]]);
  });
}

for (const [platform, own] of [
  ["darwin", true],
  ["linux", false],
  ["win32", false],
] as const) {
  it(`#5294: a preview on ${platform} ${own ? "keeps its browser out of the keychain" : "gives its browser no Mac switch"}`, async ({
    onTestFinished,
  }) => {
    spawn.mockReset();
    spawn.mockImplementation(() => {
      throw new Error("no browser");
    });
    vi.stubGlobal(
      "process",
      Object.create(process, { platform: { value: platform }, getuid: { value: () => 1000 } }),
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const page = { frame: "", worker: "", page: "", width: 360, offset: 0, dark: true, check: "" };
    await expect(previewInChrome("() => ({})", page, new AbortController().signal)).rejects.toThrow(
      "Could not capture the page",
    );
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]![1].includes("--use-mock-keychain")).toBe(own);
  });
}

for (const [browser, platform, path, own] of [
  ["Chrome", "darwin", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", true],
  ["Chromium", "darwin", "/Applications/Chromium.app/Contents/MacOS/Chromium", true],
  ["Edge", "darwin", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", true],
  ["Chrome", "linux", "/usr/bin/google-chrome", false],
  ["Chrome", "win32", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", false],
] as const) {
  it(`#6991: a preview in ${browser} on ${platform} ${own ? "starts it without a copy of its own app" : "turns off none of its features"}`, async ({
    onTestFinished,
  }) => {
    spawn.mockReset();
    spawn.mockImplementation(() => {
      throw new Error("no browser");
    });
    vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const look = { width: 360, height: 960, dark: true };
    await expect(
      inTab(path, look, new AbortController().signal, async () => undefined),
    ).rejects.toThrow("Could not capture the page");
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]![0]).toBe(path);
    const switches: string[] = spawn.mock.calls[0]![1];
    expect(switches.filter((name) => name.startsWith("--disable-features"))).toEqual(
      own ? ["--disable-features=MacAppCodeSignClone"] : [],
    );
    expect(switches).not.toContain("--no-sandbox");
  });
}

it("#3202: a failed preview identifies both browser failures without exposing the page", async ({
  onTestFinished,
}) => {
  vi.stubGlobal("process", Object.create(process, { platform: { value: "darwin" } }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  spawn.mockReset();
  spawn.mockImplementation(() => {
    const commands = new PassThrough();
    const replies = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      exitCode: null,
      signalCode: null as string | null,
      stdio: [null, null, null, commands, replies],
      kill: () => queueMicrotask(() => child.emit("close")),
    });
    commands.on("data", (chunk: Buffer) => {
      const { id } = JSON.parse(chunk.toString().slice(0, -1));
      if (spawn.mock.calls.length === 1) {
        child.signalCode = "SIGTRAP";
        child.emit("exit", null, child.signalCode);
        child.emit("close");
      } else if (id === 1) {
        replies.write(JSON.stringify({ id, result: {} }) + "\0");
      } else {
        replies.write(JSON.stringify({ id, error: { message: "private page contents" } }) + "\0");
      }
    });
    return child;
  });
  const page = { frame: "", worker: "", page: "", width: 360, offset: 0, dark: true, check: "" };
  await expect(
    previewInChrome("() => ({})", page, new AbortController().signal),
  ).rejects.toMatchObject({
    name: "ToolRefusal",
    message:
      "The temporary browser crashed while capturing the page, and a fresh one could not finish it. Nothing was published.",
    cause: {
      message:
        "Target.setDiscoverTargets: browser exited (SIGTRAP). Target.createTarget: command rejected.",
    },
  });
  expect(spawn).toHaveBeenCalledTimes(2);
});
