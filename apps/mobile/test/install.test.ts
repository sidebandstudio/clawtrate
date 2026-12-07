// Installing the app on the iPhone checks' device (#1085). On a hosted runner `simctl install` once
// crashed in CoreSimulator before the install began. That happens only by chance, so the rule's
// cases are proven here with a stand-in for `xcrun simctl`.

import { describe, expect, it } from "vitest";
import { installApp, type SimctlResult } from "../scripts/boot.ts";

const UDID = "D930902C-F789-4F3D-924E-34B87719E727";
// A home path and a token. The home folder is put together here, so that no tracked file names one.
const HOME_DIR = ["", "Users", "someone"].join("/");
const APP = `${HOME_DIR}/work/clawtrate/apps/mobile/build/Release-iphonesimulator/Clawtrate.app`;
const TOKEN = "ghp_0123456789abcdefghijABCDEFGHIJ0123";
const INSTALL: Run = [["install", UDID, APP], 8 * 60_000];

const ok = (): SimctlResult => ({ status: 0, stdout: "", stderr: "" });
const failure = (stderr: string): SimctlResult => ({ status: 1, stdout: "", stderr });

// What the crashed run printed on CI (#1085), with a path and a token among it, as a crash's
// output may hold.
const CRASH_TEXT =
  "*** Terminating app due to uncaught exception 'NSInternalInconsistencyException', " +
  "reason: 'Invalid parameter not satisfying: devicePair'\n" +
  "*** First throw call stack:\n(\n" +
  "\t3   CoreSimulator  0x0000000100ccde98 -[SimDeviceSet addDevicePairAsync:].cold.1 + 76\n" +
  "\t5   CoreSimulator  0x0000000100c9ff7c -[SimDeviceSet handleXPCNotificationDevicePairAdded:] + 396\n" +
  "\t12  CoreSimulator  0x0000000100c58198 -[SimServiceContext defaultDeviceSetWithError:] + 64\n" +
  `\t13  simctl  0x00000001007f6bc8 simctl + 93128 (${APP}, ${TOKEN})\n` +
  ")\nlibc++abi: terminating due to uncaught exception of type NSException\n";
/** The crash, as a run that SIGABRT ended. */
const ABORTED: SimctlResult = { status: null, signal: "SIGABRT", stdout: "", stderr: CRASH_TEXT };
/** The crash, as a run that ended with an exit status. */
const EXITED: SimctlResult = { status: 134, stdout: "", stderr: CRASH_TEXT };
const CRASHED =
  `simctl install ${UDID} crashed with NSInternalInconsistencyException, ` +
  `"Invalid parameter not satisfying: devicePair"`;
// An install that failed for another reason, as simctl says it.
const REFUSED = failure(
  "An error was encountered processing the command (domain=IXUserPresentableErrorDomain, code=1):\n" +
    "This app could not be installed at this time.\n",
);
const REFUSED_SAID =
  `simctl install ${UDID} ${APP}: An error was encountered processing the command ` +
  "(domain=IXUserPresentableErrorDomain, code=1):\nThis app could not be installed at this time";
const STOPPED_SAID = `simctl install ${UDID} stopped after 480 s with no answer`;
const NO_ANSWER = `CoreSimulator did not answer for the Simulator device ${UDID}`;

// What spawnSync reports when the time limit stopped a run; simctl may still have exited 0.
const TIMED_OUT = Object.assign(new Error("spawnSync xcrun ETIMEDOUT"), { code: "ETIMEDOUT" });
/** `result` as a run its time limit stopped. */
const stopped = (result: SimctlResult): SimctlResult => ({ ...result, error: TIMED_OUT });
const SPAWN_FAILED: SimctlResult = {
  status: null,
  stdout: "",
  stderr: "",
  error: Object.assign(new Error("spawnSync xcrun ENOENT"), { code: "ENOENT" }),
};
/** A run's result, and how long it took to answer: none unless `after` says. */
type Answer = SimctlResult & { took?: number };
/** `result` as a run that answered after `seconds`. */
const after = (seconds: number, result: SimctlResult): Answer => ({
  ...result,
  took: seconds * 1000,
});

/** A run and the time limit it ran under. */
type Run = [string[], number];

/**
 * `installApp` against a stand-in that gives these results in turn, with each run and its time
 * limit. Its clock moves on by each run's whole limit when the run was stopped, and otherwise by
 * the time the run took.
 */
function simulator(...results: Answer[]) {
  const runs: Run[] = [];
  const logged: string[] = [];
  let clock = 0;
  const run = (args: string[], limitMs: number) => {
    runs.push([args, limitMs]);
    const result = results[runs.length - 1];
    if (!result) throw new Error(`simctl ran ${runs.length} times`);
    clock += result.error === TIMED_OUT ? limitMs : (result.took ?? 0);
    return result;
  };
  const install = () =>
    installApp(
      UDID,
      APP,
      run,
      (line) => logged.push(line),
      () => clock,
    );
  return { runs, logged, install };
}

/** What `install` threw, or "" when it passed. */
function thrown(install: () => void): string {
  try {
    install();
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}

describe("installApp", () => {
  it("installs once, within its 8-minute limit, and logs how long it took", () => {
    const simctl = simulator(after(45, ok()));
    simctl.install();
    expect(simctl.runs).toEqual([INSTALL]);
    expect(simctl.logged).toEqual([`simctl install ${UDID} took 45 s`]);
  });

  it("fails at once for another failure, saying what simctl said", () => {
    const simctl = simulator(REFUSED, ok());
    expect(simctl.install).toThrow(new Error(`${REFUSED_SAID}.`));
    expect(simctl.runs).toHaveLength(1);
  });

  it.each([
    ["status 0", stopped(ok())],
    ["the crash's text", stopped(EXITED)],
  ])("fails at once when its limit stops it, even with %s, and runs it no more", (_, result) => {
    const simctl = simulator(result, ok());
    expect(simctl.install).toThrow(new Error(`${NO_ANSWER}: ${STOPPED_SAID}.`));
    expect(simctl.runs).toEqual([INSTALL]);
    expect(simctl.logged).toEqual([]);
  });

  it("fails for a run that never started, naming its error", () => {
    const simctl = simulator(SPAWN_FAILED, ok());
    expect(simctl.install).toThrow(new Error(`simctl install ${UDID}: spawnSync xcrun ENOENT`));
    expect(simctl.runs).toHaveLength(1);
  });

  it.each([
    [
      "a SIGABRT with another exception",
      {
        ...ABORTED,
        stderr: CRASH_TEXT.replace("NSInternalInconsistencyException", "NSRangeException"),
      },
      "SIGABRT",
    ],
    [
      "a SIGABRT with another reason",
      { ...ABORTED, stderr: CRASH_TEXT.replace("satisfying: devicePair", "satisfying: device") },
      "SIGABRT",
    ],
    ["another signal with the crash's text", { ...ABORTED, signal: "SIGSEGV" as const }, "SIGSEGV"],
  ])("fails at once for %s, quoting nothing it printed", (_, result, signal) => {
    const simctl = simulator(result, ok());
    expect(simctl.install).toThrow(new Error(`simctl install ${UDID}: ended by ${signal}`));
    expect(simctl.runs).toHaveLength(1);
  });
});

describe("installApp when simctl crashes as in #1085", () => {
  it.each([
    ["ended by SIGABRT", ABORTED],
    ["ended with an exit status", EXITED],
  ])("logs why and runs it once more, and passes, when the crashed run %s", (_, crash) => {
    const simctl = simulator(after(12, crash), after(40, ok()));
    simctl.install();
    expect(simctl.runs).toEqual([INSTALL, INSTALL]);
    expect(simctl.logged).toEqual([
      `simctl install ${UDID} took 12 s`,
      `${CRASHED}; running it once more…`,
      `simctl install ${UDID} took 40 s`,
    ]);
  });

  it("fails naming both crashes when it crashes again, with no third run", () => {
    const simctl = simulator(ABORTED, EXITED, ok());
    expect(simctl.install).toThrow(
      new Error(
        `The app could not be installed on the Simulator device ${UDID}: ${CRASHED}, then ${CRASHED}.`,
      ),
    );
    expect(simctl.runs).toHaveLength(2);
    expect(simctl.logged.filter((line) => line.includes("once more"))).toHaveLength(1);
  });

  it.each([
    ["its limit stops it", stopped(ok()), `${NO_ANSWER}: ${CRASHED}, then ${STOPPED_SAID}.`],
    ["it fails for another reason", REFUSED, `${REFUSED_SAID}, after ${CRASHED}.`],
    [
      "a SIGABRT with other text ends it",
      { ...ABORTED, stderr: "Abort trap\n" },
      `simctl install ${UDID}: ended by SIGABRT, after ${CRASHED}.`,
    ],
    [
      "it never starts",
      SPAWN_FAILED,
      `simctl install ${UDID}: spawnSync xcrun ENOENT, after ${CRASHED}.`,
    ],
  ])("fails naming the crash too when its second run fails because %s", (_, second, said) => {
    const simctl = simulator(ABORTED, second, ok());
    expect(simctl.install).toThrow(new Error(said));
    expect(simctl.runs).toHaveLength(2);
  });

  it.each([
    ["then installs", [ABORTED, ok()]],
    ["twice", [ABORTED, EXITED]],
    ["and is then stopped", [EXITED, stopped(ok())]],
  ])(
    "quotes only the exception and its reason when it crashes %s, never the app's path or what the crash printed",
    (_, results) => {
      const simctl = simulator(...results);
      const failed = thrown(simctl.install);
      const said = [...simctl.logged, failed].join("\n");
      expect(said).toContain(CRASHED);
      for (const text of [APP, HOME_DIR, TOKEN, "First throw call stack", "SimDeviceSet"])
        expect(said).not.toContain(text);
    },
  );
});
