// A bot dragged in the main list starts the person's own order "from the order shown" (#7424). The
// bots in a section are in that order too, and nobody moved them. Made-up bots.
import {
  initialState,
  type Bot,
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

/** As the engine lists them: the one made first, first. By name or by activity they go otherwise. */
const MADE = ["zed", "ada", "yan", "ben"];
const ACTIVE = ["ada", "zed", "ben", "yan"];

const read = { gatewayId: "engine-here", target: 1, connectedAt: 1 };
const state: ClawtrateState = {
  ...initialState,
  connection: {
    ...{ ...initialState.connection, ...read, status: "connected", engine: true },
    ...{ canOperate: true, canManage: true },
  },
  discovery: { ...initialState.discovery, status: "ready", botsRead: read, tasksRead: read },
  bots: MADE.map((name) => ({ id: name, name, theme: null }) as Bot),
  tasksByBot: Object.fromEntries(
    ACTIVE.map((name, at) => [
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

function RailOnState() {
  const now = useClawtrateState();
  const selection = useSelection(now, true);
  return createElement(Rail, {
    bots: selection.listed,
    knownBotIds: now.bots.map(({ id }) => id),
    ...{ tasksByBot: now.tasksByBot, discovery: now.discovery, connection: now.connection },
    ...{ catchingUp: false, selection, onePane: false, inert: false, interactive: true },
    ...{ sidebar: now.sidebar, onOpen() {}, onShowList() {}, onShowWaiting: () => false },
    onShowCard() {},
    ...{ onOpenSettings() {}, onNewBot() {} },
  });
}

async function draw() {
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  onTestFinished(() => void vi.unstubAllGlobals());
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: () => new Promise(() => {}),
    info: { kind: "desktop", version: "0.0.0-test" },
  } as unknown as ClawtrateBridge;
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(RailOnState) }));
  });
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
    move: async (id: string, label: string) => {
      const row = tree.root.findAll(
        ({ type, props }) => type === "button" && props["data-bot"] === id,
      )[0]!;
      await act(async () => (row.props.onContextMenu as (event: object) => void)(event));
      await choose(label);
    },
  };
}

const kept = (sections: { name: string; bots: string[] }[]) =>
  storage.set(
    "clawtrate.roster:gateway:engine-here",
    JSON.stringify({ pinned: [], hidden: [], sections, manual: [] }),
  );

it("#9445: with no section, moving a bot leaves the others in the order shown", async () => {
  kept([]);
  const list = await draw();
  expect(list.order()).toEqual(["ada", "zed", "ben", "yan"]);
  await list.move("ada", "Move down");
  expect(list.order()).toEqual(["zed", "ada", "ben", "yan"]);
});

it("#9445: moving a bot in the main list leaves the bots in a section in the order shown", async () => {
  kept([{ name: "Work", bots: ["yan", "ben"] }]);
  const list = await draw();
  expect(list.order()).toEqual(["ada", "zed", "ben", "yan"]);
  await list.move("ada", "Move down");
  expect(list.order()).toEqual(["zed", "ada", "ben", "yan"]);
});
