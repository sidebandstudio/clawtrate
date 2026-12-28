// #6452: first setup on OpenCode shows the model its bot starts on, who gets the messages and what
// that costs. Nothing is chosen where OpenCode's own default is free or its price isn't said; what
// is shown is what Create sends, and OpenCode reading its list again never puts another in its place.
import { initialState, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { ModelPair } from "../src/bots/ModelPair.tsx";
import { NewBot } from "../src/bots/NewBot.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();
const trees: ReturnType<typeof create>[] = [];
beforeEach(() => {
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(async () => {
  await act(() => {
    for (const tree of trees.splice(0)) tree.unmount();
  });
  vi.unstubAllGlobals();
});

const [FREE, UNSAID, STUDIO, HARBOR] = [
  ...["opencode/demo-free", "opencode/new-model", "studio/standard", "harbor/large"],
] as [string, string, string, string];
const NOTES: Record<string, string> = {
  [FREE]: "Free. Its maker may use your chats.",
  [UNSAID]: "OpenCode didn't say what it costs. Its maker may use your chats.",
};
// An engine of its own for each setup: a Create that waits for its answer is kept for its engine.
let engines = 0;
const connectionOf = (gatewayId: string) => ({
  ...{ ...initialState.connection, gatewayId, target: 1, connectedAt: 9 },
  ...{ status: "connected" as const, engine: true as const, computer: "this Mac" },
  ...{ canOperate: true, canManage: true },
});

/** The accounts as the engine tells them, OpenCode listing `ids` with its default as `own`. */
function accountsOf(gatewayId: string, ids: string[], own: string, notes = NOTES) {
  const connection = connectionOf(gatewayId);
  const read = { gatewayId, target: 1, connectedAt: 9 };
  const shell = {
    ...{ sequence: 1, tasks: [], bots: [] },
    subscriptions: [
      {
        ...{ id: "opencode", agent: "opencode", name: "Default", isDefault: true, limits: null },
        ...{ out: null, models: [], modelsListed: false, modelsAt: null },
      },
    ],
    agents: [
      {
        ...{ agent: "opencode", state: "ready", modelsListed: true },
        models: ids.map((id) => ({
          ...{ id, name: id, isDefault: id === own, efforts: [], defaultEffort: null, fast: false },
          ...(notes[id] && { note: notes[id], pickNote: notes[id] }),
        })),
      },
    ],
  } as unknown as Parameters<typeof foldAccounts>[1];
  return foldAccounts({ ...initialState, connection }, shell, read, 9).accounts;
}

type Listed = [ids: string[], own: string, notes?: Record<string, string>];
/** First setup over those accounts; `look` is OpenCode's list read again. */
async function firstSetup(...listed: Listed) {
  const gatewayId = `gw-${(engines += 1)}`;
  const connection = connectionOf(gatewayId);
  let state = {
    ...{ ...initialState, connection, accounts: accountsOf(gatewayId, ...listed) },
    engineAgents: [{ agent: "opencode", state: "ready", canAskFirst: true }],
    freeModelChoice: "chosen",
  } as unknown as ClawtrateState;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const sent: { type: string; model?: string }[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    ...{ getState: () => state, subscribe, send: () => Promise.resolve() },
    invoke: (command: { type: string }) => {
      sent.push(command);
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  const Screen = () => {
    const now = useSyncExternalStore(subscribe, () => state);
    const props = { state: now, first: true, onClose: () => {}, onCreated: () => {} };
    return createElement(NewBot, props as unknown as Parameters<typeof NewBot>[0]);
  };
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Screen) }));
  });
  trees.push(tree);
  const createButton = () =>
    tree.root.findAll(
      (each) => each.type === "button" && each.props["data-testid"] === "create",
    )[0]!;
  const pair = () => tree.root.findAll((each) => (each.type as unknown) === ModelPair)[0]!.props;
  return {
    model: () => pair().model as string | null,
    choose: (id: string) =>
      act(async () => (pair().onModel as (id: string, row: undefined) => void)(id, undefined)),
    off: () => createButton().props.disabled as boolean,
    text: () => JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON()),
    look: (...next: Listed) =>
      act(async () => {
        state = { ...state, accounts: accountsOf(gatewayId, ...next) };
        for (const listener of listeners) listener();
      }),
    /** Presses Create: the models of the bots it asked for. */
    create: async () => {
      await act(async () => (createButton().props.onClick as () => void)());
      return sent.filter((each) => each.type === "createBot").map((each) => each.model);
    },
  };
}

it("#6452: with a free or unpriced default, Create waits for a choice, and sends the one shown", async () => {
  for (const own of [FREE, UNSAID]) {
    const at = await firstSetup([FREE, UNSAID, STUDIO, HARBOR], own);
    expect([at.model(), at.off()]).toEqual([null, true]);
    expect(at.text()).toContain("Choose a model for this bot.");
    expect(await at.create()).toEqual([]);
    await at.choose(HARBOR);
    expect(at.text()).toContain("Messages go to harbor. Its plan or usage rates apply.");
    expect(at.off()).toBe(false);
    expect(await at.create()).toEqual([HARBOR]);
  }
});

it("#6452: the default shown stays when OpenCode reads its list again and names another", async () => {
  const at = await firstSetup([FREE, HARBOR, STUDIO], STUDIO);
  expect(at.text()).toContain("Messages go to studio. Its plan or usage rates apply.");
  for (const own of [HARBOR, FREE]) {
    await at.look([HARBOR, FREE, STUDIO], own);
    expect([at.model(), at.off()]).toEqual([STUDIO, false]);
  }
  expect(await at.create()).toEqual([STUDIO]);
});

it("#6452: one no longer listed, or whose cost changed, is asked for again, and no other is sent", async () => {
  const gone = await firstSetup([STUDIO, HARBOR], STUDIO);
  await gone.look([HARBOR], HARBOR);
  const free = await firstSetup([FREE, STUDIO], STUDIO);
  await free.choose(FREE);
  expect(free.off()).toBe(false);
  await free.look([FREE, STUDIO], STUDIO, {});
  for (const at of [gone, free]) {
    expect([at.model(), at.off()]).toEqual([null, true]);
    expect(at.text()).toContain("Choose a model again.");
    expect(await at.create()).toEqual([]);
  }
});
