// #6501. Keep the missed line mounted while its first review is in flight. The listed
// routine is identical on both sides. Only the detailed read carries the private words.
import { createElement, Profiler } from "react";
import { expect, it, onTestFinished } from "vitest";
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type MissedRun,
  type Routine,
  type RoutineDetail,
} from "@clawtrate/core";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { RunMissed } from "../src/routines/RunMissed.tsx";
import { act, create, setUpRailWorld, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const line: MissedRun = {
  kind: "routine-missed",
  routineId: "stock",
  name: "Stock",
  dueAt: 1000,
  timeZone: "UTC",
  wallAt: null,
};
const listed = {
  id: line.routineId,
  name: line.name,
  botId: "shop",
  enabled: true,
  target: "isolated",
  text: "Listed instruction",
  textCut: false,
  runningAt: null,
  lastStatus: "skipped",
  lastSkip: "missed",
  change: "one",
} as Routine;
const old = {
  ...listed,
  text: "Count the old shop's pots.\n  Only blue. 🌱",
  runGuard: "a".repeat(64),
};
const fresh = { ...listed, text: "Count the new shop's jars.", runGuard: "b".repeat(64) };
const connection: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  engine: true,
  canManage: true,
  canOperate: true,
  scopes: ["read", "operate", "manage"],
  clientId: "client-a",
  deviceId: "device-a",
  gatewayId: "engine-a",
  target: 1,
  connectedAt: 10,
  hello: 1,
};

type Change = {
  on?: Partial<ConnectionState>;
  replaceBridge?: boolean;
  list?: Routine[];
  home?: string;
  listedOn?: number;
};

async function pending() {
  let state: ClawtrateState = {
    ...initialState,
    connection,
    botHomeId: "home-a",
    routines: { ...initialState.routines, status: "loaded", routines: [listed], listedOn: 1 },
  };
  const reads: { command: BridgeCommand; answer: (value: RoutineDetail | null) => void }[] = [];
  const writes: BridgeCommand[] = [];
  const listeners = new Set<(state: ClawtrateState) => void>();
  const newBridge = () =>
    ({
      getState: () => state,
      subscribe: (listener: (state: ClawtrateState) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      invoke: (command: BridgeCommand) => {
        if (command.type === "readRoutine")
          return new Promise<RoutineDetail | null>((answer) => reads.push({ command, answer }));
        writes.push(command);
        return Promise.resolve({ status: "started", runId: "one" });
      },
      send: async (command: BridgeCommand) => {
        writes.push(command);
      },
    }) as unknown as ClawtrateBridge;
  let bridge = newBridge();
  let tree!: Renderer;
  const nodes = (tag: string) => tree.root.findAll((node) => node.type === tag);
  const buttons = () => nodes("button").map((node) => node.props.children);
  const text = () => nodes("p").map((node) => node.props.children);
  // Check every committed frame, including the first one before effects can clear stale data.
  const frames: { text: unknown[]; buttons: unknown[] }[] = [];
  // The conversation boundary in Shell remounts when the bot home changes.
  const element = () =>
    createElement(Profiler, {
      id: "missed",
      key: state.botHomeId ?? "",
      onRender: () => {
        frames.push({ text: text(), buttons: buttons() });
      },
      children: createElement(BridgeProvider, {
        bridge,
        children: createElement(CardEnvContext.Provider, {
          value: {
            connection: state.connection,
            connected: true,
            taskKey: "same-task",
            transcript: { items: [{ id: "same-item", missedRun: line }] },
          } as unknown as CardEnv,
          children: createElement(RunMissed, { line, announce: () => {}, children: "Missed" }),
        }),
      }),
    });
  await act(async () => {
    tree = create(element());
  });
  onTestFinished(async () => {
    await act(() => tree.unmount());
  });
  expect(reads.map((r) => r.command)).toEqual([
    { type: "readRoutine", id: "stock", review: true, stamp: { gatewayId: "engine-a", target: 1 } },
  ]);
  expect(frames.length).toBeGreaterThan(0);
  expect(buttons()).toEqual([]);
  return {
    reads,
    writes,
    text,
    buttons,
    frames,
    change: ({ on, replaceBridge, list = [listed], home = "home-a", listedOn = 1 }: Change) =>
      act(async () => {
        state = {
          ...state,
          connection: { ...connection, ...on },
          botHomeId: home,
          routines: { ...state.routines, routines: list, listedOn },
        };
        if (replaceBridge) bridge = newBridge();
        for (const listener of listeners) listener(state);
        tree.update(element());
      }),
    settle: (index: number, detail: RoutineDetail | null) =>
      act(async () => reads[index]!.answer(detail)),
    press: (label: string) =>
      act(async () => {
        const button = nodes("button").find((node) => node.props.children === label)!;
        expect(button.props.disabled).toBeFalsy();
        (button.props.onClick as () => void)();
      }),
    hidden: () => {
      expect(writes).toEqual([]);
      expect(frames.length).toBeGreaterThan(0);
      for (const frame of frames) {
        expect(frame.text).not.toContain(old.text);
        expect(frame.text).not.toContain(listed.text);
        expect(frame.buttons).not.toContain("Run now");
        expect(frame.buttons).not.toContain("Run once now");
      }
    },
  };
}

const lost: [string, Change][] = [
  ["manage is lost", { on: { canManage: false, scopes: ["read", "operate"] } }],
  ["operate is lost", { on: { canOperate: false, scopes: ["read", "manage"] } }],
  ["the routine becomes someone else's", { list: [{ ...listed, cantReword: true }] }],
  ["the routine leaves the list", { list: [] }],
  [
    "the viewer becomes read-only",
    { on: { onlyReads: true, canManage: false, canOperate: false } },
  ],
  [
    "the viewer changes to a member",
    {
      on: {
        clientId: "client-b",
        deviceId: "device-b",
        canManage: false,
        scopes: ["read", "operate"],
      },
      replaceBridge: true,
    },
  ],
];

it.each(lost)("#6501: a pending missed review stays hidden after %s", async (_, change) => {
  const view = await pending();
  await view.change(change);
  await view.settle(0, old);
  view.hidden();
  expect(view.buttons()).toEqual([]);
  expect(view.reads).toHaveLength(1);
});

const switches: [string, Change][] = [
  ["a new bridge", { replaceBridge: true }],
  ["a new client", { on: { clientId: "client-b" } }],
  ["another device", { on: { deviceId: "device-b" } }],
  ["another home", { home: "home-b" }],
  [
    "a replacement viewer",
    { replaceBridge: true, on: { clientId: "client-b", deviceId: "device-b" } },
  ],
  ["a relisted connection", { on: { hello: 2 }, listedOn: 2 }],
  ["another gateway", { on: { gatewayId: "engine-b" } }],
  ["another target", { on: { target: 2 } }],
  ["another connection time", { on: { connectedAt: 20 } }],
  ["another hello before its list arrives", { on: { hello: 2 } }],
];

it.each(switches)(
  "#6501: the same task on %s never shows a late review from its previous viewer",
  async (_, change) => {
    const view = await pending();
    await view.change(change);
    await view.settle(0, old);
    view.hidden();
    if (view.buttons().includes("Review")) {
      await view.press("Review");
      view.hidden();
    }
    expect(view.reads.length).toBeLessThanOrEqual(2);
    if (view.reads.length === 2) {
      expect(view.reads[1]!.command).toMatchObject({ type: "readRoutine", review: true });
      await view.settle(1, null);
      view.hidden();
    }
  },
);

it("#6501: a replacement viewer with no run rights ignores a pending review even after rights return", async () => {
  const view = await pending();
  // This computer supports reviews, so a missing run guard can be checked again.
  const on = { clientId: "client-b", deviceId: "device-b", routineFiles: true };
  await view.change({ on: { ...on, canManage: false }, replaceBridge: true });
  await view.change({ on });
  await view.settle(0, old);
  view.hidden();
  expect(view.reads).toHaveLength(2);
  await view.settle(1, { ...listed, text: fresh.text });
  view.hidden();
  expect(view.buttons()).toEqual(["Check again"]);
});

it("#6501: a late previous review cannot replace a newer answer or supply its run guard", async () => {
  const view = await pending();
  await view.change({ on: { gatewayId: "engine-b", clientId: "client-b" }, replaceBridge: true });
  view.hidden();
  expect(view.reads).toHaveLength(2);
  await view.settle(1, fresh);
  await view.settle(0, old);
  for (const frame of view.frames) expect(frame.text).not.toContain(old.text);
  expect(view.text()).toContain(fresh.text);
  expect(view.writes).toEqual([]);
  await view.press("Run now");
  expect(view.writes).toEqual([
    {
      type: "runRoutineNow",
      id: "stock",
      stamp: { gatewayId: "engine-b", target: 1 },
      listedOn: 1,
      runGuard: fresh.runGuard,
    },
  ]);
});

it("#6501: a denied review on the new connection stays denied when the old answer arrives last", async () => {
  const view = await pending();
  await view.change({ on: { target: 2 }, replaceBridge: true });
  expect(view.reads).toHaveLength(2);
  await view.settle(1, { ...fresh, cantReword: true });
  await view.settle(0, old);
  view.hidden();
  expect(view.text()).not.toContain(fresh.text);
  expect(view.buttons()).toEqual(["Check again"]);
  await view.press("Check again");
  expect(view.reads).toHaveLength(3);
  await view.settle(2, null);
  view.hidden();
  expect(view.buttons()).toEqual(["Check again"]);
});

it("#6501: changing viewers during a review retry never restores the first viewer's text", async () => {
  const view = await pending();
  await view.settle(0, null);
  await view.press("Check again");
  expect(view.reads).toHaveLength(2);
  await view.change({ replaceBridge: true, on: { clientId: "client-b", deviceId: "device-b" } });
  await view.settle(1, old);
  if (view.buttons().includes("Review")) await view.press("Review");
  view.hidden();
});

it("#6501: a previous review stays hidden across access loss until the replacement has its own answer", async () => {
  const view = await pending();
  await view.settle(0, old);
  expect(view.text()).toContain(old.text);
  view.frames.length = 0;
  await view.change({ on: { canManage: false } });
  view.hidden();
  await view.change({ replaceBridge: true, on: { clientId: "client-b", deviceId: "device-b" } });
  expect(view.reads).toHaveLength(2);
  await view.settle(1, null);
  view.hidden();
  expect(view.buttons()).toEqual(["Check again"]);
});

it("#6501: a press after a viewer change cannot send the previous review to the new bridge", async () => {
  const view = await pending();
  await view.change({ replaceBridge: true, on: { clientId: "client-b", deviceId: "device-b" } });
  await view.settle(0, old);
  expect(view.writes).toEqual([]);
  if (view.buttons().includes("Run now")) await view.press("Run now");
  expect(view.writes).toEqual([]);
  view.hidden();
});

it("#6501: restored access on the same device needs a new answer before showing the instruction", async () => {
  const view = await pending();
  await view.settle(0, old);
  expect(view.text()).toContain(old.text);
  view.frames.length = 0;
  await view.change({ on: { canOperate: false } });
  await view.change({});
  expect(view.reads).toHaveLength(2);
  view.hidden();
  await view.settle(1, fresh);
  view.hidden();
  expect(view.buttons()).toEqual(["Review"]);
  await view.press("Review");
  expect(view.text()).toContain(fresh.text);
  expect(view.writes).toEqual([]);
});
