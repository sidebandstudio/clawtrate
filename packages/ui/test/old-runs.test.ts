// "Settle runs older than 30 days" on a routine's page (#5365): it says how many chats that is,
// settles those and no others when pressed, and one Undo brings back what was settled.
import { createRequire } from "node:module";
import { createElement, createRef } from "react";
import { expect, it, vi } from "vitest";
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ConnectionState,
  type Routine,
  type Task,
} from "@clawtrate/core";
import { BridgeProvider } from "../src/bridge.tsx";
import type { RailNotice } from "../src/RailActions.tsx";
import { OldRuns } from "../src/routines/OldRuns.tsx";
import { UNDO } from "../src/routines/words.ts";

type Instance = { props: Record<string, unknown>; findAllByType(type: string): Instance[] };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { root: Instance; toJSON(): unknown };
  act(work: () => Promise<void> | void): Promise<void>;
};

vi.stubGlobal("document", { activeElement: undefined });

const connection = {
  ...{ ...initialState.connection, status: "connected", engine: true, canOperate: true },
  ...{ gatewayId: "engine-1", target: 1, connectedAt: 1 },
} as ConnectionState;

/** The offer over a host that answers each command with `answer`. */
async function shown(answer: (command: BridgeCommand) => unknown, on = connection) {
  const sent: BridgeCommand[] = [];
  const said: string[] = [];
  const told: RailNotice[] = [];
  const failed: string[] = [];
  const focus = vi.fn();
  const heading = { ...createRef<HTMLElement>(), current: { focus } as unknown as HTMLElement };
  const state = { ...initialState, connection: on };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      return answer(command);
    },
  } as unknown as ClawtrateBridge;
  const notices = {
    run: async (what: string, work: () => Promise<unknown>) => {
      try {
        await work();
      } catch (error) {
        failed.push(`${what}: ${(error as Error).message}`);
      }
    },
    tell: (notice: RailNotice) => void told.push(notice),
  };
  const props = {
    routine: { id: "tides", botId: "otto", name: "Tide check", lastRunAt: 5 } as Routine,
    ...{ connection: on, notices: notices as never, heading },
    announce: (text: string) => void said.push(text),
  };
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    const children = createElement(OldRuns, props);
    tree = create(createElement(BridgeProvider, { bridge, children }));
  });
  const button = () => tree.root.findAllByType("button")[0];
  return {
    ...{ sent, said, told, failed, focus, button, state },
    text: () => JSON.stringify(tree.toJSON()),
    press: () => act(async () => (button()!.props.onClick as () => void)()),
    undo: () => act(async () => told.at(-1)!.action!.onSelect()),
  };
}

const stamp = { gatewayId: "engine-1", target: 1 };

it("#5365: says how many runs it is, settles exactly those when pressed, and Undo brings back what was settled", async () => {
  let old = ["one", "two", "three"];
  const view = await shown((command) => {
    if (command.type === "readOldRuns") return old;
    // One of them got something new since it was counted.
    if (command.type === "archiveTasks") {
      old = [];
      const archived = [
        { keys: ["one"], at: 7 },
        { keys: ["three"], at: 8 },
      ];
      return { archived, failed: false, left: true };
    }
    if (command.type === "restoreTasks")
      return (old = command.archived.flatMap(({ keys }) => keys));
    return undefined;
  });
  expect(view.text()).toContain("Settle runs older than 30 days");
  expect(view.text()).toContain("3 runs");
  // Nothing is settled before it is pressed.
  expect(view.sent).toEqual([{ type: "readOldRuns", id: "tides" }]);
  await view.press();
  expect(view.sent[1]).toEqual({ type: "archiveTasks", keys: ["one", "two", "three"], stamp });
  expect(view.told).toMatchObject([
    { tone: "info", text: "Settled 2 runs", action: { label: UNDO, undo: true } },
  ]);
  expect(view.button()).toBeUndefined();
  await view.undo();
  expect(view.sent.find(({ type }) => type === "restoreTasks")).toEqual({
    type: "restoreTasks",
    archived: [
      { keys: ["one"], at: 7 },
      { keys: ["three"], at: 8 },
    ],
    stamp,
  });
  expect(view.said).toEqual(["Reopened 2 runs"]);
  expect(view.text()).toContain("2 runs");
});

it("#6418: settling old runs names the chat still waiting for a decision and only undoes the others", async () => {
  const archived = [{ keys: ["one"], at: 7 }];
  const view = await shown(({ type }) => {
    if (type === "readOldRuns") return ["one", "two"];
    if (type === "archiveTasks") return { archived, failed: false, left: true };
    return ["one"];
  });
  view.state.tasksByBot = {
    otto: [
      {
        key: "two",
        title: "High tide",
        serviceWaits: [{ seq: 1, stands: "post", service: "slack", place: null, at: 3 }],
      } as Task,
    ],
  };
  await view.press();
  expect(view.told).toMatchObject([{ text: "Settled 1 run. “High tide” stayed open." }]);
  await view.undo();
  expect(view.sent).toContainEqual({ type: "restoreTasks", archived, stamp });
});

const settledOne = { archived: [{ keys: ["one"], at: 7 }], failed: false, left: false };

it("#5365: an Undo that fails is offered again for the same runs, but not on another engine", async () => {
  let fails = true;
  const on = { ...connection };
  const view = await shown(({ type }) => {
    if (type === "readOldRuns") return ["one"];
    if (type === "archiveTasks") return settledOne;
    if (fails) throw new Error("Not connected.");
    return ["one"];
  }, on);
  await view.press();
  await view.undo();
  const text = "Couldn't reopen those runs. Not connected.";
  expect(view.told.at(-1)).toMatchObject({ tone: "danger", text, action: { label: UNDO } });
  fails = false;
  await view.undo();
  expect(view.said).toEqual(["Reopened 1 run"]);
  const undone = view.sent.filter(({ type }) => type === "restoreTasks");
  expect(undone).toHaveLength(2);
  expect(undone[1]).toEqual(undone[0]);
  fails = true;
  on.target += 1;
  await view.undo();
  expect(view.told.at(-1)).toEqual({ tone: "danger", text });
});

it("#5365: when some were settled and the rest failed, both are said, with Undo for those settled", async () => {
  let old = ["one", "two"];
  const view = await shown(({ type }) => {
    if (type === "readOldRuns") return old;
    old = ["two"];
    return { ...settledOne, failed: true, left: true };
  });
  await view.press();
  const text = "Settled 1 run. Couldn't settle the rest.";
  expect(view.told).toMatchObject([{ tone: "info", text, action: { label: UNDO, undo: true } }]);
  expect(view.text()).toContain('"1 run"');
});

it("#5365: when another device has settled them, the offer goes and nothing is said", async () => {
  let old = ["one"];
  const view = await shown(({ type }) => {
    if (type === "readOldRuns") return old;
    old = [];
    return { archived: [], failed: false, left: false };
  });
  await view.press();
  expect(view.told).toEqual([]);
  expect(view.failed).toEqual([]);
  expect(view.button()).toBeUndefined();
});

it("#5365: Undo says so when somebody has reopened each of those runs since", async () => {
  const view = await shown(({ type }) => {
    if (type === "readOldRuns") return ["one"];
    return type === "archiveTasks" ? settledOne : [];
  });
  await view.press();
  await view.undo();
  expect(view.told.at(-1)).toEqual({ tone: "info", text: "Nothing left to reopen." });
  expect(view.said).toEqual([]);
});

it("#5365: with none to settle, on an engine that can't tell, or for a device that only reads, nothing is offered", async () => {
  expect((await shown(() => [])).text()).toBe("null");
  const refuses = () => {
    throw new Error("unknown read");
  };
  expect((await shown(refuses)).text()).toBe("null");
  const reads = await shown(() => ["one"], { ...connection, canOperate: false });
  expect(reads.text()).toBe("null");
  expect(reads.sent).toEqual([]);
});

it("#5365: a refusal is said in the notice and leaves the offer; when every chat has something new, that is said", async () => {
  let answer: () => unknown = () => {
    throw new Error("Not connected.");
  };
  const view = await shown(({ type }) => (type === "readOldRuns" ? ["one"] : answer()));
  await view.press();
  expect(view.failed).toEqual(["settle those runs: Not connected."]);
  expect(view.told).toEqual([]);
  expect(view.button()!.props["aria-busy"]).toBe(false);
  expect(view.text()).toContain('"1 run"');
  answer = () => ({ archived: [], failed: false, left: true });
  await view.press();
  expect(view.told).toEqual([
    { tone: "info", text: "Nothing was settled. There's something new in those runs." },
  ]);
});
