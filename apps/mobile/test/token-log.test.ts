// The iPhone checks that no token is in the app's log (#1176). React Native writes the app's
// warnings at os_log Info, which `log show` leaves out unless asked, so the checks read the Info
// records too, and F-001's check fails a read without core's warning about the address nothing
// answered. A stand-in for `log show` gives the Info records only when asked, as `log show` does.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_LOG_TOTAL_MS,
  CONNECT_FAILED_WARNING,
  expectNoLogTokens,
  expectWarning,
  keepAppWarnings,
  timedAppLog,
  type SimctlResult,
} from "../simulator/harness.ts";

const TOKEN = "simulator-token-0123456789abcdef";

/** A record of the app's as `log show --style compact` prints it: `Df` Default, `I` Info. */
const record = (type: "Df" | "I ", category: string, message: string) =>
  `2026-11-28 12:00:01.250 ${type} Clawtrate[4242:9001] [com.facebook.react.log:${category}] ${message}`;

const HEADER = "Timestamp               Ty Process[PID:TID]";
const DEFAULT = record("Df", "native", "Running application Clawtrate");
const WARNING = record("I ", "javascript", CONNECT_FAILED_WARNING);

/**
 * `timedAppLog(45, APP_LOG_TOTAL_MS)` at 12:00:00.250 UTC against a stand-in for `log show` that
 * prints `lines`, its Info records only when asked for them, or gives `result` when there is
 * one. Each run's arguments are kept.
 */
function tokenRead(lines: readonly string[], result?: SimctlResult) {
  let clock = Date.UTC(2026, 10, 28, 12, 0, 0, 250);
  const runs: string[][] = [];
  const notes: string[] = [];
  const read = () =>
    timedAppLog(
      45,
      APP_LOG_TOTAL_MS,
      (line) => notes.push(line),
      (args, limitMs) => {
        runs.push(args);
        if (result) {
          // It takes all it was given, so a stopped read is not asked again.
          clock += limitMs;
          return result;
        }
        clock += 1_000;
        const shown = args.includes("--info")
          ? lines
          : lines.filter((each) => !/ I {2}/.test(each));
        return { status: 0, stdout: [HEADER, ...shown, ""].join("\n"), stderr: "" };
      },
      (ms) => {
        clock += ms;
      },
      () => clock,
    );
  return { runs, notes, read };
}

describe("the token checks' read of the app's log", () => {
  beforeEach(() => vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted"));
  afterEach(() => vi.unstubAllEnvs());

  it("persists only the JavaScript logger's Info records on the run's Simulator", () => {
    const run = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));
    keepAppWarnings(run);
    expect(run.mock.calls).toEqual([
      [
        [
          "spawn",
          "booted",
          "log",
          "config",
          "--subsystem",
          "com.facebook.react.log",
          "--category",
          "javascript",
          "--mode",
          "level:info,persist:info",
        ],
        expect.any(Number),
      ],
    ]);
  });

  it("asks for the Info records, where the app's warnings are, and not the Debug ones", () => {
    const simctl = tokenRead([DEFAULT, WARNING]);
    simctl.read();
    expect(simctl.runs).toEqual([
      [
        "spawn",
        "booted",
        "log",
        "show",
        "--start",
        "2026-11-28 11:59:15+0000",
        "--style",
        "compact",
        "--info",
        "--predicate",
        'process == "Clawtrate"',
      ],
    ]);
  });

  it("has core's warning about the address nothing answered, at Info, so F-001's proof passes", () => {
    const log = tokenRead([DEFAULT, WARNING]).read();
    expect(log).toContain(WARNING);
    expect(() =>
      expectWarning(log, CONNECT_FAILED_WARNING, "the address nothing answered"),
    ).not.toThrow();
  });

  it("fails a read without the warning, saying what it couldn't see", () => {
    const log = tokenRead([
      DEFAULT,
      record("Df", "javascript", CONNECT_FAILED_WARNING),
      record("I ", "native", CONNECT_FAILED_WARNING),
      record("I ", "javascript", `${CONNECT_FAILED_WARNING} with extra text`),
    ]).read();
    expect(() =>
      expectWarning(log, CONNECT_FAILED_WARNING, "the address nothing answered"),
    ).toThrow(
      new Error(
        `The app log is missing the expected Info warning from the address nothing answered: "${CONNECT_FAILED_WARNING}".`,
      ),
    );
  });

  it("fails the check when a token is only in a warning, at Info", () => {
    const leak = record("I ", "javascript", `[core] sessions.list failed: bad token ${TOKEN}`);
    const log = tokenRead([DEFAULT, WARNING, leak]).read();
    expect(() => expectNoLogTokens(log, "other-token", TOKEN)).toThrow(
      new Error("The app logged a gateway token."),
    );
  });

  it.each([
    [
      "stopped at its time limit",
      {
        status: null,
        stdout: `${HEADER}\n${WARNING}\n`,
        stderr: "",
        error: Object.assign(new Error("spawnSync xcrun ETIMEDOUT"), { code: "ETIMEDOUT" }),
      },
      /: ran out of its 300000 ms$/,
    ],
    [
      "cut short past the most a run may print",
      {
        status: 0,
        stdout: `${HEADER}\n${WARNING}\n`,
        stderr: "",
        error: Object.assign(new Error("spawnSync xcrun ENOBUFS"), { code: "ENOBUFS" }),
      },
      /: the run failed with ENOBUFS\n$/,
    ],
    [
      "ended by a signal",
      { status: null, signal: "SIGKILL" as const, stdout: `${HEADER}\n${WARNING}\n`, stderr: "" },
      /: ended by SIGKILL\n$/,
    ],
  ])("is an error when %s, never a log without the token", (_, result, why) => {
    // What it printed before it ended holds the warning; the token would have come after.
    const simctl = tokenRead([], result);
    expect(simctl.read).toThrow(why);
    expect(simctl.notes).toHaveLength(1);
    expect(simctl.notes[0]).toMatch(/^The app's log failed after /);
  });
});
