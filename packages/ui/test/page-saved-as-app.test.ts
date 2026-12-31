// A later version of a page that was saved as an app: its bar opens the app in Apps, and offers
// nothing where the engine has no apps, since nothing would open there.
import type { ChatFile, ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, Fragment } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { AppCard, ChatApps, OpenAppContext } from "../src/apps/AppCard.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { AppSurface } from "../src/apps/AppSurface.tsx";
import { InteractivePage, PageSurface } from "../src/work/InteractivePage.tsx";
import { startVersion } from "../src/work/page-edits.ts";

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

vi.mock("../src/bots/Dialog.tsx", () => ({
  Confirm: (props: object) => createElement("section", props),
}));
vi.mock("../src/work/page-runtime.ts", () => ({
  pageRuntime: { frame: "", worker: "" },
}));
vi.stubGlobal(
  "MutationObserver",
  class {
    observe() {}
    disconnect() {}
  },
);

const listeners = { addEventListener() {}, removeEventListener() {} };
const sheet = { focus: vi.fn(), scrollIntoView: vi.fn() };
const find = vi.fn(() => sheet);
const dataset = { motion: "" };
vi.stubGlobal("CSS", { escape: (id: string) => id });
vi.stubGlobal("window", { ...listeners, matchMedia: () => ({ ...listeners }) });
vi.stubGlobal("document", {
  ...listeners,
  documentElement: { dataset },
  querySelector: find,
  createElement: () => ({}),
});

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
});

const page = (artifactId: string, more: object = {}) =>
  ({
    ...{ artifactId, name: "Budget.html", mimeType: "application/vnd.clawtrate.page" },
    ...{ sizeBytes: 20, ...more },
  }) as unknown as ChatFile;

/** The names of the bar's buttons, for the page's second version, saved as an app. */
async function buttons(apps: boolean, both = false, revision = false) {
  const files = [page("v1"), page("v2", { updates: "v1", page: "v1", app: "budget" })];
  const state = {
    connection: {
      status: "connected",
      canManage: true,
      pageRevisions: true,
      apps,
      gatewayId: "studio",
      target: 1,
      connectedAt: 1,
    },
    transcripts: { chat: { status: "ready", items: files.map((file) => ({ files: [file] })) } },
    ...(apps && { apps: [{ id: "budget", name: "Budget", saved: true, version: 1 }] }),
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async ({ type }: { type: string }) => {
      if (type !== "readChatFile") return new Promise(() => {});
      const transfer = { id: null, chunks: 1, data: btoa("<input>") };
      return { status: "content", bytes: 7, transfer };
    },
  } as unknown as ClawtrateBridge;
  const opened = vi.fn();
  await act(async () => {
    const children = createElement(
      Fragment,
      null,
      createElement(InteractivePage, { taskKey: "chat", file: files[0]! }),
      revision && createElement(InteractivePage, { taskKey: "chat", file: files[1]! }),
      both && createElement(AppCard, { file: files[1]! }),
    );
    const place = createElement(OpenAppContext.Provider, {
      value: opened,
      children: createElement(ChatApps, { children }),
    });
    tree = create(createElement(BridgeProvider, { bridge, children: place }), {
      createNodeMock: () => ({ appendChild() {}, focus() {}, open: false }),
    });
  });
  const all = tree!.root.findAll((node) => node.type === "button");
  const open = all.filter((node) => node.props.children === "Open in Apps");
  const press = (at = 0) => act(async () => (open[at]!.props.onClick as () => void)());
  return { names: all.map((node) => node.props.children), opened, press };
}

it("a page's later version saved as an app opens it in Apps, and has no such button where there are none", async () => {
  const bar = await buttons(true);
  await bar.press();
  expect(bar.opened.mock.calls).toEqual([["budget"]]);
  await act(async () => tree!.unmount());
  const off = await buttons(false);
  expect(off.names).not.toContain("Open in Apps");
  expect(off.names).not.toContain("Save as app");
});

it.each(["app", "saved page revision"])(
  "#7855: Open in Apps asks before leaving an unfinished %s in the chat",
  async (kind) => {
    const card = kind === "app";
    const { press, opened } = await buttons(true, true);
    const frame = () =>
      tree!.root.findAll(({ type }) => type === (card ? AppSurface : PageSurface))[0]!;
    const edit = (value: boolean) =>
      act(async () => (frame().props.onEdited as ((value: boolean) => void) | undefined)?.(value));
    const confirm = () => tree!.root.findAll(({ type }) => type === "section")[0];
    const original = frame();
    // Open from the other copy, which has no edit of its own.
    await edit(true);
    await press(card ? 0 : 1);
    expect(opened).not.toHaveBeenCalled();
    expect(confirm()?.props.cancel).toBe("Keep editing");
    await act(async () => (confirm()!.props.onCancel as () => void)());
    expect(confirm()).toBeUndefined();
    expect(frame()).toBe(original);
    expect(opened).not.toHaveBeenCalled();
    await press();
    await act(async () => (confirm()!.props.onAction as () => void)());
    expect(opened.mock.calls).toEqual([["budget"]]);
    await edit(false);
    await press(card ? 1 : 0);
    expect(opened.mock.calls).toEqual([["budget"], ["budget"]]);
    expect(confirm()).toBeUndefined();
  },
);

it("#7193: Show page focuses the named page before scrolling and respects both motion choices", async () => {
  startVersion("v2");
  await buttons(false, false, true);
  const [group] = tree!.root.findAll((node) => node.props.role === "group");
  const [show] = tree!.root.findAll(
    (node) => node.type === "button" && node.props.children === "Show page",
  );
  for (const choice of ["usual", "system", "app"]) {
    dataset.motion = choice === "app" ? "reduce" : "";
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: choice === "system" && query === "(prefers-reduced-motion: reduce)",
    }));
    sheet.focus.mockClear();
    sheet.scrollIntoView.mockClear();
    (show!.props.onClick as () => void)();
    expect(sheet.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(sheet.focus).toHaveBeenCalledBefore(sheet.scrollIntoView);
    expect(sheet.scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      behavior: choice === "usual" ? "smooth" : "instant",
    });
  }
  expect(find).toHaveBeenCalledWith('[data-page="v1"] > [role="group"]');
  expect(group!.props).toMatchObject({ "aria-label": "Budget", tabIndex: -1 });
});
