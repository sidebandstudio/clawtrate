import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { previewInChrome } from "../src/tools/page-preview.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("node:fs", () => ({ existsSync: () => true }));

for (const end of ["cancel", "browser exit"] as const) {
  it(`#3202: a Mac preview closes both pipes and stops its helpers on ${end}`, async ({
    onTestFinished,
  }) => {
    spawn.mockClear();
    const kill = vi.fn();
    vi.stubGlobal(
      "process",
      Object.create(process, {
        platform: { value: "darwin" },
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
    expect(spawn.mock.calls[0]![2]).toMatchObject({ detached: true });
    expect(kill.mock.calls).toEqual([[-child.pid, "SIGKILL"]]);
  });
}
