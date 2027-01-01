// The name typed over a list of files, after a look at one of them and Back: in the Library, and in a
// folder of the bot's workspace. Mounted through the real Files tab on a stand-in bridge. Every name
// is made up.
import { initialState, type ClawtrateBridge, type Transcript } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { FilesTab } from "../src/work/FilesTab.tsx";

type Found = { type: unknown; props: Record<string, unknown> };
type Renderer = {
  root: { findAll(match: (node: Found) => boolean): Found[] };
  unmount(): void;
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
const listens = { addEventListener() {}, removeEventListener() {} };
vi.stubGlobal("document", { ...listens, activeElement: null, documentElement: { dataset: {} } });
vi.stubGlobal("window", { ...listens, matchMedia: () => ({ ...listens, matches: false }) });
afterAll(() => vi.unstubAllGlobals());

const NOW = Date.UTC(2027, 0, 1, 12);
/** Fourteen files: past twelve, a folder has its filter. Two are invoices. */
const NAMES = [
  ...Array.from({ length: 12 }, (_, at) => `note-${at + 10}.md`),
  "invoice-may.md",
  "invoice-june.md",
];

async function files(taskKey: string, names = NAMES) {
  const live = { status: "connected" as const, gatewayId: "engine-a", engine: true as const };
  const state = { ...initialState, connection: { ...initialState.connection, ...live } };
  const answer = (command: { type: string }) => {
    if (command.type === "listTaskFiles")
      return {
        ...{ key: taskKey, root: null, omitted: 0, checkedAt: NOW, gitCheckout: null },
        files: names.map((path) => ({
          ...{ path, workspacePath: path, name: path, kind: "modified", missing: false },
          ...{ size: 9, updatedAt: NOW },
        })),
        folder: { kind: "workspace", sameAsWorkspace: true },
      };
    if (command.type === "listWorkspace")
      return {
        ...{ botId: "otto", path: "", totalEntries: names.length, offset: 0 },
        entries: names.map((name) => ({
          ...{ path: name, name, kind: "file", size: 9, updatedAt: NOW },
        })),
        ...{ nextOffset: names.length, checkedAt: NOW, missing: false },
      };
    return new Promise(() => {});
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: { type: string }) => answer(command),
  } as unknown as ClawtrateBridge;
  const transcript = {
    ...{ sessionKey: taskKey, status: "ready", hasMore: false, loadedAt: NOW, items: [], runs: [] },
  } as unknown as Transcript;
  let view!: Renderer;
  await act(
    async () =>
      void (view = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(FilesTab, {
            ...{ bridge, botId: "otto", bot: "Otto", bots: [], taskKey, transcript },
            ...{ visible: true, online: true, connectedAt: NOW, request: null, drawer: false },
            ...{ now: NOW, announce() {}, onShowInChat: null, onPathChange() {} },
          }),
        }),
      )),
  );
  onTestFinished(() => act(() => view.unmount()));
  const field = () =>
    view.root.findAll(({ type, props }) => type === "input" && props.type === "search")[0];
  return {
    close: () => act(() => view.unmount()),
    press: (label: RegExp) => {
      const [button] = view.root.findAll(
        ({ type, props }) => type === "button" && label.test(String(props["aria-label"])),
      );
      if (!button) throw new Error(`nothing to press for ${label}`);
      return act(async () => (button.props.onClick as (event: object) => void)({}));
    },
    type: (words: string) =>
      act(async () =>
        (field()!.props.onChange as (event: object) => void)({ target: { value: words } }),
      ),
    typed: () => field()?.props.value,
    listed: () =>
      view.root
        .findAll(({ type, props }) => type === "button" && props.className === "file-row")
        .map(({ props }) => props.title)
        .filter((title) => title !== undefined),
  };
}

it("#9446: the Library keeps what was typed after a file is opened and closed", async () => {
  const pane = await files("library");
  await pane.type("invoice");
  expect(pane.listed()).toEqual(["invoice-may.md", "invoice-june.md"]);
  await pane.press(/^invoice-may\.md/);
  await pane.press(/^Back to/);
  expect(pane.typed()).toBe("invoice");
  expect(pane.listed()).toEqual(["invoice-may.md", "invoice-june.md"]);
});

it("#9446: a workspace folder keeps what was typed after a file is opened and closed, until it is left", async () => {
  const pane = await files("folder");
  await pane.press(/^Otto's workspace/);
  await pane.type("invoice");
  expect(pane.listed()).toEqual(["invoice-june.md", "invoice-may.md"]);
  await pane.press(/^invoice-june\.md/);
  await pane.press(/^Back to/);
  expect(pane.listed()).toEqual(["invoice-june.md", "invoice-may.md"]);
  expect(pane.typed()).toBe("invoice");
  // Left and opened again, it lists everything.
  await pane.press(/^Back to/);
  await pane.press(/^Otto's workspace/);
  expect(pane.typed()).toBe("");
  expect(pane.listed()).toHaveLength(NAMES.length);
});

it("#9446: a filter cleared after Back stays cleared when you come back to the chat", async () => {
  const first = await files("return");
  await first.press(/^Otto's workspace/);
  await first.type("invoice");
  await first.press(/^invoice-june\.md/);
  await first.press(/^Back to/);
  await first.type("");
  await first.close();
  const again = await files("return");
  expect(again.typed()).toBe("");
  expect(again.listed()).toHaveLength(NAMES.length);
});

it("#9481: a workspace folder lists photo 2 before photo 10", async () => {
  const pane = await files("numbers", ["photo 10.jpg", "photo 2.jpg", "photo 1.jpg"]);
  await pane.press(/^Otto's workspace/);
  expect(pane.listed()).toEqual(["photo 1.jpg", "photo 2.jpg", "photo 10.jpg"]);
});
