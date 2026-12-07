// How long the Simulator checks let a run they hold open last (#1102). F-020 failed with the CLI's
// "gateway timeout after 990000ms" though its steps passed: its run, held while the steps looked
// at the app, outlasted a fixed `--timeout 960`. Each held run's `--timeout` now comes from the
// Maestro limits of its own flows, read here from the same flows the checks run.

import { describe, expect, it } from "vitest";
import { STREAM_HOLD_LIMIT_MS } from "../../../tools/dev-gateway/src/fake-provider.ts";
import { MOVES_LIMIT_MS, waitGone, type Step } from "../simulator/harness.ts";
import {
  CLI_PAST_TIMEOUT_S,
  F017_RUN,
  f020Runs,
  LOAD_WAIT_MS,
  MAESTRO_LOOKUP_MS,
  MIN_TIMEOUT_S,
  runLimit,
  startHeld,
  statusLineRun,
  type Flows,
  type HeldRun,
} from "../simulator/held-runs.ts";

const f020 = f020Runs("agent:marlow:ios-anything-new-c62c", "Anything new c62c");
/** Every run a check holds open. */
const HELD_RUNS: HeldRun[] = [
  f020.first,
  f020.second,
  F017_RUN,
  statusLineRun("agent:marlow:ios-status-line-c62c"),
];

/** A command's limit as Maestro keeps it: its own `timeout`, else its lookup limit. */
function ownLimitMs(command: Step): number {
  if (typeof command === "string") return MAESTRO_LOOKUP_MS;
  const [args] = Object.values(command) as Array<{ timeout?: number; commands?: Step[] }>;
  if (args?.commands) return args.commands.reduce((sum, inner) => sum + ownLimitMs(inner), 0);
  return args?.timeout ?? MAESTRO_LOOKUP_MS;
}

const sumMs = (flows: Flows) =>
  Object.values(flows).reduce(
    (sum, flow) => sum + flow.reduce((total, command) => total + ownLimitMs(command), 0),
    0,
  );

/** `run` with one more step of `ms` in its first flow, held or after release. */
function longer(run: HeldRun, part: "held" | "released", ms: number): HeldRun {
  const [name, flow] = Object.entries(run[part])[0] ?? ["one-more", []];
  const step = waitGone({ id: "running" }, ms);
  return { ...run, [part]: { ...run[part], [name]: [...flow, step] } };
}

describe("a run a check holds open", () => {
  it("F-020: after the Disconnect tap, waits for the Settings top level's gateway state", () => {
    const flow = f020.first.held["disconnect-during-run"]!;
    const at = flow.findIndex((step) => JSON.stringify(step) === '{"tapOn":{"id":"disconnect"}}');
    expect(at).toBeGreaterThanOrEqual(0);
    // Only Gateway details draws `gateway-state-text`; the check stays on the top level (#1949).
    expect(flow[at + 1]).toEqual({
      extendedWaitUntil: {
        visible: { id: "settings-gateway-state", text: "Disconnected" },
        timeout: 30_000,
      },
    });
  });

  it("F-020: after Reconnect clears the strip, waits for the restored reply before scrolling to the live avatar", () => {
    const flow = f020.first.held["reconnect-during-run"]!;
    const cleared = flow.findIndex(
      (step) =>
        JSON.stringify(step) ===
        '{"extendedWaitUntil":{"notVisible":{"id":"status-strip"},"timeout":120000}}',
    );
    expect(cleared).toBeGreaterThanOrEqual(0);
    // Reconnect clears the strip before chat.history returns; scrolling before then burns a short
    // budget on the loading state and three screens of text (#1711).
    expect(flow[cleared + 1]).toEqual({
      extendedWaitUntil: {
        visible: { id: "turn-bot" },
        timeout: LOAD_WAIT_MS,
      },
    });
    expect(flow[cleared + 2]).toEqual({
      scrollUntilVisible: {
        element: { id: "running-avatar-live" },
        direction: "DOWN",
        timeout: 180_000,
      },
    });
  });

  it("F-020: reopened in the task, waits for its history before scrolling six screens to the working line", () => {
    const flow = f020.second.held.reopened!;
    expect(flow.at(-3)).toHaveProperty("tapOn");
    expect(flow.slice(-2)).toEqual([
      { extendedWaitUntil: { visible: { id: "turn-bot" }, timeout: LOAD_WAIT_MS } },
      { scrollUntilVisible: { element: { id: "running" }, direction: "DOWN", timeout: 180_000 } },
    ]);
  });

  it.each(HELD_RUNS.map((run) => [run.name, run] as const))(
    "%s: its --timeout covers its flows' limits while held and after release",
    (_, run) => {
      const { timeoutS } = runLimit(run);
      expect(timeoutS * 1000).toBeGreaterThanOrEqual(sumMs(run.held) + sumMs(run.released));
    },
  );

  it.each(HELD_RUNS.map((run) => [run.name, run] as const))(
    "%s: a longer step, held or after release, lengthens its --timeout as much",
    (_, run) => {
      const { neededS } = runLimit(run);
      for (const part of ["held", "released"] as const) {
        const grown = runLimit(longer(run, part, 600_000));
        expect(grown.neededS - neededS, part).toBeGreaterThanOrEqual(600);
        expect(grown.timeoutS, part).toBe(Math.max(grown.neededS, MIN_TIMEOUT_S));
      }
    },
  );

  it.each(HELD_RUNS.map((run) => [run.name, run] as const))(
    "%s: a driver that takes ten minutes to start in the held run still fits its --timeout",
    (_, run) => {
      const { heldMs, releasedMs, timeoutS } = runLimit(run);
      expect(timeoutS * 1000).toBeGreaterThanOrEqual(heldMs + releasedMs + 10 * 60_000);
    },
  );

  it.each(HELD_RUNS.map((run) => [run.name, run] as const))(
    "%s: its --timeout is never shorter than the one every check used before",
    (_, run) => {
      expect(runLimit(run).timeoutS).toBeGreaterThanOrEqual(MIN_TIMEOUT_S);
    },
  );

  // Each look can take all of its limit on a slow runner (#500), and F-017 looks twice.
  it.each(HELD_RUNS.map((run) => [run.name, run] as const))(
    "%s: its --timeout has its looks' limit for each look at an avatar",
    (_, run) => {
      const without = runLimit({ ...run, looks: 0 });
      expect(runLimit(run).marginMs - without.marginMs).toBe((run.looks ?? 0) * MOVES_LIMIT_MS);
    },
  );

  it("looks once in F-020's first run, twice in F-017's and once in the status line check's", () => {
    expect(HELD_RUNS.map((run) => run.looks ?? 0)).toEqual([1, 0, 2, 1]);
  });

  // The scripted model ends a held stream by itself after its own limit: one shorter than a
  // check's hold ends the run while the check still expects it held (#1164). A check can hold
  // a run no longer than its --timeout, the run's limit on the gateway.
  it.each(HELD_RUNS.map((run) => [run.name, run] as const))(
    "%s: the scripted model keeps its stream open as long as the check may hold it",
    (name, run) => {
      expect(STREAM_HOLD_LIMIT_MS, `${name}'s --timeout`).toBeGreaterThanOrEqual(
        runLimit(run).timeoutS * 1000,
      );
    },
  );

  it("starts the run with that --timeout, and says once how long it was held and went on", async () => {
    let clock = 1_000_000;
    let unheld = 0;
    const given: number[] = [];
    const cli = Promise.withResolvers<string>();
    const held = startHeld(
      f020.first,
      (timeoutS) => {
        given.push(timeoutS);
        return cli.promise;
      },
      () => (unheld += 1),
      () => clock,
    );
    expect(given).toEqual([runLimit(f020.first).timeoutS]);
    clock += 812_000;
    held.release();
    expect(unheld).toBe(1);
    clock += 41_000;
    cli.resolve("{}");
    const notices: Array<[string, string]> = [];
    await held.ended(async (message, type) => notices.push([message, type]));
    const { timeoutS, cliWaitS, heldMs, releasedMs, marginMs } = runLimit(f020.first);
    expect(cliWaitS).toBe(timeoutS + CLI_PAST_TIMEOUT_S);
    expect(notices).toEqual([
      [
        `F-020's first run: held 812 s, then ended 41 s after release. The CLI waits ${cliWaitS} s: ` +
          `the flows' limits, ${heldMs / 1000} s held and ${releasedMs / 1000} s after release, ` +
          `a ${marginMs / 1000} s margin and the CLI's own 30 s.`,
        "notice",
      ],
    ]);
  });

  it("names the run that ended badly, after its notice", async () => {
    let clock = 0;
    const cli = Promise.withResolvers<string>();
    const held = startHeld(
      f020.second,
      () => cli.promise,
      () => {},
      () => clock,
    );
    clock += 300_000;
    cli.reject(new Error("openclaw agent failed: gateway timeout after 990000ms"));
    // The CLI gave up before the check let the run go.
    await Promise.resolve();
    clock += 20_000;
    held.release();
    const notices: string[] = [];
    await expect(held.ended(async (message) => notices.push(message))).rejects.toThrow(
      "F-020's second run: openclaw agent failed: gateway timeout after 990000ms",
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(
      /^F-020's second run: ended 300 s after it started, before its release\. The CLI waits /,
    );
  });
});
