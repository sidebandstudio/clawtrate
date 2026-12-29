// Escape around a note being written on a bot's page (#5912): the real page, its frame a stand-in
// that says what the page's own script would.
import type { ChatFile, ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { InteractivePage, PageRequestContext } from "../src/work/InteractivePage.tsx";
import { clearEdits, draftOf, dropDraft } from "../src/work/page-edits.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(
    element: unknown,
    options?: { createNodeMock(element: { type: unknown; props: object }): unknown },
  ): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.mock("react-dom", async (original) => ({
  ...(await original<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/work/page-runtime.ts", () => ({
  pageRuntime: { frame: "<!doctype html><title>frame</title>", worker: "worker" },
}));

const HTML = "<h1>Budget</h1>";
type Heard = (event: { source: unknown; data: unknown }) => void;
const hearing = new Set<Heard>();
const listeners = { addEventListener() {}, removeEventListener() {} };
const contentWindow = { postMessage() {} };
/** What has the keyboard: a button by its name, the note's field, or nothing. */
let focused: string | null = null;
let tree: Renderer;

beforeEach(async () => {
  focused = null;
  vi.stubGlobal("window", {
    addEventListener: (type: string, heard: Heard) => type === "message" && hearing.add(heard),
    removeEventListener: (_type: string, heard: Heard) => hearing.delete(heard),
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
  const file = {
    ...{ artifactId: "v1", name: "Budget.html", mimeType: "application/vnd.clawtrate.page" },
    ...{ sizeBytes: 20, messageId: "m1" },
  } as unknown as ChatFile;
  const state = {
    connection: {
      ...{ status: "connected", canManage: true, pageRevisions: true },
      ...{ target: "here", gatewayId: "e1", connectedAt: 1 },
    },
    transcripts: { chat: { status: "ready", items: [{ files: [file] }], outbox: [], runs: [] } },
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async () => ({
      ...{ status: "content", bytes: HTML.length },
      transfer: { id: null, chunks: 1, data: Buffer.from(HTML).toString("base64") },
    }),
  } as unknown as ClawtrateBridge;
  await act(async () => {
    const page = createElement(InteractivePage, { taskKey: "chat", file });
    const asks = createElement(PageRequestContext.Provider, {
      value: { current: async () => null },
      children: page,
    });
    tree = create(createElement(BridgeProvider, { bridge, children: asks }), {
      createNodeMock: ({ type, props }) => {
        const name =
          type === "textarea" ? "note" : (props as { "aria-label"?: string })["aria-label"];
        return {
          ...{ appendChild() {}, open: false, contentWindow },
          focus: () => void (focused = name ?? null),
          blur: () => void (focused = null),
        };
      },
    });
  });
  await act(() => vi.dynamicImportSettled());
});
afterEach(async () => {
  await act(async () => tree.unmount());
  dropDraft("v1");
  clearEdits("v1");
  vi.unstubAllGlobals();
});

const find = (test: (node: Instance) => boolean) => tree.root.findAll(test)[0];
const button = (name: string) =>
  find((node) => node.type === "button" && node.props["aria-label"] === name);
const field = () => find((node) => node.type === "textarea");
/** Whether the page is being marked: its button says so. */
const marking = () => button("Done marking") !== undefined;
const says = (data: object) =>
  act(async () => {
    for (const heard of hearing)
      heard({ source: contentWindow, data: { clawtratePage: true, ...data } });
  });
/** Escape on `node`: whether it was taken there, and so closes nothing around it. */
async function escape(node: Instance | undefined, isComposing = false) {
  const [preventDefault, stopPropagation] = [vi.fn(), vi.fn()];
  const event = { key: "Escape", nativeEvent: { isComposing }, preventDefault, stopPropagation };
  await act(async () => (node?.props.onKeyDown as ((event: object) => void) | undefined)?.(event));
  return preventDefault.mock.calls.length > 0 && stopPropagation.mock.calls.length > 0;
}
/** Marking on, and `words` in the note on the page's heading. */
async function write(words: string) {
  await act(async () => (button("Mark an edit")!.props.onClick as () => void)());
  const at = { start: "s", place: "0", name: "", words: "Budget", same: 1 };
  await says({ pointed: { id: 3, kind: "heading", label: "Budget", at, box: [0, 0, 90, 20] } });
  const change = field()!.props.onChange as (event: object) => void;
  if (words) await act(async () => change({ target: { value: words } }));
  expect(focused).toBe("note");
}

it("#5912: Escape in a note on a page leaves its words in the field, and a second one ends marking", async () => {
  await write("Say who is paying");
  expect(await escape(field())).toBe(true);
  expect(draftOf("v1")?.text).toBe("Say who is paying");
  expect(field()?.props.value).toBe("Say who is paying");
  expect(marking()).toBe(true);
  // The cursor is out of the note, on the button that ends marking.
  expect(focused).toMatch(/^(Mark an edit|Done marking)$/);
  expect(await escape(button("Done marking"))).toBe(true);
  expect(marking()).toBe(false);
  expect(field()?.props.value).toBe("Say who is paying");
  // The next one is for what is around the page.
  expect(await escape(button("Mark an edit"))).toBe(false);
});

it("#5912: Escape in the page itself ends marking and leaves a note's words in the field", async () => {
  await write("Say who is paying");
  await says({ escape: true });
  expect(marking()).toBe(false);
  expect(draftOf("v1")?.text).toBe("Say who is paying");
  expect(field()?.props.value).toBe("Say who is paying");
});

it("#5912: Escape closes a note with nothing in it, and the next one ends marking", async () => {
  await write("");
  expect(await escape(field())).toBe(true);
  expect(field()).toBeUndefined();
  expect(marking()).toBe(true);
  await escape(button("Done marking"));
  expect(marking()).toBe(false);
  await write("  ");
  await says({ escape: true });
  expect(field()).toBeUndefined();
  expect(marking()).toBe(true);
  await says({ escape: true });
  expect(marking()).toBe(false);
});

it("#5912: Escape that an input method takes leaves the cursor in a page's note", async () => {
  await write("庭");
  expect(await escape(field(), true)).toBe(false);
  expect(focused).toBe("note");
  expect(field()?.props.value).toBe("庭");
});
