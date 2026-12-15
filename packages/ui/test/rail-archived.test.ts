// Archiving a bot's only task besides its main conversation keeps Archived reachable under that
// bot before and after a reload, while a bot with no open or archived tasks shows nothing new
// (#2907). Runs the real Rail and useSelection over a real in-process engine.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BridgeCommand, ClawtrateBridge, ClawtrateState } from "@clawtrate/core";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { Rail } from "../src/Rail.tsx";
import { useSelection } from "../src/selection.ts";
import { bot, engine, peer, until, type Peer } from "../../engine-client/test/engine.ts";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAll(predicate: (node: Instance) => boolean): Instance[];
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const hadWindow = "window" in globalThis;
const hadDocument = "document" in globalThis;
const prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const storage = new Map<string, string>();
const localStorageStub = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storage.set(key, value);
  },
  removeItem: (key: string) => {
    storage.delete(key);
  },
  clear: () => storage.clear(),
};

beforeAll(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: localStorageStub,
  });
  if (!hadWindow) {
    (globalThis as { window?: unknown }).window = {
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener: () => {},
      removeEventListener: () => {},
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      localStorage: localStorageStub,
    };
  }
  if (!hadDocument) {
    (globalThis as { document?: unknown }).document = {
      visibilityState: "visible",
      activeElement: null,
      body: {},
      documentElement: {
        dataset: {},
        toggleAttribute: () => {},
        removeAttribute: () => {},
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      getElementById: () => ({}),
      querySelector: () => null,
    };
  }
});

afterAll(() => {
  if (!hadDocument) delete (globalThis as { document?: unknown }).document;
  if (!hadWindow) delete (globalThis as { window?: unknown }).window;
  if (prevLocalStorage) Object.defineProperty(globalThis, "localStorage", prevLocalStorage);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

function bridgeFor(me: Peer): ClawtrateBridge {
  const invoke = (command: BridgeCommand) => me.apply(command as never);
  return {
    getState: () => me.client.state,
    subscribe: (listener: (state: ClawtrateState) => void) => me.client.store.subscribe(listener),
    send: async (command: BridgeCommand) => {
      await invoke(command);
    },
    invoke: invoke as ClawtrateBridge["invoke"],
    info: { kind: "desktop", version: "0.0.0-test", devGateway: null },
  } as unknown as ClawtrateBridge;
}

function RailHarness() {
  const state = useClawtrateState();
  const selection = useSelection(state, true);
  return createElement(Rail, {
    bots: selection.listed,
    knownBotIds: state.bots.map((each) => each.id),
    tasksByBot: state.tasksByBot,
    discovery: state.discovery,
    connection: state.connection,
    catchingUp: false,
    selection,
    onePane: false,
    onOpen: () => {},
    onShowList: () => {},
    theme: "dark",
    onTheme: () => {},
    bubbles: "accent",
    onBubbles: () => {},
    onOpenSettings: () => {},
    onNewBot: () => {},
    inert: false,
    interactive: true,
    sidebar: state.sidebar,
  });
}

const textOf = (node: Instance): string => {
  const parts: string[] = [];
  const walk = (child: unknown): void => {
    if (typeof child === "string" || typeof child === "number") parts.push(String(child));
    else if (Array.isArray(child)) child.forEach(walk);
    else if (child && typeof child === "object" && "props" in child)
      walk((child as Instance).props.children);
  };
  walk(node.props.children);
  return parts.join("");
};

const waitUntil = async (check: () => boolean, label: string, timeoutMs = 4_000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const botGroup = (tree: Renderer, botId: string) =>
  tree.root.findAll(
    (node) =>
      node.props.className === "bot-group" &&
      node.findAllByProps({ "data-testid": "bot", "data-bot": botId }).length > 0,
  )[0];

describe("Rail Archived row after archiving a bot's only task (#2907)", () => {
  it("keeps Archived under the bot before and after a reload and restores the task, while a bot with none stays plain", async () => {
    storage.clear();
    const { address } = await engine([[{ type: "say", pieces: ["Checked."] }]]);
    const first = await peer(address);
    const ottoId = await bot(first, "Otto");
    const pipId = await bot(first, "Pip");
    const { key } = await first.apply({
      type: "createTask",
      botId: ottoId,
      text: "Check the logs",
      label: "Check the logs",
    });
    await until(
      first.client,
      (state) =>
        (state.tasksByBot[ottoId]?.some((t) => t.key === key && t.status === "done") ?? false) &&
        state.bots.some((b) => b.id === pipId),
    );

    let tree!: Renderer;
    await act(async () => {
      tree = create(
        createElement(BridgeProvider, {
          bridge: bridgeFor(first),
          children: createElement(RailHarness),
        }),
      );
    });
    // Select Otto.
    await act(async () => {
      const btn = tree.root.findAllByProps({ "data-testid": "bot", "data-bot": ottoId })[0]!;
      (btn.props.onClick as () => void)();
    });

    // Pip has no open tasks and no archived tasks: no task list and no fold button.
    const pipBefore = botGroup(tree, pipId)!;
    expect(pipBefore.findAllByProps({ "data-testid": "task-list" })).toHaveLength(0);
    expect(pipBefore.findAllByProps({ "data-testid": "archived-group" })).toHaveLength(0);
    expect(pipBefore.findAll((n) => n.props.className === "icon-button bot-toggle")).toHaveLength(
      0,
    );

    // Otto has one task row and Archived (closed).
    const ottoBefore = botGroup(tree, ottoId)!;
    expect(ottoBefore.findAllByProps({ "data-testid": "task", "data-key": key })).toHaveLength(1);
    const archivedBefore = ottoBefore.findAll(
      (n) => n.props.className === "task task-more archived-toggle",
    )[0]!;
    expect(archivedBefore.props["aria-expanded"]).toBe(false);

    // Archive Otto's only task besides its main chat.
    await act(async () => {
      await first.apply({
        type: "archiveTask",
        key,
        stop: false,
        stamp: {
          gatewayId: first.client.state.connection.gatewayId,
          target: first.client.state.connection.target,
          connectedAt: first.client.state.connection.connectedAt,
        },
      });
    });

    await waitUntil(
      () => botGroup(tree, ottoId)!.findAllByProps({ "data-testid": "task" }).length === 0,
      "archived task to leave Otto's open rows",
    );

    // Before reload: Otto still shows Archived (closed by default) and its fold button.
    const ottoAfterArchive = botGroup(tree, ottoId)!;
    expect(ottoAfterArchive.findAllByProps({ "data-testid": "task" })).toHaveLength(0);
    const archivedAfterArchive = ottoAfterArchive.findAll(
      (n) => n.props.className === "task task-more archived-toggle",
    );
    expect(archivedAfterArchive).toHaveLength(1);
    expect(archivedAfterArchive[0]!.props["aria-expanded"]).toBe(false);

    // Simulate a reload: unmount, clear local state, open a brand-new engine session, remount.
    await act(async () => {
      tree.unmount();
    });
    storage.clear();
    const reloaded = await peer(address);
    await until(
      reloaded.client,
      (state) => state.bots.some((b) => b.id === ottoId) && state.bots.some((b) => b.id === pipId),
    );

    await act(async () => {
      tree = create(
        createElement(BridgeProvider, {
          bridge: bridgeFor(reloaded),
          children: createElement(RailHarness),
        }),
      );
    });
    // Open Otto after reload.
    await act(async () => {
      const btn = tree.root.findAllByProps({ "data-testid": "bot", "data-bot": ottoId })[0]!;
      (btn.props.onClick as () => void)();
    });

    // Pip still shows nothing new.
    const pipReloaded = botGroup(tree, pipId)!;
    expect(pipReloaded.findAllByProps({ "data-testid": "archived-group" })).toHaveLength(0);
    expect(pipReloaded.findAll((n) => n.props.className === "icon-button bot-toggle")).toHaveLength(
      0,
    );

    // Otto shows Archived (closed by default) with no open task rows.
    const ottoReloaded = botGroup(tree, ottoId)!;
    expect(ottoReloaded.findAllByProps({ "data-testid": "task" })).toHaveLength(0);
    const archivedToggle = ottoReloaded.findAll(
      (n) => n.props.className === "task task-more archived-toggle",
    );
    expect(archivedToggle).toHaveLength(1);
    expect(archivedToggle[0]!.props["aria-expanded"]).toBe(false);

    // Otto's bot menu offers Hide tasks / Show tasks even with no open tasks besides main.
    const openBotMenu = async () => {
      const botBtn = tree.root.findAllByProps({ "data-testid": "bot", "data-bot": ottoId })[0]!;
      await act(async () => {
        (botBtn.props.onContextMenu as (event: unknown) => void)({
          preventDefault: () => {},
          clientX: 100,
          clientY: 100,
          currentTarget: { isConnected: false },
        });
      });
    };
    await openBotMenu();
    const hideItem = tree.root
      .findAllByProps({ role: "menuitem" })
      .find((item) => textOf(item) === "Hide tasks");
    expect(hideItem).toBeDefined();
    await act(async () => {
      (hideItem!.props.onClick as () => void)();
    });
    expect(
      botGroup(tree, ottoId)!.findAllByProps({ "data-testid": "archived-group" }),
    ).toHaveLength(0);

    await openBotMenu();
    const showItem = tree.root
      .findAllByProps({ role: "menuitem" })
      .find((item) => textOf(item) === "Show tasks");
    expect(showItem).toBeDefined();
    await act(async () => {
      (showItem!.props.onClick as () => void)();
    });
    const archivedToggleAgain = botGroup(tree, ottoId)!.findAll(
      (n) => n.props.className === "task task-more archived-toggle",
    );
    expect(archivedToggleAgain).toHaveLength(1);
    expect(archivedToggleAgain[0]!.props["aria-expanded"]).toBe(false);

    // Open Archived and restore the task.
    await act(async () => {
      (archivedToggleAgain[0]!.props.onClick as () => void)();
    });
    await waitUntil(
      () =>
        botGroup(tree, ottoId)!.findAllByProps({ "data-testid": "archived-task", "data-key": key })
          .length === 1,
      "archived task row to load under Otto",
    );

    const archivedRow = botGroup(tree, ottoId)!.findAllByProps({
      "data-testid": "archived-task",
      "data-key": key,
    })[0]!;
    expect(textOf(archivedRow)).toContain("Check the logs");

    await act(async () => {
      (archivedRow.props.onClick as (event: unknown) => void)({
        preventDefault: () => {},
        detail: 1,
        clientX: 100,
        clientY: 100,
        currentTarget: {
          isConnected: false,
          getBoundingClientRect: () => ({ left: 0, right: 200, top: 0, bottom: 30 }),
        },
      });
    });

    const restoreItem = tree.root
      .findAllByProps({ role: "menuitem" })
      .find((item) => textOf(item).includes("Restore"));
    expect(restoreItem).toBeDefined();
    await act(async () => {
      (restoreItem!.props.onClick as () => void)();
    });

    await waitUntil(
      () =>
        botGroup(tree, ottoId)!.findAllByProps({ "data-testid": "task", "data-key": key })
          .length === 1,
      "restored task to return under Otto",
    );
    expect(reloaded.client.state.bots.find((b) => b.id === ottoId)?.archivedTasks).toBeUndefined();

    await act(async () => {
      tree.unmount();
    });
  });
});
