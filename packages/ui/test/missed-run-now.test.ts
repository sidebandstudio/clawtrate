// Run now on the line of a routine's missed run: on its newest one, until it has run, for who may
// run it, and once however often it is pressed.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type MissedRun,
  type Routine,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { MissedRunLine } from "../src/EngineLine.tsx";
import { runsMissed } from "../src/routines/RunMissed.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const missed = (day: number, routineId = "brief"): MissedRun => ({
  kind: "routine-missed",
  routineId,
  name: "Morning brief",
  dueAt: Date.UTC(2026, 11, day, 7, 30),
  timeZone: "UTC",
  wallAt: null,
});
const GUARD = "a".repeat(64);
const first = missed(12);
const last = missed(14);
const items = [first, last, missed(15, "backups")].map((missedRun, at) => ({
  id: `m${at}`,
  missedRun,
})) as unknown as Transcript["items"];
const routine = {
  id: "brief",
  botId: "ada",
  name: "Morning brief",
  text: "Write my brief.",
  textCut: false,
  target: "isolated",
  enabled: true,
  schedule: { kind: "cron", expr: "0 8 * * *", tz: null, everyMs: null, at: null, name: null },
  lastStatus: "skipped",
  lastSkip: "missed",
  runningAt: null,
} as unknown as Routine;
const connection = {
  ...initialState.connection,
  ...{ status: "connected" as const, engine: true as const, computer: "this Mac" },
  ...{ canOperate: true, canManage: true, gatewayId: "engine-a" },
};
const here = { taskKey: "chat-1", items };
/** A chat a run of the routine made. */
const chat = (key: string, at: number) =>
  ({ key, botId: "ada", routine: { id: "brief", name: "Morning brief", at } }) as unknown as Task;

/** The newest line drawn, its presses as sent, and an answer for them. */
async function drawn(
  held: Routine = routine,
  line = last,
  accounts: Partial<ClawtrateState["accounts"]> = {},
  more: Partial<ClawtrateState> = {},
  text?: string,
) {
  let state = {
    ...initialState,
    connection,
    routines: { ...initialState.routines, routines: [held], listedOn: 4 },
    accounts: { ...initialState.accounts, ...accounts },
    ...more,
  } as ClawtrateState;
  const sent: BridgeCommand[] = [];
  const listeners = new Set<(state: ClawtrateState) => void>();
  let answer!: (result: unknown) => void;
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invoke: (command: BridgeCommand) => {
      // Its review (missed-run-review.test.ts): the routine as listed.
      if (command.type === "readRoutine")
        return Promise.resolve({ ...state.routines.routines[0], runGuard: GUARD });
      sent.push(command);
      return new Promise((resolve) => (answer = resolve));
    },
  } as unknown as ClawtrateBridge;
  const opened: string[] = [];
  const env = {
    ...{ connection, connected: true, taskKey: "chat-1" },
    transcript: { items: line === last ? items : [{ id: "m", missedRun: line }] },
    openTask: (_: string, key: string) => void opened.push(key),
  } as unknown as CardEnv;
  const said: string[] = [];
  const focused: unknown[] = [];
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(CardEnvContext.Provider, {
          value: env,
          children: createElement(MissedRunLine, {
            line,
            ...(text !== undefined && { text }),
            announce: (text: string) => void said.push(text),
          }),
        }),
      }),
      {
        createNodeMock: ({ props }: { props: Record<string, unknown> }) => ({
          focus: () => focused.push(props["data-testid"]),
          querySelector: () => null,
        }),
      },
    );
  });
  const button = () => tree.root.findAll((node) => node.type === "button")[0];
  return {
    sent,
    said,
    opened,
    focused,
    button,
    words: () => tree.root.findAll((node) => node.type === "p").map((node) => textOf(node)),
    press: () =>
      act(async () => (button()!.props.onClick as (event: object) => void)({ detail: 1 })),
    /** What the engine lists after: the routine as it is now, and its bot's chats. */
    now: (next: { [K in keyof Routine]?: Routine[K] | undefined }, tasks: Task[] = []) =>
      act(async () => {
        const routines = [{ ...held, ...next } as Routine];
        state = {
          ...state,
          routines: { ...state.routines, routines },
          tasksByBot: { ada: tasks },
        };
        for (const listener of listeners) listener(state);
      }),
    answer: (result: unknown) => act(async () => answer(result)),
  };
}

describe("Run now on a missed run's line", () => {
  it("#5255: stands on the routine's newest missed line alone", () => {
    expect(runsMissed(last, here, [routine], [], connection)).toBe(routine);
    expect(runsMissed(first, here, [routine], [], connection)).toBeNull();
  });

  it.each([
    ["the routine is gone", [], connection],
    ["it is another person's", [{ ...routine, cantReword: true as const }], connection],
    ["it has run since", [{ ...routine, lastStatus: "ok" as const }], connection],
    ["it failed since", [{ ...routine, lastStatus: "error" as const }], connection],
    ["it runs now", [{ ...routine, runningAt: 1 }], connection],
    ["its last run still works", [{ ...routine, lastTurn: "running" as const }], connection],
    [
      "it was skipped at its bot's limit since",
      [{ ...routine, lastSkip: "run-limit" as const }],
      connection,
    ],
    ["it was skipped while busy since", [{ ...routine, lastSkip: "busy" as const }], connection],
    ["the person may not run routines", [routine], { ...connection, canManage: false }],
  ])("#5255: isn't offered once %s", (_, routines, on) => {
    expect(runsMissed(last, here, routines, [], on)).toBeNull();
  });

  it("#5255: of two chats with a missed line, only the later one's offers the run", () => {
    // Missed on the 12th in a chat of its own; it ran on the 13th in another, missed there after.
    const earlier = chat("chat-12", Date.UTC(2026, 11, 12, 9));
    const later = chat("chat-13", Date.UTC(2026, 11, 13, 7, 30));
    const tasks = [later, earlier];
    const alone = (missedRun: MissedRun) =>
      [{ id: "m", missedRun }] as unknown as Transcript["items"];
    const offered = (line: MissedRun, taskKey: string) =>
      runsMissed(line, { taskKey, items: alone(line) }, [routine], tasks, connection);
    expect(offered(first, "chat-12")).toBeNull();
    expect(offered(last, "chat-13")).toBe(routine);
  });

  it("#5255: runs the routine as Run now in Routines does, once, and goes as it runs", async () => {
    const line = await drawn();
    expect(textOf(line.button()!)).toBe("Run now");
    await line.press();
    expect(line.sent).toEqual([
      {
        type: "runRoutineNow",
        id: "brief",
        listedOn: 4,
        stamp: { gatewayId: "engine-a", target: connection.target },
        runGuard: GUARD,
      },
    ]);
    // On its way: a second press has nothing to press.
    expect(line.button()!.props.disabled).toBe(true);
    expect(line.words()).toContain("Starting…");
    await line.answer({ status: "started", runId: null });
    expect(line.button()).toBeUndefined();
    expect(line.said).toContain("Queued Morning brief for ada");
  });

  it("#5255: a run that started is said under the line, with the way to its own chat", async () => {
    const line = await drawn();
    const old = chat("chat-1", 1);
    await line.now({}, [old]);
    await line.press();
    // The button goes with the run, so the line under it has the focus from the press on.
    expect(line.focused).toEqual(["missed-run-note"]);
    await line.answer({ status: "started", runId: "run-2", sessionKey: "chat-2" });
    expect(line.words().at(-1)).toBe("Queued Morning brief");
    const ran = { lastStatus: "ok" as const, lastSkip: undefined, lastTurn: "running" as const };
    await line.now(ran, [chat("chat-2", 2), old]);
    expect(line.words().at(-1)).toBe("Running Morning briefOpen chat");
    await line.press();
    expect(line.opened).toEqual(["chat-2"]);
    // Over: no word of a run under way is left, and the chat still opens.
    await line.now({ ...ran, lastTurn: "done" }, [chat("chat-2", 2), old]);
    expect(line.words().at(-1)).toBe("Open chat");
    expect(line.focused).toEqual(["missed-run-note"]);
  });

  it("#5255: a run that goes to this same chat offers no way to it", async () => {
    const line = await drawn({ ...routine, target: "other", sharedSessionKey: "chat-1" });
    await line.press();
    await line.answer({ status: "started", runId: "run-2", sessionKey: "chat-1" });
    const here = [chat("chat-1", 1)];
    await line.now({ lastStatus: "ok", lastSkip: undefined, lastTurn: "running" }, here);
    expect(line.words().at(-1)).toBe("Running Morning brief");
    expect(line.button()).toBeUndefined();
    // One that hasn't begun says what it waits for (#6700).
    const waits = { waitsOn: "answer" as const, waitsIn: "Shelf counts" };
    await line.now({ lastStatus: "ok", lastSkip: undefined, lastTurn: "running", ...waits });
    expect(line.words().at(-1)).toBe("Waiting for your answer in “Shelf counts”");
    // Over: only the missed line stays.
    await line.now({ lastStatus: "ok", lastSkip: undefined, lastTurn: "done" }, here);
    expect(line.words()).toHaveLength(1);
  });

  it("#5255: a run that didn't start says why under the line, and can be tried again", async () => {
    const line = await drawn();
    await line.press();
    await line.answer({ status: "refused", error: "Ada has no subscription." });
    expect(line.words()).toContain("Couldn't start a run: Ada has no subscription.");
    // Its review first (#6501), then Run now again.
    expect(textOf(line.button()!)).toBe("Review");
    await line.press();
    expect(textOf(line.button()!)).toBe("Run now");
    expect(line.button()!.props.disabled).toBe(false);
  });

  it("#6700: Run now in chat follows the queued report until it actually starts", async () => {
    const line = await drawn();
    await line.press();
    const busy = { lastTurn: "running", lastSkip: "busy" } as const;
    await line.now({ ...busy, waitsOn: "work", waitsIn: "Shelf counts" });
    await line.answer({ status: "already-running" });
    expect(line.words().at(-1)).toBe("Waiting for earlier work in “Shelf counts”");
    await line.now({ ...busy, waitsOn: "approval" });
    expect(line.words().at(-1)).toBe("Waiting for your approval in its chat");
    await line.now(busy);
    expect(line.words().at(-1)).toBe("Already running");
    expect(line.sent.filter(({ type }) => type === "runRoutineNow")).toHaveLength(1);
    expect(line.opened).toEqual([]);
    expect(line.said).toEqual([]);
  });

  it("#6426: a press that finds it already running says so, and opens no run", async () => {
    const line = await drawn();
    await line.press();
    await line.answer({ status: "already-running" });
    expect(line.words()).toContain("Already running");
    expect(textOf(line.button()!)).toBe("Review");
    await line.press();
    expect(textOf(line.button()!)).toBe("Run now");
    expect(line.sent).toHaveLength(1);
    expect(line.opened).toEqual([]);
    expect(line.button()!.props.disabled).toBe(false);
    expect(line.said).toEqual([]);
  });

  it("#5255: a paused routine runs once, and stays paused", async () => {
    const line = await drawn({ ...routine, enabled: false });
    expect(textOf(line.button()!)).toBe("Run once now");
    await line.press();
    expect(line.words()).toContain("Starting a run. It stays paused.");
  });
});

describe("Run now on the line of a one-time run whose computer wasn't connected", () => {
  const line: MissedRun = { ...last, kind: "routine-away" };
  const once: Routine = {
    ...routine,
    ...{ enabled: false, lastSkip: "away" },
    schedule: { kind: "at", expr: null, tz: null, everyMs: null, at: null, name: null } as never,
  };
  const text = "“Morning brief” didn't run: Studio wasn't connected.";

  it("#9532: says it in the engine's words, which name that computer, and runs it on a press", async () => {
    const drew = await drawn(once, line, {}, {}, text);
    expect(drew.words()[0]).toBe(text);
    await drew.press();
    expect(drew.sent).toMatchObject([{ type: "runRoutineNow", id: "brief" }]);
  });

  it("#9532: isn't offered once it ran, or for another kind of skip", () => {
    const items = [{ id: "m", missedRun: line }] as unknown as Transcript["items"];
    const offered = (held: Routine, on = line) =>
      runsMissed(on, { taskKey: "chat-1", items }, [held], [], connection);
    expect(offered(once)).toBe(once);
    expect(offered({ ...once, lastStatus: "ok" })).toBeNull();
    expect(offered({ ...once, lastSkip: "missed" })).toBeNull();
    // Nor does a skip for it bring back the button of an older missed line.
    expect(runsMissed(last, here, [{ ...routine, lastSkip: "away" }], [], connection)).toBeNull();
  });
});

describe("Run now on the line of a run the plan was used up for", () => {
  const now = new Date(2026, 11, 14, 15, 0).getTime();
  const until = new Date(2026, 11, 14, 16, 20).getTime();
  const plan = { id: "work", name: "Claude Code", until };
  const line: MissedRun = { ...last, kind: "routine-plan-out", plan };
  const skipped: Routine = { ...routine, lastSkip: "plan-out" };
  const account = (more: object) =>
    ({ ...{ id: "claude:work", subscription: "work" }, provider: "claude", ...more }) as never;
  const onPlan = (out?: { until: number | null; skips?: true }) => ({
    accounts: [account({ label: "Work", ...(out && { out }) })],
    bindings: [{ botId: "ada", account: "claude:work" }] as never,
  });

  it("#5276: says until when, and has the button only once the reset has passed", async () => {
    vi.useFakeTimers({ now });
    onTestFinished(() => void vi.useRealTimers());
    const drew = await drawn(skipped, line, onPlan({ until, skips: true }));
    expect(drew.words()[0]).toMatch(
      /^“Morning brief” didn't run today: Claude Code\s·\sWork is used up until 4:20\sPM\.$/u,
    );
    expect(drew.button()).toBeUndefined();
    await act(async () => void vi.advanceTimersByTime(until - now - 1_000));
    expect(drew.button()).toBeUndefined();
    await act(async () => void vi.advanceTimersByTime(1_000));
    expect(textOf(drew.button()!)).toBe("Run now");
    expect(drew.words()[0]).toMatch(/Work was used up until 4:20\sPM\./u);
    // Read a day later, the clock is still that day's.
    await act(async () => void vi.advanceTimersByTime(24 * 60 * 60_000));
    expect(drew.words()[0]).toMatch(/didn't run yesterday: .* until 4:20\sPM\./u);
  });

  it("#5276: offers it at once where the engine would run it, whatever the plan's mark", async () => {
    vi.useFakeTimers({ now });
    onTestFinished(() => void vi.useRealTimers());
    const out = onPlan({ until, skips: true });
    const moved = { ...out, bindings: [{ botId: "ada", account: "codex:codex" }] as never };
    // On another plan, back, or marked while its routines run.
    for (const accounts of [moved, onPlan(), onPlan({ until })]) {
      expect((await drawn(skipped, line, accounts)).button()).toBeDefined();
    }
    expect((await drawn(skipped, line, onPlan({ until }))).words()[0]).toContain("was used up");
    // A bot that works on another computer runs on that computer's plan.
    const away = { bots: [{ id: "ada", name: "Ada", worksOn: "m1" }] } as never;
    expect((await drawn(skipped, line, out, away)).button()).toBeDefined();
  });

  it("#5276: stands on the newest line of either kind, whichever of them came last", () => {
    const later = { ...last, dueAt: last.dueAt! + 1 };
    const items = [
      { id: "m1", missedRun: line },
      { id: "m2", missedRun: later },
    ] as never;
    const offered = (on: MissedRun, held: Routine) =>
      runsMissed(on, { taskKey: "chat-1", items }, [held], [], connection);
    // Skipped for the plan again after a missed run, which leaves no second line of the plan's.
    for (const held of [routine, skipped]) {
      expect(offered(later, held)).toBe(held);
      expect(offered(line, held)).toBeNull();
    }
  });

  it("#5276: isn't offered once the routine was skipped for another reason, or ran", () => {
    const here = { taskKey: "chat-1", items: [{ id: "m", missedRun: line }] as never };
    const offered = (held: Routine) => runsMissed(line, here, [held], [], connection);
    expect(offered(skipped)).toBe(skipped);
    expect(offered({ ...skipped, lastSkip: "run-limit" })).toBeNull();
    expect(offered({ ...skipped, lastStatus: "ok" })).toBeNull();
  });
});
