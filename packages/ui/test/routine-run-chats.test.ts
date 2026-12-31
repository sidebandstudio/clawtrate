// A failed run's page after Run now there: the way to the failed run's chat and the way to the new
// run's, each named for the run it opens, and by the engine's answer, never by a title or by which
// chat came last.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Routine,
  type RoutineRun,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { HelpProvider } from "../src/help-context.tsx";
import { ROUTINES_HOME, RoutinesView } from "../src/routines/RoutinesView.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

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

/** The failed run's page, with Run now pressed there and answered with `answer`. */
async function drawn(run = failed, held = routine) {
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
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => {},
    invoke: (command: BridgeCommand) => {
      if (command.type === "readRoutineRuns")
        return Promise.resolve({ runs: [run], nextOffset: null });
      if (command.type !== "runRoutineNow") return new Promise(() => {});
      sent.push(command);
      return new Promise((resolve) => (reply = resolve));
    },
  } as unknown as ClawtrateBridge;
  const opened: unknown[][] = [];
  const focused: unknown[] = [];
  const helped: unknown[] = [];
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
    const view = createElement(HelpProvider, {
      open: (subject) => void helped.push(subject),
      children: createElement(View),
    });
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
  /** What lays its children out in a wrapping row with one gap (`.b-actions`). */
  const rows = () =>
    page().findAll(
      ({ type, props }) =>
        typeof type === "string" && String(props.className).split(" ").includes("b-actions"),
    );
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
    helped,
    buttons,
    rows,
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

describe("a failed run's page after Run now", () => {
  it("#6498: each button names the run whose chat it opens, and opens that one", async () => {
    const page = await drawn();
    expect(page.chats()).toEqual([FAILED]);
    await page.press("Run now");
    await page.answer(started);
    await page.now([mine, old]);
    expect(page.chats()).toEqual([FAILED, NEW]);
    // The name read aloud is the one on the button.
    for (const node of page.buttons().filter((each) => textOf(each).startsWith("Open")))
      expect(node.props["aria-label"]).toBeUndefined();
    await page.press(FAILED);
    await page.press(NEW);
    // The chat alone: no words go with it, so a draft waiting there stays as it is.
    expect(page.opened).toEqual([
      ["sol", "chat-failed"],
      ["sol", "chat-new"],
    ]);
    expect(page.sent).toHaveLength(1);
  });

  it("#6498: another run's chat with the same title never stands in for the new run's", async () => {
    const page = await drawn();
    await page.press("Run now");
    await page.answer(started);
    // Another device's run is listed first, and alone until this one's chat is.
    await page.now([theirs, old]);
    expect(page.chats()).toEqual([FAILED]);
    await page.now([theirs, mine, old]);
    await page.press(NEW);
    expect(page.opened).toEqual([["sol", "chat-new"]]);
  });

  it("#6498: one button stands when both runs are in the same chat", async () => {
    const page = await drawn(failed, { ...routine, target: "other", sharedSessionKey: old.key });
    await page.press("Run now");
    await page.answer({ ...started, sessionKey: "chat-failed" });
    await page.now([theirs, old]);
    expect(page.chats()).toEqual([FAILED]);
  });

  it("#6498: an engine that doesn't say which run it started gets no button to guess with", async () => {
    const page = await drawn();
    await page.press("Run now");
    await page.answer({ status: "started", runId: null });
    await page.now([mine, old]);
    expect(page.chats()).toEqual([FAILED]);
  });

  it("#6498: the new run's button goes while its chat isn't listed, and stays through a reconnect", async () => {
    const page = await drawn();
    await page.press("Run now");
    await page.answer(started);
    await page.now([mine, old]);
    const offline = { ...connection, status: "reconnecting" as const, canManage: false };
    await page.now([mine, old], ran, { connection: offline });
    expect(page.chats()).toEqual([FAILED, NEW]);
    // Back, but the chat was deleted, settled or closed to this person meanwhile.
    await page.now([old], ran, { connection });
    expect(page.chats()).toEqual([FAILED]);
    await page.now([mine, old]);
    expect(page.chats()).toEqual([FAILED, NEW]);
  });

  it("#6498: a run that failed before it had a chat offers only the new run's", async () => {
    const page = await drawn({ ...failed, sessionKey: null });
    expect(page.chats()).toEqual([]);
    await page.press("Run now");
    await page.answer(started);
    await page.now([mine]);
    expect(page.chats()).toEqual([NEW]);
  });

  it("#6498: the new run's button stands in the row of the others, as they do", async () => {
    const page = await drawn();
    await page.press("Run now");
    await page.answer(started);
    const running = { ...ran, lastTurn: "running" } as const;
    for (const next of [running, ran]) {
      await page.now([mine, old], next);
      expect(page.buttons().map((node) => textOf(node))).toEqual([FAILED, "Get help", NEW]);
      // One look, with no margin of its own: the row's gap alone is between them.
      for (const node of page.buttons())
        expect(node.props).toMatchObject({ className: "button", "data-size": "sm" });
      const [row, words, ...more] = page.rows();
      expect(more).toEqual([]);
      expect(row!.findAll((node) => node.type === "button")).toHaveLength(3);
      expect(textOf(words!)).toBe(next === running ? `Running Garden check${NEW}` : NEW);
    }
  });

  it("#8864: Get help is about the run that failed, so it can say why, and about its bot alone where none began", async () => {
    const page = await drawn({ ...failed, turnId: "turn-failed" });
    await page.press("Get help");
    expect(page.helped).toEqual([
      { botId: "sol", routine: "garden", run: { key: "chat-failed", runId: "turn-failed" } },
    ]);
    const unsent = await drawn({ ...failed, sessionKey: null });
    await unsent.press("Get help");
    expect(unsent.helped).toEqual([{ botId: "sol", routine: "garden" }]);
  });

  it("#6498: the keyboard goes from Run now to what is said of the run, once, and on to its chat", async () => {
    const page = await drawn();
    await page.press("Run now");
    await page.answer(started);
    await page.now([mine, old]);
    expect(page.focused.filter((each) => each === "missed-run-note")).toHaveLength(1);
    const last = page.buttons().at(-1)!;
    expect(textOf(last)).toBe(NEW);
    expect(last.props).toMatchObject({ type: "button" });
    expect(last.props.disabled).toBeUndefined();
    expect(last.props.tabIndex).toBeUndefined();
  });
});
