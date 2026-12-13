// F-020's first open of its task when the gateway is slow to send the task's history (#843). The
// app gives the gateway 60 s to answer `chat.history`, then says it could not load the task, with
// Try again. The check taps Try again once and goes on; a second failure fails. On CI the history
// almost always loads at once, so the other paths are proven here, against a stand-in for the
// Maestro commands F-020's steps use and for the chat they look at.

import { describe, expect, it } from "vitest";
import { CONVERSATION_WORDS as W } from "../src/presentation/conversation-words.ts";
import { lit, type Step } from "../simulator/harness.ts";
import {
  f020Runs,
  flowsLimitMs,
  LOAD_WAIT_MS,
  LOADED_AGAIN,
  loadOrTryAgain,
  MAESTRO_LOOKUP_MS,
  runLimit,
  triedAgain,
  TRY_AGAIN_FLOW,
} from "../simulator/held-runs.ts";

const KEY = "agent:marlow:ios-anything-new-3b02";
const TASK = `task-${lit(KEY)}`;
const SHOWN = "Here is a long answer, streamed slowly\\..*";
const f020 = f020Runs(KEY, "Anything new 3b02");
/** F-020's first open, from the tap on its task to the wait for the run's text it always had. */
const OPEN = (() => {
  const flow = f020.first.held["open-run"];
  const from = flow.findIndex(
    (step) => JSON.stringify(step) === JSON.stringify({ tapOn: { id: TASK } }),
  );
  return flow.slice(from, from + 4);
})();

/** One load of the task's history: whether the gateway answers in time, and when it settles. */
type Load = { loads: boolean; ms: number };
/** Past the app's 60 s for `chat.history`, the chat says it could not load the task. */
const TIMED_OUT: Load = { loads: false, ms: 61_000 };

/**
 * How the chat looks while the load Try again asked for is under way: main's chat shows it loading;
 * with #1179 it keeps the failure, Try again reading "Retrying…", until the load settles.
 */
type Retrying = "loading" | "keeps the failure";

class Failed extends Error {}

/**
 * Run `steps` as Maestro does, on a clock, against a chat whose loads go as `loads` say: the tap
 * on the task starts the first, and each tap on Try again the next. A wait passes once what it
 * waits for shows, and fails the steps otherwise unless it is optional. The output is Maestro's
 * plain-text log: each command that ran named by its label, or what it does, as "<name>... <status>".
 */
function run(steps: Step[], loads: Load[], retrying: Retrying = "loading") {
  let clock = 0;
  let load = -1;
  let startedAt = 0;
  let taps = 0;
  const lines: string[] = [];
  const screen = (at: number): Array<{ id?: string; text: string }> => {
    if (load < 0) return [{ id: TASK, text: "Anything new 3b02, working" }];
    const { loads: ok, ms } = loads[load]!;
    const failure = (pending: boolean) => [
      { text: W.loadFailed },
      { text: "gateway request timed out after 60000ms: chat.history" },
      { id: "chat-try-again", text: pending ? "Retrying…" : W.tryAgain },
    ];
    if (at < startedAt + ms)
      return load > 0 && retrying === "keeps the failure"
        ? failure(true)
        : [{ id: "chat-loading", text: W.loading }];
    return ok ? [{ text: "Here is a long answer, streamed slowly. It goes on." }] : failure(false);
  };
  const full = (pattern: string, value: string) => new RegExp(`^(?:${pattern})$`).test(value);
  const shows = (selector: unknown, at: number) =>
    screen(at).some((element) => {
      if (typeof selector === "string") return full(selector, element.text);
      const { id, text } = selector as { id?: string; text?: string };
      return (
        (id === undefined || (element.id !== undefined && full(id, element.id))) &&
        (text === undefined || full(text, element.text))
      );
    });
  const each = (commands: Step[], pad: string): void => {
    for (const command of commands) {
      if (typeof command === "string") throw new Error(`Unexpected command ${command}`);
      const [name, args] = Object.entries(command)[0] as [string, Record<string, unknown>];
      const label = args.label as string | undefined;
      if (name === "tapOn") {
        const { label: _, ...where } = args;
        const named = `${pad}${label ?? `Tap on ${JSON.stringify(where)}`}...`;
        if (!shows(where, clock)) throw new Failed(`${named} FAILED`);
        lines.push(`${named} COMPLETED`);
        if (where.id === TASK || where.id === "chat-try-again") {
          if (where.id === "chat-try-again") taps += 1;
          load += 1;
          startedAt = clock;
        }
      } else if (name === "extendedWaitUntil") {
        const { visible, timeout, optional } = args as {
          visible: unknown;
          timeout?: number;
          optional?: boolean;
        };
        if (typeof timeout !== "number") throw new Error("A wait with no limit");
        const named = `${pad}${label ?? `Assert that ${JSON.stringify(visible)} is visible`}...`;
        // The screen changes only when a load settles.
        const settles = load < 0 ? [] : [startedAt + loads[load]!.ms];
        const at = [clock, ...settles].find(
          (t) => t >= clock && t <= clock + timeout && shows(visible, t),
        );
        if (at === undefined && !optional) throw new Failed(`${named} FAILED`);
        clock = at ?? clock + timeout;
        lines.push(`${named} ${at === undefined ? "WARNED" : "COMPLETED"}`);
      } else if (name === "runFlow") {
        const flow = args as { when: { visible: unknown }; commands: Step[] };
        const named = `${pad}${label ?? `Run flow when ${JSON.stringify(flow.when.visible)} is visible`}...`;
        if (!shows(flow.when.visible, clock)) {
          lines.push(`${named} SKIPPED`);
          continue;
        }
        lines.push(named);
        each(flow.commands, `${pad}  `);
        lines.push(`${named} COMPLETED`);
      } else throw new Error(`Unexpected command ${name}`);
    }
  };
  try {
    each(steps, "");
    return { passed: true, taps, clock, output: `${lines.join("\n")}\n` };
  } catch (error) {
    if (!(error instanceof Failed)) throw error;
    return { passed: false, taps, clock, output: `${lines.join("\n")}\n${error.message}` };
  }
}

describe("F-020: the first open of a task whose history comes late", () => {
  it("opens at once with no tap and no notice when the history comes in time", () => {
    for (const ms of [2_000, 59_000]) {
      const ran = run(OPEN, [{ loads: true, ms }]);
      expect(ran).toMatchObject({ passed: true, taps: 0 });
      expect(ran.output).toContain(`${TRY_AGAIN_FLOW}... SKIPPED`);
      expect(triedAgain(ran.output)).toBeNull();
    }
  });

  it.each<Retrying>(["loading", "keeps the failure"])(
    "taps Try again once after the app's 60 s, goes on to the run's text and says so (meanwhile the chat %s)",
    (retrying) => {
      const ran = run(OPEN, [TIMED_OUT, { loads: true, ms: 20_000 }], retrying);
      expect(ran).toMatchObject({ passed: true, taps: 1, clock: 81_000 });
      expect(triedAgain(ran.output)).toEqual({
        message:
          "F-020's first open: the task could not load in time, and one tap on Try again loaded it",
        type: "notice",
      });
    },
  );

  it.each<Retrying>(["loading", "keeps the failure"])(
    "fails on a second failure to load, after one tap (meanwhile the chat %s)",
    (retrying) => {
      const ran = run(OPEN, [TIMED_OUT, TIMED_OUT, { loads: true, ms: 1_000 }], retrying);
      expect(ran).toMatchObject({ passed: false, taps: 1 });
      expect(ran.output.trimEnd().split("\n").at(-1)).toBe(`  ${LOADED_AGAIN}... FAILED`);
    },
  );

  it("waits for the second load as long as for the first, within a bound", () => {
    expect(run(OPEN, [TIMED_OUT, { loads: true, ms: 85_000 }])).toMatchObject({
      passed: true,
      taps: 1,
    });
    const waits = JSON.stringify(loadOrTryAgain(SHOWN)).match(/"timeout":\d+/g);
    expect(waits).toEqual([`"timeout":${LOAD_WAIT_MS}`, `"timeout":${LOAD_WAIT_MS}`]);
  });

  it("warns when Maestro's output doesn't say whether it tapped", () => {
    expect(triedAgain("Tap on id: chat-try-again... COMPLETED\n")).toEqual({
      message: "Maestro's output didn't say whether F-020's first open needed Try again",
      type: "warning",
    });
  });

  it("counts its waits and its tap in F-020's first run's --timeout", () => {
    const added = loadOrTryAgain(SHOWN);
    expect(flowsLimitMs({ open: added })).toBe(2 * LOAD_WAIT_MS + MAESTRO_LOOKUP_MS);
    const flow = f020.first.held["open-run"];
    const without = {
      ...f020.first,
      held: {
        ...f020.first.held,
        "open-run": flow.filter(
          (step) => !added.some((a) => JSON.stringify(a) === JSON.stringify(step)),
        ),
      },
    };
    expect(without.held["open-run"]).toHaveLength(flow.length - added.length);
    expect(runLimit(f020.first).neededS - runLimit(without).neededS).toBe(
      (2 * LOAD_WAIT_MS + MAESTRO_LOOKUP_MS) / 1000,
    );
  });
});
