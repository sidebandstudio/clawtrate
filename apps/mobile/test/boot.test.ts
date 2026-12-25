// Booting the iPhone checks' device (#1077). On a hosted runner the wait for the boot once said the
// device was booted while the next command found it shut down, and another time shutting down
// (#1226). That happens only by chance, so the rule's cases are proven here with a stand-in for
// `xcrun simctl`.

import { describe, expect, it, vi } from "vitest";
import { bootDevice, type SimctlResult, type SimctlRun } from "../scripts/boot.ts";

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
// The same for a device on its way down, as the appearance command got on CI (#1226).
const SHUTTING_DOWN = failure(
  "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n" +
    "Unable to lookup in current state: Shutting Down\n",
);
// Launchd's refusal on `simctl spawn` after `simctl ui` finished (#2043).
const LAUNCHD_NOT_BOOTED = failure(
  "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n" +
    "Process spawn via launchd failed because device is not booted.\n" +
    "Underlying error (domain=com.apple.SimLaunchHostService.RequestError, code=3):\n" +
    `\tBad or unknown session: com.apple.CoreSimulator.SimDevice.${UDID}\n`,
);
/** `simctl list devices <udid> -j` output reporting `state` for `UDID`. */
const listed = (state: string) =>
  ok(
    JSON.stringify({
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [
          { udid: UDID, name: `Clawtrate checks ${"11".repeat(24)}`, state },
        ],
      },
    }),
  );
/** CoreSimulator's refusal of a shutdown in `state`. */
const refused = (state: string) =>
  failure(
    "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n" +
      `Unable to shutdown device in current state: ${state}\n`,
  );
// What a wait that is still waiting prints, as bootstatus did on CI, and its last lines.
const WAITING =
  `Monitoring boot status for Clawtrate checks ${"11".repeat(24)} (${UDID}).\n` +
  "[2026-11-28 15:30:25 +0000] Status=2, isTerminal=NO, Elapsed=03:58.\n" +
  "\tWaiting on Data Migration\n" +
  "\t\tReason:Running plugin com.apple.-0LaunchServicesMigrator (00LaunchServicesMigrator.migrator, user-agnostic)\n" +
  "\t\tMigration Elapsed:03:40 seconds\n\n";
const WAITING_LAST =
  "[2026-11-28 15:30:25 +0000] Status=2, isTerminal=NO, Elapsed=03:58. / Waiting on Data Migration / " +
  "Reason:Running plugin com.apple.-0LaunchServicesMigrator / Migration Elapsed:03:40 seconds";
// A home path and secrets that a wait could print among its status lines. The home folder is put
// together here, so that no tracked file names one.
const HOME_DIR = ["", "Users", "someone"].join("/");
const HOME = `${HOME_DIR}/Library/Keychains/login.keychain-db`;
const TOKEN = "ghp_0123456789abcdefghijABCDEFGHIJ0123";
const KEY = "sk-test-0123456789abcdefghij0123456789abcdefgh";
const LEAKY =
  `Monitoring boot status for Clawtrate checks ${"11".repeat(24)} (${UDID}).\n` +
  "[2026-11-28 15:30:25 +0000] Status=2, isTerminal=NO, Elapsed=03:58.\n" +
  "\tWaiting on Data Migration\n" +
  `\t\tReason:Copying ${HOME}\n` +
  `\t\tReason:Running plugin com.apple.Example (token ${TOKEN})\n` +
  `\tUsing credential ${KEY}\n` +
  "\t\tMigration Elapsed:03:40 seconds\n";
const LEAKY_LAST =
  "[2026-11-28 15:30:25 +0000] Status=2, isTerminal=NO, Elapsed=03:58. / Waiting on Data Migration / " +
  "Reason:Running plugin com.apple.Example / Migration Elapsed:03:40 seconds";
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

// Each step with the time limit it runs under while the budget lasts.
type Run = [string[], number];
const BOOT: Run = [["boot", UDID], 10 * 60_000];
const WAIT: Run = [["bootstatus", UDID, "-b"], 6 * 60_000];
const SHUTDOWN: Run = [["shutdown", UDID], 6 * 60_000];
const LIST: Run = [["list", "devices", UDID, "-j"], 6 * 60_000];
const UI: Run = [["ui", UDID, "appearance", "light"], 6 * 60_000];
const LOCALE: Run = [
  ["spawn", UDID, "defaults", "write", "-globalDomain", "AppleLocale", "-string", "en_US"],
  6 * 60_000,
];
const LANGUAGES: Run = [
  ["spawn", UDID, "defaults", "write", "-globalDomain", "AppleLanguages", "-array", "en-US"],
  6 * 60_000,
];
const SETUP = [UI[0], LOCALE[0], LANGUAGES[0]];
const LIGHT = `simctl ${UI[0].join(" ")}`;
const WRITE_LANGUAGES = `simctl ${LANGUAGES[0].join(" ")}`;
const NO_ANSWER = `CoreSimulator did not answer for the Simulator device ${UDID}`;
const NOT_SHUT_DOWN = `The Simulator device ${UDID} did not reach Shutdown`;
const OUT_OF_TIME = `The 30-minute budget for booting the Simulator device ${UDID} ran out`;
/**
 * How a step stopped at its limit, or at `seconds`, is noted: for the wait, with the status lines
 * it printed last.
 */
const stop = ([args, limitMs]: Run, seconds = limitMs / 1000, printed = "") =>
  `simctl ${args.join(" ")} stopped after ${seconds} s with no answer` +
  (args[0] !== "bootstatus"
    ? ""
    : printed
      ? ` after printing "${printed}"`
      : " after printing no status lines");

/**
 * `bootDevice` against a stand-in that gives these results in turn, with each run and its time
 * limit, and each pause. Its clock moves on by each run's whole limit when the run was stopped,
 * otherwise by the time the run took, and by each pause and how long it overran (`pauseLate`).
 */
function simulator(...results: Answer[]) {
  const runs: Run[] = [];
  const logged: string[] = [];
  const paused: number[] = [];
  let clock = 0;
  const run = (args: string[], limitMs: number) => {
    runs.push([args, limitMs]);
    const result = results[runs.length - 1];
    if (!result) throw new Error(`simctl ran ${runs.length} times`);
    clock += result.error === TIMED_OUT ? limitMs : (result.took ?? 0);
    return result;
  };
  const boot = (commands: readonly string[][] = [UI[0]]) =>
    bootDevice(
      UDID,
      commands,
      run,
      (line) => logged.push(line),
      () => clock,
      (ms) => {
        paused.push(ms);
        clock += ms + made.pauseLate;
      },
    );
  const made = { runs, logged, paused, boot, pauseLate: 0 };
  return made;
}

describe("bootDevice", () => {
  it("runs the command once on a device that is booted, boots it no more, and runs each step within its limit", () => {
    const simctl = simulator(ok(), ok(ALREADY), ok());
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, UI]);
  });

  it("logs how long each step took", () => {
    const simctl = simulator(after(2, ok()), after(0.05, ok(ALREADY)), after(0.5, ok()));
    simctl.boot();
    expect(simctl.logged).toEqual([
      `simctl boot ${UDID} took 120 s`,
      `simctl bootstatus ${UDID} -b took 3 s`,
      "Device already booted, nothing to do.",
      `${LIGHT} took 30 s`,
    ]);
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
      new Error(
        `simctl boot ${UDID}: Unable to boot device because it cannot be located on disk, ` +
          `after ${LIGHT} found it shut down after its boot.`,
      ),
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

  it("#2067: fails at once when the locale write fails for another reason, naming it, and writes nothing more", () => {
    const simctl = simulator(ok(), ok(ALREADY), ok(), failure("Unable to write\n"), ok(), ok());
    expect(() => simctl.boot(SETUP)).toThrow(
      new Error(`simctl ${LOCALE[0].join(" ")}: Unable to write`),
    );
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, LOCALE]);
  });
});

describe("bootDevice when the first command finds the device shutting down", () => {
  it.each([
    ["finds it shut down", refused("Shutdown")],
    ["shuts it down", ok()],
  ])(
    "on CI's error, boots it once more after a shutdown that %s, and runs that command once more",
    (_, shutdown) => {
      const simctl = simulator(ok(), ok(ALREADY), SHUTTING_DOWN, shutdown, ok(), ok(ALREADY), ok());
      simctl.boot();
      expect(simctl.runs).toEqual([BOOT, WAIT, UI, SHUTDOWN, BOOT, WAIT, UI]);
      expect(simctl.paused).toEqual([]);
      expect(simctl.logged).toContain(
        `The device ${UDID} is not booted (${LIGHT} found it shutting down after its boot); ` +
          "waiting for it to shut down and booting it once more…",
      );
    },
  );

  it("asks again every 5 s while the shutdown finds it still shutting down, within what is left of a shutdown's limit", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      SHUTTING_DOWN,
      refused("Shutting Down"),
      after(0.5, refused("Shutting Down")),
      refused("Shutdown"),
      ok(),
      ok(ALREADY),
      ok(),
    );
    simctl.boot();
    expect(simctl.runs).toEqual([
      BOOT,
      WAIT,
      UI,
      SHUTDOWN,
      [SHUTDOWN[0], 355_000],
      [SHUTDOWN[0], 320_000],
      BOOT,
      WAIT,
      UI,
    ]);
    expect(simctl.paused).toEqual([5_000, 5_000]);
  });

  it("fails saying it did not reach Shutdown when it is still shutting down as a shutdown's limit runs out, with no boot more", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      SHUTTING_DOWN,
      ...Array<SimctlResult>(72).fill(refused("Shutting Down")),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `${NOT_SHUT_DOWN}: ${LIGHT} found it shutting down after its boot, ` +
          `then simctl shutdown ${UDID} found it still shutting down after 355 s.`,
      ),
    );
    expect(simctl.runs).toHaveLength(75);
    expect(simctl.runs.at(-1)).toEqual([SHUTDOWN[0], 5_000]);
  });

  it.each([
    ["at status 0", stopped(ok())],
    ["saying it is shut down", stopped(refused("Shutdown"))],
  ])(
    "fails saying it did not reach Shutdown when the shutdown is stopped at its limit, even %s",
    (_, shutdown) => {
      const simctl = simulator(ok(), ok(ALREADY), SHUTTING_DOWN, shutdown, ok(), ok(), ok());
      expect(simctl.boot).toThrow(
        new Error(
          `${NOT_SHUT_DOWN}: ${LIGHT} found it shutting down after its boot, then ${stop(SHUTDOWN)}.`,
        ),
      );
      expect(simctl.runs).toHaveLength(4);
    },
  );

  it("fails for a shutdown a signal ended, even one saying it is shut down", () => {
    const simctl = simulator(ok(), ok(ALREADY), SHUTTING_DOWN, {
      ...refused("Shutdown"),
      status: null,
      signal: "SIGKILL",
    });
    expect(simctl.boot).toThrow(
      new Error(
        `simctl shutdown ${UDID}: ended by SIGKILL, ` +
          `after ${LIGHT} found it shutting down after its boot.`,
      ),
    );
  });

  it.each([
    ["shutting down twice", [SHUTTING_DOWN, refused("Shutdown")], "shutting down", SHUTTING_DOWN],
    ["shut down, then shutting down", [SHUT_DOWN], "shut down", SHUTTING_DOWN],
    [
      "shutting down, then shut down",
      [SHUTTING_DOWN, refused("Shutdown")],
      "shutting down",
      SHUT_DOWN,
    ],
  ])(
    "fails naming both states when the command finds it %s, with one boot more in all",
    (_, first, was, second) => {
      const simctl = simulator(ok(), ok(ALREADY), ...first, ok(), ok(ALREADY), second, ok(), ok());
      const again = second === SHUT_DOWN ? "shut down" : "shutting down";
      expect(simctl.boot).toThrow(
        new Error(
          `The Simulator device ${UDID} is not booted: ${LIGHT} found it ${was} after its boot, ` +
            `then ${LIGHT} found it ${again} after booting once more.`,
        ),
      );
      expect(simctl.runs).toHaveLength(first.length + 5);
    },
  );

  it("fails with no boot more when it is found shutting down after a stopped wait spent it", () => {
    const simctl = simulator(
      ok(),
      stopped(ok(WAITING)),
      ok(),
      ok(),
      ok(ALREADY),
      SHUTTING_DOWN,
      ok(),
      ok(),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `The Simulator device ${UDID} is not booted: ${stop(WAIT, 360, WAITING_LAST)}, ` +
          `then ${LIGHT} found it shutting down after booting once more.`,
      ),
    );
    expect(simctl.runs).toEqual([BOOT, WAIT, SHUTDOWN, BOOT, WAIT, UI]);
  });

  it("fails at once when the wait after the boot more is stopped, the boot more spent on it", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      SHUTTING_DOWN,
      refused("Shutdown"),
      ok(),
      stopped(ok(WAITING)),
      ok(),
      ok(),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `${NO_ANSWER}: ${LIGHT} found it shutting down after its boot, ` +
          `then ${stop(WAIT, 360, WAITING_LAST)}.`,
      ),
    );
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, SHUTDOWN, BOOT, WAIT]);
  });

  it.each([
    [
      "the command finds it in another state",
      [
        failure(
          "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n" +
            "Unable to lookup in current state: Booting\n",
        ),
      ],
      `${LIGHT}: An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n` +
        "Unable to lookup in current state: Booting",
    ],
    [
      "the shutdown fails for another reason",
      [SHUTTING_DOWN, refused("Booting")],
      `simctl shutdown ${UDID}: An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n` +
        `Unable to shutdown device in current state: Booting, after ${LIGHT} found it shutting down after its boot.`,
    ],
    [
      "the boot more finds it shutting down",
      [
        SHUTTING_DOWN,
        refused("Shutdown"),
        failure(
          "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n" +
            "Unable to boot device in current state: Shutting Down\n",
        ),
      ],
      `simctl boot ${UDID}: An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n` +
        `Unable to boot device in current state: Shutting Down, after ${LIGHT} found it shutting down after its boot.`,
    ],
  ])("fails at once when %s", (_, results, said) => {
    const simctl = simulator(ok(), ok(ALREADY), ...results, ok(), ok(), ok());
    expect(simctl.boot).toThrow(new Error(said));
    expect(simctl.runs).toHaveLength(2 + results.length);
  });

  it("takes the words only from a run that failed", () => {
    const command = simulator(ok(), ok(ALREADY), { ...SHUTTING_DOWN, status: 0 }, ok());
    command.boot();
    expect(command.runs).toEqual([BOOT, WAIT, UI]);
    const shutdown = simulator(
      ok(),
      ok(ALREADY),
      SHUTTING_DOWN,
      { ...refused("Shutting Down"), status: 0 },
      ok(),
      ok(ALREADY),
      ok(),
    );
    shutdown.boot();
    expect(shutdown.runs).toEqual([BOOT, WAIT, UI, SHUTDOWN, BOOT, WAIT, UI]);
    expect(shutdown.paused).toEqual([]);
  });
});

describe("bootDevice when the wait is stopped at its limit", () => {
  it("shuts the device down, boots it once more, waits, runs the command, and passes", () => {
    const simctl = simulator(ok(), stopped(ok(WAITING)), ok(), ok(), ok(ALREADY), ok());
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, SHUTDOWN, BOOT, WAIT, UI]);
    expect(simctl.logged).toContain(
      `The device ${UDID} did not finish booting (${stop(WAIT, 360, WAITING_LAST)}); ` +
        "shutting it down and booting it once more…",
    );
  });

  it("takes a shutdown that finds the device already shut down as done", () => {
    const simctl = simulator(
      ok(),
      stopped(ok(WAITING)),
      failure(
        "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n" +
          "Unable to shutdown device in current state: Shutdown\n",
      ),
      ok(),
      ok(ALREADY),
      ok(),
    );
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, SHUTDOWN, BOOT, WAIT, UI]);
  });

  it("fails at once when the shutdown fails for another reason", () => {
    const simctl = simulator(
      ok(),
      stopped(ok(WAITING)),
      failure("Invalid device or device pair.\n"),
      ok(),
      ok(ALREADY),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `simctl shutdown ${UDID}: Invalid device or device pair, ` +
          `after ${stop(WAIT, 360, WAITING_LAST)}.`,
      ),
    );
    expect(simctl.runs).toHaveLength(3);
  });

  it("fails naming both stops and what the wait printed last when the second wait is stopped too", () => {
    const simctl = simulator(ok(), stopped(ok(WAITING)), ok(), ok(), stopped(ok()), ok(), ok());
    expect(simctl.boot).toThrow(
      new Error(`${NO_ANSWER}: ${stop(WAIT, 360, WAITING_LAST)}, then ${stop(WAIT)}.`),
    );
    expect(simctl.runs).toHaveLength(5);
  });

  it("keeps only the end of what the wait printed last", () => {
    const lines = ["A", "B", "C", "D", "E"].map((letter) => `Waiting on ${letter.repeat(100)}`);
    const simctl = simulator(ok(), stopped(ok(lines.join("\n"))), ok(), ok(), stopped(ok()));
    const last = lines.slice(-4).join(" / ");
    expect(simctl.boot).toThrow(
      new Error(`${NO_ANSWER}: ${stop(WAIT, 360, `…${last.slice(-299)}`)}, then ${stop(WAIT)}.`),
    );
  });

  it("quotes only the wait's known status lines, never a path or a secret it printed", () => {
    const simctl = simulator(ok(), stopped(ok(LEAKY)), ok(), ok(), stopped(ok(LEAKY)));
    let failed = "";
    try {
      simctl.boot();
    } catch (error) {
      failed = (error as Error).message;
    }
    expect(failed).toBe(
      `${NO_ANSWER}: ${stop(WAIT, 360, LEAKY_LAST)}, then ${stop(WAIT, 360, LEAKY_LAST)}.`,
    );
    expect(simctl.logged).toContain(
      `The device ${UDID} did not finish booting (${stop(WAIT, 360, LEAKY_LAST)}); ` +
        "shutting it down and booting it once more…",
    );
    const said = [...simctl.logged, failed].join("\n");
    for (const secret of [HOME, HOME_DIR, TOKEN, KEY]) expect(said).not.toContain(secret);
  });

  it("says the wait printed no status lines when none of its lines is known", () => {
    const simctl = simulator(ok(), stopped(ok(`${HOME}\n${TOKEN}\n`)), ok(), ok(), stopped(ok()));
    expect(simctl.boot).toThrow(new Error(`${NO_ANSWER}: ${stop(WAIT)}, then ${stop(WAIT)}.`));
  });

  it.each([
    ["a boot", [stopped(ok(`${HOME} ${TOKEN}`))], `${NO_ANSWER}: ${stop(BOOT)}.`],
    [
      "a shutdown",
      [ok(), stopped(ok()), stopped(ok(`${HOME} ${TOKEN}`))],
      `${NO_ANSWER}: ${stop(WAIT)}, then ${stop(SHUTDOWN)}.`,
    ],
  ] as const)("quotes nothing a stopped %s printed", (_step, results, said) => {
    const simctl = simulator(...results);
    expect(simctl.boot).toThrow(new Error(said));
    for (const secret of [HOME, HOME_DIR, TOKEN])
      expect([...simctl.logged, said].join("\n")).not.toContain(secret);
  });

  it("quotes nothing a stopped appearance command printed", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      stopped(ok(`${HOME} ${TOKEN}`)),
      stopped(ok(`${HOME} ${TOKEN}`)),
    );
    expect(simctl.boot).toThrow(new Error(`${NO_ANSWER}: ${stop(UI)}, then ${stop(UI)}.`));
  });

  it("fails at once when the one boot more was spent on a device found shut down", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      SHUT_DOWN,
      ok(),
      stopped(ok(WAITING)),
      ok(),
      ok(),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `${NO_ANSWER}: ${LIGHT} found it shut down after its boot, ` +
          `then ${stop(WAIT, 360, WAITING_LAST)}.`,
      ),
    );
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, BOOT, WAIT]);
  });

  it("fails with no boot more when the command then finds the device shut down", () => {
    const simctl = simulator(
      ok(),
      stopped(ok(WAITING)),
      ok(),
      ok(),
      ok(ALREADY),
      SHUT_DOWN,
      ok(),
      ok(),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `The Simulator device ${UDID} is not booted: ${stop(WAIT, 360, WAITING_LAST)}, ` +
          `then ${LIGHT} found it shut down after booting once more.`,
      ),
    );
    expect(simctl.runs).toHaveLength(6);
  });
});

describe("bootDevice with a run stopped at its limit", () => {
  it("runs the command once more, within the same limit, and passes when it answers", () => {
    const simctl = simulator(ok(), ok(ALREADY), stopped(ok()), ok());
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, UI]);
    expect(simctl.logged).toContain(`${stop(UI)}; running it once more…`);
  });

  it("fails naming both stops when the command is stopped twice, with no third run", () => {
    const simctl = simulator(ok(), ok(ALREADY), stopped(ok()), stopped(ok()), ok(), ok());
    expect(simctl.boot).toThrow(new Error(`${NO_ANSWER}: ${stop(UI)}, then ${stop(UI)}.`));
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
        `${NO_ANSWER}: ${stop(UI)}, then ${LIGHT} found it shut down after its boot, ` +
          `then ${stop(UI)}.`,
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
        `The Simulator device ${UDID} is not booted: ${stop(UI)}, ` +
          `then ${LIGHT} found it shut down after its boot, ` +
          `then ${LIGHT} found it shut down after booting once more.`,
      ),
    );
    expect(simctl.runs).toHaveLength(7);
  });

  it.each([
    ["a boot", [stopped(ok())], stop(BOOT)],
    [
      "a boot that printed the already-booted error",
      [stopped(failure("Unable to boot device in current state: Booted\n"))],
      stop(BOOT),
    ],
    [
      "the boot more",
      [ok(), ok(ALREADY), SHUT_DOWN, stopped(ok())],
      `${LIGHT} found it shut down after its boot, then ${stop(BOOT)}`,
    ],
    ["a shutdown", [ok(), stopped(ok()), stopped(ok())], `${stop(WAIT)}, then ${stop(SHUTDOWN)}`],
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

describe("bootDevice within its 30-minute budget", () => {
  it("fits the longest recovery on CI's figures: a 7.5-minute boot, a stuck wait, a shutdown, a boot more and the slowest appearance command", () => {
    const simctl = simulator(
      after(7.5, ok()),
      stopped(ok(WAITING)),
      after(3.625, ok()),
      after(7.5, ok()),
      after(0.125, ok(ALREADY)),
      after(3.8, ok()),
    );
    simctl.boot();
    // The wait after the boot more gets the 5.375 minutes left of the budget, and the appearance
    // command, 24.75 minutes in, the 5.25 left after it.
    expect(simctl.runs).toEqual([BOOT, WAIT, SHUTDOWN, BOOT, [WAIT[0], 322_500], [UI[0], 315_000]]);
  });

  it("cuts each step's limit to the time left, and passes when the steps answer within it", () => {
    const simctl = simulator(
      after(7.5, ok()),
      after(5, ok(ALREADY)),
      after(5.5, SHUT_DOWN),
      after(8.5, ok()),
      after(1, ok(ALREADY)),
      ok(),
    );
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, BOOT, [WAIT[0], 210_000], [UI[0], 150_000]]);
  });

  it("fails naming the budget and every state when a recovery runs past it, with no second try", () => {
    const simctl = simulator(
      after(7.5, ok()),
      after(5, ok(ALREADY)),
      after(5.5, SHUT_DOWN),
      after(8.5, ok()),
      after(2.5, ok(ALREADY)),
      stopped(ok()),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `${OUT_OF_TIME}: ${LIGHT} found it shut down after its boot, then ${stop(UI, 60)}.`,
      ),
    );
    expect(simctl.runs.at(-1)).toEqual([UI[0], 60_000]);
    expect(simctl.runs).toHaveLength(6);
  });

  it("fails naming the budget when a step's own limit and the time left run out together", () => {
    const simctl = simulator(
      after(10, ok()),
      after(5, ok(ALREADY)),
      after(3, SHUT_DOWN),
      after(4, ok()),
      after(2, ok(ALREADY)),
      stopped(ok()),
      ok(),
    );
    // Exactly the 6 minutes the appearance command may take are left when it starts.
    expect(simctl.boot).toThrow(
      new Error(`${OUT_OF_TIME}: ${LIGHT} found it shut down after its boot, then ${stop(UI)}.`),
    );
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, BOOT, WAIT, UI]);
  });

  it("measures the budget on a clock the system clock can't move", () => {
    let elapsed = 0;
    const monotonic = vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    const system = vi.spyOn(Date, "now").mockReturnValue(0);
    const run: SimctlRun = () => {
      elapsed += 31 * 60_000;
      return ok();
    };
    try {
      expect(() => bootDevice(UDID, [UI[0]], run, () => {})).toThrow(OUT_OF_TIME);
    } finally {
      monotonic.mockRestore();
      system.mockRestore();
    }
  });

  it("fails naming the budget and every state when no time is left for the next step", () => {
    const simctl = simulator(
      after(7.5, ok()),
      after(5, ok(ALREADY)),
      after(5.5, SHUT_DOWN),
      after(8.5, ok()),
      after(3.5, ok(ALREADY)),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `${OUT_OF_TIME}: ${LIGHT} found it shut down after its boot, ` +
          `then no time was left for ${LIGHT}.`,
      ),
    );
    expect(simctl.runs).toHaveLength(5);
  });

  it("fits the longest recovery on CI's figures from a device found shutting down", () => {
    const simctl = simulator(
      after(7.5, ok()),
      after(0.125, ok(ALREADY)),
      after(3.8, SHUTTING_DOWN),
      after(3.625, refused("Shutdown")),
      after(7.5, ok()),
      after(0.125, ok(ALREADY)),
      after(3.8, ok()),
    );
    simctl.boot();
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, SHUTDOWN, BOOT, WAIT, UI]);
  });

  it("fails naming the budget when it runs out while the shutdown still finds the device shutting down", () => {
    const simctl = simulator(
      after(9.5, ok()),
      after(5.5, ok(ALREADY)),
      stopped(ok()),
      after(5, SHUTTING_DOWN),
      ...Array<SimctlResult>(48).fill(refused("Shutting Down")),
      ok(),
    );
    // 26 minutes in, the wait has the 4 left of the budget, not a shutdown's 6.
    expect(simctl.boot).toThrow(
      new Error(
        `${OUT_OF_TIME}: ${stop(UI)}, then ${LIGHT} found it shutting down after its boot, ` +
          `then simctl shutdown ${UDID} found it still shutting down after 235 s.`,
      ),
    );
    expect(simctl.runs).toHaveLength(52);
    expect(simctl.runs[4]).toEqual([SHUTDOWN[0], 240_000]);
    expect(simctl.runs.at(-1)).toEqual([SHUTDOWN[0], 5_000]);
  });

  it("says the device did not reach Shutdown, not that the budget ran out, when a shutdown's limit ends first", () => {
    const simctl = simulator(
      after(10, ok()),
      after(5.5, ok(ALREADY)),
      after(5.5, SHUTTING_DOWN),
      after(5.5, refused("Shutting Down")),
      stopped(ok()),
      ok(),
    );
    // 21 minutes in, the wait has a shutdown's 6 of the 9 left, and its second ask the last 25 s.
    expect(simctl.boot).toThrow(
      new Error(
        `${NOT_SHUT_DOWN}: ${LIGHT} found it shutting down after its boot, ` +
          `then simctl shutdown ${UDID} found it still shutting down after 330 s, ` +
          `then ${stop(SHUTDOWN, 25)}.`,
      ),
    );
    expect(simctl.runs.slice(3)).toEqual([SHUTDOWN, [SHUTDOWN[0], 25_000]]);
  });

  it.each([
    ["a shutdown's limit", [0, 0], NOT_SHUT_DOWN, ""],
    ["the budget", [9.5, 5.5], OUT_OF_TIME, `, then no time was left for simctl shutdown ${UDID}`],
  ])(
    "asks no shutdown once a pause that overran has passed %s",
    (_, [boot, wait], failed, noted) => {
      const simctl = simulator(
        after(boot!, ok()),
        after(wait!, ok(ALREADY)),
        ...(boot ? [stopped(ok()), after(5, SHUTTING_DOWN)] : [SHUTTING_DOWN]),
        refused("Shutting Down"),
        ok(),
      );
      simctl.pauseLate = 10 * 60_000;
      expect(simctl.boot).toThrow(
        new Error(
          `${failed}: ${boot ? `${stop(UI)}, then ` : ""}${LIGHT} found it shutting down after its boot, ` +
            `then simctl shutdown ${UDID} found it still shutting down after 0 s${noted}.`,
        ),
      );
      expect(simctl.paused).toEqual([5_000]);
      expect(simctl.runs.at(-1)![1]).toBeGreaterThan(0);
      expect(simctl.runs).toHaveLength(boot ? 5 : 4);
    },
  );

  it("fails naming the budget when it runs out while a shutdown waits for the device", () => {
    const simctl = simulator(
      after(9.5, ok()),
      after(5.5, ok(ALREADY)),
      stopped(ok()),
      after(5, SHUTTING_DOWN),
      stopped(ok()),
      ok(),
    );
    expect(simctl.boot).toThrow(
      new Error(
        `${OUT_OF_TIME}: ${stop(UI)}, then ${LIGHT} found it shutting down after its boot, ` +
          `then ${stop(SHUTDOWN, 240)}.`,
      ),
    );
    expect(simctl.runs).toHaveLength(5);
  });
});

describe("bootDevice when a post-boot spawn is refused by launchd (#2043)", () => {
  it("reads the device state, boots once more, and redoes all post-boot commands when the device is shut down", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      ok(),
      ok(),
      LAUNCHD_NOT_BOOTED,
      listed("Shutdown"),
      ok(),
      ok(ALREADY),
      ok(),
      ok(),
      ok(),
    );
    simctl.boot(SETUP);
    expect(simctl.runs).toEqual([
      BOOT,
      WAIT,
      UI,
      LOCALE,
      LANGUAGES,
      LIST,
      BOOT,
      WAIT,
      UI,
      LOCALE,
      LANGUAGES,
    ]);
    expect(simctl.logged).toContain(
      `The device ${UDID} is not booted (${WRITE_LANGUAGES} found it not booted (state: Shutdown) after its boot); booting it once more…`,
    );
  });

  it.each([
    ["Shutting Down", refused("Shutdown"), "waiting for it to shut down and "],
    ["Booted", ok(), "shutting it down and "],
  ])(
    "shuts down before booting once more when simctl list reports %s",
    (state, shutdown, action) => {
      const simctl = simulator(
        ok(),
        ok(ALREADY),
        ok(),
        ok(),
        LAUNCHD_NOT_BOOTED,
        listed(state),
        shutdown,
        ok(),
        ok(ALREADY),
        ok(),
        ok(),
        ok(),
      );
      simctl.boot(SETUP);
      expect(simctl.runs).toEqual([
        BOOT,
        WAIT,
        UI,
        LOCALE,
        LANGUAGES,
        LIST,
        SHUTDOWN,
        BOOT,
        WAIT,
        UI,
        LOCALE,
        LANGUAGES,
      ]);
      expect(simctl.logged).toContain(
        `The device ${UDID} is not booted (${WRITE_LANGUAGES} found it not booted (state: ${state}) after its boot); ${action}booting it once more…`,
      );
    },
  );

  it("fails naming the device state on a second refusal, with no third boot", () => {
    const simctl = simulator(
      ok(),
      ok(ALREADY),
      ok(),
      ok(),
      LAUNCHD_NOT_BOOTED,
      listed("Shutdown"),
      ok(),
      ok(ALREADY),
      ok(),
      ok(),
      LAUNCHD_NOT_BOOTED,
      listed("Booted"),
      ok(),
      ok(),
    );
    expect(() => simctl.boot(SETUP)).toThrow(
      new Error(
        `The Simulator device ${UDID} is not booted: ${WRITE_LANGUAGES} found it not booted (state: Shutdown) after its boot, ` +
          `then ${WRITE_LANGUAGES} found it not booted (state: Booted) after booting once more.`,
      ),
    );
    expect(simctl.runs).toEqual([
      BOOT,
      WAIT,
      UI,
      LOCALE,
      LANGUAGES,
      LIST,
      BOOT,
      WAIT,
      UI,
      LOCALE,
      LANGUAGES,
      LIST,
    ]);
  });

  it("fails naming the state with no boot more when a stopped wait already spent it", () => {
    const simctl = simulator(
      ok(),
      stopped(ok(WAITING)),
      ok(),
      ok(),
      ok(ALREADY),
      ok(),
      ok(),
      LAUNCHD_NOT_BOOTED,
      listed("Shutting Down"),
      ok(),
    );
    expect(() => simctl.boot(SETUP)).toThrow(
      new Error(
        `The Simulator device ${UDID} is not booted: ${stop(WAIT, 360, WAITING_LAST)}, ` +
          `then ${WRITE_LANGUAGES} found it not booted (state: Shutting Down) after booting once more.`,
      ),
    );
    expect(simctl.runs).toEqual([BOOT, WAIT, SHUTDOWN, BOOT, WAIT, UI, LOCALE, LANGUAGES, LIST]);
  });

  const FALLBACKS: [string, SimctlResult, string][] = [
    ["simctl list fails", failure("CoreSimulator unavailable\n"), "state unknown"],
    ["simctl list omits the device", ok(JSON.stringify({ devices: {} })), "not listed"],
    ["simctl list returns non-state text", listed(`${HOME} ${TOKEN}`), "state unknown"],
  ];

  it.each(FALLBACKS)(
    "#2067: on the first refusal, shuts the device down and boots it once more when %s",
    (_, listResult, detail) => {
      const simctl = simulator(
        ok(),
        ok(ALREADY),
        ok(),
        ok(),
        LAUNCHD_NOT_BOOTED,
        listResult,
        ok(),
        ok(),
        ok(ALREADY),
        ok(),
        ok(),
        ok(),
      );
      simctl.boot(SETUP);
      expect(simctl.runs).toEqual([
        BOOT,
        WAIT,
        UI,
        LOCALE,
        LANGUAGES,
        LIST,
        SHUTDOWN,
        BOOT,
        WAIT,
        UI,
        LOCALE,
        LANGUAGES,
      ]);
      expect(simctl.logged).toContain(
        `The device ${UDID} is not booted (${WRITE_LANGUAGES} found it not booted (${detail}) after its boot); shutting it down and booting it once more…`,
      );
      for (const secret of [HOME, HOME_DIR, TOKEN])
        expect(simctl.logged.join("\n")).not.toContain(secret);
    },
  );

  it.each(FALLBACKS)("falls back safely when %s", (_, listResult, detail) => {
    const simctl = simulator(
      ok(),
      stopped(ok(WAITING)),
      ok(),
      ok(),
      ok(ALREADY),
      ok(),
      ok(),
      LAUNCHD_NOT_BOOTED,
      listResult,
    );
    let failed = "";
    try {
      simctl.boot(SETUP);
    } catch (error) {
      failed = (error as Error).message;
    }
    expect(failed).toBe(
      `The Simulator device ${UDID} is not booted: ${stop(WAIT, 360, WAITING_LAST)}, ` +
        `then ${WRITE_LANGUAGES} found it not booted (${detail}) after booting once more.`,
    );
    for (const secret of [HOME, HOME_DIR, TOKEN]) expect(failed).not.toContain(secret);
  });

  it("keeps the state read within the boot budget and preserves the refusal if it times out", () => {
    const simctl = simulator(
      after(10, ok()),
      after(5, ok(ALREADY)),
      after(5, ok()),
      after(5, ok()),
      after(4, LAUNCHD_NOT_BOOTED),
      stopped(ok()),
      ok(),
    );
    expect(() => simctl.boot(SETUP)).toThrow(
      new Error(
        `${OUT_OF_TIME}: ${WRITE_LANGUAGES} found it not booted after its boot, ` +
          `then ${stop(LIST, 60)}.`,
      ),
    );
    expect(simctl.runs.at(-1)).toEqual([LIST[0], 60_000]);
  });

  it("takes launchd's wording only from a run that failed", () => {
    const simctl = simulator(ok(), ok(ALREADY), ok(), ok(), { ...LAUNCHD_NOT_BOOTED, status: 0 });
    simctl.boot(SETUP);
    expect(simctl.runs).toEqual([BOOT, WAIT, UI, LOCALE, LANGUAGES]);
  });
});
