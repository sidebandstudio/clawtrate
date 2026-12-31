// The bots a person leaves out of Bring your bots over, mounted: each stays unticked after a Stop, a
// restart of the app and Bring over what's new, on that computer and for that source alone, until
// the person ticks it. The sheet's own press says which bots go, and nothing else is started.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ClawtrateBridge, EngineAgent, ImportBotPreview } from "@clawtrate/core";
import { BridgeProvider } from "../src/bridge.tsx";
import { BringBotsOver, type Toggled } from "../src/import/BringBotsOver.tsx";
import type { BringOver } from "../src/import/run.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(match: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ children }: { children: React.ReactNode }) =>
      react.createElement("dialog", null, children),
  };
});
vi.mock("../src/bots/parts.tsx", async () => {
  const react = await import("react");
  return { Select: (props: object) => react.createElement("pick", props) };
});

/** What this device keeps: it outlives a sheet, a run and, here, a relaunch. */
const kept = new Map<string, string>();
let isBlocked = false;
beforeEach(() => {
  isBlocked = false;
  kept.clear();
  vi.stubGlobal("document", { getElementById: () => ({}) });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (isBlocked) throw new Error("blocked");
      kept.set(key, value);
    },
    removeItem: (key: string) => void kept.delete(key),
  });
});
let tree: Renderer | undefined;
afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
  vi.unstubAllGlobals();
});

const text = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");
const bot = (name: string, more: Partial<ImportBotPreview> = {}): ImportBotPreview => ({
  source: `openclaw-aaaa:${name.toLowerCase()}`,
  ...{ name, skills: 0, schedules: 0, chats: 1, left: {}, before: false },
  ...more,
});
/** The bot once it came over, with this many chats new since. */
const here = (name: string, chats: number) =>
  bot(name, {
    ...{ before: true, botId: name.toLowerCase() },
    new: { files: 0, skills: 0, schedules: 0, chats },
  });
const CLAUDE: EngineAgent = {
  ...{ agent: "claude", state: "ready", canInstall: true, canSignIn: false, installCommand: null },
  ...{ installing: false, installUnfinished: false, signingIn: false, lastSignIn: null },
};

/** The sheet opened at a home's bots, anew, on the engine of `computer`. */
async function open(
  bots: ImportBotPreview[],
  {
    computer = "engine-1",
    only,
    toggled = null,
    agents = [CLAUDE],
  }: { computer?: string; only?: string; toggled?: Toggled | null; agents?: EngineAgent[] } = {},
) {
  await act(() => tree?.unmount());
  const start = vi.fn<BringOver["start"]>();
  const setUp = vi.fn<(agent: EngineAgent["agent"] | null, toggled: Toggled) => void>();
  const state = {
    connection: { engine: true, status: "connected", gatewayId: computer, hello: 1, scopes: [] },
    engineAgents: agents,
    accounts: { accounts: [], models: [], bindings: [] },
    reviewsStarts: true,
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
  } as unknown as ClawtrateBridge;
  const home = "openclaw-0123456789abcdef";
  await act(() => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(BringBotsOver, {
          found: {
            status: "ready",
            homes: [{ id: home, product: "openclaw", name: ".openclaw", bots }],
          },
          over: { run: null, starts: [], start } as unknown as BringOver,
          ...{ agents, running: undefined, bots: [], where: "this Mac", toggled },
          initial: { at: "choose", home, ...(only === undefined ? {} : { only }) },
          ...{ onAgain: () => {}, onSetUp: setUp, onOpen: () => {}, onClose: () => {} },
        }),
      }),
    );
  });
  const all = (match: (node: Instance) => boolean) => tree!.root.findAll(match);
  const button = (words: RegExp) =>
    all((node) => node.type === "button" && words.test(text(node)))[0]!;
  const click = (words: RegExp) => act(() => (button(words).props.onClick as () => void)());
  return {
    setUp,
    ticked: () =>
      all((node) => node.type === "input" && node.props.checked === true).map(
        (node) => node.props["aria-label"],
      ),
    toggle: (name: string) =>
      act(() =>
        (
          all((node) => node.type === "input" && node.props["aria-label"] === name)[0]!.props
            .onChange as () => void
        )(),
      ),
    press: () => text(button(/^Bring (\d|over)/)),
    click,
    /** Presses, and says which bots the import was asked for. */
    bring: async () => {
      await click(/^Bring (\d|over)/);
      return start.mock.calls[0]![2].map((each) => each.name);
    },
  };
}

const THREE = [bot("Pebble"), bot("Scout"), bot("Wren")];

it("#6689: a bot left out stays out after each Stop, and once more is new", async () => {
  const first = await open(THREE);
  await first.toggle("Wren");
  expect(await first.bring()).toEqual(["Pebble", "Scout"]);
  // Stopped in the second bot, then twice again.
  for (const chats of [1, 1]) {
    const again = await open([
      here("Pebble", 0),
      { ...here("Scout", chats), unfinished: true },
      bot("Wren"),
    ]);
    expect(again.ticked()).toEqual(["Scout"]);
    expect(await again.bring()).toEqual(["Scout"]);
  }
  const later = await open([here("Pebble", 3), here("Scout", 1), bot("Wren", { chats: 9 })]);
  expect(later.ticked()).toEqual(["Pebble", "Scout"]);
  expect(await later.bring()).toEqual(["Pebble", "Scout"]);
});

it("#6689: a bot left out stays out after the app starts again", async () => {
  const first = await open(THREE);
  await first.toggle("Scout");
  await first.bring();
  vi.resetModules();
  const { leftOutOn } = await import("../src/import/left-out.ts");
  expect([...leftOutOn("engine-1")]).toEqual(["openclaw-aaaa:scout"]);
  expect((await open(THREE)).ticked()).toEqual(["Pebble", "Wren"]);
});

it("#6689: another computer, and a bot of that name from another home, are not left out", async () => {
  const first = await open(THREE);
  await first.toggle("Wren");
  await first.bring();
  const elsewhere = await open(THREE, { computer: "engine-2" });
  expect(elsewhere.ticked()).toEqual(["Pebble", "Scout", "Wren"]);
  const other = await open([bot("Wren", { source: "openclaw-bbbb:wren" })]);
  expect(other.ticked()).toEqual(["Wren"]);
});

it("#6689: ticked by hand and brought over, a bot is no longer left out", async () => {
  const first = await open(THREE);
  await first.toggle("Wren");
  await first.bring();
  const again = await open([here("Pebble", 1), here("Scout", 0), bot("Wren")]);
  expect(again.press()).toBe("Bring over what's new");
  // Added by hand, it is said to be a bot more, beside finishing the others.
  await again.toggle("Wren");
  expect(again.press()).toBe("Bring over what's new and add 1 bot");
  expect(await again.bring()).toEqual(["Pebble", "Wren"]);
  expect((await open([here("Pebble", 0), here("Wren", 2)])).ticked()).toEqual(["Wren"]);
});

it("#6689: a tick changed and never pressed, or a bot tried again alone, leaves nobody out", async () => {
  const first = await open(THREE);
  await first.toggle("Wren");
  const alone = await open(THREE, { only: "openclaw-aaaa:scout" });
  expect(alone.ticked()).toEqual(["Scout"]);
  expect(await alone.bring()).toEqual(["Scout"]);
  expect((await open(THREE)).ticked()).toEqual(["Pebble", "Scout", "Wren"]);
});

it("#6689: a bot with nothing new isn't taken for one left out", async () => {
  const first = await open([here("Pebble", 0), here("Scout", 1)]);
  expect(first.press()).toBe("Bring over what's new");
  await first.bring();
  expect((await open([here("Pebble", 4), here("Scout", 0)])).ticked()).toEqual(["Pebble"]);
});

it("#6689: the ticks changed before setup are held against the ones left out", async () => {
  const first = await open(THREE);
  await first.toggle("Wren");
  await first.bring();
  const none = await open(THREE, { agents: [{ ...CLAUDE, state: "not-found" }] });
  await none.toggle("Wren");
  await none.toggle("Pebble");
  await none.click(/^Set up/);
  const [, toggled] = none.setUp.mock.calls[0]!;
  expect((await open(THREE, { toggled })).ticked()).toEqual(["Scout", "Wren"]);
});

it("#6689: where this device keeps nothing, the bot stays out until the app quits", async () => {
  isBlocked = true;
  const first = await open(THREE, { computer: "engine-3" });
  await first.toggle("Wren");
  await first.bring();
  expect(kept.size).toBe(0);
  expect((await open(THREE, { computer: "engine-3" })).ticked()).toEqual(["Pebble", "Scout"]);
});
