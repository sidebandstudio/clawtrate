// A later version of a page that was saved as an app: its bar opens the app in Apps, and offers
// nothing where the engine has no apps, since nothing would open there.
import type { ChatFile, ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { OpenAppContext } from "../src/apps/AppCard.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { InteractivePage } from "../src/work/InteractivePage.tsx";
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
async function buttons(apps: boolean) {
  const files = [page("v1"), page("v2", { updates: "v1", page: "v1", app: "budget" })];
  const state = {
    connection: { status: "connected", canManage: true, pageRevisions: true, apps },
    transcripts: { chat: { status: "ready", items: files.map((file) => ({ files: [file] })) } },
    ...(apps && { apps: [] }),
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  const opened = vi.fn();
  await act(async () => {
    const shown = files.map((file) =>
      createElement(InteractivePage, { key: file.artifactId, taskKey: "chat", file }),
    );
    const place = createElement(OpenAppContext.Provider, { value: opened, children: shown });
    tree = create(createElement(BridgeProvider, { bridge, children: place }), {
      createNodeMock: () => ({ appendChild() {}, focus() {}, open: false }),
    });
  });
  const all = tree!.root.findAll((node) => node.type === "button");
  const open = all.find((node) => node.props.children === "Open in Apps");
  (open?.props.onClick as (() => void) | undefined)?.();
  return { names: all.map((node) => node.props.children), opened: opened.mock.calls };
}

it("a page's later version saved as an app opens it in Apps, and has no such button where there are none", async () => {
  expect((await buttons(true)).opened).toEqual([["budget"]]);
  await act(async () => tree!.unmount());
  const off = await buttons(false);
  expect(off.names).not.toContain("Open in Apps");
  expect(off.names).not.toContain("Save as app");
});

it("#7193: Show page focuses the named page before scrolling and respects both motion choices", async () => {
  startVersion("v2");
  await buttons(false);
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
