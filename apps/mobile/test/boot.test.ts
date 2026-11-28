// Booting the iPhone checks' device (#1077). On a hosted runner the wait for the boot once said the
// device was booted while the next command found it shut down. That happens only by chance, so the
// rule's cases are proven here with a stand-in for `xcrun simctl`.

import { describe, expect, it } from "vitest";
import { bootDevice, REBOOT_LIMIT_MS, type SimctlResult } from "../scripts/boot.ts";

const UDID = "5D7C1B9A-3E2F-4A6B-8C0D-1E2F3A4B5C6D";
// What the wait printed on CI just before the device read as shut down (#1077).
const ALREADY = "Device already booted, nothing to do.\n";

const ok = (stdout = ""): SimctlResult => ({ status: 0, stdout, stderr: "" });
const failure = (stderr: string): SimctlResult => ({ status: 1, stdout: "", stderr });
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

const BOOT = ["boot", UDID];
const WAIT = ["bootstatus", UDID, "-b"];
const LIST = ["list", "devices", "-j"];

/** `bootDevice` against a stand-in that gives these results in turn, with each run and its time limit. */
function simulator(...results: SimctlResult[]) {
  const runs: Array<[string[], number | undefined]> = [];
  const run = (args: string[], timeout?: number) => {
    runs.push([args, timeout]);
    const result = results[runs.length - 1];
    if (!result) throw new Error(`simctl ran ${runs.length} times`);
    return result;
  };
  return { runs, boot: () => bootDevice(UDID, run, () => {}) };
}

describe("bootDevice", () => {
  it("confirms a device that reads booted at once, and boots it no more", () => {
    const simctl = simulator(ok(), ok(ALREADY), listed("Booted"));
    simctl.boot();
    expect(simctl.runs).toEqual([
      [BOOT, undefined],
      [WAIT, undefined],
      [LIST, undefined],
    ]);
  });

  it("boots a device that reads shut down once more, within a time limit, and passes once it reads booted", () => {
    const simctl = simulator(ok(), ok(ALREADY), listed("Shutdown"), ok(), ok(), listed("Booted"));
    simctl.boot();
    expect(simctl.runs).toEqual([
      [BOOT, undefined],
      [WAIT, undefined],
      [LIST, undefined],
      [BOOT, REBOOT_LIMIT_MS],
      [WAIT, REBOOT_LIMIT_MS],
      [LIST, undefined],
    ]);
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
          "and Shutting Down after booting once more.",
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
    );
    simctl.boot();
    expect(simctl.runs.filter(([args]) => args[0] === "boot")).toHaveLength(2);
    expect(simctl.runs).toHaveLength(6);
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
