// Run now under Routines when a routine is already running (#6426): on its page and on its row, how
// the latest press went, and only a start said aloud. Made-up routines.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type Routine,
  type RoutineRunNow,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { RunNoteLine, useRoutineActions } from "../src/routines/Actions.tsx";
import { ScheduleList } from "../src/routines/Schedule.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
afterEach(() => void vi.useRealTimers());

const now = Date.UTC(2026, 11, 14, 15, 0);
const tides = {
  id: "tides",
  botId: "otto",
  name: "Tide check",
  enabled: true,
  schedule: { kind: "every", at: null, expr: null, tz: null, everyMs: 3_600_000 },
  runningAt: null,
  nextRunAt: now + 3_600_000,
  lastRunAt: now,
  lastStatus: "ok",
  lastError: null,
} as unknown as Routine;

/** The routine's page and its row over one set of actions, each Run now answered by the test. */
async function drawn() {
  const said: string[] = [];
  const answers: ((result: RoutineRunNow) => void)[] = [];
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
    invoke: (command: BridgeCommand) =>
      command.type === "runRoutineNow"
        ? new Promise((resolve) => answers.push(resolve))
        : Promise.resolve(null),
  } as unknown as ClawtrateBridge;
  let runNow!: ReturnType<typeof useRoutineActions>["runNow"];
  const nothing = () => {};
  function Routines() {
    const actions = useRoutineActions((text) => void said.push(text), [tides], 1, {
      gatewayId: "engine-1",
      target: 1,
      connectedAt: 1,
    });
    runNow = actions.runNow;
    return createElement(
      "div",
      null,
      createElement(RunNoteLine, { note: actions.runs[tides.id], paused: false }),
      createElement(ScheduleList, {
        routines: [tides],
        bot: null,
        ownerOf: () => ({ id: "otto", name: "Otto" }) as Bot,
        now,
        admin: true,
        actions,
        ...{ onOpen: nothing, onOpenTask: nothing, onOpenBot: nothing, onMenu: nothing },
        announce: nothing,
        onDetails: nothing,
      }),
    );
  }
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Routines) }));
  });
  const shown = (id: string) =>
    tree.root.findAll((node) => node.props["data-testid"] === id).map((node) => textOf(node));
  return {
    said,
    /** The page's button and the row's menu both press this. */
    press: () => act(async () => void runNow(tides)),
    answer: (result: RoutineRunNow, which = 0) =>
      act(async () => answers.splice(which, 1)[0]!(result)),
    page: () => shown("run-note"),
    row: () => shown("routine-run-note"),
    wait: (ms: number) => act(async () => void vi.advanceTimersByTime(ms)),
  };
}

const UNCONFIRMED = {
  status: "unknown",
  error: "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
} as const;

it("#6426: a start is said aloud; a press that finds it running says so on its page and its row, silently", async () => {
  const view = await drawn();
  await view.press();
  await view.answer({ status: "started", runId: null });
  expect(view.said).toEqual(["Queued Tide check for otto"]);
  expect([...view.page(), ...view.row()]).toEqual([]);
  await view.press();
  await view.answer({ status: "already-running" });
  expect(view.page()).toEqual(["Already running"]);
  expect(view.row()).toEqual(["Already running"]);
  await view.press();
  await view.answer(UNCONFIRMED);
  expect(view.page()).toEqual([
    "Not confirmed. Your bots' computer didn't confirm this. Check whether it changed before you try again.",
  ]);
  expect(view.row()).toEqual([
    "Not confirmed. Your bots' computer didn't confirm this. Check whether it changed before you try again.",
  ]);
  expect(view.said).toEqual(["Queued Tide check for otto"]);
});

it("#6426: a press that starts no run says why on its page and its row", async () => {
  const view = await drawn();
  await view.press();
  await view.answer({ status: "refused", error: "Otto has no subscription." });
  const refused = ["Couldn't start a run: Otto has no subscription."];
  expect([view.page(), view.row()]).toEqual([refused, refused]);
  await view.press();
  expect(view.row()).toEqual([]);
  await view.answer({ status: "not-sent", reason: "offline" });
  expect(view.row()).toEqual(["Couldn't start a run: nothing was sent."]);
  expect(view.said).toEqual([]);
});

it("#6426: an earlier press's note never clears or stands over a later one's", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const view = await drawn();
  await view.press();
  await view.answer({ status: "already-running" });
  await view.wait(3_000);
  await view.press();
  await view.answer(UNCONFIRMED);
  await view.wait(2_000);
  expect(view.page()).toEqual([
    "Not confirmed. Your bots' computer didn't confirm this. Check whether it changed before you try again.",
  ]);
  // Two presses from the row's menu, the first answered after the second began.
  await view.press();
  await view.press();
  await view.answer({ status: "already-running" });
  expect(view.row()).toEqual([]);
  await view.answer(UNCONFIRMED);
  await view.wait(5_000);
  expect(view.row()).toEqual([
    "Not confirmed. Your bots' computer didn't confirm this. Check whether it changed before you try again.",
  ]);
  // Answered the other way round, the later press still has the last word.
  await view.press();
  await view.press();
  await view.answer(UNCONFIRMED, 1);
  await view.answer({ status: "already-running" });
  expect(view.page()).toEqual([
    "Not confirmed. Your bots' computer didn't confirm this. Check whether it changed before you try again.",
  ]);
});
