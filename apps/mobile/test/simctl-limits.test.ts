// The iPhone checks' time limit on each `xcrun simctl` run (#1049). CoreSimulator can hang without
// timing out on its own, and a run that never ends would hold the checks until the job's own limit.
// The checks meet a hang only by chance, so the rule's cases are proven here, with a real program
// that never answers and with a stand-in for `xcrun simctl`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activate,
  APP_LOG_TOTAL_MS,
  appLog,
  quit,
  runWithin,
  setPasteboard,
  simctlOnce,
  simctlRead,
  withSetupCode,
  type SimctlResult,
  type SimctlRunner,
} from "../simulator/harness.ts";

// A program that never answers. It ignores SIGTERM, as a hung one may, and ends by itself only
// after 20 seconds, long after any limit here.
const HANG = "process.on('SIGTERM', () => {}); setTimeout(() => {}, 20_000)";

// What simctl printed when `pbpaste` timed out on CI (#1039).
const TIMED_OUT =
  "An error was encountered processing the command (domain=NSPOSIXErrorDomain, code=60):\n" +
  "The operation couldn't be completed. Operation timed out\n";

const answer = (stdout: string): SimctlResult => ({ status: 0, stdout, stderr: "" });
const failure = (stderr: string): SimctlResult => ({ status: 1, stdout: "", stderr });
/** What spawnSync gives for a run its time limit stopped. */
const stopped = (status: number | null = null, stdout = ""): SimctlResult => ({
  status,
  stdout,
  stderr: "",
  error: Object.assign(new Error("spawnSync xcrun ETIMEDOUT"), { code: "ETIMEDOUT" }),
});
/** What spawnSync gives for a run that ended with an error of its own other than our limit. */
const broken = (code: string, status: number | null, stdout = "", stderr = ""): SimctlResult => ({
  status,
  stdout,
  stderr,
  error: Object.assign(new Error(`spawnSync xcrun ${code}`), { code }),
});
/** A real program that writes `stderr` and then is ended by SIGKILL, run as simctl is. */
const killed = (stderr: string) =>
  runWithin(
    process.execPath,
    [
      "-e",
      `require("node:fs").writeSync(2, ${JSON.stringify(stderr)}); process.kill(process.pid, "SIGKILL")`,
    ],
    10_000,
  );

/**
 * A stand-in for `xcrun simctl` that gives these results in turn, with each run, limit and pause it
 * saw. "hang" is a run that never answers, stopped as simctl's would be, only sooner.
 */
function standIn(...results: Array<SimctlResult | "hang">) {
  const runs: string[][] = [];
  const limits: number[] = [];
  const pauses: number[] = [];
  const run = (args: string[], limitMs: number) => {
    runs.push(args);
    limits.push(limitMs);
    const result = results[runs.length - 1];
    if (!result) throw new Error(`simctl ran ${runs.length} times`);
    return result === "hang" ? runWithin(process.execPath, ["-e", HANG], 300) : result;
  };
  return { runs, limits, pauses, run, pause: (ms: number) => pauses.push(ms) };
}

describe("runWithin", () => {
  it("stops a program that never answers at its limit, even one that ignores SIGTERM", () => {
    const begun = Date.now();
    const result = runWithin(process.execPath, ["-e", HANG], 300);
    expect(Date.now() - begun).toBeLessThan(5_000);
    expect(result.error).toMatchObject({ code: "ETIMEDOUT" });
  });
});

describe("a read our limit stopped", () => {
  const pbpaste = (simctl: ReturnType<typeof standIn>) => () =>
    simctlRead(["pbpaste", "booted"], simctl.run, simctl.pause);

  it("is asked again a second later, with the same one-minute limit, and returns the answer", () => {
    const simctl = standIn("hang", answer("https://example.com/report"));
    expect(pbpaste(simctl)()).toBe("https://example.com/report");
    expect(simctl.runs).toEqual([
      ["pbpaste", "booted"],
      ["pbpaste", "booted"],
    ]);
    expect(simctl.limits).toEqual([60_000, 60_000]);
    expect(simctl.pauses).toEqual([1_000]);
  });

  it("fails after three attempts, naming the command and its limit, when the limit stops each one", () => {
    const simctl = standIn(stopped(), stopped(), stopped(), answer("too late"));
    expect(pbpaste(simctl)).toThrow(
      new Error("simctl pbpaste booted: stopped after 60 s with no answer\n"),
    );
    expect(simctl.runs).toHaveLength(3);
    expect(simctl.pauses).toEqual([1_000, 1_000]);
  });

  it("counts as stopped even when simctl exited 0, so part of an answer is never returned", () => {
    const simctl = standIn(stopped(0, "https://exa"), answer("https://example.com/report"));
    expect(pbpaste(simctl)()).toBe("https://example.com/report");
    expect(simctl.runs).toHaveLength(2);
  });

  it("fails on its last attempt when simctl exited 0 there too, rather than return part of an answer", () => {
    const simctl = standIn(
      stopped(0, "https://e"),
      stopped(0, "https://ex"),
      stopped(0, "https://exa"),
    );
    expect(pbpaste(simctl)).toThrow(
      new Error("simctl pbpaste booted: stopped after 60 s with no answer\n"),
    );
    expect(simctl.runs).toHaveLength(3);
  });
});

describe("setPasteboard", () => {
  beforeEach(() => vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted"));
  afterEach(() => vi.unstubAllEnvs());

  it("retries a CoreSimulator timeout when the clipboard still holds the previous text", () => {
    const text = "new clipboard text\n";
    const simctl = standIn(failure(TIMED_OUT), answer("old text"), answer(""), answer(text));
    const run = vi.fn<SimctlRunner>(simctl.run);
    setPasteboard("paste-code", text, run, simctl.pause);
    expect(run.mock.calls).toEqual([
      [["pbcopy", "booted"], 15_000, text],
      [["pbpaste", "booted"], 15_000],
      [["pbcopy", "booted"], 15_000, text],
      [["pbpaste", "booted"], 15_000],
    ]);
    expect(simctl.pauses).toEqual([1_000]);
  });

  it("accepts a verified clear even if the write timed out", () => {
    const simctl = standIn(stopped(), answer(""));
    setPasteboard("clear paste-code", "", simctl.run, simctl.pause);
    expect(simctl.runs).toEqual([
      ["pbcopy", "booted"],
      ["pbpaste", "booted"],
    ]);
    expect(simctl.pauses).toEqual([]);
  });

  it("fails after three unconfirmed writes without including clipboard data or command output", () => {
    const text = "setup code to keep private";
    const simctl = standIn(
      answer(text),
      answer("stale clipboard data"),
      failure(text),
      stopped(0, text),
      answer(""),
      failure("read diagnostic with clipboard data"),
    );
    expect(() => setPasteboard("add-gateway-code", text, simctl.run, simctl.pause)).toThrow(
      new Error(
        'Clipboard step "add-gateway-code": simctl pbpaste could not confirm the write after 3 attempts.',
      ),
    );
    expect(simctl.runs).toHaveLength(6);
    expect(simctl.pauses).toEqual([1_000, 1_000]);
  });
});

describe("withSetupCode", () => {
  it("clears after a failed verification and keeps that error if the clear also fails", async () => {
    const first = new Error("could not verify the setup code");
    const write = vi
      .fn()
      .mockImplementationOnce(() => {
        throw first;
      })
      .mockImplementationOnce(() => {
        throw new Error("could not clear the pasteboard");
      });
    const use = vi.fn().mockResolvedValue(undefined);
    await expect(withSetupCode("paste-code", "fixture", use, write)).rejects.toBe(first);
    expect(use).not.toHaveBeenCalled();
    expect(write.mock.calls).toEqual([
      ["paste-code", "fixture"],
      ["clear paste-code", ""],
    ]);
  });

  it("keeps the paste failure if the clear also fails", async () => {
    const first = new Error("the paste failed");
    const write = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error("could not clear the pasteboard");
      });
    await expect(
      withSetupCode("paste-code", "fixture", () => Promise.reject(first), write),
    ).rejects.toBe(first);
    expect(write).toHaveBeenLastCalledWith("clear paste-code", "");
  });

  it("reports a clear failure after a successful paste", async () => {
    const clearFailed = new Error("could not clear the pasteboard");
    const write = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw clearFailed;
      });
    const use = vi.fn().mockResolvedValue(undefined);
    await expect(withSetupCode("paste-code", "fixture", use, write)).rejects.toBe(clearFailed);
    expect(use).toHaveBeenCalledOnce();
  });
});

describe("a run that ended with an error of its own", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("fails the app's log at once when it printed past the buffer, even at exit 0, so a token past the cut is never missed", () => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    const simctl = standIn(
      broken("ENOBUFS", 0, "the app's first lines\n"),
      answer("the app's lines\n"),
    );
    expect(() => appLog(45, undefined, simctl.run, simctl.pause)).toThrow(
      /^simctl spawn booted log show .*: the run failed with ENOBUFS\n$/,
    );
    expect(simctl.runs).toHaveLength(1);
    expect(simctl.pauses).toEqual([]);
  });

  it.each([
    ["a broken pipe at exit 0", broken("EPIPE", 0, "https://exa")],
    ["CoreSimulator's timeout beside it", broken("EPIPE", 1, "", TIMED_OUT)],
  ])("fails a read at once on %s, with no second attempt", (_, result) => {
    const simctl = standIn(result, answer("https://example.com/report"));
    expect(() => simctlRead(["pbpaste", "booted"], simctl.run, simctl.pause)).toThrow(
      new Error(`simctl pbpaste booted: the run failed with EPIPE\n${result.stderr}`),
    );
    expect(simctl.runs).toHaveLength(1);
    expect(simctl.pauses).toEqual([]);
  });

  it("fails a change to the device, even at exit 0", () => {
    const simctl = standIn(broken("EPIPE", 0));
    expect(() => simctlOnce(["pbcopy", "booted"], simctl.run)).toThrow(
      new Error("simctl pbcopy booted: the run failed with EPIPE\n"),
    );
  });

  it("is never taken by quit for an app with nothing to close", () => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", "com.example.app");
    const nothing = "found nothing to terminate\n";
    expect(() => quit(standIn(failure(nothing)).run)).not.toThrow();
    expect(() => quit(standIn(broken("ENOBUFS", 1, "", nothing)).run)).toThrow(
      new Error(`simctl terminate booted com.example.app: the run failed with ENOBUFS\n${nothing}`),
    );
  });
});

describe("a run a signal ended", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("comes back from Node with the signal, no exit status and no error of its own", () => {
    const result = killed(TIMED_OUT);
    expect(result).toMatchObject({ status: null, signal: "SIGKILL", stderr: TIMED_OUT });
    expect(result.error).toBeUndefined();
  });

  it("fails a read at once, naming the signal, even with CoreSimulator's timeout on stderr", () => {
    const simctl = standIn(killed(TIMED_OUT), answer("https://example.com/report"));
    expect(() => simctlRead(["pbpaste", "booted"], simctl.run, simctl.pause)).toThrow(
      new Error(`simctl pbpaste booted: ended by SIGKILL\n${TIMED_OUT}`),
    );
    expect(simctl.runs).toHaveLength(1);
    expect(simctl.pauses).toEqual([]);
  });

  it("counts a run with no exit status as no exit, even from a runner that reports no signal", () => {
    const simctl = standIn(
      { status: null, stdout: "", stderr: TIMED_OUT },
      answer("https://example.com/report"),
    );
    expect(() => simctlRead(["pbpaste", "booted"], simctl.run, simctl.pause)).toThrow(
      new Error(`simctl pbpaste booted: ${TIMED_OUT}`),
    );
    expect(simctl.runs).toHaveLength(1);
  });

  it("is never taken by quit for an app with nothing to close", () => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", "com.example.app");
    const nothing = "found nothing to terminate\n";
    expect(() => quit(standIn(killed(nothing)).run)).toThrow(
      new Error(`simctl terminate booted com.example.app: ended by SIGKILL\n${nothing}`),
    );
  });
});

describe("appLog", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("gives the unified log five minutes, as it reads back to the session's start", () => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    const simctl = standIn(answer("the app's lines\n"));
    expect(appLog(45, undefined, simctl.run, simctl.pause)).toBe("the app's lines\n");
    expect(simctl.limits).toEqual([5 * 60_000]);
  });
});

describe("a read with a time limit in all (#1048)", () => {
  afterEach(() => vi.unstubAllEnvs());

  /**
   * A stand-in for `xcrun simctl` that gives these results in turn, on a clock that each run moves
   * by `takes`, or by its limit if that is less, and each pause by `paused` of what it was asked.
   */
  function clocked(takes: number, results: SimctlResult[], paused = (ms: number) => ms) {
    let clock = Date.UTC(2026, 10, 28, 12, 0, 0);
    const limits: number[] = [];
    const pauses: number[] = [];
    const run = (_: string[], limitMs: number) => {
      limits.push(limitMs);
      clock += Math.min(takes, limitMs);
      const result = results[limits.length - 1];
      if (!result) throw new Error(`simctl ran ${limits.length} times`);
      return result;
    };
    const pause = (ms: number) => {
      pauses.push(ms);
      clock += paused(ms);
    };
    return { limits, pauses, run, pause, now: () => clock };
  }

  it("gives each attempt the smaller of its own limit and what is left", () => {
    // 90 seconds in all for a one-minute read: the first attempt keeps its minute, and the second
    // gets the 29 seconds left after it and the pause.
    const simctl = clocked(60_000, [stopped(), answer("https://example.com/report")]);
    const read = simctlRead(["pbpaste", "booted"], simctl.run, simctl.pause, {
      ms: 90_000,
      now: simctl.now,
    });
    expect(read).toBe("https://example.com/report");
    expect(simctl.limits).toEqual([60_000, 29_000]);
  });

  it("starts no attempt once a pause has run past what is left", () => {
    // A second's pause that a loaded machine stretches to 50 seconds.
    const simctl = clocked(20_000, [failure(TIMED_OUT), answer("never read")], () => 50_000);
    expect(() =>
      simctlRead(["pbpaste", "booted"], simctl.run, simctl.pause, {
        ms: 60_000,
        now: simctl.now,
      }),
    ).toThrow(new Error("simctl pbpaste booted: ran out of its 60000 ms"));
    expect(simctl.limits).toEqual([60_000]);
    expect(simctl.pauses).toEqual([1_000]);
  });

  it("fails without a pause when the pause would spend what is left", () => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    // F-557's minute: the app's log read runs to it, and our limit stops it there.
    const simctl = clocked(60_000, [stopped(), answer("never read")]);
    expect(() => appLog(45, 60_000, simctl.run, simctl.pause, simctl.now)).toThrow(
      /^simctl spawn booted log show .*: ran out of its 60000 ms$/,
    );
    expect(simctl.limits).toEqual([60_000]);
    expect(simctl.pauses).toEqual([]);
  });

  it("fails as its time running out when that cut the last attempt short and our limit stopped it", () => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    // F-557's minute: two 20-second timeouts and their pauses leave the last attempt 18 seconds.
    const simctl = clocked(20_000, [failure(TIMED_OUT), failure(TIMED_OUT), stopped()]);
    expect(() => appLog(45, 60_000, simctl.run, simctl.pause, simctl.now)).toThrow(
      /^simctl spawn booted log show .*: ran out of its 60000 ms$/,
    );
    expect(simctl.limits).toEqual([60_000, 39_000, 18_000]);
  });

  it("#3707: reads a log larger than a megabyte on the last attempt within the shared time limit", () => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    const lines = "the app's lines\n".repeat(98_304);
    const simctl = clocked(20_000, [failure(TIMED_OUT), failure(TIMED_OUT), answer(lines)]);
    expect(appLog(45, APP_LOG_TOTAL_MS, simctl.run, simctl.pause, simctl.now)).toBe(lines);
    expect(simctl.limits).toEqual([300_000, 279_000, 258_000]);
  });

  it("gives the token checks' log read as long in all as one attempt, so one that hangs is not asked again", () => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    const simctl = clocked(Infinity, [stopped(), answer("never read")]);
    expect(() => appLog(45, APP_LOG_TOTAL_MS, simctl.run, simctl.pause, simctl.now)).toThrow(
      /: ran out of its 300000 ms$/,
    );
    expect(simctl.limits).toEqual([5 * 60_000]);
  });

  it("still fails a run's own error at once, ENOBUFS with time left included", () => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    const simctl = clocked(1_000, [broken("ENOBUFS", 0, "the app's first lines\n")]);
    expect(() => appLog(45, 60_000, simctl.run, simctl.pause, simctl.now)).toThrow(
      /: the run failed with ENOBUFS\n$/,
    );
    expect(simctl.limits).toEqual([60_000]);
    expect(simctl.pauses).toEqual([]);
  });
});

describe("a change to the device", () => {
  it("fails at once when our limit stopped it, naming the command and its limit, and is not run again", () => {
    const simctl = standIn("hang", answer(""));
    expect(() => simctlOnce(["launch", "booted", "com.example.app"], simctl.run)).toThrow(
      new Error("simctl launch booted com.example.app: stopped after 120 s with no answer\n"),
    );
    expect(simctl.runs).toHaveLength(1);
  });

  it("is not run again when CoreSimulator timed it out", () => {
    const simctl = standIn(failure(TIMED_OUT), answer(""));
    expect(() => simctlOnce(["keychain", "booted", "reset"], simctl.run)).toThrow(
      new Error(`simctl keychain booted reset: ${TIMED_OUT}`),
    );
    expect(simctl.runs).toHaveLength(1);
  });

  it.each([
    ["an install", ["install", "booted", "build/Clawtrate.app"], 5 * 60_000],
    ["an uninstall", ["uninstall", "booted", "com.example.app"], 5 * 60_000],
    ["a launch", ["launch", "booted", "com.example.app"], 2 * 60_000],
    ["a terminate", ["terminate", "booted", "com.example.app"], 4 * 60_000],
    ["a container lookup", ["get_app_container", "booted", "com.example.app", "data"], 4 * 60_000],
    ["a keychain reset", ["keychain", "booted", "reset"], 4 * 60_000],
    ["an appearance change", ["ui", "booted", "appearance", "dark"], 4 * 60_000],
    ["a text size change", ["ui", "booted", "content_size", "large"], 4 * 60_000],
    ["a screenshot", ["io", "booted", "screenshot", "screen.png"], 60_000],
    [
      "a command in the device",
      ["spawn", "booted", "defaults", "write", "com.apple.Accessibility", "X", "-bool", "true"],
      60_000,
    ],
  ])("gives %s its own limit", (_, args, limit) => {
    const simctl = standIn(answer(""));
    simctlOnce(args, simctl.run);
    expect(simctl.limits).toEqual([limit]);
  });
});

describe("closing the app", () => {
  beforeEach(() => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", "com.example.app");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("#1479: has four minutes for an answer, as the first one after a cold boot can be slow", () => {
    const simctl = standIn(answer(""));
    quit(simctl.run);
    expect(simctl.runs).toEqual([["terminate", "booted", "com.example.app"]]);
    expect(simctl.limits).toEqual([4 * 60_000]);
  });

  it("#1479: still fails when the app won't close, after one try", () => {
    const simctl = standIn("hang", answer(""));
    expect(() => quit(simctl.run)).toThrow(
      new Error("simctl terminate booted com.example.app: stopped after 240 s with no answer\n"),
    );
    expect(simctl.runs).toHaveLength(1);
  });
});

describe("the launch that brings the app back (#1216)", () => {
  beforeEach(() => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", "com.example.app");
  });
  afterEach(() => vi.unstubAllEnvs());

  /** What simctl printed on CI when that launch found no process, with these changed. */
  const noProcess = ({
    domain = "NSPOSIXErrorDomain",
    code = 3,
    under = 3,
    app = "com.example.app",
  } = {}) =>
    `An error was encountered processing the command (domain=${domain}, code=${code}):\n` +
    `Simulator device failed to launch ${app}.\nNo such process\n` +
    `Underlying error (domain=NSPOSIXErrorDomain, code=${under}):\n` +
    `\tApplication launch for '${app}' did not return a process handle nor launch error.\n` +
    "\tNo such process\n";
  const NO_PROCESS = noProcess();
  const LAUNCH = ["launch", "booted", "com.example.app"];

  it("hands a launch that found no process to the return check that follows, and runs it once", () => {
    const simctl = standIn(failure(NO_PROCESS), answer(""));
    expect(activate({ checked: true, run: simctl.run })).toBe(true);
    expect(simctl.runs).toEqual([LAUNCH]);
    expect(simctl.limits).toEqual([2 * 60_000]);
  });

  it("hands nothing on from a launch that worked", () => {
    const simctl = standIn(answer("com.example.app: 4242\n"));
    expect(activate({ checked: true, run: simctl.run })).toBe(false);
  });

  it.each([
    ["another code", noProcess({ code: 60 })],
    ["another code underneath", noProcess({ under: 1 })],
    ["another domain", noProcess({ domain: "FBSOpenApplicationServiceErrorDomain" })],
    ["another app's launch", noProcess({ app: "com.example.other" })],
    [
      "its code without its words",
      "An error was encountered processing the command (domain=NSPOSIXErrorDomain, code=3):\nNo such process\n",
    ],
  ])("fails at once on %s, as on any other launch error", (_, stderr) => {
    const simctl = standIn(failure(stderr), answer(""));
    expect(() => activate({ checked: true, run: simctl.run })).toThrow(
      new Error(`simctl launch booted com.example.app: ${stderr}`),
    );
    expect(simctl.runs).toHaveLength(1);
  });

  it.each([
    [
      "our limit stopped",
      () => ({ ...stopped(), stderr: NO_PROCESS }),
      "stopped after 120 s with no answer",
    ],
    ["a signal ended", () => killed(NO_PROCESS), "ended by SIGKILL"],
  ])("fails at once on its words from a run %s", (_, result, why) => {
    expect(() => activate({ checked: true, run: standIn(result()).run })).toThrow(
      new Error(`simctl launch booted com.example.app: ${why}\n${NO_PROCESS}`),
    );
  });

  it("fails at once on it where no return check follows: activate() alone, and simctlOnce, which launch() runs", () => {
    const error = new Error(`simctl launch booted com.example.app: ${NO_PROCESS}`);
    expect(() => activate({ run: standIn(failure(NO_PROCESS)).run })).toThrow(error);
    expect(() => simctlOnce(LAUNCH, standIn(failure(NO_PROCESS)).run)).toThrow(error);
  });
});
