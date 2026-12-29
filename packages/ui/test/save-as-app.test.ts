// Whether a page in a chat offers "Save as app" (#7032): it doesn't, on a computer that has apps and
// for someone who may keep them, with a page that has started and has something set on it. And with
// the switch on, so it is right on the day it comes back: who it is offered to and what it sends.
import type { ChatFile, ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { InteractivePage } from "../src/work/InteractivePage.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: { createNodeMock(): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.mock("react-dom", async (original) => ({
  ...(await original<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/work/page-runtime.ts", () => ({
  pageRuntime: { frame: "<!doctype html><title>frame</title>", worker: "worker" },
}));
// As it ships, unless a test turns it on.
const offer = vi.hoisted(() => ({ on: false }));
vi.mock("../src/work/save-as-app.ts", async (original) => {
  const { OFFERS_SAVE_AS_APP } = await original<{ OFFERS_SAVE_AS_APP: boolean }>();
  return {
    get OFFERS_SAVE_AS_APP() {
      return offer.on || OFFERS_SAVE_AS_APP;
    },
  };
});

type Heard = (event: { source: unknown; data: unknown }) => void;
const hearing = new Set<Heard>();
const listeners = { addEventListener() {}, removeEventListener() {} };
vi.stubGlobal("window", {
  addEventListener: (type: string, listener: Heard) => type === "message" && hearing.add(listener),
  removeEventListener: (_type: string, listener: Heard) => hearing.delete(listener),
  matchMedia: () => ({ ...listeners }),
});
vi.stubGlobal("document", { ...listeners, documentElement: {}, createElement: () => ({}) });
vi.stubGlobal("getComputedStyle", () => ({ colorScheme: "dark", getPropertyValue: () => "" }));
vi.stubGlobal(
  "MutationObserver",
  class {
    observe() {}
    disconnect() {}
  },
);

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
  offer.on = false;
});

const PAGE = "<p>Budget</p>";

/** The bar of a page that has started, with its switch turned on, and what is sent from it. */
async function bar(othersChat = false) {
  const file = {
    ...{ artifactId: "v1", name: "Budget.html", mimeType: "application/vnd.clawtrate.page" },
    sizeBytes: PAGE.length,
  } as unknown as ChatFile;
  const connection = {
    ...{ status: "connected", canManage: true, pageRevisions: true, apps: true },
    ...{ gatewayId: "studio", target: 3, connectedAt: 1 },
  };
  const state = {
    ...{ connection, apps: [] },
    transcripts: { chat: { status: "ready", items: [{ files: [file] }] } },
  };
  const sent: { type: string }[] = [];
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: { type: string }) => {
      if (command.type !== "readChatFile") return void sent.push(command);
      const transfer = { id: null, chunks: 1, data: btoa(PAGE) };
      return { status: "content", bytes: PAGE.length, transfer };
    },
  } as unknown as ClawtrateBridge;
  const frame = { postMessage() {} };
  await act(async () => {
    const shown = createElement(InteractivePage, { taskKey: "chat", file, onSave: () => {} });
    const env = { othersChat } as CardEnv;
    const place = createElement(CardEnvContext.Provider, { value: env, children: shown });
    tree = create(createElement(BridgeProvider, { bridge, children: place }), {
      createNodeMock: () => ({ contentWindow: frame, appendChild() {}, focus() {}, open: false }),
    });
  });
  await act(() => vi.dynamicImportSettled());
  const say = (data: object) =>
    act(async () => {
      for (const heard of [...hearing])
        heard({ source: frame, data: { clawtratePage: true, ...data } });
    });
  await say({ listening: true });
  await say({ started: true });
  await say({ height: 300, controls: true });
  await say({ kept: [["deposit", "on"]] });
  const buttons = tree!.root.findAll((node) => node.type === "button");
  const names = buttons.map((node) => node.props["aria-label"] ?? node.props.children);
  const press = (name: string) =>
    act(async () => (buttons[names.indexOf(name)]!.props.onClick as () => void)());
  return { names, press, sent };
}

it("#7032: a page isn't offered as an app, and keeps the rest of its bar", async () => {
  const { names } = await bar();
  expect(names).toEqual(["Save Budget.html", "Restart page", "Expand page"]);
});

it("#7032: once it is offered again, it sends the page with what is set on it, and only from a chat of one's own", async () => {
  offer.on = true;
  const { names, press, sent } = await bar();
  expect(names).toContain("Save as app");
  await press("Save as app");
  expect(sent).toEqual([
    {
      ...{ type: "savePageAsApp", key: "chat", artifactId: "v1" },
      ...{ stamp: { gatewayId: "studio", target: 3 }, values: [["deposit", "on"]] },
    },
  ]);
  await act(async () => tree!.unmount());
  expect((await bar(true)).names).not.toContain("Save as app");
});
