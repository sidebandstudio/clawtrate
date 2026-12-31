// A failed run's page after Run now there: how the new run went, by that run's own record and never by
// the routine's latest run or chat, beside the failure it was started for.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Routine,
  type RoutineRun,
  type Task,
} from "@clawtrate/core";
import type { ScriptStep } from "@clawtrate/agents";
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { HelpProvider } from "../src/help-context.tsx";
import { ROUTINES_HOME, RoutinesView } from "../src/routines/RoutinesView.tsx";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { act, bridgeFor, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const FAILED = "Open failed run's chat";
const NEW = "Open new run's chat";
const AT = Date.UTC(2026, 11, 28, 16, 25);
const routine = {
  id: "garden",
  botId: "sol",
  name: "Garden check",
  enabled: true,
  schedule: { kind: "every", everyMs: 86_400_000, expr: null, tz: null, at: null, name: null },
  target: "isolated",
  text: "Read the soil sensor once.",
  lastStatus: "error",
  lastRunAt: AT,
  runningAt: null,
  nextRunAt: AT + 86_400_000,
} as unknown as Routine;
const failed = {
  jobId: "garden",
  runId: "run-failed",
  runAt: AT,
  status: "error",
  error: "The garden sensor is offline.",
  summary: null,
  sessionKey: "chat-failed",
  turn: "failed",
} as unknown as RoutineRun;
const ran = { lastStatus: "ok", lastRunAt: AT + 60_000, lastTurn: "done" } as const;
/** A run's chat: every one has the routine's name, so no title tells them apart. */
const chat = (key: string, at: number) =>
  ({
    ...{ key, botId: "sol", title: "Garden check", status: "done" },
    routine: { id: "garden", name: "Garden check", at },
  }) as unknown as Task;
const old = chat("chat-failed", AT);
const mine = chat("chat-new", AT + 60_000);
const theirs = chat("chat-other", AT + 61_000);

const connection = {
  ...initialState.connection,
  ...{ status: "connected" as const, engine: true as const, computer: "this Mac" },
  ...{ canOperate: true, canManage: true, gatewayId: "engine-a" },
};

/** The record of the run the press started, and of another one of the same routine. */
const record = (more: object = {}) =>
  ({
    ...{ jobId: "garden", runId: "run-new", runAt: AT + 60_000, status: "ok", turn: "done" },
    ...{ error: null, summary: "The soil is moist.", sessionKey: "chat-new" },
    ...more,
  }) as unknown as RoutineRun;
const working = { ...ran, lastTurn: "running" } as const;
const later = { ...ran, lastRunAt: AT + 120_000 } as const;

/** The failed run's page, with Run now pressed there and answered with `answer`. */
async function drawn(run = failed, held = routine) {
  // An announcement comes a frame after it is asked for: at once here.
  vi.stubGlobal("requestAnimationFrame", (frame: (at: number) => void) => (frame(0), 0));
  onTestFinished(() => void vi.unstubAllGlobals());
  let state = {
    ...initialState,
    connection,
    bots: [{ id: "sol", name: "Sol", status: "idle" }],
    tasksByBot: { sol: [old] },
    routines: { ...initialState.routines, status: "loaded", routines: [held], listedOn: 4 },
  } as unknown as ClawtrateState;
  const listeners = new Set<(state: ClawtrateState) => void>();
  const sent: BridgeCommand[] = [];
  let reply!: (result: unknown) => void;
  let read: () => Promise<unknown> = () => Promise.resolve({ runs: [run], nextOffset: null });
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => {},
    invoke: (command: BridgeCommand) => {
      if (command.type === "readRoutineRuns") return read();
      if (command.type !== "runRoutineNow") return new Promise(() => {});
      sent.push(command);
      return new Promise((resolve) => (reply = resolve));
    },
  } as unknown as ClawtrateBridge;
  const opened: unknown[][] = [];
  const focused: unknown[] = [];
  const View = () =>
    createElement(RoutinesView, {
      state: useClawtrateState(),
      owner: "engine-a",
      nav: { ...ROUTINES_HOME, routine: "garden", run },
      onNav: () => {},
      onClose: () => {},
      onOpenTask: (...args: unknown[]) => void opened.push(args),
      narrow: false,
      phone: false,
      reading: { shown: true, kept: new Set<string>(), read: () => {} },
    });
  let tree!: Renderer;
  await act(async () => {
    const view = createElement(HelpProvider, { open: () => {}, children: createElement(View) });
    tree = create(createElement(BridgeProvider, { bridge, children: view }), {
      createNodeMock: ({ props }: { props: Record<string, unknown> }) => ({
        focus: () => focused.push(props["data-testid"]),
        contains: () => false,
        querySelectorAll: () => [],
      }),
    });
  });
  const page = () => tree.root.findAll((node) => node.props["data-testid"] === "run-view")[0]!;
  const buttons = () => page().findAll((node) => node.type === "button");
  const announced = () =>
    textOf(tree.root.findAll((node) => node.props["data-testid"] === "b-announcer")[0]!);
  const press = (name: string) =>
    act(async () => {
      const found = buttons().filter((node) => textOf(node) === name);
      expect(found).toHaveLength(1);
      (found[0]!.props.onClick as () => void)();
    });
  return {
    sent,
    opened,
    focused,
    buttons,
    /** What the page says of the new run, without its button; null for nothing. */
    said: () => {
      const line = page().findAll((node) => node.props["data-testid"] === "missed-run-started")[0];
      return (line && textOf(line).replace(NEW, "")) || null;
    },
    announced,
    /** The failure the page is about, as it always was. */
    failure: () =>
      textOf(page().findAll((node) => node.props["data-testid"] === "run-summary")[0]!),
    /** What the engine's runs are from the next read on, newest first; or a read that fails. */
    runs: (...listed: RoutineRun[]) => {
      read = () => Promise.resolve({ runs: listed, nextOffset: null });
    },
    reads: (next: typeof read) => {
      read = next;
    },
    press,
    /** The page's buttons that open a chat, in the order Tab reaches them. */
    chats: () =>
      buttons()
        .map((node) => textOf(node))
        .filter((name) => name.startsWith("Open")),
    answer: (result: unknown) => act(async () => reply(result)),
    now: (tasks: Task[], next: Partial<Routine> = ran, more: Partial<ClawtrateState> = {}) =>
      act(async () => {
        state = {
          ...state,
          tasksByBot: { sol: tasks },
          routines: { ...state.routines, routines: [{ ...held, ...next } as Routine] },
          ...more,
        };
        for (const listener of listeners) listener(state);
      }),
  };
}

const started = { status: "started", runId: "run-new", sessionKey: "chat-new" };

describe("how the new run went, on a failed run's page", () => {
  /** Run now pressed and answered, with the new run at work. */
  const retried = async (answer: object = started) => {
    const page = await drawn();
    await page.press("Run now");
    page.runs(record({ turn: "running", summary: null }), failed);
    await page.answer(answer);
    await page.now([mine, old], working);
    return page;
  };

  it("#6498: the new run is said to run, then to be done, and its end is announced", async () => {
    const page = await retried();
    expect(page.said()).toBe("New run: Running");
    expect(page.announced()).not.toContain("New run");
    page.runs(record(), failed);
    await page.now([mine, old]);
    expect(page.said()).toBe("New run: Done");
    expect(page.announced()).toContain("New run: Done");
    // The failure stays as it was, each run's chat has its button, and one run was asked for.
    expect(page.failure()).toBe("The garden sensor is offline.");
    expect(page.chats()).toEqual([FAILED, NEW]);
    expect(page.sent).toHaveLength(1);
  });

  it.each<[string, object, string]>([
    [
      "failed too",
      { status: "error", error: "The hose is off.", turn: undefined },
      "Failed: The hose is off.",
    ],
    ["was stopped", { turn: "stopped" }, "Stopped"],
    [
      "was cut off",
      { status: "error", cutOff: true, error: "The laptop disconnected." },
      "The laptop disconnected.",
    ],
    [
      "was skipped",
      { status: "skipped", error: "Its last run has not finished." },
      "Skipped: Its last run has not finished.",
    ],
    ["posted no brief", { turn: "no-brief" }, "No brief posted"],
    ["waits for the person", { turn: "running", waiting: true }, "Waiting for you"],
  ])("#6498: a new run that %s says so, and starts no other", async (_, more, words) => {
    const page = await retried();
    page.runs(record(more), failed);
    await page.now([mine, old], { ...ran, lastTurn: undefined as never });
    expect(page.said()).toBe(`New run: ${words}`);
    expect(page.announced()).toContain(`New run: ${words}`);
    expect(page.failure()).toBe("The garden sensor is offline.");
    expect(page.sent).toHaveLength(1);
    expect(page.buttons().map((node) => textOf(node))).not.toContain("Run now");
  });

  it("#6498: a later run on schedule never stands in for the new one, however either went", async () => {
    const other = record({ runId: "run-other", runAt: AT + 120_000, sessionKey: "chat-other" });
    const page = await retried();
    // The schedule's next run is done, while the new one still works.
    page.runs(other, record({ turn: "running" }), failed);
    await page.now([theirs, mine, old], later);
    expect(page.said()).toBe("New run: Running");
    expect(page.announced()).not.toContain("New run");
    // The new one fails, and the later one is still the routine's last.
    page.runs(other, record({ status: "error", error: "The hose is off." }), failed);
    await page.now([theirs, mine, old], { ...later, lastRunAt: AT + 180_000 });
    expect(page.said()).toBe("New run: Failed: The hose is off.");
  });

  it("#6498: nothing is said to be done without the new run's own record", async () => {
    const other = record({ runId: "run-other", sessionKey: "chat-other" });
    // An engine that doesn't say which run it started, and a run not among those read.
    for (const answer of [{ status: "started", runId: null }, started]) {
      const page = await drawn();
      await page.press("Run now");
      page.runs(other, record({ runId: null }), failed);
      await page.answer(answer);
      await page.now([theirs, old]);
      expect(page.said()).toBeNull();
      expect(page.announced()).not.toContain("New run");
    }
  });

  it("#6498: a read that is slow or fails never makes an end of a run at work", async () => {
    const page = await retried();
    page.reads(() => new Promise(() => {}));
    await page.now([mine, old]);
    expect(page.said()).toBe("New run: Running");
    page.reads(() => Promise.reject(new Error("Not connected.")));
    await page.now([mine, old], later);
    expect(page.said()).toBeNull();
    expect(page.announced()).not.toContain("New run");
    // Read again, it says how it went, and that stays however the next read goes.
    page.runs(record(), failed);
    await page.now([mine, old], ran);
    expect(page.said()).toBe("New run: Done");
    page.reads(() => Promise.reject(new Error("Not connected.")));
    await page.now([mine, old], later);
    expect(page.said()).toBe("New run: Done");
  });

  it("#6498: in one chat, or with the new chat closed to this person, the result has no second button", async () => {
    const page = await retried({ ...started, sessionKey: "chat-failed" });
    page.runs(record({ sessionKey: "chat-failed" }), failed);
    await page.now([old]);
    expect(page.said()).toBe("New run: Done");
    expect(page.chats()).toEqual([FAILED]);
    const closed = await retried();
    closed.runs(record(), failed);
    await closed.now([old]);
    expect(closed.said()).toBe("New run: Done");
    expect(closed.chats()).toEqual([FAILED]);
  });

  /** Fern, whom Sol asked for help, and the chat that is in. */
  const withFern = (tasks: Task[]) =>
    ({
      bots: [
        { id: "sol", name: "Sol", status: "idle" },
        { id: "fern", name: "Fern", status: "idle" },
      ],
      tasksByBot: { sol: tasks, fern: [{ ...chat("chat-fern", AT), botId: "fern" }] },
    }) as unknown as Partial<ClawtrateState>;
  const asks = { turn: "running", waiting: true, summary: null };
  /** As the routine itself says it, by which its runs are read again. */
  const helped = { ...working, waitingSessionKey: "chat-fern", waitingOnHelper: true } as const;

  it.each<[string, string, Task[], string[]]>([
    ["a chat of its own", "chat-new", [mine, old], [FAILED, NEW]],
    ["the chat the failed run is in", "chat-failed", [old], [FAILED]],
  ])(
    "#6498: a new run in %s whose helper needs the person opens the helper's chat, only while it does",
    async (_, sessionKey, tasks, after) => {
      const page = await retried({ ...started, sessionKey });
      const helper = { ...asks, sessionKey, waitingSessionKey: "chat-fern" };
      page.runs(record(helper), failed);
      await page.now(tasks, helped, withFern(tasks));
      expect(page.said()).toContain("New run: Waiting for you");
      expect(page.chats()).toEqual([FAILED, "Open Fern's chat"]);
      await page.press("Open Fern's chat");
      expect(page.opened).toEqual([["fern", "chat-fern"]]);
      // Then the lead itself asks, in its own chat, and is done.
      const own = {
        ...working,
        waitingSessionKey: sessionKey,
        waitingOnHelper: undefined as never,
      };
      for (const [more, next, words] of [
        [asks, own, "Waiting for you"],
        [{}, { ...ran, waitingSessionKey: undefined as never }, "Done"],
      ] as const) {
        page.runs(record({ ...more, sessionKey }), failed);
        await page.now(tasks, next, withFern(tasks));
        expect(page.said()).toBe(`New run: ${words}`);
        expect(page.chats()).toEqual(after);
      }
      expect(page.sent).toHaveLength(1);
    },
  );

  it("#6498: a helper's chat that isn't listed is never opened as the routine's own", async () => {
    const page = await retried();
    page.runs(record({ ...asks, waitingSessionKey: "chat-fern" }), failed);
    await page.now([mine, old], helped);
    const [there] = page.buttons().filter((node) => textOf(node) === "Chat unavailable");
    expect(there?.props.disabled).toBe(true);
    expect(page.chats()).toEqual([FAILED]);
  });

  it("#6498: on a real engine, the retry's own end is told, with the first run's failure kept", async () => {
    vi.stubGlobal("requestAnimationFrame", (frame: (at: number) => void) => (frame(0), 0));
    onTestFinished(() => void vi.unstubAllGlobals());
    const failure = { kind: "other" as const, message: "The garden sensor is offline." };
    // Each run is the first turn of a chat of its own: what it plays is set before it starts.
    const turns: ScriptStep[][] = [[{ type: "end", outcome: "failed", failure }]];
    const { address, clock } = await engine(turns);
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await me.apply({
      type: "createRoutine",
      input: {
        ...{ botId, name: "Garden check", text: "Read it.", target: "isolated", delivery: "none" },
        schedule: {
          ...{ kind: "every", everyMs: 86_400_000 },
          ...{ expr: null, tz: null, at: null, name: null },
        },
      },
      key: "draft-1",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id } = made.routine;
    const { listedOn } = me.client.state.routines;
    await me.apply({ type: "runRoutineNow", id, listedOn, stamp: stamp(me.client) });
    const list = () => me.client.state.routines.routines[0];
    await until(me.client, () => list()?.lastStatus === "error");
    const read = async () => (await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs;
    const [first] = await read();
    // The retry is in the same minute.
    clock.advance(1_000);
    turns[0] = [{ type: "say", pieces: ["The soil is moist."] }];
    const View = () =>
      createElement(RoutinesView, {
        state: useClawtrateState(),
        owner: me.client.state.connection.gatewayId,
        nav: { ...ROUTINES_HOME, routine: id, run: first! },
        onNav: () => {},
        onClose: () => {},
        onOpenTask: () => {},
        narrow: false,
        phone: false,
        reading: { shown: true, kept: new Set<string>(), read: () => {} },
      });
    const view = createElement(HelpProvider, { open: () => {}, children: createElement(View) });
    let tree!: Renderer;
    await act(async () => {
      tree = create(createElement(BridgeProvider, { bridge: bridgeFor(me), children: view }));
    });
    const named = (testId: string) =>
      tree.root.findAll((node) => node.props["data-testid"] === testId)[0]!;
    const press = named("run-view")
      .findAll((node) => node.type === "button")
      .find((node) => textOf(node) === "Run now")!;
    await act(async () => (press.props.onClick as () => void)());
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(textOf(named("missed-run-started"))).toBe(`New run: Done${NEW}`);
    });
    expect(textOf(named("b-announcer"))).toContain("New run: Done");
    expect(textOf(named("run-summary"))).toBe("The garden sensor is offline.");
    expect((await read()).map(({ status }) => status).sort()).toEqual(["error", "ok"]);
  });
});
