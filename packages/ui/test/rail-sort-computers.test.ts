// The list on the left with the bots of two computers (#7425): one sort for all of them, kept as
// another computer comes into use, and a drag that moves only the bot in hand. Made-up computers.
import {
  initialState,
  type Bot,
  type BotHome,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { Menu, type MenuEntry } from "../src/Menu.tsx";
import { Rail } from "../src/Rail.tsx";
import { useSelection } from "../src/selection.ts";
import { act, create, setUpRailWorld, storage, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => storage.clear());

/** Each computer's bots, the one with the latest activity first. */
const BOTS = { here: ["zed", "ada"], studio: ["yan", "ben"] };
type Where = keyof typeof BOTS;

function windowOn(on: Where, studioOrder?: string[]): ClawtrateState {
  const homes = (Object.keys(BOTS) as Where[]).map((id): BotHome => {
    const pinned = id === "studio" && studioOrder;
    const names = pinned ? [...BOTS[id], "pip"] : BOTS[id];
    return {
      ...{ id, name: id, kind: id === "here" ? "here" : "code", gatewayId: `engine-${id}` },
      ...{ current: id === on, connected: true },
      ...(pinned && {
        sidebar: {
          status: "ok" as const,
          prefs: { pins: ["pip"], hidden: [], sections: [], order: pinned },
        },
      }),
      bots: names.map((name) => ({ id: name, name, theme: null }) as Bot),
      tasksByBot: Object.fromEntries(
        names.map((name, at) => [
          name,
          [
            {
              ...{ key: `${name}-main`, botId: name, sessionId: null, title: "Main", isMain: true },
              ...{ preview: null, status: "idle", unread: false, updatedAt: 1000 - at },
            } as Task,
          ],
        ]),
      ),
    };
  });
  const home = homes.find(({ id }) => id === on)!;
  const read = { gatewayId: home.gatewayId ?? null, target: on === "here" ? 1 : 2, connectedAt: 1 };
  return {
    ...initialState,
    botHomeId: on,
    connection: {
      ...{ ...initialState.connection, ...read, status: "connected", engine: true },
      ...{ canOperate: true, canManage: true },
    },
    discovery: { ...initialState.discovery, status: "ready", botsRead: read, tasksRead: read },
    ...(home.sidebar && { sidebar: home.sidebar }),
    bots: home.bots,
    tasksByBot: home.tasksByBot,
    botHomes: homes,
  };
}

function RailOnState() {
  const state = useClawtrateState();
  const selection = useSelection(state, true);
  return createElement(Rail, {
    ...{ botHomes: state.botHomes, botHomeId: state.botHomeId, bots: selection.listed },
    knownBotIds: state.bots.map(({ id }) => id),
    ...{ tasksByBot: state.tasksByBot, discovery: state.discovery, connection: state.connection },
    ...{ catchingUp: false, selection, onePane: false, inert: false, interactive: true },
    ...{ sidebar: state.sidebar, onOpen() {}, onShowList() {}, onShowWaiting: () => false },
    onShowCard() {},
    ...{ onOpenSettings() {}, onNewBot() {} },
  });
}

async function draw(on: Where, studioOrder?: string[]) {
  let state = windowOn(on, studioOrder);
  const listeners = new Set<() => void>();
  const bridge = {
    getState: () => state,
    subscribe: (told: () => void) => (listeners.add(told), () => listeners.delete(told)),
    invoke: () => new Promise(() => {}),
    info: { kind: "desktop", version: "0.0.0-test" },
  } as unknown as ClawtrateBridge;
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(RailOnState) }));
  });
  const button = (test: (props: Record<string, unknown>) => boolean) =>
    tree.root.findAll(({ type, props }) => type === "button" && test(props))[0]!;
  const sort = () => button((props) => String(props["aria-label"]).startsWith("Sort bots"));
  const currentTarget = {
    getBoundingClientRect: () => ({ left: 0, right: 200, top: 0, bottom: 30 }),
  };
  const event = { currentTarget, preventDefault() {}, clientX: 0, clientY: 0 };
  const choose = async (label: string) => {
    const entries = tree.root.findAll(({ type }) => type === Menu)[0]!.props.entries as MenuEntry[];
    const entry = entries.find((each) => "label" in each && each.label === label);
    await act(async () => (entry as { onSelect: () => void }).onSelect());
  };
  return {
    order: () =>
      tree.root.findAllByProps({ "data-testid": "bot" }).map(({ props }) => props["data-bot"]),
    sorted: () => String(sort().props["aria-label"]),
    sortBy: async (label: string) => {
      await act(async () => (sort().props.onClick as (event: object) => void)(event));
      await choose(label);
    },
    move: async (id: string, label: string) => {
      const row = button((props) => props["data-bot"] === id);
      await act(async () => (row.props.onContextMenu as (event: object) => void)(event));
      await choose(label);
    },
    offersUndo: () => button((props) => props.children === "Undo") !== undefined,
    undo: () =>
      act(async () => (button((props) => props.children === "Undo").props.onClick as () => void)()),
    use: (next: Where, order = studioOrder) =>
      act(async () => {
        state = windowOn(next, order);
        for (const told of listeners) told();
      }),
    end: () => act(async () => tree.unmount()),
  };
}

it("#7425: Sort bots sorts the bots of every computer, and stays as another computer comes into use and after a restart", async () => {
  const list = await draw("here");
  expect(list.order()).toEqual(["zed", "ada", "yan", "ben"]);
  await list.sortBy("Name");
  expect(list.order()).toEqual(["ada", "zed", "ben", "yan"]);
  await list.use("studio");
  expect(list.sorted()).toBe("Sort bots: Name");
  expect(list.order()).toEqual(["ada", "zed", "ben", "yan"]);
  await list.end();
  const again = await draw("studio");
  expect(again.sorted()).toBe("Sort bots: Name");
  expect(again.order()).toEqual(["ada", "zed", "ben", "yan"]);
  await again.end();
});

it("#7425: sorts chosen for each computer before give way to the one of the computer in use", async () => {
  const kept = { pinned: [], hidden: [], sections: [], manual: [] };
  storage.set("clawtrate.roster:gateway:engine-studio", JSON.stringify({ ...kept, sort: "name" }));
  const list = await draw("here");
  expect(list.order()).toEqual(["zed", "ada", "yan", "ben"]);
  await list.use("studio");
  expect(list.sorted()).toBe("Sort bots: Recent activity");
  expect(list.order()).toEqual(["zed", "ada", "yan", "ben"]);
  await list.end();
});

it("#8085: moving a bot keeps the other computer's displayed order alongside its shared pins until it has an order", async () => {
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  onTestFinished(() => void vi.unstubAllGlobals());
  const list = await draw("here", []);
  await list.sortBy("Name");
  expect(list.order()).toEqual(["pip", "ada", "zed", "ben", "yan"]);
  await list.move("ada", "Move down");
  expect(list.order()).toEqual(["pip", "zed", "ada", "ben", "yan"]);
  await list.use("studio");
  expect(list.order()).toEqual(["pip", "zed", "ada", "ben", "yan"]);
  await list.use("here", ["yan", "ben"]);
  expect(list.order()).toEqual(["pip", "zed", "ada", "yan", "ben"]);
  await list.end();
});

it("#7425: moving a bot keeps the other computer’s bots in their displayed order", async () => {
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  onTestFinished(() => void vi.unstubAllGlobals());
  const list = await draw("here");
  await list.sortBy("Name");
  await list.move("ada", "Move down");
  expect(list.sorted()).toBe("Sort bots: Your order, this device only");
  expect(list.order()).toEqual(["zed", "ada", "ben", "yan"]);
  await list.use("studio");
  expect(list.order()).toEqual(["zed", "ada", "ben", "yan"]);
  await list.end();
});

it("#7424: Undo of a move takes back the sort for every computer, also after a restart, and leaves the other computer's bots no order", async () => {
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  onTestFinished(() => void vi.unstubAllGlobals());
  const list = await draw("here");
  await list.sortBy("Name");
  await list.move("ada", "Move down");
  expect(list.order()).toEqual(["zed", "ada", "ben", "yan"]);
  await list.undo();
  expect(list.sorted()).toBe("Sort bots: Name");
  expect(list.order()).toEqual(["ada", "zed", "ben", "yan"]);
  // Moved again from another sort, they keep the order they have then.
  await list.sortBy("Recent activity");
  await list.move("ada", "Move up");
  expect(list.order()).toEqual(["ada", "zed", "yan", "ben"]);
  await list.undo();
  await list.end();
  const again = await draw("here");
  expect(again.sorted()).toBe("Sort bots: Recent activity");
  expect(again.order()).toEqual(["zed", "ada", "yan", "ben"]);
  await again.end();
});

it("#7424: Undo of a move goes as another computer comes into use, whose own order stays", async () => {
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  onTestFinished(() => void vi.unstubAllGlobals());
  const studio = "clawtrate.roster:gateway:engine-studio";
  const own = JSON.stringify({ pinned: [], hidden: [], sections: [], manual: ["ben", "yan"] });
  storage.set(studio, own);
  const list = await draw("here");
  await list.move("zed", "Move down");
  expect(list.order()).toEqual(["ada", "zed", "ben", "yan"]);
  expect(list.offersUndo()).toBe(true);
  await list.use("studio");
  expect(list.offersUndo()).toBe(false);
  expect(list.order()).toEqual(["ada", "zed", "ben", "yan"]);
  expect(storage.get(studio)).toBe(own);
  await list.end();
});
