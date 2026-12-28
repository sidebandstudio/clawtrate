// A Create on the model OpenCode picks by itself, cut off as the app ends (#6638): the form comes back
// on the very model its press showed, whichever OpenCode picks by then, and no other takes its place
// once it is gone. Each start reads a fresh copy of the modules, on the storage the one before left.
import {
  DEFAULT_MODEL,
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  // A window's locks end with it, and every start here is in this one process.
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
    key: (at: number) => [...storage.keys()][at] ?? null,
    get length() {
      return storage.size;
    },
  });
});
afterAll(() => vi.unstubAllGlobals());

const [ONE, OTHER] = ["studio/standard", "studio/large"];
const ASKED = "Count the seed trays.";
const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
const connection = {
  ...{ ...initialState.connection, ...read, status: "connected" as const },
  ...{ engine: true as const, computer: "this Mac", canOperate: true, canManage: true },
};
/** The accounts as the engine tells them, with OpenCode listing `listed` and picking the first. */
const accountsWith = (listed: string[]) => {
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
        models: listed.map((id, at) => ({
          ...{ id, name: id, isDefault: at === 0, efforts: [], defaultEffort: null, fast: false },
        })),
      },
    ],
  } as unknown as Parameters<typeof foldAccounts>[1];
  return foldAccounts({ ...initialState, connection }, shell, read, 9).accounts;
};

type Sent = { type: string; name?: string; model?: string; reviewed?: { model: string | null } };
/** One run of the app, with New bot or first setup open; `fill` is what its form holds as it opens. */
async function run(first: boolean, listed: string[], fill?: object) {
  vi.resetModules();
  const [{ NewBot }, { BridgeProvider }, { useHeldCreates }, { remember }, { firstDraft }] =
    await Promise.all([
      import("../src/bots/NewBot.tsx"),
      import("../src/bridge.tsx"),
      import("../src/bots/held-creates.ts"),
      import("../src/bots/memory.ts"),
      import("../src/bots/first-request.ts"),
    ]);
  const state = {
    ...{ ...initialState, connection, accounts: accountsWith(listed) },
    discovery: { ...initialState.discovery, botsRead: read },
    engineAgents: [{ agent: "opencode", state: "ready", canAskFirst: true }],
  } as unknown as ClawtrateState;
  if (fill)
    if (first) remember(firstDraft("gw"), { ...fill, url: connection.gatewayUrl, ...read });
    else remember("new-bot", { draft: { picture: null, ...fill }, step: "account" });
  const sent: Sent[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    ...{ getState: () => state, subscribe: () => () => {}, send: () => Promise.resolve() },
    invoke: (command: Sent) => {
      // Asked with no name, by its id: the engine never had that Create.
      if (command.type === "createBot" && command.name?.trim() === "")
        return Promise.reject(new Error("A bot needs a name."));
      sent.push(command);
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  const Screen = () => {
    useHeldCreates(bridge, state);
    return createElement(NewBot, {
      ...{ state, first, canSetUp: true, onClose: () => {}, onCreated: () => {} },
    } as unknown as Parameters<typeof NewBot>[0]);
  };
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Screen) }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
  const buttons = () => tree.root.findAll((node) => node.type === "button");
  const press = (node: ReturnType<typeof buttons>[number] | undefined) =>
    act(async () => void (node?.props.onClick as (() => void) | undefined)?.());
  return {
    creates: () => sent.filter((each) => each.type === "createBot"),
    text: () => JSON.stringify((tree as unknown as { toJSON(): unknown }).toJSON()),
    /** Presses Create, on the step it is on; whether it could be. */
    async press() {
      await press(buttons().find((node) => textOf(node) === "Next"));
      const button = buttons().find((node) => node.props["data-testid"] === "create");
      if (button?.props.disabled !== false) return false;
      await press(button);
      return true;
    },
    /** The app ends: nothing that its window does as it goes reaches the storage. */
    async end() {
      const left = [...storage];
      await act(async () => tree.unmount());
      storage.clear();
      for (const [key, value] of left) storage.set(key, value);
    },
  };
}

const typed = { job: "Waters the beds.", request: ASKED, permissions: "ask" };
it.each([
  ["first setup", true, { ...typed, name: "Juniper", account: "opencode:opencode" }],
  [
    "New bot",
    false,
    { ...typed, name: "Moss", account: "opencode:opencode", model: DEFAULT_MODEL, effort: null },
  ],
])(
  "#6638: a Create on OpenCode's own pick, cut off by the app's end, is back on that very model in %s",
  async (_, first, fill) => {
    const shown = { model: ONE, permissions: "ask", reviewed: { model: ONE, permissions: "ask" } };
    const at = await run(first, [ONE, OTHER], fill);
    expect(await at.press()).toBe(true);
    expect(at.creates()).toMatchObject([shown]);
    await at.end();
    expect([...storage.values()].join()).not.toMatch(/freeModelChoice|reviewed/);

    // Gone from the list: nothing is made on another.
    const gone = await run(first, [OTHER]);
    expect(gone.text()).toContain(first ? ASKED : fill.job);
    expect(await gone.press()).toBe(false);
    expect(gone.creates()).toEqual([]);
    await gone.end();

    // Listed, and no longer the one OpenCode picks.
    const next = await run(first, [OTHER, ONE]);
    expect(await next.press()).toBe(true);
    expect(next.creates()).toMatchObject([shown]);
    await next.end();
  },
);
