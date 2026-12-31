// The real Rail and useSelection over a real in-process engine, drawn with react-test-renderer: the
// harness the rail's tests share. `setUpRailWorld()` stands in a window, a document and storage for
// the file's tests.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, beforeAll } from "vitest";
import type { BridgeCommand, ClawtrateBridge, ClawtrateState } from "@clawtrate/core";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { Rail } from "../src/Rail.tsx";
import { useSelection } from "../src/selection.ts";
import type { Peer } from "../../engine-client/test/engine.ts";

export type Instance = {
  /** The element's tag name, or its component. */
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
  findAll(predicate: (node: Instance) => boolean): Instance[];
  findAllByProps(props: Record<string, unknown>): Instance[];
};
export type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const testRenderer = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
export const { act } = testRenderer;
/** What the file's tests drew: a tree left standing has a clock that goes on after them. */
const trees: Renderer[] = [];
export const create = (element: unknown, options?: unknown): Renderer => {
  const tree = testRenderer.create(element, options);
  trees.push(tree);
  return tree;
};
export const storage = new Map<string, string>();

/** A window, a document and storage for this file's tests, taken away after them. */
export function setUpRailWorld() {
  const hadWindow = "window" in globalThis;
  const hadDocument = "document" in globalThis;
  const hadFrame = "requestAnimationFrame" in globalThis;
  const prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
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
    if (!hadFrame)
      (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;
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
          hasAttribute: () => false,
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        getElementById: () => ({}),
        querySelector: () => null,
      };
      (globalThis as { MutationObserver?: unknown }).MutationObserver = class {
        observe() {}
        disconnect() {}
      };
    }
  });
  afterAll(async () => {
    // First, while its document is there: `railTime.ts` looks at it on each tick.
    await act(() => {
      for (const tree of trees.splice(0)) tree.unmount();
    });
    if (!hadDocument) {
      delete (globalThis as { document?: unknown }).document;
      delete (globalThis as { MutationObserver?: unknown }).MutationObserver;
    }
    if (!hadWindow) delete (globalThis as { window?: unknown }).window;
    if (!hadFrame) delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    if (prevLocalStorage) Object.defineProperty(globalThis, "localStorage", prevLocalStorage);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  });
}

/** What each `<details>` the cards drew is watched by, by the element. */
const watching = new Map<object, () => void>();

/**
 * The browser's MutationObserver as a card's `<details>` uses it (cards/BotRequests.tsx), for this
 * file's tests: it hears what `setOpen` changes.
 */
export function setUpOpenWatch() {
  const had = "MutationObserver" in globalThis;
  beforeAll(() => {
    if (!had)
      (globalThis as { MutationObserver?: unknown }).MutationObserver = class {
        hear: () => void;
        constructor(hear: () => void) {
          this.hear = hear;
        }
        observe(node: object) {
          watching.set(node, this.hear);
        }
        disconnect() {
          for (const [node, hear] of watching) if (hear === this.hear) watching.delete(node);
        }
      };
  });
  afterAll(() => {
    if (!had) delete (globalThis as { MutationObserver?: unknown }).MutationObserver;
  });
}

/**
 * A `<details>` opened or folded, by the person or as React drew it. The card hears it at once, where
 * a browser waits for the running task to end. hand-to-engine's #4324 checks cover that order.
 */
export function setOpen(node: object, open: boolean) {
  Object.assign(node, { open });
  watching.get(node)?.();
}

export function bridgeFor(me: Peer): ClawtrateBridge {
  const invoke = (command: BridgeCommand) => me.apply(command as never);
  return {
    getState: () => me.client.state,
    subscribe: (listener: (state: ClawtrateState) => void) => me.client.store.subscribe(listener),
    send: async (command: BridgeCommand) => {
      await invoke(command);
    },
    invoke: invoke as ClawtrateBridge["invoke"],
    info: { kind: "desktop", version: "0.0.0-test" },
  } as unknown as ClawtrateBridge;
}

type RailProps = Partial<Parameters<typeof Rail>[0]>;

function RailHarness(props: RailProps) {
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
    onShowWaiting: () => false,
    onShowCard: () => {},
    onOpenSettings: () => {},
    onNewBot: () => {},
    inert: false,
    interactive: true,
    sidebar: state.sidebar,
    ...props,
  });
}

/** The rail drawn on `me`'s connection; `options` are the renderer's own. */
export const drawRail = async (
  me: Peer,
  props: RailProps = {},
  options?: unknown,
): Promise<Renderer> => (await changingRail(me, props, options)).tree;

/** The rail drawn on `me`'s connection, and `change` to draw it again with other props. */
export async function changingRail(me: Peer, props: RailProps, options?: unknown) {
  const bridge = bridgeFor(me);
  const drawn = (now: RailProps) =>
    createElement(BridgeProvider, { bridge, children: createElement(RailHarness, now) });
  let tree!: Renderer;
  await act(async () => {
    tree = create(drawn(props), options);
  });
  return { tree, change: (now: RailProps) => act(async () => tree.update(drawn(now))) };
}

export const textOf = (node: Instance): string => {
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

/** Every word drawn under `root`: `textOf` reads what one element was given, not what it drew. */
export const drawnText = (root: Instance): string =>
  root
    .findAll(({ type }) => typeof type === "string")
    .flatMap(({ props }) => [props.children].flat(9).filter((each) => typeof each === "string"))
    .join(" ");

export const waitUntil = async (check: () => boolean, label: string, timeoutMs = 4_000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
};

/** A bot's row in the bot list. */
export const botRow = (tree: Renderer, botId: string) =>
  tree.root.findAllByProps({ "data-testid": "bot", "data-bot": botId })[0];

/** Press a bot's row. */
export const pressBot = (tree: Renderer, botId: string) =>
  act(async () => {
    (botRow(tree, botId)!.props.onClick as () => void)();
  });

/** The task list under the selected bot, even when several bots are unfolded. */
export const taskBlock = (tree: Renderer) =>
  tree.root.findAll(
    (node) =>
      node.props["data-testid"] === "task-list" &&
      node.findAllByProps({ "aria-current": "true" }).length > 0,
  )[0];

/** Elements by class name. */
export const byClass = (node: Instance, className: string) =>
  node.findAll((each) => each.props.className === className);
