// A file picked on Knowledge, through the page and its real draft store, including a fresh start.
import { initialState } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";

type Row = {
  type: unknown;
  props: Record<string, unknown>;
  findByType(type: string): Row;
  findByProps(props: Record<string, unknown>): Row;
};
type Tree = { root: Row; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Tree;
  act(work: () => void | Promise<void>): Promise<void>;
};
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const bridge = { invoke: vi.fn() };
const storage = new Map<string, string>();
let tree: Tree | undefined;

async function open(restart = false) {
  await act(() => tree?.unmount());
  if (restart) vi.resetModules();
  vi.stubGlobal("document", { activeElement: null });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  const { KnowledgePage } = await import("../src/bots/BotKnowledge.tsx");
  await act(() => {
    tree = create(
      createElement(KnowledgePage, {
        botId: "pip",
        name: "Pip",
        connection: { ...initialState.connection, engine: true, gatewayId: "one" },
        admin: true,
        usesProfile: false,
        visible: false,
        activity: "",
        show: null,
        onShow: vi.fn(),
        announce: vi.fn(),
        onBack: vi.fn(),
        changes: { by: () => null, gone: () => [] },
      }),
    );
  });
}

afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
  storage.clear();
  vi.unstubAllGlobals();
});

const field = () => tree!.root.findByType("textarea").props;
const type = (value: string) =>
  act(() => (field().onChange as (e: unknown) => void)({ target: { value } }));
const pick = (name: string, text: string) =>
  act(async () => {
    const picker = tree!.root.findByProps({ type: "file" });
    const files = [{ name, size: text.length, text: async () => text }];
    (picker.props.onChange as (e: unknown) => void)({ target: { files } });
  });
const press = (props: Row["props"]) =>
  act(() => (tree!.root.findByProps(props).props.onClick as () => void)());

it("#5912: picked text stays in memory until edited, then survives Back and restart", async () => {
  await open(true);
  await pick("notes.txt", "From the file");
  await type("From the file");
  await open();
  expect(field().value).toBe("From the file");
  expect(storage.size).toBe(0);
  await type("With a correction");
  await open();
  expect(field().value).toBe("With a correction");
  await open(true);
  expect(field().value).toBe("With a correction");
});

it("#5912: replacing or clearing changed Knowledge asks first and keeps the words on cancel", async () => {
  await open(true);
  await pick("notes.txt", "Morning");
  await type("Evening");
  await pick("other.txt", "Afternoon");
  expect(field().value).toBe("Evening");
  await press({ children: "Keep editing" });
  await press({ "aria-label": "Clear notes.txt" });
  expect(field().value).toBe("Evening");
  await press({ children: "Keep editing" });
  await pick("other.txt", "Afternoon");
  await press({ children: "Discard" });
  expect(field().value).toBe("Afternoon");
  expect(storage.size).toBe(0);
  await type("Night");
  await press({ "aria-label": "Clear other.txt" });
  await press({ children: "Discard" });
  expect(field().value).toBe("");
  expect(storage.size).toBe(0);
});
