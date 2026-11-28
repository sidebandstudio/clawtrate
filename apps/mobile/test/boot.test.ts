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

/** The device list with the checks' device in `state`, after another device that is booted. */
const listed = (state: string) =>
  ok(
    JSON.stringify({
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-26-1": [
          { udid: "0A0A0A0A-0000-4000-8000-000000000000", name: "Another device", state: "Booted" },
          { udid: UDID, name: "Clawtrate checks", state },
        ],
      },
    }),
  );

// Each step with the time limit it runs under.
const BOOT: [string[], number] = [["boot", UDID], 120_000];
const WAIT: [string[], number] = [["bootstatus", UDID, "-b"], 300_000];
const LIST: [string[], number] = [["list", "devices", "-j"], 60_000];
const UI: [string[], number] = [["ui", UDID, "appearance", "light"], 60_000];
const LIGHT = `simctl ${UI[0].join(" ")}`;

/** `bootDevice` against a stand-in that gives these results in turn, with each run and its time limit. */
function simulator(...results: SimctlResult[]) {
  const runs: Array<[string[], number]> = [];
  const run = (args: string[], limitMs: number) => {
    runs.push([args, limitMs]);
    const result = results[runs.length - 1];
    if (!result) throw new Error(`simctl ran ${runs.length} times`);
    return result;
  };
  return { runs, boot: () => bootDevice(UDID, UI[0], run, () => {}) };
}

describe("bootDevice", () => {
  it("confirms a device that reads booted at once, boots it no more, and runs each step within its limit", () => {
    const simctl = simulator(ok(), ok(ALREADY), listed("Booted"), ok());
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, LIST, UI]);
  });

  it("boots a device that reads shut down once more, and passes once it reads booted", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      listed("Shutdown"),
      ok(),
      ok(),
      listed("Booted"),
      ok(),
    );
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, LIST, BOOT, WAIT, LIST, UI]);
  });

  it("fails naming the device and both states when it still reads shut down, with no third boot", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      listed("Shutdown"),
      ok(),
      ok(),
      listed("Shutting Down"),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `The Simulator device ${UDID} is not booted: it read Shutdown after its boot, ` +
          "then it read Shutting Down after booting once more.",
      ),
    );
    expect(simctl.runs).toHaveLength(6);
  });

  it("fails at once, naming the device and what simctl said, when the device list can't be read", () => {
    const simctl = simulator(ok(), ok(ALREADY), failure("CoreSimulator did not answer.\n"), ok());
    expect(simctl.boot).toThrow(
      new Error(
        `Could not read whether the Simulator device ${UDID} is booted: ` +
          "simctl list devices -j: CoreSimulator did not answer.",
      ),
    );
    expect(simctl.runs).toHaveLength(3);
  });

  it("takes a second boot that finds the device already booted as done, and runs it only once", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      listed("Shutdown"),
      failure(
        "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n" +
          "Unable to boot device in current state: Booted\n",
      ),
      ok(),
      listed("Booted"),
      ok(),
    );
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, LIST, BOOT, WAIT, LIST, UI]);
  });

  it("fails at once when the second boot fails for another reason", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      listed("Shutdown"),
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
  it("boots it once more and runs that command once more, after a read that found it booted", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      listed("Booted"),
      SHUT_DOWN,
      ok(),
      ok(),
      listed("Booted"),
      ok(),
    );
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, LIST, UI, BOOT, WAIT, LIST, UI]);
  });

  it("fails naming the command and every state when the one boot more was already spent", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      listed("Shutdown"),
      ok(),
      ok(),
      listed("Booted"),
      SHUT_DOWN,
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `The Simulator device ${UDID} is not booted: it read Shutdown after its boot, ` +
          `then it read Booted after booting once more, then ${LIGHT} found it shut down.`,
      ),
    );
    expect(simctl.runs).toEqual([BOOT, WAIT, LIST, BOOT, WAIT, LIST, UI]);
  });

  it("fails naming the command and every state when it finds the device shut down again", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      listed("Booted"),
      SHUT_DOWN,
      ok(),
      ok(),
      listed("Booted"),
      SHUT_DOWN,
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `The Simulator device ${UDID} is not booted: it read Booted after its boot, ` +
          `then ${LIGHT} found it shut down, then it read Booted after booting once more, ` +
          `then ${LIGHT} found it shut down.`,
      ),
    );
    expect(simctl.runs).toHaveLength(8);
  });

  it("fails without running the command again when the boot more leaves it shut down", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      listed("Booted"),
      SHUT_DOWN,
      ok(),
      ok(),
      listed("Shutdown"),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `The Simulator device ${UDID} is not booted: it read Booted after its boot, ` +
          `then ${LIGHT} found it shut down, then it read Shutdown after booting once more.`,
      ),
    );
    expect(simctl.runs).toHaveLength(7);
  });

  it("fails at once, with no boot more, when the command fails for another reason", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      listed("Booted"),
      failure("Invalid device or device pair.\n"),
      ok(),
    );
    expect(simctl.boot).toThrow(new Error(`${LIGHT}: Invalid device or device pair.`));
    expect(simctl.runs).toHaveLength(4);
  });
});

describe("bootDevice with a run that did not end by itself", () => {
  it.each([
    ["a boot", [{ ...ok(), error: TIMED_OUT }], `simctl boot ${UDID}: stopped after 120 s`],
    [
      "a boot that printed the already-booted error",
      [{ ...failure("Unable to boot device in current state: Booted\n"), error: TIMED_OUT }],
      `simctl boot ${UDID}: stopped after 120 s`,
    ],
    [
      "a wait",
      [ok(), { ...ok(ALREADY), error: TIMED_OUT }],
      `simctl bootstatus ${UDID} -b: stopped after 300 s`,
    ],
    [
      "a device list",
      [ok(), ok(ALREADY), { ...listed("Booted"), error: TIMED_OUT }],
      "simctl list devices -j: stopped after 60 s",
    ],
    [
      "the first command",
      [ok(), ok(ALREADY), listed("Booted"), { ...ok(), error: TIMED_OUT }],
      `${LIGHT}: stopped after 60 s`,
    ],
  ])(
    "fails for %s stopped at its limit, even at status 0, and runs nothing more",
    (_, results, message) => {
      const simctl = simulator(...results, ok(), ok(), ok(), ok());
      expect(simctl.boot).toThrow(new Error(`${message} with no answer`));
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
