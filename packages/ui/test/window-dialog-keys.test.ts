// Window shortcuts with a modal over the chat. The window and bridge stand in for the host,
// and the page tells us which dialogs are open, independently of where the keyboard is.
import {
  emptyActivity,
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { themePanel } from "../src/appearance/theme-panel.ts";
import { appearanceStore } from "../src/appearance/store.ts";
import { App } from "../src/App.tsx";
import { AppChatEdge } from "../src/apps/AppChat.tsx";
import * as layout from "../src/layout.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld, storage, type Renderer } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

class Part extends EventTarget {
  readonly isConnected = true;
  closest() {
    return null;
  }
  contains(node: unknown) {
    return node === this;
  }
  matches(_selector: string) {
    return false;
  }
  hasAttribute(_name: string) {
    return false;
  }
  querySelector(_selector: string): Part | null {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  checkVisibility() {
    return true;
  }
  getBoundingClientRect() {
    return { width: 650, height: 500 };
  }
  getClientRects() {
    return [this.getBoundingClientRect()];
  }
}
const handlers = new Set<(event: object) => void>();
let tree: Renderer;
let modal: Part | null;
beforeEach(() => {
  modal = null;
  vi.spyOn(appearanceStore(), "start").mockImplementation(() => {});
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  vi.stubGlobal("Element", Part);
  vi.stubGlobal("HTMLElement", Part);
  vi.stubGlobal("HTMLInputElement", class {});
  vi.stubGlobal("HTMLTextAreaElement", class {});
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  Object.assign(document, {
    activeElement: null,
    getElementById: () => ({ scrollIntoView() {} }),
    createElement: () => ({ style: {}, dataset: {}, append() {}, remove() {} }),
    querySelector: (what: string) => (what === "dialog:modal" ? modal : null),
    querySelectorAll: (what: string) => (what === "dialog:modal" && modal ? [modal] : []),
  });
  Object.assign(window, {
    dispatchEvent: () => true,
    addEventListener: (type: string, handler: (event: object) => void) =>
      type === "keydown" && handlers.add(handler),
    removeEventListener: (_: string, handler: (event: object) => void) => handlers.delete(handler),
  });
});
afterEach(async () => {
  await act(() => tree?.unmount());
  handlers.clear();
  storage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const command = { metaKey: true };
async function press(key: string, more: object = command) {
  const event = {
    key,
    target: modal,
    defaultPrevented: false,
    ...more,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  await act(async () => {
    for (const handler of [...handlers]) handler(event);
  });
  return event.defaultPrevented;
}

async function chat(kind: "desktop" | "web" = "desktop") {
  const on = { gatewayId: "engine-one", target: 1, connectedAt: 9 };
  const state = {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...on,
      status: "connected",
      serverVersion: "1.5.0",
      gatewayUrl: "ws://engine.example/ws",
      canOperate: true,
      canAnswer: true,
      engine: true,
    },
    discovery: { ...initialState.discovery, status: "ready", tasksRead: on, botsRead: on },
    bots: [
      { id: "ada", name: "Ada" },
      { id: "pip", name: "Pip" },
    ],
    tasksByBot: {
      ada: [
        {
          key: "plan",
          sessionId: "plan",
          botId: "ada",
          title: "Plan",
          isMain: true,
          status: "idle",
          updatedAt: 1,
        },
      ],
    },
    transcripts: {
      plan: {
        ...emptyActivity,
        linkedRuns: {},
        interSession: [],
        mcpTools: {},
        sessionKey: "plan",
        status: "ready",
        items: [
          {
            id: "m",
            messageId: "m",
            role: "assistant",
            timestamp: 1,
            blocks: [{ kind: "text", text: "Hello", messageId: "m" }],
          },
        ],
        error: null,
        hasMore: false,
        live: null,
        loadedAt: 100,
      },
    },
  } as unknown as ClawtrateState;
  storage.set("clawtrate.selection", JSON.stringify({ bot: "ada", task: "plan" }));
  const asks: string[] = [];
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: (command: BridgeCommand) => {
      asks.push(command.type);
      return new Promise(() => {});
    },
    desktopUpdates: { subscribe: () => () => {}, get: () => new Promise(() => {}) },
    info: { kind, version: "0.0.0-test", readOnly: false },
  } as unknown as ClawtrateBridge;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(App, { info: bridge.info }),
      }),
      {
        createNodeMock: ({ props }: { props: Record<string, unknown> }) => {
          if (props.className === "search-layer") {
            const search = Object.assign(new Part(), {
              ownerDocument: { defaultView: window },
              showModal() {
                modal = search;
              },
            });
            return search;
          }
          return props.className === "conversation" || props.className === "work-panel"
            ? new Part()
            : null;
        },
      },
    );
  });
  return asks;
}

it("#7097: a dialog keeps Escape from closing an app's chat until it closes", async () => {
  const close = vi.fn();
  await act(() => {
    tree = create(
      createElement(AppChatEdge, {
        over: true,
        mainRef: { current: null },
        shellRef: { current: null },
        onClose: close,
      }),
    );
  });
  modal = new Part();
  await press("Escape", {});
  expect(close).not.toHaveBeenCalled();
  modal = null;
  await press("Escape", {});
  expect(close).toHaveBeenCalledOnce();
});

const shortcuts: [string, Partial<KeyboardEvent>][] = [
  ["b", command],
  ["/", command],
  ["\\", command],
  ["[", command],
  ["]", command],
  ["k", command],
  ["y", { ...command, shiftKey: true }],
  ["n", command],
  [",", command],
  ["2", command],
  ["Tab", { ctrlKey: true }],
  ["Tab", { ctrlKey: true, shiftKey: true }],
  ["ArrowDown", { altKey: true }],
  ["ArrowUp", { altKey: true }],
  ["f", { ...command, shiftKey: true }],
  ["f", command],
  ["t", { ...command, code: "KeyT" }],
  ["t", { altKey: true, code: "KeyT" }],
];

it.each(shortcuts)(
  "#7097: a sheet keeps %s %j until it closes, even before focus returns",
  async (key, more) => {
    // Only a browser takes ⌥T: the desktop app has ⌘T, and there ⌥T types its character (#7181).
    const asks = await chat(key === "t" && more.altKey ? "web" : "desktop");
    modal = new Part();
    expect(await press(key, more)).toBe(false);
    expect(asks).not.toContain("newTask");
    modal = null;
    expect(await press(key, more)).toBe(true);
    if (key === "t") expect(asks).toContain("newTask");
  },
);

it("#7097: the Work drawer leaves Tab and Escape to a dialog, then takes Escape again", async () => {
  vi.spyOn(layout, "useMainLayout").mockReturnValue("drawer");
  await chat();
  expect(await press("\\")).toBe(true);
  const work = () => tree.root.findAllByProps({ "data-testid": "work-panel", role: "dialog" });
  expect(work()).toHaveLength(1);
  modal = new Part();
  expect(await press("Tab", {})).toBe(false);
  expect(await press("Tab", { shiftKey: true })).toBe(false);
  await press("Escape", {});
  expect(work()).toHaveLength(1);
  modal = null;
  await press("Escape", {});
  expect(work()).toHaveLength(0);
});

it("#7097: Import theme can still open the theme chooser, but a sheet over it cannot", async () => {
  await chat();
  const importing = new Part();
  importing.querySelector = (selector) => (selector === ".ap-dialog" ? importing : null);
  const over = new Part();
  modal = importing;
  Object.assign(document, {
    querySelectorAll: () => [importing, over],
    activeElement: { closest: () => over },
  });
  const themes = { ...command, shiftKey: true };
  expect(await press("y", themes)).toBe(false);
  Object.assign(document, { activeElement: null, querySelectorAll: () => [importing] });
  expect(await press("y", themes)).toBe(true);
  expect(tree.root.findAllByProps({ "aria-label": "Filter themes" })).toHaveLength(1);
});

it("#7097: a setup sheet that can wait for Settings still lets the person open it", async () => {
  await chat();
  modal = new Part();
  modal.hasAttribute = (name) => name === "data-waits-for-settings";
  expect(await press(",", command)).toBe(true);
  expect(tree.root.findAllByProps({ className: "settings-pane" })).toHaveLength(1);
});

it("#7097: Adjust theme can open the theme chooser with ⇧⌘Y", async () => {
  await chat();
  modal = new Part();
  modal.matches = (selector) => selector === "dialog.ap-adjust";
  expect(await press("y", { ...command, shiftKey: true })).toBe(true);
  expect(tree.root.findAllByProps({ "aria-label": "Filter themes" })).toHaveLength(1);
});

it("#7097: Search leaves ⇧⌘Y to the sheet over it and takes it again when that closes", async () => {
  await chat();
  expect(await press("k")).toBe(true);
  const search = modal;
  expect(search).not.toBeNull();
  const sheet = new Part();
  Object.assign(document, {
    activeElement: { closest: () => sheet },
    querySelectorAll: () => [search, sheet],
  });
  const themes = { ...command, shiftKey: true };
  expect(await press("y", themes)).toBe(false);
  expect(tree.root.findAllByProps({ "aria-label": "Filter themes" })).toHaveLength(0);
  Object.assign(document, { activeElement: null, querySelectorAll: () => [search] });
  expect(await press("y", themes)).toBe(true);
  expect(tree.root.findAllByProps({ "aria-label": "Filter themes" })).toHaveLength(1);
});

it("#7097: a confirmation marked aria-modal keeps ⇧⌘E from opening the theme editor", async () => {
  const open = vi.spyOn(themePanel, "open").mockImplementation(() => {});
  await chat();
  const confirmation = new Part();
  Object.assign(document, {
    querySelector: (what: string) => (what.startsWith('[aria-modal="true"]') ? confirmation : null),
  });
  const edit = { ...command, shiftKey: true };
  expect(await press("e", edit)).toBe(false);
  expect(open).not.toHaveBeenCalled();
  Object.assign(document, { querySelector: () => null });
  expect(await press("e", edit)).toBe(true);
  expect(open).toHaveBeenCalledOnce();
});
