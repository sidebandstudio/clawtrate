// What the app switcher check does when the app doesn't come back to the front (#1100). On
// #993's run the app wasn't in front 30 s after `simctl launch`, and the log couldn't say whether
// iOS left it behind or the app ended. The Simulator meets this only by chance, so each case is
// proven here, with stand-ins for Maestro's wait and for `xcrun simctl`, and crash reports
// written to a folder of the test's own. So is what F-063 does when the app comes back from
// Safari as a new process (#1109): on #1084 and #1096 it was on Home, not in the chat it left.
// With no crash report, both say why the device's own log says the process ended (#1213).
// So is the line a failed step gains when Maestro says the app crashed in it (#1957).

import {
  chmodSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  activate,
  backInFront,
  backWhereItWas,
  crashedWords,
  simctlRead,
  type AppProcess,
  type SimctlResult,
} from "../simulator/harness.ts";

const DEVICE = "5F0B2C9E-1100-4000-8000-00000000A11D";
const BUNDLE = "dev.clawtrate.mobile";
/** When the check began: a minute ago, so a report written now is from after it. */
const SINCE = Date.now() - 60_000;
/** A made-up home folder, built here so that no home path is written in the repository. */
const HOME = ["", "Users", "someone"].join("/");

const answer = (stdout: string): SimctlResult => ({ status: 0, stdout, stderr: "" });
/** What spawnSync gives for a run its limit stopped: killed, with no status. */
const stopped = (): SimctlResult => ({
  status: null,
  signal: "SIGKILL",
  stdout: "",
  stderr: "",
  error: Object.assign(new Error("spawnSync xcrun ETIMEDOUT"), { code: "ETIMEDOUT" }),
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

/**
 * Maestro's wait for Home, which shows on these waits in turn, with the name of each. `during`
 * runs as each wait begins.
 */
function maestro(...shows: boolean[]) {
  const names: string[] = [];
  let during = (_name: string) => {};
  const wait = async (name: string) => {
    names.push(name);
    during(name);
    if (names.length > shows.length) throw new Error(`Maestro waited ${names.length} times`);
    if (!shows[names.length - 1])
      throw new Error(`Steps "${name}" failed:\nAssert that id: home is visible... FAILED`);
  };
  return { names, wait, during: (action: (name: string) => void) => (during = action) };
}

/**
 * A stand-in for `xcrun simctl` that gives these results in turn, with each run and its limit. A
 * run its limit stopped took all of it, on the test's clock.
 */
function simctl(...results: SimctlResult[]) {
  const runs: string[][] = [];
  const limits: number[] = [];
  const run = (args: string[], limitMs: number) => {
    runs.push(args);
    limits.push(limitMs);
    const result = results[runs.length - 1];
    if (!result) throw new Error(`simctl ran ${runs.length} times`);
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT")
      vi.setSystemTime(Date.now() + limitMs);
    return result;
  };
  return { runs, limits, run };
}

/** A report as written: a JSON header line, then a JSON body. */
const ips = (header: unknown, body: unknown) =>
  `${JSON.stringify(header)}\n${JSON.stringify(body, null, 2)}\n`;

/**
 * A crash report as the Simulator's crashes are written on this Mac. Its paths and the abort's
 * own words must never reach the log. `header` and `body` replace its fields.
 */
function report({
  device = DEVICE,
  bundle = BUNDLE,
  bugType = "309",
  header = {},
  body = {},
}: {
  device?: string;
  bundle?: string;
  bugType?: string;
  header?: Record<string, unknown>;
  body?: Record<string, unknown>;
} = {}) {
  const app = `${HOME}/Library/Developer/CoreSimulator/Devices/${device}/data/Containers/Bundle/Application/0A1B/Clawtrate.app/Clawtrate`;
  return ips(
    {
      app_name: "Clawtrate",
      bug_type: bugType,
      bundleID: bundle,
      name: "Clawtrate",
      os_version: "macOS 26.1 (25B78)",
      ...header,
    },
    {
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
      ...body,
    },
  );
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

const NO_CRASH = "no crash report for it was found since the check began";
const RUNNING = "the app's process is running (PID 4242)";
const MISSED = 'Steps "back-in-front" failed:\nAssert that id: home is visible... FAILED';
const MISSED_AGAIN =
  'Steps "back-in-front-again" failed:\nAssert that id: home is visible... FAILED';
const CRASH_WORDS =
  "EXC_CRASH (SIGABRT), top frames __pthread_kill | pthread_kill | abort | Clawtrate | facebook::react::JSIExecutor::callFunction";
const CRASHED = `it crashed since the check began: ${CRASH_WORDS}`;
const SHOWED = `notice: Home showed after the app was launched once more, and ${NO_CRASH}.`;
/** What a relaunch says of the app's process: PID 4242 when it left, PID 5151 once it is back. */
const NEW_PID = "Its process was PID 4242 when it left and is PID 5151 now.";
/** What `simctlRead` says of a process list whose one attempt spent its minute in all. */
const UNREAD = `simctl spawn ${DEVICE} launchctl list: ran out of its 60000 ms`;

/** The read of the device's log since the app left, for the exit of PID 4242. */
const EXIT_LOG = (() => {
  const from = new Date(SINCE).toISOString();
  const predicate =
    '(process == "runningboardd" OR process == "SpringBoard") AND eventMessage CONTAINS "4242"';
  const start = `${from.slice(0, 10)} ${from.slice(11, 19)}+0000`;
  return [
    "spawn",
    DEVICE,
    "log",
    "show",
    "--start",
    start,
    "--style",
    "ndjson",
    "--predicate",
    predicate,
  ];
})();

/** A time as the device's log prints it: here at UTC-5, to the microsecond. */
const stamp = (ms: number) =>
  new Date(ms - 5 * 3_600_000).toISOString().replace("T", " ").replace("Z", "000-0500");

/**
 * The device's log as `log show --style ndjson` prints it: these records, each a second after the
 * app left unless `at` says when (`null` for no time of its own), and the count it ends with.
 */
const deviceLog = (...records: Array<string | { message: string; at: number | null }>) =>
  answer(
    [
      ...records.map((each) => {
        const { message, at } = typeof each === "string" ? { message: each, at: 1_000 } : each;
        const timestamp = at === null ? undefined : stamp(SINCE + at);
        return JSON.stringify({ timestamp, eventMessage: message });
      }),
      JSON.stringify({ count: records.length, finished: 1 }),
    ].join("\n") + "\n",
  );

// Each exit record as the iOS 27 Simulator's log holds it, for the app as PID `pid`.
/** runningboardd's exit status from launchd: its domain, code and wait status. */
const launchd = (pid: number, domain: number, code: number, status = 9) =>
  `[app<${BUNDLE}((null))>:${pid}] termination reported by launchd (${domain}, ${code}, ${status})`;
/** FrontBoard's record in SpringBoard of the exit context. */
const exited = (pid: number, context: string) =>
  `[app<${BUNDLE}>:${pid}] Process exited: ${context}.`;
/** RunningBoard's record in SpringBoard of the exit context. */
const handlers = (pid: number, context: string) =>
  `Firing exit handlers for ${pid} with context ${context}`;
/** An exit context with RunningBoard's status: a domain and a code as it names them. */
const status = (domain: string, code: string, rest = "") =>
  `<RBSProcessExitContext| specific, status:<RBSProcessExitStatus| domain:${domain} code:${code}>${rest}>`;
/** What the check says after "No crash report." when the log holds a status. */
const logSays = (words: string) => `The device's log says it ended with ${words}.`;
const NO_RECORD = "The device's log holds no exit record for PID 4242 since it left.";

/**
 * What simctl printed on CI when the launch that brought the app back found no process (#1216),
 * as a run that came to an exit of its own.
 */
const noProcessLaunch = (): SimctlResult => ({
  status: 1,
  stdout: "",
  stderr:
    "An error was encountered processing the command (domain=NSPOSIXErrorDomain, code=3):\n" +
    `Simulator device failed to launch ${BUNDLE}.\nNo such process\n` +
    "Underlying error (domain=NSPOSIXErrorDomain, code=3):\n" +
    `\tApplication launch for '${BUNDLE}' did not return a process handle nor launch error.\n` +
    "\tNo such process\n",
});
/** What the return checks say of that launch, and of the launch once more when it finds none. */
const NO_PROCESS =
  "found no process: simctl said the app's launch returned neither a process nor an error (NSPOSIXErrorDomain code 3).";
const LAUNCH_NO_PROCESS = `The launch that brought it back ${NO_PROCESS}`;
const AGAIN_NO_PROCESS = `Launching it once more ${NO_PROCESS}`;

/** How the check failed, or null when it passed. */
const failure = (done: Promise<void>) =>
  done.then(
    () => null,
    (error: Error) => error.message,
  );

describe("backInFront", () => {
  beforeEach(() => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", DEVICE);
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", BUNDLE);
    // The process list's minute in all is kept on this clock, which moves only as `simctl` says.
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  /** `backInFront` with these stand-ins and report folders, and each notice it gave. */
  function check(
    home: ReturnType<typeof maestro>,
    device: ReturnType<typeof simctl>,
    ...dirs: string[]
  ) {
    const notices: string[] = [];
    const done = backInFront(home.wait, {
      since: SINCE,
      before: { pid: "4242" },
      annotate: async (message, type) => notices.push(`${type}: ${message}`),
      run: device.run,
      reports: dirs,
    });
    return { done, notices };
  }

  /**
   * A running app that stayed behind, the second launch that brings it forward, and the same
   * process once Home shows.
   */
  const behind = () => simctl(processes(4242), answer(`${BUNDLE}: 4242\n`), processes(4242));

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
    const device = behind();
    const { done, notices } = check(home, device, reports());
    await expect(done).resolves.toBeUndefined();
    expect(home.names).toEqual(["back-in-front", "back-in-front-again"]);
    expect(device.runs).toEqual([
      ["spawn", DEVICE, "launchctl", "list"],
      ["launch", DEVICE, BUNDLE],
      ["spawn", DEVICE, "launchctl", "list"],
    ]);
    expect(device.limits).toEqual([60_000, 2 * 60_000, 60_000]);
    expect(notices).toEqual([
      `notice: Home didn't show after the app was brought back: ${RUNNING}, and ${NO_CRASH}.`,
      SHOWED,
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
          `When Home didn't show, ${RUNNING}, and ${NO_CRASH}.`,
          `After one more launch, ${RUNNING}, and ${NO_CRASH}.`,
        ].join("\n"),
      ),
    );
    expect(device.runs.map((args) => args[0])).toEqual(["spawn", "launch", "spawn"]);
    expect(notices).toHaveLength(2);
    expect(notices[1]).toBe(
      `notice: Home didn't show after one more launch either: ${RUNNING}, and ${NO_CRASH}.`,
    );
  });

  it("fails at once when its limit stops the second launch, and doesn't launch the app a third time", async () => {
    const home = maestro(false, true);
    const device = simctl(processes(4242), stopped(), answer(`${BUNDLE}: 4242\n`));
    const { done } = check(home, device, reports());
    await expect(done).rejects.toThrow(
      new Error(
        [
          MISSED,
          `When Home didn't show, ${RUNNING}, and ${NO_CRASH}.`,
          `Launching it once more failed: simctl launch ${DEVICE} ${BUNDLE}: stopped after 120 s with no answer`,
        ].join("\n"),
      ),
    );
    expect(device.runs.map((args) => args[0])).toEqual(["spawn", "launch"]);
    expect(home.names).toEqual(["back-in-front"]);
  });

  it.each([
    ["isn't running", undefined, "the app's process isn't running"],
    ["is running again", 4242, RUNNING],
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
      const failed = await failure(done);
      expect(failed).toBe(`${MISSED}\nWhen Home didn't show, ${state}, and ${CRASHED}.`);
      expect(home.names).toEqual(["back-in-front"]);
      expect(device.runs).toEqual([["spawn", DEVICE, "launchctl", "list"]]);
      expect(notices).toEqual([
        `notice: Home didn't show after the app was brought back: ${state}, and ${CRASHED}.`,
      ]);
      for (const said of [failed, ...notices]) {
        expect(said).not.toMatch(/\/|someone|Abort trap|abort\(\) called|sixthFrameNotNamed/);
      }
    },
  );

  it("fails as a crash when the app's crash report is written while Home is waited for again, though Home showed", async () => {
    const home = maestro(false, true);
    const dir = reports();
    home.during((name) => {
      if (name === "back-in-front-again") writeFileSync(join(dir, "Clawtrate-late.ips"), report());
    });
    const { done, notices } = check(home, behind(), dir);
    expect(await failure(done)).toBe(
      [
        MISSED,
        `When Home didn't show, ${RUNNING}, and ${NO_CRASH}.`,
        `After one more launch Home showed, but ${CRASHED}.`,
      ].join("\n"),
    );
    expect(notices[1]).toBe(
      `notice: Home showed after the app was launched once more, and ${CRASHED}.`,
    );
  });

  it("fails as a crash when unreadable reports lie beside the app's crash report, and counts them", async () => {
    const home = maestro(false, true);
    const dir = reports(
      // A header of the app's crash with a body that is no report.
      { name: "Clawtrate-a.ips", text: ips({ bug_type: "309", bundleID: BUNDLE }, null) },
      { name: "Clawtrate-b.ips", text: report() },
      { name: "Clawtrate-c.ips", text: "not a report\nnor this\n" },
    );
    const { done } = check(home, behind(), dir);
    expect(await failure(done)).toBe(
      `${MISSED}\nWhen Home didn't show, ${RUNNING}, and ${CRASHED} (2 unreadable reports).`,
    );
    expect(home.names).toEqual(["back-in-front"]);
  });

  it("skips a report that is gone by the time it is read, and still fails on the app's crash beside it", async () => {
    const home = maestro(false, true);
    const dir = reports({ name: "Clawtrate-b.ips", text: report() });
    // Listed, and gone when read, as a report the system moves to Retired meanwhile.
    symlinkSync(join(dir, "moved"), join(dir, "Clawtrate-a.ips"));
    const { done } = check(home, behind(), dir);
    expect(await failure(done)).toBe(
      `${MISSED}\nWhen Home didn't show, ${RUNNING}, and ${CRASHED}.`,
    );
  });

  it("finds the app's crash in one folder when another can't be searched, and names that folder's error only by its code", async () => {
    const home = maestro(false, true);
    // A file where the folder should be: reading it as a folder fails.
    const notFolder = join(reports({ name: "not-a-folder", text: "" }), "not-a-folder");
    const dir = reports({ name: "Clawtrate.ips", text: report() });
    const { done, notices } = check(home, behind(), notFolder, dir);
    const failed = await failure(done);
    expect(failed).toBe(
      `${MISSED}\nWhen Home didn't show, ${RUNNING}, and ${CRASHED} (a folder of reports couldn't be searched: ENOTDIR).`,
    );
    for (const said of [failed, ...notices]) expect(said).not.toContain(notFolder);
  });

  it("prints no path, address or second line from a crash report, and keeps each frame name short", async () => {
    const home = maestro(false, true);
    const framework = `${HOME}/Library/Private.framework/Private`;
    const text = report({
      body: {
        exception: { type: `EXC_CRASH\n${HOME}/private`, signal: "SIGABRT 0x1a2b" },
        faultingThread: 0,
        threads: [
          {
            frames: [
              { imageIndex: 0, symbol: `${framework} + 12` },
              { symbol: "objc_exception_throw 0x00000001a2b3c4d5" },
              { symbol: "-[RCTCxxBridge handleError:]\nsecond line" },
              { symbol: 'Clawtrate.App.run() "quoted" `ticked` \\ é' },
              { symbol: "x".repeat(500) },
            ],
          },
        ],
        usedImages: [{ name: framework }],
      },
    });
    const { done, notices } = check(home, behind(), reports({ name: "Clawtrate.ips", text }));
    const said = `it crashed since the check began: unknown type, top frames an unnamed frame | objc_exception_throw | -[RCTCxxBridge handleError:] second line | Clawtrate.App.run() quoted ticked | ${"x".repeat(200)}`;
    const failed = await failure(done);
    expect(failed).toBe(`${MISSED}\nWhen Home didn't show, ${RUNNING}, and ${said}.`);
    expect(notices).toEqual([
      `notice: Home didn't show after the app was brought back: ${RUNNING}, and ${said}.`,
    ]);
    for (const line of [failed!.slice(MISSED.length + 1), ...notices]) {
      expect(line).not.toMatch(/\/|0x|\n|someone|private/i);
    }
  });

  it("counts a report whose fields have the wrong types as unreadable", async () => {
    const home = maestro(false, true);
    const dir = reports(
      { name: "a.ips", text: report({ header: { bug_type: 309 } }) },
      { name: "b.ips", text: report({ header: { bundleID: [BUNDLE] } }) },
      { name: "c.ips", text: report({ body: { coalitionName: 42 } }) },
    );
    const { done, notices } = check(home, behind(), dir);
    await expect(done).resolves.toBeUndefined();
    expect(notices[0]).toBe(
      `notice: Home didn't show after the app was brought back: ${RUNNING}, and ${NO_CRASH} (3 unreadable reports).`,
    );
  });

  it("counts the app's own report past 1 MiB as unreadable", async () => {
    const home = maestro(false, true);
    const big = report({ body: { padding: "x".repeat(1024 * 1024) } });
    const { done, notices } = check(home, behind(), reports({ name: "Clawtrate.ips", text: big }));
    await expect(done).resolves.toBeUndefined();
    expect(notices[0]).toContain(`${NO_CRASH} (1 unreadable report).`);
  });

  // NTFS would set the whole size aside on the disk.
  it.skipIf(process.platform === "win32")(
    "reads only the header of another app's report, however big it is",
    async () => {
      const home = maestro(false, true);
      const dir = reports({
        name: "Preferences.ips",
        text: report({ bundle: "com.apple.Preferences" }),
      });
      // 3 GiB with nothing written past the report: bigger than Node reads into memory at once.
      truncateSync(join(dir, "Preferences.ips"), 3 * 1024 ** 3);
      const { done, notices } = check(home, behind(), dir);
      await expect(done).resolves.toBeUndefined();
      expect(notices).toEqual([
        `notice: Home didn't show after the app was brought back: ${RUNNING}, and ${NO_CRASH}.`,
        SHOWED,
      ]);
    },
  );

  it("takes no report from before the check, from another device, of another app or of no crash for the app's crash", async () => {
    const home = maestro(false, true);
    const dir = reports(
      { name: "Clawtrate-before.ips", text: report(), at: SINCE - 60_000 },
      {
        name: "Clawtrate-other-device.ips",
        text: report({ device: "A0A0A0A0-1100-4000-8000-0000000000FF" }),
      },
      { name: "Preferences.ips", text: report({ bundle: "com.apple.Preferences" }) },
      { name: "Clawtrate-stackshot.ips", text: report({ bugType: "288" }) },
      { name: "Clawtrate.crash.txt", text: report() },
    );
    const { done, notices } = check(home, behind(), dir);
    await expect(done).resolves.toBeUndefined();
    expect(notices[0]).toContain(`${NO_CRASH}.`);
  });

  it("names a process list it couldn't read, doesn't hide Maestro's failure, and doesn't launch the app again", async () => {
    const home = maestro(false, true);
    const device = simctl(stopped(), answer(""));
    const { done } = check(home, device, reports());
    // Its one attempt spent the minute in all, so there was no time to ask again.
    await expect(done).rejects.toThrow(
      new Error(
        `${MISSED}\nWhen Home didn't show, the device's process list couldn't be read (${UNREAD}), and ${NO_CRASH}.`,
      ),
    );
    expect(device.runs).toHaveLength(1);
    expect(home.names).toEqual(["back-in-front"]);
  });

  it("fails as a relaunch, with the crash, when Home shows after one more launch but the process is new and its report was written while the process list was read", async () => {
    const home = maestro(false, true);
    const dir = reports();
    // Asked about as PID 4242, it then ended, and one more launch started PID 5151, which shows
    // Home. Its crash report is written as the process list is read, before the search.
    const device = simctl(processes(4242), answer(`${BUNDLE}: 5151\n`), processes(5151));
    const run = (args: string[], limitMs: number) => {
      if (device.runs.length === 2) writeFileSync(join(dir, "Clawtrate-late.ips"), report());
      return device.run(args, limitMs);
    };
    const { done, notices } = check(home, { ...device, run }, dir);
    expect(await failure(done)).toBe(
      [
        MISSED,
        `When Home didn't show, ${RUNNING}, and ${NO_CRASH}.`,
        `After one more launch Home showed, but iOS had ended the app while it was away. ${NEW_PID} It crashed since it left: ${CRASH_WORDS}.`,
      ].join("\n"),
    );
    expect(device.runs.map((args) => args[0])).toEqual(["spawn", "launch", "spawn"]);
    expect(notices).toEqual([
      `notice: Home didn't show after the app was brought back: ${RUNNING}, and ${NO_CRASH}.`,
      `notice: Home showed after the app was launched once more, and ${CRASHED}.`,
    ]);
  });

  it("fails as a relaunch, with why the device's log says its old process ended, when Home shows after one more launch, the process is new and no crash report is found", async () => {
    const home = maestro(false, true);
    const device = simctl(
      processes(4242),
      answer(`${BUNDLE}: 5151\n`),
      processes(5151),
      deviceLog(launchd(4242, 20, 1001)),
    );
    const { done, notices } = check(home, device, reports());
    expect(await failure(done)).toBe(
      [
        MISSED,
        `When Home didn't show, ${RUNNING}, and ${NO_CRASH}.`,
        `After one more launch Home showed, but iOS had ended the app while it was away. ${NEW_PID} No crash report. ${logSays("domain watchdog (20), code 1001")}`,
      ].join("\n"),
    );
    expect(device.runs.at(-1)).toEqual(EXIT_LOG);
    expect(device.limits.at(-1)).toBe(2 * 60_000);
    expect(notices.at(-1)).toBe(SHOWED);
  });

  it("fails at once when the launch once more finds no process, in fixed words, and doesn't launch it a third time", async () => {
    const home = maestro(false, true);
    const device = simctl(processes(4242), noProcessLaunch());
    const failed = await failure(check(home, device, reports()).done);
    expect(failed).toBe(
      [MISSED, `When Home didn't show, ${RUNNING}, and ${NO_CRASH}.`, AGAIN_NO_PROCESS].join("\n"),
    );
    expect(device.runs.map((args) => args[0])).toEqual(["spawn", "launch"]);
    expect(home.names).toEqual(["back-in-front"]);
    expect(failed).not.toContain(DEVICE);
  });

  it("passes when Home shows after one more launch though its process when it left is unknown, and says so", async () => {
    const home = maestro(false, true);
    const device = behind();
    const notices: string[] = [];
    await backInFront(home.wait, {
      since: SINCE,
      before: { unread: UNREAD },
      annotate: async (message, type) => notices.push(`${type}: ${message}`),
      run: device.run,
      reports: [reports()],
    });
    expect(notices).toEqual([
      `notice: Home didn't show after the app was brought back: ${RUNNING}, and ${NO_CRASH}.`,
      SHOWED,
      `notice: Home showed after one more launch, but whether iOS ended the app while it was away isn't known: the device's process list couldn't be read when it left (${UNREAD}).`,
    ]);
  });
});

describe("a step Maestro says the app crashed in (#1957)", () => {
  beforeEach(() => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", DEVICE);
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", BUNDLE);
  });
  afterEach(() => vi.unstubAllEnvs());

  const CRASHED_IN = "Assert that id: welcome is visible... FAILED\nApp crashed (SIGBUS)";
  const NAMED = `\nIts crash report since it was launched: ${CRASH_WORDS}.`;

  it("names the app's crash report written since it was launched", async () => {
    const dir = reports({ name: "Clawtrate.ips", text: report() });
    expect(await crashedWords(CRASHED_IN, { since: SINCE, reports: [dir], waitMs: 0 })).toBe(NAMED);
  });

  it("finds a report written a moment after Maestro said the app crashed", async () => {
    const dir = reports();
    setTimeout(() => writeFileSync(join(dir, "Clawtrate-late.ips"), report()), 200);
    expect(await crashedWords(CRASHED_IN, { since: SINCE, reports: [dir] })).toBe(NAMED);
  });

  it("says when no report was written since it was launched, though an older one was", async () => {
    const dir = reports({ name: "Clawtrate-older.ips", text: report(), at: SINCE - 1_000 });
    expect(await crashedWords(CRASHED_IN, { since: SINCE, reports: [dir], waitMs: 0 })).toBe(
      "\nNo crash report for it was found since it was launched.",
    );
  });

  it("names the crash after the app was brought back, not an earlier death's report", async () => {
    const dir = reports({ name: "Clawtrate-earlier.ips", text: report() });
    await new Promise((resolve) => setTimeout(resolve, 20));
    activate({ run: () => answer("") });
    const signal = {
      type: "EXC_BAD_ACCESS",
      signal: "SIGBUS",
      codes: "0x0, 0x0",
      rawCodes: [0, 0],
    };
    setTimeout(
      () =>
        writeFileSync(join(dir, "Clawtrate-later.ips"), report({ body: { exception: signal } })),
      200,
    );
    const said = await crashedWords(CRASHED_IN, { reports: [dir] });
    expect(said).toContain("EXC_BAD_ACCESS (SIGBUS)");
    expect(said).not.toContain("SIGABRT");
  });

  it("adds nothing to steps Maestro doesn't say the app crashed in", async () => {
    const dir = reports({ name: "Clawtrate.ips", text: report() });
    expect(await crashedWords(MISSED, { since: SINCE, reports: [dir], waitMs: 0 })).toBe("");
  });
});

describe("backWhereItWas", () => {
  beforeEach(() => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", DEVICE);
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", BUNDLE);
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  /** F-063's first return from Safari, with the app's process `before` it left. */
  const back = (
    before: AppProcess,
    home: ReturnType<typeof maestro>,
    device: ReturnType<typeof simctl>,
    ...dirs: string[]
  ) =>
    backWhereItWas("back-for-plain", home.wait, {
      since: SINCE,
      before,
      run: device.run,
      reports: dirs,
    });

  const LEFT_AS = { pid: "4242" };
  const PLAIN_MISSED = 'Steps "back-for-plain" failed:\nAssert that id: home is visible... FAILED';
  const ENDED = `iOS ended the app while it was away, so "back-for-plain" can't find it where it was.`;

  it("fails as before when the app is the same process and isn't where it was", async () => {
    const home = maestro(false);
    const device = simctl(processes(4242));
    const done = back(LEFT_AS, home, device, reports());
    await expect(done).rejects.toThrow(new Error(PLAIN_MISSED));
    expect(home.names).toEqual(["back-for-plain"]);
    expect(device.runs).toEqual([["spawn", DEVICE, "launchctl", "list"]]);
    expect(device.limits).toEqual([60_000]);
  });

  it("passes when the app is the same process and is where it was", async () => {
    const home = maestro(true);
    await expect(back(LEFT_AS, home, simctl(processes(4242)), reports())).resolves.toBeUndefined();
    expect(home.names).toEqual(["back-for-plain"]);
  });

  it("fails at once when the app is a new process, with its crash since it left and no path, and doesn't wait or launch it again", async () => {
    const home = maestro(true);
    const device = simctl(processes(5151));
    const dir = reports(
      { name: "Clawtrate-before.ips", text: report(), at: SINCE - 60_000 },
      { name: "Clawtrate.ips", text: report() },
    );
    const failed = await failure(back(LEFT_AS, home, device, dir));
    expect(failed).toBe(`${ENDED} ${NEW_PID} It crashed since it left: ${CRASH_WORDS}.`);
    expect(failed).not.toMatch(/\/|someone|Abort trap|abort\(\) called|sixthFrameNotNamed/);
    expect(home.names).toEqual([]);
    expect(device.runs).toEqual([["spawn", DEVICE, "launchctl", "list"]]);
  });

  it("fails at once when the app is a new process with no crash report since it left, with why the device's log since then says its process ended", async () => {
    const home = maestro(true);
    const dir = reports(
      { name: "Clawtrate-before.ips", text: report(), at: SINCE - 60_000 },
      { name: "Preferences.ips", text: report({ bundle: "com.apple.Preferences" }) },
      { name: "Clawtrate-c.ips", text: "not a report\nnor this\n" },
    );
    const device = simctl(processes(5151), deviceLog(launchd(4242, 2, 9)));
    expect(await failure(back(LEFT_AS, home, device, dir))).toBe(
      `${ENDED} ${NEW_PID} No crash report (1 unreadable report). ${logSays("domain signal (2), code 9")}`,
    );
    expect(device.runs).toEqual([["spawn", DEVICE, "launchctl", "list"], EXIT_LOG]);
    expect(home.names).toEqual([]);
  });

  it("fails at once as a relaunch when the app had no process when it left, and searches no log for an exit", async () => {
    const home = maestro(true);
    const device = simctl(processes(5151));
    expect(await failure(back({ pid: null }, home, device, reports()))).toBe(
      `${ENDED} Its process wasn't running when it left and is PID 5151 now. No crash report.`,
    );
    expect(device.runs).toHaveLength(1);
    expect(home.names).toEqual([]);
  });

  it("fails at once as a relaunch when the app has no process once it is back, with why its process ended", async () => {
    const home = maestro(true);
    const device = simctl(processes(), deviceLog(launchd(4242, 2, 9)));
    expect(await failure(back(LEFT_AS, home, device, reports()))).toBe(
      `${ENDED} Its process was PID 4242 when it left and isn't running now. No crash report. ${logSays("domain signal (2), code 9")}`,
    );
    expect(home.names).toEqual([]);
  });

  /** F-063's first return after iOS ended the app with no crash report, with this device log. */
  const endedWith = (log: SimctlResult) =>
    failure(back(LEFT_AS, maestro(true), simctl(processes(5151), log), reports()));
  const NO_REPORT = `${ENDED} ${NEW_PID} No crash report.`;

  it.each([
    [
      "runningboardd's exit status from launchd",
      launchd(4242, 20, 1001),
      "domain watchdog (20), code 1001",
    ],
    [
      "a jetsam code from launchd",
      launchd(4242, 1, 7),
      "domain jetsam (1), code per-process-limit (7)",
    ],
    [
      "FrontBoard's exit context in SpringBoard",
      exited(4242, status("jetsam(1)", "per-process-limit(7)")),
      "domain jetsam (1), code per-process-limit (7)",
    ],
    [
      "RunningBoard's exit context in SpringBoard",
      handlers(4242, status("signal(2)", "SIGKILL(9)")),
      "domain signal (2), code 9",
    ],
    [
      "a code in hex",
      exited(4242, status("runningboard(15)", "0xdead10cc")),
      "domain runningboard (15), code 0xdead10cc",
    ],
    [
      "a named code in hex",
      handlers(4242, status("frontboard(10)", "force-quit(0xfbfbfbfb)")),
      "domain frontboard (10), code 0xfbfbfbfb",
    ],
    ["a domain past RunningBoard's table", launchd(4242, 41, 3), "domain 41, code 3"],
  ])("says the domain and code of %s", async (_, record, words) => {
    expect(await endedWith(deviceLog(record))).toBe(`${NO_REPORT} ${logSays(words)}`);
  });

  it.each([
    ["launchd's domain 0", launchd(4242, 0, 0, 0)],
    ["a voluntary exit context", exited(4242, "<RBSProcessExitContext| voluntary>")],
  ])("says the process exited by itself for %s", async (_, record) => {
    expect(await endedWith(deviceLog(record))).toBe(
      `${NO_REPORT} The device's log says it exited by itself.`,
    );
  });

  it("says the reason is unknown when its exit record's status has another shape, and takes a later record of it that says more", async () => {
    const odd = [
      exited(4242, "<RBSProcessExitContext| unknown>"),
      handlers(4242, status("(unknown(99))", "7")),
      handlers(4242, status("jetsam(1)", "per process limit")),
    ];
    expect(await endedWith(deviceLog(...odd))).toBe(
      `${NO_REPORT} The device's log has its exit record, but the reason in it is unknown.`,
    );
    expect(await endedWith(deviceLog(...odd, launchd(4242, 1, 7)))).toBe(
      `${NO_REPORT} ${logSays("domain jetsam (1), code per-process-limit (7)")}`,
    );
  });

  it("takes no exit record of another PID, though its PID holds the one that left", async () => {
    const log = deviceLog(
      launchd(42420, 1, 7),
      exited(14242, status("jetsam(1)", "per-process-limit(7)")),
      handlers(42421, status("watchdog(20)", "1001")),
      // runningboardd's record of the app's process, not of its exit.
      `[app<${BUNDLE}((null))>:4242] Memory Limits: active 0 inactive 0`,
    );
    expect(await endedWith(log)).toBe(`${NO_REPORT} ${NO_RECORD}`);
  });

  it("takes no exit record without a time, and takes one at the moment the app left", async () => {
    const untimed = { message: launchd(4242, 20, 1001), at: null };
    expect(await endedWith(deviceLog(untimed))).toBe(`${NO_REPORT} ${NO_RECORD}`);
    const then = { message: launchd(4242, 2, 9), at: 0 };
    expect(await endedWith(deviceLog(untimed, then))).toBe(
      `${NO_REPORT} ${logSays("domain signal (2), code 9")}`,
    );
  });

  it("takes no exit record from before the app left, though `--start` is to the whole second", async () => {
    const before = { message: launchd(4242, 1, 7), at: -1 };
    expect(await endedWith(deviceLog(before))).toBe(`${NO_REPORT} ${NO_RECORD}`);
    expect(await endedWith(deviceLog(before, launchd(4242, 20, 1001)))).toBe(
      `${NO_REPORT} ${logSays("domain watchdog (20), code 1001")}`,
    );
  });

  it.each([
    ["ran out of time", stopped(), "ran out of its 120000 ms"],
    [
      "was cut short",
      {
        status: 0,
        stdout: `${JSON.stringify({ eventMessage: launchd(4242, 1, 7) })}\n{"count":`,
        stderr: "",
        error: Object.assign(new Error("spawnSync xcrun ENOBUFS"), { code: "ENOBUFS" }),
      },
      "the run failed with ENOBUFS",
    ],
    [
      "was ended by a signal",
      { status: null, signal: "SIGTERM" as const, stdout: "", stderr: "" },
      "ended by SIGTERM",
    ],
  ])(
    "says the device's log couldn't be read when its read %s, not that it holds no record",
    async (_, log, why) => {
      expect(await endedWith(log)).toBe(
        `${NO_REPORT} The device's log couldn't be read for why it ended (simctl ${EXIT_LOG.join(" ")}: ${why}).`,
      );
    },
  );

  it("prints nothing of an exit record but its domain and code, by RunningBoard's names, and nothing of a line of another shape", async () => {
    const TOKEN = "ctk_9f8e7d6c5b4a39281706";
    const terminate = `, terminationContext:<RBSTerminateContext| domain:15 code:0xDEAD10CC explanation:"${HOME}/Library/held.sqlite ${TOKEN} at 0x16f2a3000" reportType:CrashLog>`;
    const lines = [
      // SpringBoard's own record of the exit, with an address: not a shape the check reads.
      `Process exited: <FBApplicationProcess: 0x11fb7aa00; app<${BUNDLE}>:4242(v4EC9871)> -> ${status("watchdog(20)", "1001")}`,
      exited(4242, status("runningboard(15)", "0xdead10cc", terminate)),
    ];
    const failed = await endedWith(deviceLog(...lines));
    expect(failed).toBe(`${NO_REPORT} ${logSays("domain runningboard (15), code 0xdead10cc")}`);
    // A name in a record is never printed: the check says its own name for each number.
    const named = await endedWith(deviceLog(handlers(4242, status(`${TOKEN}(1)`, `${TOKEN}(9)`))));
    expect(named).toBe(`${NO_REPORT} ${logSays("domain jetsam (1), code idle-exit (9)")}`);
    for (const each of [failed, named]) {
      expect(each).not.toMatch(
        /\/|0x1|someone|ctk_|held|FBApplicationProcess|explanation|DEAD10CC/,
      );
    }
  });

  it.each([
    ["when it left", { unread: UNREAD }, processes(4242)],
    ["once it was back", LEFT_AS, stopped()],
  ])(
    "leaves the check to Maestro when the process list couldn't be read %s, and names that after Maestro's failure",
    async (when, before, list) => {
      const failed = back(before, maestro(false), simctl(list), reports());
      await expect(failed).rejects.toThrow(
        new Error(
          `${PLAIN_MISSED}\nWhether iOS ended the app while it was away isn't known: the device's process list couldn't be read ${when} (${UNREAD}).`,
        ),
      );
      const passed = back(before, maestro(true), simctl(list), reports());
      await expect(passed).resolves.toBeUndefined();
    },
  );
});

// On #1163's run, the `simctl launch` that brought the app back found no process (#1216), and
// `activate()` failed before the app switcher check could ask the device anything.
describe("a return after the launch that brought the app back found no process", () => {
  beforeEach(() => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", DEVICE);
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", BUNDLE);
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  const NOTICE = `notice: The launch that brought the app back ${NO_PROCESS}`;
  /** Nothing of the device, the launch's arguments or simctl's own words is said. */
  const quiet = (...said: Array<string | null>) => {
    for (const each of said) {
      expect(each).not.toContain(DEVICE);
      expect(each).not.toMatch(/Underlying|No such process|failed to launch|simctl launch/);
    }
  };

  /** The app switcher check after that launch, and each notice it gave. */
  function inFront(
    home: ReturnType<typeof maestro>,
    device: ReturnType<typeof simctl>,
    dir: string,
    before: AppProcess = { pid: "4242" },
  ) {
    const notices: string[] = [];
    const done = backInFront(home.wait, {
      since: SINCE,
      before,
      noProcess: true,
      annotate: async (message, type) => notices.push(`${type}: ${message}`),
      run: device.run,
      reports: [dir],
    });
    return { done, notices };
  }

  /** One of F-063's returns after that launch. */
  const where = (
    name: string,
    home: ReturnType<typeof maestro>,
    device: ReturnType<typeof simctl>,
    ...dirs: string[]
  ) =>
    backWhereItWas(name, home.wait, {
      since: SINCE,
      before: { pid: "4242" },
      noProcess: true,
      run: device.run,
      reports: dirs,
    });
  const ENDED = `iOS ended the app while it was away, so "back-for-plain" can't find it where it was.`;

  describe("the app switcher check", () => {
    it("passes when the app is back by itself, says what the launch found, and asks the device nothing", async () => {
      const home = maestro(true);
      const device = simctl();
      const { done, notices } = inFront(home, device, reports());
      await expect(done).resolves.toBeUndefined();
      expect(notices).toEqual([NOTICE]);
      expect(device.runs).toEqual([]);
      quiet(...notices);
    });

    it("launches a running app that stayed behind once more, as when Home doesn't show, and passes when Home shows then as the same process", async () => {
      const home = maestro(false, true);
      const device = simctl(processes(4242), answer(`${BUNDLE}: 4242\n`), processes(4242));
      const { done, notices } = inFront(home, device, reports());
      await expect(done).resolves.toBeUndefined();
      expect(device.runs.map((args) => args[0])).toEqual(["spawn", "launch", "spawn"]);
      expect(notices).toEqual([
        NOTICE,
        `notice: Home didn't show after the app was brought back: ${RUNNING}, and ${NO_CRASH}.`,
        SHOWED,
      ]);
    });

    it("fails as a relaunch when the process is new after one more launch, with why the log says it ended, and names the launch", async () => {
      const home = maestro(false, true);
      const device = simctl(
        processes(4242),
        answer(`${BUNDLE}: 5151\n`),
        processes(5151),
        deviceLog(launchd(4242, 2, 9)),
      );
      const { done, notices } = inFront(home, device, reports());
      const failed = await failure(done);
      expect(failed).toBe(
        [
          MISSED,
          LAUNCH_NO_PROCESS,
          `When Home didn't show, ${RUNNING}, and ${NO_CRASH}.`,
          `After one more launch Home showed, but iOS had ended the app while it was away. ${NEW_PID} No crash report. ${logSays("domain signal (2), code 9")}`,
        ].join("\n"),
      );
      quiet(failed, ...notices);
    });

    it("fails at once on the app's crash report, and names the launch", async () => {
      const home = maestro(false, true);
      const device = simctl(processes(4242));
      const failed = await failure(
        inFront(home, device, reports({ name: "Clawtrate.ips", text: report() })).done,
      );
      expect(failed).toBe(
        [MISSED, LAUNCH_NO_PROCESS, `When Home didn't show, ${RUNNING}, and ${CRASHED}.`].join(
          "\n",
        ),
      );
      expect(device.runs).toHaveLength(1);
    });

    it("fails at once when the app has no process, with why it ended, and names the launch", async () => {
      const home = maestro(false, true);
      const device = simctl(processes(), deviceLog(launchd(4242, 2, 9)));
      const { done, notices } = inFront(home, device, reports());
      const gone = `the app's process isn't running, and ${NO_CRASH}. ${logSays("domain signal (2), code 9")}`;
      expect(await failure(done)).toBe(
        [MISSED, LAUNCH_NO_PROCESS, `When Home didn't show, ${gone}`].join("\n"),
      );
      expect(device.runs).toHaveLength(2);
      expect(notices[0]).toBe(NOTICE);
      expect(notices[1]).toBe(`notice: Home didn't show after the app was brought back: ${gone}`);
    });

    it("looks for no exit record when the app had no process when it left", async () => {
      const device = simctl(processes());
      const { done } = inFront(maestro(false, true), device, reports(), { pid: null });
      expect(await failure(done)).toContain(
        `When Home didn't show, the app's process isn't running, and ${NO_CRASH}.`,
      );
      expect(device.runs).toHaveLength(1);
    });

    it("fails at once when the launch once more finds no process too, names both, and doesn't launch it a third time", async () => {
      const home = maestro(false, true);
      const device = simctl(processes(4242), noProcessLaunch());
      const { done, notices } = inFront(home, device, reports());
      const failed = await failure(done);
      expect(failed).toBe(
        [
          MISSED,
          LAUNCH_NO_PROCESS,
          `When Home didn't show, ${RUNNING}, and ${NO_CRASH}.`,
          AGAIN_NO_PROCESS,
        ].join("\n"),
      );
      expect(device.runs.map((args) => args[0])).toEqual(["spawn", "launch"]);
      expect(home.names).toEqual(["back-in-front"]);
      quiet(failed, ...notices);
    });
  });

  describe("F-063's return", () => {
    it("passes when the same process is back where it was by itself, and doesn't launch it again", async () => {
      const home = maestro(true);
      const device = simctl(processes(4242));
      await expect(where("back-for-plain", home, device, reports())).resolves.toBeUndefined();
      expect(home.names).toEqual(["back-for-plain"]);
      expect(device.runs).toEqual([["spawn", DEVICE, "launchctl", "list"]]);
    });

    it("fails with Maestro's failure when the same process isn't where it was, names the launch, and doesn't launch it again", async () => {
      const home = maestro(false);
      const device = simctl(processes(4242));
      const failed = await failure(where("back-for-plain", home, device, reports()));
      expect(failed).toBe(
        `Steps "back-for-plain" failed:\nAssert that id: home is visible... FAILED\n${LAUNCH_NO_PROCESS}`,
      );
      expect(device.runs).toHaveLength(1);
      quiet(failed);
    });

    it("fails at once as a relaunch when the process is new, with why the log says it ended, and names the launch", async () => {
      const home = maestro(true);
      const device = simctl(processes(5151), deviceLog(launchd(4242, 20, 1001)));
      const failed = await failure(where("back-for-plain", home, device, reports()));
      expect(failed).toBe(
        `${ENDED} ${NEW_PID} No crash report. ${logSays("domain watchdog (20), code 1001")}\n${LAUNCH_NO_PROCESS}`,
      );
      expect(device.runs).toEqual([["spawn", DEVICE, "launchctl", "list"], EXIT_LOG]);
      expect(home.names).toEqual([]);
      quiet(failed);
    });

    it("fails at once on the app's crash report, and names the launch", async () => {
      const device = simctl(processes(5151));
      const dir = reports({ name: "Clawtrate.ips", text: report() });
      expect(await failure(where("back-for-plain", maestro(true), device, dir))).toBe(
        `${ENDED} ${NEW_PID} It crashed since it left: ${CRASH_WORDS}.\n${LAUNCH_NO_PROCESS}`,
      );
      expect(device.runs).toHaveLength(1);
    });

    it("fails at once when the app has no process, with why the log says it ended, and names the launch", async () => {
      const device = simctl(processes(), deviceLog(launchd(4242, 2, 9)));
      expect(await failure(where("back-for-plain", maestro(true), device, reports()))).toBe(
        `${ENDED} Its process was PID 4242 when it left and isn't running now. No crash report. ${logSays("domain signal (2), code 9")}\n${LAUNCH_NO_PROCESS}`,
      );
    });

    it("names the launch, then the process list it couldn't read, after Maestro's failure", async () => {
      const failed = await failure(
        where("back-for-plain", maestro(false), simctl(stopped()), reports()),
      );
      expect(failed).toBe(
        `Steps "back-for-plain" failed:\nAssert that id: home is visible... FAILED\n${LAUNCH_NO_PROCESS}\nWhether iOS ended the app while it was away isn't known: the device's process list couldn't be read once it was back (${UNREAD}).`,
      );
    });

    it("launches nothing at either return after two launches that found no process, and each failure names only its own", async () => {
      const device = simctl(processes(4242), processes(4242));
      await expect(
        where("back-for-plain", maestro(true), device, reports()),
      ).resolves.toBeUndefined();
      const failed = await failure(where("back-from-browser", maestro(false), device, reports()));
      expect(failed).toBe(
        `Steps "back-from-browser" failed:\nAssert that id: home is visible... FAILED\n${LAUNCH_NO_PROCESS}`,
      );
      expect(device.runs.map((args) => args[0])).toEqual(["spawn", "spawn"]);
    });
  });
});

// The stand-in is a shell script, and the Simulator checks run only on a Mac.
describe.skipIf(process.platform === "win32")(
  "a simctl read through the checks' own runner",
  () => {
    afterEach(() => vi.unstubAllEnvs());

    /** An `xcrun` of the test's own running this shell script, first on the PATH. */
    function xcrun(script: string) {
      const dir = tempDir("ctu-xcrun-");
      writeFileSync(join(dir, "xcrun"), `#!/bin/sh\n${script}\n`);
      chmodSync(join(dir, "xcrun"), 0o755);
      vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
    }

    /** `simctl pbpaste` as the checks read it, with `totalMs` in all when given. */
    const pbpaste = (totalMs?: number) => () =>
      simctlRead(
        ["pbpaste", DEVICE],
        undefined,
        undefined,
        totalMs === undefined ? undefined : { ms: totalMs, now: () => Date.now() },
      );

    it("stops a simctl that never answers at its limit, even one that ignores SIGTERM, and says so", () => {
      // It ignores SIGTERM from its start, since an ignored signal stays ignored across `exec`, and
      // would end by itself only after 20 seconds. With 300 ms in all, its one attempt spends them.
      xcrun("trap '' TERM\nexec sleep 20");
      const begun = Date.now();
      expect(pbpaste(300)).toThrow(new Error(`simctl pbpaste ${DEVICE}: ran out of its 300 ms`));
      expect(Date.now() - begun).toBeLessThan(5_000);
    });

    it("fails a run whose answer passes its buffer, even one that exits 0", () => {
      xcrun(`head -c ${64 * 1024 * 1024 + 1} /dev/zero\nexit 0`);
      expect(pbpaste()).toThrow(
        new Error(`simctl pbpaste ${DEVICE}: the run failed with ENOBUFS\n`),
      );
    });

    it("fails a run that couldn't start", () => {
      vi.stubEnv("PATH", tempDir("ctu-no-xcrun-"));
      expect(pbpaste()).toThrow(
        new Error(`simctl pbpaste ${DEVICE}: the run failed with ENOENT\n`),
      );
    });

    it("fails a run a signal ended", () => {
      xcrun("kill -TERM $$");
      expect(pbpaste()).toThrow(new Error(`simctl pbpaste ${DEVICE}: ended by SIGTERM\n`));
    });
  },
);
