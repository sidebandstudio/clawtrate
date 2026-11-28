// Booting the iPhone checks' device (#1077). On a hosted runner the wait for the boot once said the
// device was booted while the next command found it shut down. That happens only by chance, so the
// rule's cases are proven here with a stand-in for `xcrun simctl`.

import { describe, expect, it } from "vitest";
import { bootDevice, type SimctlResult } from "../scripts/boot.ts";

const UDID = "5D7C1B9A-3E2F-4A6B-8C0D-1E2F3A4B5C6D";

const ok = (stdout = ""): SimctlResult => ({ status: 0, stdout, stderr: "" });
const failure = (stderr: string): SimctlResult => ({ status: 1, stdout: "", stderr });

// What the wait printed on CI just before the device read as shut down (#1077).
const ALREADY = "Device already booted, nothing to do.\n";
// CoreSimulator's error for a command that finds the device shut down, as the appearance command got on CI.
const SHUT_DOWN = failure(
  "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n" +
    "Unable to lookup in current state: Shutdown\n",
);
// What spawnSync reports when the time limit stopped a run; simctl may still have exited 0.
const TIMED_OUT = Object.assign(new Error("spawnSync xcrun ETIMEDOUT"), { code: "ETIMEDOUT" });
/** `result` as a run its time limit stopped. */
const stopped = (result: SimctlResult): SimctlResult => ({ ...result, error: TIMED_OUT });
/** A run's result, and how long it took to answer: none unless `after` says. */
type Answer = SimctlResult & { took?: number };
/** `result` as a run that answered after `minutes`. */
const after = (minutes: number, result: SimctlResult): Answer => ({
  ...result,
  took: minutes * 60_000,
});

// Each step with the time limit it runs under: 6 minutes for every one, while the budget lasts.
const BOOT: [string[], number] = [["boot", UDID], 360_000];
const WAIT: [string[], number] = [["bootstatus", UDID, "-b"], 360_000];
const UI: [string[], number] = [["ui", UDID, "appearance", "light"], 360_000];
const LIGHT = `simctl ${UI[0].join(" ")}`;
const NO_ANSWER = `CoreSimulator did not answer for the Simulator device ${UDID}`;
const OUT_OF_TIME = `The 20-minute budget for booting the Simulator device ${UDID} ran out`;
/** How a step stopped at its limit is noted. */
const stop = (command: string, seconds = 360) =>
  `${command} stopped after ${seconds} s with no answer`;

/**
 * `bootDevice` against a stand-in that gives these results in turn, with each run and its time
 * limit. Its clock moves on by each run's whole limit when the run was stopped, and otherwise by
 * the time the run took.
 */
function simulator(...results: Answer[]) {
  const runs: Array<[string[], number]> = [];
  const logged: string[] = [];
  let clock = 0;
  const run = (args: string[], limitMs: number) => {
    runs.push([args, limitMs]);
    const result = results[runs.length - 1];
    if (!result) throw new Error(`simctl ran ${runs.length} times`);
    clock += result.error === TIMED_OUT ? limitMs : (result.took ?? 0);
    return result;
  };
  const boot = () =>
    bootDevice(
      UDID,
      UI[0],
      run,
      (line) => logged.push(line),
      () => clock,
    );
  return { runs, logged, boot };
}

describe("bootDevice", () => {
  it("runs the command once on a device that is booted, boots it no more, and runs each step within 6 minutes", () => {
    const simctl = simulator(ok(), ok(ALREADY), ok());
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, UI]);
  });

  it("takes a second boot that finds the device already booted as done, and runs it only once", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      SHUT_DOWN,
      failure(
        "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n" +
          "Unable to boot device in current state: Booted\n",
      ),
      ok(),
      ok(),
    );
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, BOOT, WAIT, UI]);
  });

  it("fails at once when the second boot fails for another reason", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      SHUT_DOWN,
      failure("Unable to boot device because it cannot be located on disk.\n"),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(`simctl boot ${UDID}: Unable to boot device because it cannot be located on disk.`),
    );
    expect(simctl.runs).toHaveLength(4);
  });
});

describe("bootDevice when the first command finds the device shut down", () => {
  it("boots it once more and runs that command once more", () => {
    const simctl = simulator(ok(), ok(ALREADY), SHUT_DOWN, ok(), ok(), ok());
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, BOOT, WAIT, UI]);
    expect(simctl.logged).toContain(
      `The device ${UDID} is not booted (${LIGHT} found it shut down after its boot); booting it once more…`,
    );
  });

  it("fails naming the command and both states when it finds the device shut down again, with no third run", () => {
    const simctl = simulator(ok(), ok(ALREADY), SHUT_DOWN, ok(), ok(), SHUT_DOWN, ok(), ok(), ok());
    expect(simctl.boot).toThrow(
      new Error(
        `The Simulator device ${UDID} is not booted: ${LIGHT} found it shut down after its boot, ` +
          `then ${LIGHT} found it shut down after booting once more.`,
      ),
    );
    expect(simctl.runs).toHaveLength(6);
  });

  it("fails at once, with no boot more, when the command fails for another reason", () => {
    const simctl = simulator(ok(), ok(ALREADY), failure("Invalid device or device pair.\n"), ok());
    expect(simctl.boot).toThrow(new Error(`${LIGHT}: Invalid device or device pair.`));
    expect(simctl.runs).toHaveLength(3);
  });
});

describe("bootDevice with a run stopped at its limit", () => {
  it("runs the command once more, within the same limit, and passes when it answers", () => {
    const simctl = simulator(ok(), ok(ALREADY), stopped(ok()), ok());
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, UI]);
    expect(simctl.logged).toContain(`${stop(LIGHT)}; running it once more…`);
  });

  it("fails naming both stops when the command is stopped twice, with no third run", () => {
    const simctl = simulator(ok(), ok(ALREADY), stopped(ok()), stopped(ok()), ok(), ok());
    expect(simctl.boot).toThrow(new Error(`${NO_ANSWER}: ${stop(LIGHT)}, then ${stop(LIGHT)}.`));
    expect(simctl.runs).toHaveLength(4);
  });

  it("still spends the one boot more when the command's second run finds the device shut down", () => {
    const simctl = simulator(ok(), ok(ALREADY), stopped(ok()), SHUT_DOWN, ok(), ok(), ok());
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, UI, BOOT, WAIT, UI]);
  });

  it("runs the command once more only once per run, so a stop after the boot more fails", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      stopped(ok()),
      SHUT_DOWN,
      ok(),
      ok(),
      stopped(ok()),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `${NO_ANSWER}: ${stop(LIGHT)}, then ${LIGHT} found it shut down after its boot, ` +
          `then ${stop(LIGHT)}.`,
      ),
    );
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, UI, BOOT, WAIT, UI]);
  });

  it("names an earlier stop when the device is then found not booted", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      stopped(ok()),
      SHUT_DOWN,
      ok(),
      ok(),
      SHUT_DOWN,
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `The Simulator device ${UDID} is not booted: ${stop(LIGHT)}, ` +
          `then ${LIGHT} found it shut down after its boot, ` +
          `then ${LIGHT} found it shut down after booting once more.`,
      ),
    );
    expect(simctl.runs).toHaveLength(7);
  });

  it.each([
    ["a boot", [stopped(ok())], stop(`simctl boot ${UDID}`)],
    [
      "a boot that printed the already-booted error",
      [stopped(failure("Unable to boot device in current state: Booted\n"))],
      stop(`simctl boot ${UDID}`),
    ],
    ["a wait", [ok(), stopped(ok(ALREADY))], stop(`simctl bootstatus ${UDID} -b`)],
    [
      "the boot more",
      [ok(), ok(ALREADY), SHUT_DOWN, stopped(ok())],
      `${LIGHT} found it shut down after its boot, then ${stop(`simctl boot ${UDID}`)}`,
    ],
    [
      "the wait after the boot more",
      [ok(), ok(ALREADY), SHUT_DOWN, ok(), stopped(ok(ALREADY))],
      `${LIGHT} found it shut down after its boot, then ${stop(`simctl bootstatus ${UDID} -b`)}`,
    ],
  ])(
    "fails at once for %s, even at status 0, naming every stop and state, with no second try",
    (_, results, seen) => {
      const simctl = simulator(...results, ok(), ok(), ok(), ok());
      expect(simctl.boot).toThrow(new Error(`${NO_ANSWER}: ${seen}.`));
      expect(simctl.runs).toHaveLength(results.length);
    },
  );

  it("fails for a run a signal ended, naming the signal", () => {
    const simctl = simulator(ok(), { status: null, signal: "SIGKILL", stdout: "", stderr: "" });
    expect(simctl.boot).toThrow(new Error(`simctl bootstatus ${UDID} -b: ended by SIGKILL`));
    expect(simctl.runs).toHaveLength(2);
  });

  it("fails for a run that never started, naming its error", () => {
    const spawnFailed = Object.assign(new Error("spawnSync xcrun ENOENT"), { code: "ENOENT" });
    const simctl = simulator({ status: null, stdout: "", stderr: "", error: spawnFailed });
    expect(simctl.boot).toThrow(new Error(`simctl boot ${UDID}: spawnSync xcrun ENOENT`));
    expect(simctl.runs).toHaveLength(1);
  });
});

describe("bootDevice within its 20-minute budget", () => {
  it("cuts each step's limit to the time left, and passes when the steps answer within it", () => {
    const simctl = simulator(
      after(5, ok()),
      after(2, ok(ALREADY)),
      after(5, SHUT_DOWN),
      after(4, ok()),
      after(1, ok(ALREADY)),
      ok(),
    );
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, BOOT, [WAIT[0], 4 * 60_000], [UI[0], 3 * 60_000]]);
  });

  it("fails naming the budget and every state when a recovery runs past it, with no second try", () => {
    const simctl = simulator(
      after(5, ok()),
      after(2, ok(ALREADY)),
      after(5, SHUT_DOWN),
      after(5, ok()),
      after(2, ok(ALREADY)),
      stopped(ok()),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `${OUT_OF_TIME}: ${LIGHT} found it shut down after its boot, then ${stop(LIGHT, 60)}.`,
      ),
    );
    expect(simctl.runs.at(-1)).toEqual([UI[0], 60_000]);
    expect(simctl.runs).toHaveLength(6);
  });

  it("fails naming the budget and every state when no time is left for the next step", () => {
    const simctl = simulator(
      after(5, ok()),
      after(5, ok(ALREADY)),
      after(5, SHUT_DOWN),
      after(5, ok()),
      ok(ALREADY),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `${OUT_OF_TIME}: ${LIGHT} found it shut down after its boot, ` +
          `then no time was left for simctl bootstatus ${UDID} -b.`,
      ),
    );
    expect(simctl.runs).toHaveLength(4);
  });
});
