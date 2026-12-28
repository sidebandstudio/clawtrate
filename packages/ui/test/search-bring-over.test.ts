// Search finds Bring your bots over by the words a person has for it, only where Computers offers it
// too, and hands on the sheet itself: finding it asks the engine for nothing.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
} from "@clawtrate/core";
import type { SearchTarget } from "../src/search/SearchPalette.tsx";

type Instance = {
  props: Record<string, unknown>;
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
// No page here: the palette finds no row to scroll to.
(globalThis as { document?: unknown }).document ??= Object.assign(new EventTarget(), {
  getElementById: () => null,
});

/** What was asked of the engine, by type. */
let asked: string[] = [];
const bridge = {
  invoke: (command: { type: string }) => {
    asked.push(command.type);
    return new Promise(() => {});
  },
} as unknown as ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const { SearchPalette } = await import("../src/search/SearchPalette.tsx");

let tree: Renderer | null = null;
let opened: SearchTarget[] = [];
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  opened = [];
  asked = [];
});

/** Search with `term` in its field, on an engine whose person can manage its bots. */
async function search(term: string, connection: Partial<ConnectionState> | "no engine" = {}) {
  const state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      canManage: true,
      computer: "homelab",
      ...(connection === "no engine" ? {} : { engine: true as const, ...connection }),
    },
  };
  if (tree) await act(() => tree!.unmount());
  await act(async () => {
    tree = create(
      createElement(SearchPalette, {
        state,
        term,
        mac: true,
        onOpen: (target: SearchTarget) => void opened.push(target),
        onClose: () => {},
      }),
    );
  });
  return tree!.root
    .findAllByProps({ role: "option" })
    .map((row) => row.props["aria-label"])
    .filter((name) => /bring/i.test(String(name)));
}

const ROW = "Setting Bring your bots over, homelab";

it.each(["OpenClaw", "openclaw", "bring", "Bring your bots over", "bring bots over", "import"])(
  "#6694: searching %s finds Bring your bots over, by the computer it is for",
  async (term) => {
    expect(await search(term)).toEqual([ROW]);
  },
);

it("#6694: Enter on it opens the sheet, and searching alone asks nothing about bringing bots over", async () => {
  await search("openclaw");
  expect(opened).toEqual([]);
  const [box] = tree!.root.findAllByProps({ className: "s-palette" });
  await act(() =>
    (box!.props.onKeyDown as (event: unknown) => void)({
      key: "Enter",
      // The renderer has no elements: the field the palette holds is null, as this is.
      target: null,
      nativeEvent: {},
      preventDefault() {},
      stopPropagation() {},
    }),
  );
  expect(opened).toEqual([{ kind: "bring-over" }]);
  expect(asked.filter((type) => type.startsWith("import"))).toEqual([]);
});

it("#6694: it isn't offered where Computers doesn't offer it", async () => {
  // Someone who can't manage the bots, an engine only its owners bring bots to, and no engine.
  expect(await search("bring", { canManage: false })).toEqual([]);
  expect(await search("bring", { ownersAlone: true })).toEqual([]);
  expect(await search("bring", "no engine")).toEqual([]);
  expect(await search("bring", { status: "disconnected" })).toEqual([]);
});

it("#6694: a letter alone, or part of a longer word, doesn't bring it up", async () => {
  for (const term of ["b", "o", "claw", "port"]) expect(await search(term)).toEqual([]);
});
