// The runs the Simulator checks hold open on the gateway (`holdStreamCompletion`), and how long
// each may last (#1102). A held run goes on while the check's flows look at the app, then ends
// after the check releases it. Its `openclaw agent --timeout` is both the run's limit on the
// gateway and, 30 s more, how long the CLI waits for its end, so it is derived here from the
// Maestro limits of those flows. The flows are built here too, so the checks run the same steps
// their unit test (test/held-runs.test.ts) adds up.

import {
  lit,
  MOVES_LIMIT_MS,
  notSee,
  scrollTo,
  see,
  tap,
  waitFor,
  waitGone,
  type Step,
} from "./harness.ts";

/** How long Maestro 2.12.1 looks for a command's element when the command names no limit. */
export const MAESTRO_LOOKUP_MS = 17_000;
/** An allowance for Maestro's start of each flow, before its first command. */
export const FLOW_START_MS = 60_000;
/**
 * An allowance for each held run's time outside its flows: the check's wait for the gateway to
 * report the run (`until`, 60 s at most), the run's text before its hold (`#stream 20`), the
 * screen reads, screenshots and relaunches between flows, and the run's end after release.
 */
export const RUN_OWN_MS = 180_000;
/**
 * An allowance for one start of Maestro's driver in a held run: `steps` gives a driver ten minutes
 * to start on a loaded machine. Its retry isn't counted: a second start in one held run is beyond
 * what a run should wait for, and the check then fails by its steps.
 */
export const DRIVER_START_MS = 10 * 60_000;
/** How much longer than `--timeout` OpenClaw's CLI waits for the run's end (990 s for 960). */
export const CLI_PAST_TIMEOUT_S = 30;
/** No run's `--timeout` is shorter than this, the one every check used before, as its margin is. */
export const MIN_TIMEOUT_S = 960;

/** Maestro flows, each by the name `steps` runs it under. */
export type Flows = Readonly<Record<string, Step[]>>;

/**
 * A run a check holds open: which one it is, its flows while held, its flows after release, and how
 * many times the check looks at its bot's avatar while it is held (`moves`).
 */
export type HeldRun = { name: string; held: Flows; released: Flows; looks?: number };

/** The longest a command may take: its own limit, its inner flow's, or Maestro's lookup limit. */
function commandLimitMs(command: Step): number {
  const args = typeof command === "string" ? undefined : Object.values(command)[0];
  const { timeout, commands } = (args ?? {}) as { timeout?: unknown; commands?: Step[] };
  if (commands) return commands.reduce((sum, inner) => sum + commandLimitMs(inner), 0);
  return typeof timeout === "number" ? timeout : MAESTRO_LOOKUP_MS;
}

/** The longest some flows may take: their commands' limits, added up. */
export function flowsLimitMs(flows: Flows): number {
  return Object.values(flows)
    .flat()
    .reduce((sum, command) => sum + commandLimitMs(command), 0);
}

/**
 * A held run's `--timeout`: its flows' limits while held and after release, and the margin, one
 * `FLOW_START_MS` for each flow, `MOVES_LIMIT_MS` for each look, `RUN_OWN_MS` and one
 * `DRIVER_START_MS`, never less than `MIN_TIMEOUT_S`. `neededS` is the part of it that is derived, and `cliWaitS` how long the CLI
 * waits.
 */
export function runLimit(run: HeldRun) {
  const heldMs = flowsLimitMs(run.held);
  const releasedMs = flowsLimitMs(run.released);
  const flows = Object.keys(run.held).length + Object.keys(run.released).length;
  const looksMs = (run.looks ?? 0) * MOVES_LIMIT_MS;
  const marginMs = flows * FLOW_START_MS + looksMs + RUN_OWN_MS + DRIVER_START_MS;
  const neededS = Math.ceil((heldMs + releasedMs + marginMs) / 1000);
  const timeoutS = Math.max(neededS, MIN_TIMEOUT_S);
  return {
    heldMs,
    releasedMs,
    marginMs,
    neededS,
    timeoutS,
    cliWaitS: timeoutS + CLI_PAST_TIMEOUT_S,
  };
}

type Annotate = (message: string, type: "notice") => Promise<unknown>;

const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;

/**
 * Start `run` with `start`, which is given its `--timeout` and resolves when the run has ended.
 * `release` lifts the hold through `unhold`. `ended` waits for the run's end, then adds one notice
 * naming the run, with how long it was held, how long it went on after release and how long the
 * CLI waits, and throws, naming the run, when the run ended badly or the CLI stopped waiting.
 */
export function startHeld(
  run: HeldRun,
  start: (timeoutS: number) => Promise<unknown>,
  unhold: () => void,
  now: () => number = Date.now,
) {
  const limit = runLimit(run);
  const startedAt = now();
  let releasedAt: number | undefined;
  let endedAt = startedAt;
  const finished = start(limit.timeoutS).finally(() => (endedAt = now()));
  finished.catch(() => {}); // Awaited by `ended`, after the checks, even if it fails early.
  return {
    release() {
      unhold();
      releasedAt ??= now();
    },
    async ended(annotate: Annotate) {
      const failure = await finished.then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
      );
      const lasted =
        releasedAt === undefined || endedAt < releasedAt
          ? `ended ${seconds(endedAt - startedAt)} after it started, before its release`
          : `held ${seconds(releasedAt - startedAt)}, then ended ${seconds(endedAt - releasedAt)} after release`;
      await annotate(
        `${run.name}: ${lasted}. The CLI waits ${limit.cliWaitS} s: the flows' limits, ` +
          `${seconds(limit.heldMs)} held and ${seconds(limit.releasedMs)} after release, ` +
          `a ${seconds(limit.marginMs)} margin` +
          (limit.timeoutS > limit.neededS ? `, ${MIN_TIMEOUT_S} s at least,` : "") +
          ` and the CLI's own ${CLI_PAST_TIMEOUT_S} s.`,
        "notice",
      );
      if (failure) throw new Error(`${run.name}: ${failure.message}`, { cause: failure });
    },
  };
}

/** F-020's two runs in its task `key`, titled `title`: the second is held while the app quits. */
export function f020Runs(key: string, title: string) {
  const task = `task-${lit(key)}`;
  return {
    first: {
      name: "F-020's first run",
      looks: 1,
      held: {
        working: [
          waitFor({ id: "bot-marlow", text: "Marlow, working, .*" }, 90_000),
          see({ id: "state-working", childOf: { id: "bot-marlow" } }),
          see({ id: "avatar-working", childOf: { id: "bot-marlow" } }),
          see({ id: "bot-time-marlow", text: "now" }),
        ],
        "open-run": [
          tap({ id: "bot-marlow" }),
          waitFor({ id: task, text: `${lit(title)}, working` }, 30_000),
          see({ id: "state-working", childOf: { id: task } }),
          tap({ id: task }),
          // The task opens at its start, the streaming reply already longer than the
          // screen: its text is there, and Jump to latest carries the run's phrase.
          waitFor("Here is a long answer, streamed slowly\\..*", 60_000),
          // Text streams with no tool call: the bot is writing, not thinking.
          waitFor({ id: "jump-to-latest", text: "Writing\\. Jump to latest" }, 60_000),
          tap({ id: "jump-to-latest" }),
          waitFor({ id: "running-text", text: "Writing" }, 30_000),
          see({ id: "running-dot-live" }),
        ],
        "disconnect-during-run": [
          tap({ id: "back" }),
          waitFor({ id: task }, 20_000),
          tap({ id: "back" }),
          waitFor({ id: "home" }, 20_000),
          tap({ id: "settings-button" }),
          waitFor({ id: "settings" }, 20_000),
          tap({ id: "disconnect" }),
          waitFor({ id: "gateway-state-text", text: "Disconnected" }, 30_000),
          tap({ id: "settings-close" }),
          waitFor({ id: "home" }, 20_000),
          notSee({ id: "connection-dot-connected" }),
          see({ id: "connection-dot-disconnected" }),
          tap({ id: "bot-marlow" }),
          waitFor({ id: task }, 30_000),
          tap({ id: task }),
          // Reopened offline, nothing is loaded; the line still says what was last seen.
          waitFor({ id: "running-text", text: "Disconnected\\. Last seen .*" }, 30_000),
          see({ id: "running-dot-off" }),
          notSee({ id: "running-dot-live" }),
          see({ id: "status-strip-text", text: "Disconnected.*" }),
        ],
        "reconnect-during-run": [
          tap({ id: "status-strip-action", text: "Reconnect" }),
          waitGone({ id: "status-strip" }, 120_000),
          // The restored transcript puts the live indicator after the reply, below the fold.
          scrollTo({ id: "running-dot-live" }, "DOWN"),
        ],
      },
      released: {
        "run-finished": [
          waitGone({ id: "running" }, 240_000),
          // The reply's history has landed.
          {
            scrollUntilVisible: {
              element: { text: "Here is a long answer, streamed slowly\\..*" },
              direction: "UP",
              timeout: 60_000,
            },
          },
        ],
      },
    },
    second: {
      name: "F-020's second run",
      held: {
        reopened: [
          waitFor({ id: "bot-marlow", text: "Marlow, working, .*" }, 90_000),
          tap({ id: "bot-marlow" }),
          waitFor({ id: task, text: `${lit(title)}, working` }, 30_000),
          tap({ id: task }),
          {
            scrollUntilVisible: { element: { id: "running" }, direction: "DOWN", timeout: 60_000 },
          },
        ],
      },
      released: {
        "reopened-run-finished": [
          waitGone({ id: "running" }, 300_000),
          tap({ id: "back" }),
          waitFor({ id: task }),
          notSee({ id: task, text: `${lit(title)}, working` }),
          tap({ id: "back" }),
          waitFor({ id: "home" }),
        ],
      },
    },
  } satisfies Record<string, HeldRun>;
}

/** Pip working on Home, as F-017 sees it before it looks at the avatar. */
const PIP_WORKING: Step[] = [
  waitFor({ id: "bot-pip", text: `${lit("Pip (avatar check)")}, working, .*` }, 90_000),
  see({ id: "avatar-working", childOf: { id: "bot-pip" } }),
];

/** F-017's run of Pip's, held while its avatar moves, then while Reduce Motion holds it still. */
export const F017_RUN = {
  name: "F-017's run",
  held: { "avatar-moving": PIP_WORKING, "avatar-still": PIP_WORKING },
  released: {},
  looks: 2,
} satisfies HeldRun;
