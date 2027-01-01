// A table opened from Files or Library keeps its filter through a look at its source, as one a bot
// handed over does (#1504).
import { initialState, type ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, expect, it, vi } from "vitest";
import { Reader } from "../src/work/Reader.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  findAll(test: (node: Instance) => boolean): Instance[];
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: unknown): { root: Instance; unmount(): void };
  act(work: () => Promise<void> | void): Promise<void>;
};
const listeners = { addEventListener() {}, removeEventListener() {} };
vi.stubGlobal("window", listeners);
vi.stubGlobal("document", { ...listeners, activeElement: null, querySelector: () => null });
afterAll(() => vi.unstubAllGlobals());

const CSV = "item,cost\nBread,4\nApples,3\nCheese,7\n";
const data = new TextEncoder().encode(CSV);
const state = {
  ...initialState,
  connection: { ...initialState.connection, status: "connected", engine: true, gatewayId: "e" },
};
const bridge = {
  getState: () => state,
  subscribe: () => () => {},
  invoke: async (command: { type: string }) => {
    if (command.type !== "readWorkspaceFile") throw new Error(command.type);
    return {
      status: "content",
      facts: {
        name: "c.csv",
        path: "c.csv",
        size: data.length,
        updatedAt: 1,
        mimeType: "text/csv",
      },
      reader: "agents.workspace.get",
      kind: "text",
      mimeType: "text/csv",
      bytes: data.length,
      hash: "0".repeat(64),
      transfer: { id: null, chunks: 1, data: btoa(CSV) },
      data,
      text: CSV,
    };
  },
} as unknown as ClawtrateBridge;

it("#9398: a table opened from Files keeps its filter through Source and back", async () => {
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      createElement(Reader, {
        bridge,
        source: {
          kind: "workspace",
          botId: "pip",
          path: "c.csv",
          name: "c.csv",
          size: null,
          key: null,
        },
        bot: "Pip",
        transcript: undefined,
        list: null,
        now: 2,
        initialView: null,
        focusStep: null,
        backLabel: "Back",
        onBack() {},
        onShowInChat: null,
        announce() {},
        headingRef: { current: null },
      } as never),
      { createNodeMock: () => null },
    );
  });
  const filters = () =>
    tree.root.findAll(
      (node) => node.type === "input" && node.props["aria-label"] === "Filter rows",
    );
  const view = (name: string) =>
    act(async () => {
      const [button] = tree.root.findAll(
        (node) => node.type === "button" && node.props["data-view"] === name,
      );
      (button!.props.onClick as () => void)();
    });
  await vi.waitFor(() => act(async () => expect(filters()).toHaveLength(1)));
  await act(async () =>
    (filters()[0]!.props.onChange as (event: unknown) => void)({ target: { value: "bread" } }),
  );
  await view("source");
  expect(filters()).toHaveLength(0);
  await view("preview");
  expect(filters()[0]!.props.value).toBe("bread");
  await act(async () => tree.unmount());
});
