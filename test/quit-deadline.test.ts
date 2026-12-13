// The launch check's quit deadline (e2e-packaged/quit.ts): it starts when the
// app is asked to quit, and a slow debugger disconnect does not extend it.
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { quitWithin, withCleanup } from "../e2e-packaged/quit.ts";

const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const never = () => new Promise(() => undefined);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a quit's deadline", () => {
  it("passes a process gone within the deadline", async () => {
    vi.useFakeTimers();
    const quit = quitWithin(
      () => undefined,
      () => after(20),
      () => after(10),
      100,
    );
    await vi.advanceTimersByTimeAsync(20);
    expect(await quit).toBe(true);
  });

  it("fails a process gone after the deadline, though the disconnect ran longer than it", async () => {
    vi.useFakeTimers();
    // The process exits 150 ms after it is asked, whenever anyone starts watching it;
    // the deadline is 100 ms after asking, and the disconnect takes 120 ms.
    let exit: Promise<unknown> = Promise.resolve();
    const quit = quitWithin(
      () => void (exit = after(150)),
      () => exit,
      () => after(120),
      100,
    );
    await vi.advanceTimersByTimeAsync(150);
    expect(await quit).toBe(false);
  });

  it("starts the deadline when it asks: pending at 59 ms, failed at 60 ms", async () => {
    vi.useFakeTimers();
    const ask = vi.fn();
    let result: boolean | undefined;
    void quitWithin(ask, never, async () => undefined, 60).then((quit) => (result = quit));
    expect(ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(59);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("counts the time asking took toward the deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    let result: boolean | undefined;
    // Asking takes 40 ms, as a slow taskkill can on Windows.
    void quitWithin(
      () => vi.advanceTimersByTime(40),
      never,
      async () => undefined,
      60,
    ).then((quit) => (result = quit));
    await vi.advanceTimersByTimeAsync(19);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBe(false);
  });

  it("returns at the deadline though the disconnect never settles, so a forced quit can follow", async () => {
    vi.useFakeTimers();
    let result: boolean | undefined;
    void quitWithin(() => undefined, never, never, 60).then((quit) => (result = quit));
    await vi.advanceTimersByTimeAsync(60);
    expect(result).toBe(false);
  });

  it("fails an exit seen only after the deadline, though seen before the deadline's timer runs", async () => {
    // The deadline's timer is fake and never runs; the clock `quitWithin` reads is real.
    // A synchronous poll that blocks past the deadline, then sees the exit, settles
    // first, so only the time it settled at can fail it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const gone = () => {
      const until = performance.now() + 61;
      while (performance.now() < until);
      return Promise.resolve();
    };
    expect(
      await quitWithin(
        () => undefined,
        gone,
        async () => undefined,
        60,
      ),
    ).toBe(false);
  });

  it("clears its deadline timer when the exit probe fails, and passes the failure on", async () => {
    vi.useFakeTimers();
    const failure = new Error("ps could not run");
    await expect(
      quitWithin(
        () => undefined,
        () => Promise.reject(failure),
        never,
        15_000,
      ),
    ).rejects.toBe(failure);
    expect(vi.getTimerCount()).toBe(0);
  });
});

// The end of the newer-build check, with a Node child standing in for the build: ended through
// its own handle if still running, then checked for a clean exit, as the check does.
describe("the end after a launch check's steps", () => {
  const standIn = (script: string) => {
    const child = spawn(process.execPath, ["-e", script], { stdio: "ignore" });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    return { child, exited };
  };
  const end =
    ({ child, exited }: ReturnType<typeof standIn>) =>
    async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
      expect(child.exitCode, "the stand-in quits cleanly").toBe(0);
    };
  const printed = () => vi.spyOn(console, "error").mockImplementation(() => {});

  it("throws a failed step's error, and prints the end's failed check on its own", async () => {
    const print = printed();
    const app = standIn("setInterval(() => {}, 1000)");
    const failure = new Error("stand-in start failure");
    await expect(
      withCleanup(async () => {
        throw failure;
      }, end(app)),
    ).rejects.toBe(failure);
    expect(app.child.signalCode, "ended through its handle").toBe("SIGKILL");
    expect(print.mock.calls).toEqual([
      [
        "Cleanup after the failure also failed:",
        expect.objectContaining({ message: expect.stringContaining("the stand-in quits cleanly") }),
      ],
    ]);
  });

  it("fails on the end's own check when every step passed", async () => {
    const print = printed();
    const app = standIn("setInterval(() => {}, 1000)");
    await expect(withCleanup(async () => {}, end(app))).rejects.toThrow(
      "the stand-in quits cleanly",
    );
    expect(app.child.signalCode, "ended through its handle").toBe("SIGKILL");
    expect(print).not.toHaveBeenCalled();
  });

  it("throws a failed step's error alone when the end finds nothing wrong", async () => {
    const print = printed();
    const app = standIn("");
    const failure = new Error("stand-in step failure");
    await expect(
      withCleanup(async () => {
        await app.exited;
        throw failure;
      }, end(app)),
    ).rejects.toBe(failure);
    expect(app.child.exitCode).toBe(0);
    expect(print).not.toHaveBeenCalled();
  });
});
