// The model menus of a bot on another computer, in its Settings and in a chat's Details, while that
// computer's models aren't known: whose are shown, and a Refresh that couldn't ask it.
import {
  initialState,
  type Bot,
  type CatalogModel,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
  type WorkMachine,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { BotSettings } from "../src/bots/BotSettings.tsx";
import { ModelPair, MODELS_READ_MS } from "../src/bots/ModelPair.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { TaskModel } from "../src/TaskModel.tsx";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
const trees: ReturnType<typeof create>[] = [];
afterEach(async () => {
  // First, while what it cleans up with is there.
  await act(() => {
    for (const tree of trees.splice(0)) tree.unmount();
  });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const ADA = {
  ...{ id: "ada", name: "Ada", emoji: null, avatarUrl: null, theme: null, model: null },
  ...{ isDefault: false, permissions: "full", worksOn: "m1" },
} as Bot;
const TASK = {
  ...{ key: "t1", botId: "ada", sessionId: "t1", title: "Notes", inheritedModel: "codex/default" },
} as Task;
const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
const connection = {
  ...{ ...initialState.connection, ...read, status: "connected" as const },
  ...{ engine: true as const, computer: "this Mac", canOperate: true, canManage: true },
};
const SHELL = {
  ...{ sequence: 1, tasks: [] },
  bots: [
    {
      ...{ id: "ada", name: "Ada", picture: null, agent: "codex", model: null, effort: null },
      ...{ subscription: "codex", createdAt: 1, status: "ready", failure: null, worksOn: "m1" },
    },
  ],
  subscriptions: [
    { id: "codex", agent: "codex", name: "Codex", isDefault: true, limits: null, out: null },
  ],
  agents: [
    {
      ...{ agent: "codex", state: "ready", modelsListed: true },
      models: [{ id: "gpt-a", name: "GPT A", isDefault: true, efforts: [], fast: true }],
    },
  ],
} as unknown as Parameters<typeof foldAccounts>[1];
const { accounts } = foldAccounts({ ...initialState, connection }, SHELL, read, 9);
const THERE: CatalogModel[] = [
  {
    ...{ provider: "codex", id: "default", name: "Codex picks" },
    available: true,
    levels: [],
    defaultLevel: null,
  },
];

const settings = () =>
  createElement(BotSettings, {
    ...{ bot: ADA, accounts, bots: [ADA], tasks: [], transcripts: {}, connection },
    ...{ visible: true, announce: () => {} },
  });
const details = () =>
  createElement(TaskModel, {
    ...{ bot: ADA, task: TASK, transcript: undefined, connection },
    ...{ interactive: true, visible: true, announce: () => {} },
  });

/** `child` drawn for a bot on Garden Mac, and drawn again as what is known of that computer changes. */
async function mounted(child: () => ReactElement, first: Partial<WorkMachine>) {
  const garden = { id: "m1", name: "Garden Mac", connected: true, lastSeenAt: 9 };
  let state!: ClawtrateState;
  const say = (more: Partial<WorkMachine>) =>
    (state = {
      ...{ ...initialState, connection, accounts, bots: [ADA] },
      workMachines: [{ ...garden, ...more }],
    });
  say(first);
  const listeners = new Set<() => void>();
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: child() }));
  });
  trees.push(tree);
  return {
    root: tree.root,
    line: () => tree.root.findAllByProps({ "data-testid": "models-unknown" })[0]?.props.children,
    wait: (ms: number) => act(async () => void vi.advanceTimersByTime(ms)),
    set: (more: Partial<WorkMachine>) =>
      act(async () => {
        say(more);
        for (const listener of [...listeners]) listener();
      }),
  };
}

const LINE = "Garden Mac's models aren't known here yet. These are this Mac's.";

it.each([
  ["a bot's Settings", settings],
  ["a chat's Details", details],
])(
  "#4240: %s says whose models it shows, after a moment for the list to come",
  async (_, child) => {
    const page = await mounted(child, {});
    await page.wait(MODELS_READ_MS - 1);
    expect(page.line()).toBeUndefined();
    await page.wait(1);
    expect(page.line()).toBe(LINE);
    await page.set({ models: THERE });
    expect(page.line()).toBeUndefined();
    // Known within that moment, it never says so.
    const quick = await mounted(child, {});
    await quick.wait(MODELS_READ_MS - 1);
    await quick.set({ models: THERE });
    await quick.wait(MODELS_READ_MS * 9);
    expect(quick.line()).toBeUndefined();
  },
);

it("#4240: a Refresh that found the computer not connected says so only until it is back", async () => {
  const page = await mounted(settings, { connected: false });
  const list = () =>
    page.root.findAll((node) => node.type === ModelPair)[0]!.props.list as {
      refresh: unknown;
      lookAgain: () => void;
    };
  await act(async () => list().lookAgain());
  expect(list().refresh).toEqual({ status: "error", error: "Garden Mac isn't connected" });
  await page.set({ connected: true });
  expect(list().refresh).toBeNull();
});
