// What the app switcher check does when the app doesn't come back to the front (#1100). On
// #993's run the app wasn't in front 30 s after `simctl launch`, and the log couldn't say whether
// iOS left it behind or the app ended. The Simulator meets this only by chance, so each case is
// proven here, with stand-ins for Maestro's wait and for `xcrun simctl`, and crash reports
// written to a folder of the test's own.

import { chmodSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { backInFront, simctlWithin, type SimctlResult } from "../simulator/harness.ts";

const DEVICE = "5F0B2C9E-1100-4000-8000-00000000A11D";
const BUNDLE = "dev.clawtrate.mobile";
/** When the check began: a minute ago, so a report written now is from after it. */
const SINCE = Date.now() - 60_000;

const answer = (stdout: string): SimctlResult => ({ status: 0, stdout, stderr: "" });
/** What `simctlWithin` gives for a run its limit stopped. */
const stopped = (limitMs: number): SimctlResult => ({
  status: null,
  stdout: "",
  stderr: `stopped after ${limitMs / 1000} s with no answer\n`,
});

/**
 * `launchctl list` in the device, as the iOS 27 Simulator prints it, with the app's process when
 * a PID is given. Another app's label there starts with the app's bundle id, and is not the app.
 */
const processes = (pid?: number) =>
  answer(
    [
      "PID\tStatus\tLabel",
      "-\t0\tcom.apple.progressd",
      "57932\t0\tUIKitApplication:com.apple.mobilecal[57a8][rb-legacy]",
      `58001\t0\tUIKitApplication:${BUNDLE}.beta[4d1e][rb-legacy]`,
      ...(pid ? [`${pid}\t0\tUIKitApplication:${BUNDLE}[1b2c][rb-legacy]`] : []),
    ].join("\n") + "\n",
  );

/** Maestro's wait for Home, which shows on these waits in turn, with the name of each. */
function maestro(...shows: boolean[]) {
  const names: string[] = [];
  const wait = async (name: string) => {
    names.push(name);
    if (names.length > shows.length) throw new Error(`Maestro waited ${names.length} times`);
    if (!shows[names.length - 1])
      throw new Error(`Steps "${name}" failed:\nAssert that id: home is visible... FAILED`);
  };
  return { names, wait };
}

/** A stand-in for `xcrun simctl` that gives these results in turn, with each run and its limit. */
function simctl(...results: SimctlResult[]) {
  const runs: string[][] = [];
  const limits: number[] = [];
  const run = (args: string[], limitMs: number) => {
    runs.push(args);
    limits.push(limitMs);
    const result = results[runs.length - 1];
    if (!result) throw new Error(`simctl ran ${runs.length} times`);
    return result;
  };
  return { runs, limits, run };
}

/**
 * A crash report as the Simulator's crashes are written on this Mac: a JSON header line, then
 * a JSON body. Its paths and the abort's own words must never reach the log.
 */
function report({ device = DEVICE, bundle = BUNDLE, bugType = "309" } = {}) {
  const header = {
    app_name: "Clawtrate",
    bug_type: bugType,
    bundleID: bundle,
    name: "Clawtrate",
    os_version: "macOS 26.1 (25B78)",
  };
  const app = `/Users/someone/Library/Developer/CoreSimulator/Devices/${device}/data/Containers/Bundle/Application/0A1B/Clawtrate.app/Clawtrate`;
  const body = {
    procName: "Clawtrate",
    procPath: app,
    parentProc: "launchd_sim",
    coalitionName: `com.apple.CoreSimulator.SimDevice.${device}`,
    exception: { codes: "0x0, 0x0", rawCodes: [0, 0], type: "EXC_CRASH", signal: "SIGABRT" },
    termination: { namespace: "SIGNAL", indicator: "Abort trap: 6", byProc: "Clawtrate" },
    asi: { "libsystem_c.dylib": ["abort() called"] },
    faultingThread: 1,
    threads: [
      { id: 1, frames: [{ imageIndex: 0, symbol: "mach_msg2_trap" }] },
      {
        id: 2,
        triggered: true,
        frames: [
          { imageIndex: 0, symbol: "__pthread_kill" },
          { imageIndex: 1, symbol: "pthread_kill" },
          { imageIndex: 2, symbol: "abort" },
          { imageIndex: 3 },
          { imageIndex: 3, symbol: "facebook::react::JSIExecutor::callFunction" },
          { imageIndex: 3, symbol: "sixthFrameNotNamed" },
        ],
      },
    ],
    usedImages: [
      { name: "libsystem_kernel.dylib", path: "/usr/lib/system/libsystem_kernel.dylib" },
      { name: "libsystem_pthread.dylib", path: "/usr/lib/system/libsystem_pthread.dylib" },
      { name: "libsystem_c.dylib", path: "/usr/lib/libsystem_c.dylib" },
      { name: "Clawtrate", path: app },
    ],
  };
  return `${JSON.stringify(header)}\n${JSON.stringify(body, null, 2)}\n`;
}

/** A folder of the test's own, removed when the test finishes. */
function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A folder of crash reports holding these, each written now unless `at` says when. */
function reports(...files: Array<{ name: string; text: string; at?: number }>) {
  const dir = tempDir("ctu-crash-reports-");
  for (const { name, text, at } of files) {
    writeFileSync(join(dir, name), text);
    if (at !== undefined) utimesSync(join(dir, name), at / 1000, at / 1000);
  }
  return dir;
}

const NO_CRASH = "there's no crash report for it since the check began";
const MISSED = 'Steps "back-in-front" failed:\nAssert that id: home is visible... FAILED';
const MISSED_AGAIN =
  'Steps "back-in-front-again" failed:\nAssert that id: home is visible... FAILED';
const CRASHED =
  "it crashed since the check began: EXC_CRASH (SIGABRT), top frames __pthread_kill | pthread_kill | abort | Clawtrate | facebook::react::JSIExecutor::callFunction";

describe("backInFront", () => {
  beforeEach(() => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", DEVICE);
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", BUNDLE);
  });
  afterEach(() => vi.unstubAllEnvs());

  /** `backInFront` with these stand-ins, and each notice it gave the run's report. */
  function check(home: ReturnType<typeof maestro>, device: ReturnType<typeof simctl>, dir: string) {
    const notices: string[] = [];
    const done = backInFront(home.wait, {
      since: SINCE,
      annotate: async (message, type) => notices.push(`${type}: ${message}`),
      run: device.run,
      reports: [dir],
    });
    return { done, notices };
  }

  it("passes when Home shows, and asks the device nothing", async () => {
    const home = maestro(true);
    const device = simctl();
    const { done, notices } = check(home, device, reports({ name: "x.ips", text: report() }));
    await expect(done).resolves.toBeUndefined();
    expect(home.names).toEqual(["back-in-front"]);
    expect(device.runs).toEqual([]);
    expect(notices).toEqual([]);
  });

  it("launches an app that runs but stayed behind once more, and passes when Home shows then, saying so", async () => {
    const home = maestro(false, true);
    const device = simctl(processes(4242), answer(`${BUNDLE}: 4242\n`));
    const { done, notices } = check(home, device, reports());
    await expect(done).resolves.toBeUndefined();
    expect(home.names).toEqual(["back-in-front", "back-in-front-again"]);
    expect(device.runs).toEqual([
      ["spawn", DEVICE, "launchctl", "list"],
      ["launch", DEVICE, BUNDLE],
    ]);
    expect(device.limits).toEqual([60_000, 2 * 60_000]);
    expect(notices).toEqual([
      `notice: Home didn't show after the app was brought back: the app's process is running (PID 4242), and ${NO_CRASH}.`,
      "notice: Home showed after the app was launched once more.",
    ]);
  });

  it("fails when the app still stays behind after one more launch, with what the device said each time", async () => {
    const home = maestro(false, false);
    const device = simctl(processes(4242), answer(`${BUNDLE}: 4242\n`), processes(4242));
    const { done, notices } = check(home, device, reports());
    await expect(done).rejects.toThrow(
      new Error(
        [
          MISSED_AGAIN,
          `When Home didn't show, the app's process is running (PID 4242), and ${NO_CRASH}.`,
          `After one more launch, the app's process is running (PID 4242), and ${NO_CRASH}.`,
        ].join("\n"),
      ),
    );
    expect(device.runs.map((args) => args[0])).toEqual(["spawn", "launch", "spawn"]);
    expect(notices).toHaveLength(2);
    expect(notices[1]).toBe(
      `notice: Home didn't show after one more launch either: the app's process is running (PID 4242), and ${NO_CRASH}.`,
    );
  });

  it.each([
    ["isn't running", undefined, "the app's process isn't running"],
    ["is running again", 4242, "the app's process is running (PID 4242)"],
  ])(
    "fails at once when the app crashed and %s, with the exception type and the top frames' names, and no path",
    async (_, pid, state) => {
      const home = maestro(false, true);
      const device = simctl(processes(pid), answer(`${BUNDLE}: 4242\n`));
      const { done, notices } = check(
        home,
        device,
        reports({ name: "Clawtrate-2026-11-28-120000.ips", text: report() }),
      );
      const failure = await done.then(
        () => null,
        (error: Error) => error,
      );
      expect(failure?.message).toBe(`${MISSED}\nWhen Home didn't show, ${state}, and ${CRASHED}.`);
      expect(home.names).toEqual(["back-in-front"]);
      expect(device.runs).toEqual([["spawn", DEVICE, "launchctl", "list"]]);
      expect(notices).toEqual([
        `notice: Home didn't show after the app was brought back: ${state}, and ${CRASHED}.`,
      ]);
      for (const said of [failure!.message, ...notices]) {
        expect(said).not.toMatch(/\/|someone|Abort trap|abort\(\) called|sixthFrameNotNamed/);
      }
    },
  );

  it("takes no report from before the check, from another device, of another app or of no crash for the app's crash", async () => {
    const home = maestro(false, true);
    const device = simctl(processes(4242), answer(`${BUNDLE}: 4242\n`));
    const dir = reports(
      { name: "Clawtrate-before.ips", text: report(), at: SINCE - 60_000 },
      {
        name: "Clawtrate-other-device.ips",
        text: report({ device: "A0A0A0A0-1100-4000-8000-0000000000FF" }),
      },
      { name: "Preferences.ips", text: report({ bundle: "com.apple.Preferences" }) },
      { name: "Clawtrate-stackshot.ips", text: report({ bugType: "288" }) },
      { name: "Clawtrate.crash.txt", text: report() },
      { name: "unreadable.ips", text: "not a report" },
    );
    const { done, notices } = check(home, device, dir);
    await expect(done).resolves.toBeUndefined();
    expect(notices[0]).toContain(NO_CRASH);
  });

  it("names a process list it couldn't read, doesn't hide Maestro's failure, and doesn't launch the app again", async () => {
    const home = maestro(false, true);
    const device = simctl(stopped(60_000), answer(""));
    const { done } = check(home, device, reports());
    await expect(done).rejects.toThrow(
      new Error(
        `${MISSED}\nWhen Home didn't show, the device's process list couldn't be read (simctl spawn ${DEVICE} launchctl list: stopped after 60 s with no answer), and ${NO_CRASH}.`,
      ),
    );
    expect(device.runs).toHaveLength(1);
    expect(home.names).toEqual(["back-in-front"]);
  });

  it("names crash reports it couldn't search, without their folder, and doesn't hide Maestro's failure", async () => {
    const home = maestro(false, true);
    const device = simctl(processes(), answer(""));
    // A file where the folder should be: reading it as a folder fails.
    const dir = reports({ name: "not-a-folder", text: "" });
    const { done } = check(home, device, join(dir, "not-a-folder"));
    await expect(done).rejects.toThrow(
      new Error(
        `${MISSED}\nWhen Home didn't show, the app's process isn't running, and the crash reports couldn't be searched (ENOTDIR).`,
      ),
    );
    expect(home.names).toEqual(["back-in-front"]);
  });
});

// The stand-in is a shell script, and the Simulator checks run only on a Mac.
describe.skipIf(process.platform === "win32")("simctlWithin", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("stops a simctl that never answers at its limit, even one that ignores SIGTERM, and says so", () => {
    // An `xcrun` of the test's own, first on the PATH: it ignores SIGTERM and would end by
    // itself only after 20 seconds.
    const dir = tempDir("ctu-hung-xcrun-");
    const xcrun = join(dir, "xcrun");
    writeFileSync(
      xcrun,
      `#!/bin/sh\nexec "${process.execPath}" -e "process.on('SIGTERM', () => {}); setTimeout(() => {}, 20000)"\n`,
    );
    chmodSync(xcrun, 0o755);
    vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
    const begun = Date.now();
    expect(simctlWithin(["pbpaste", DEVICE], 300)).toEqual(stopped(300));
    expect(Date.now() - begun).toBeLessThan(5_000);
  });
});
