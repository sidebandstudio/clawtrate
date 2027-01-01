// The search palette mounted over a real engine's long chat (#5979): a message removed since it was
// found is looked for through the whole chat, once, and then said to be missing.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { parseBridgeCommand, type ClawtrateBridge } from "@clawtrate/core";
import { createEngineSession } from "../../engine-client/src/index.ts";
import { peer } from "../../engine-client/test/engine.ts";
import { COUNT, longChat } from "../../engine-client/test/long-chat.ts";
import { MISSING } from "../src/search/rules.ts";

type Instance = {
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const { SearchPalette } = await import("../src/search/SearchPalette.tsx");

const hadDocument = "document" in globalThis;
beforeAll(() => {
  if (!hadDocument)
    // No page here: nothing scrolls, and the creatures' keyframes are taken as there already.
    (globalThis as { document?: unknown }).document = {
      getElementById: (id: string) => (id === "avatar-keyframes" ? {} : null),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
});
afterAll(() => {
  if (!hadDocument) delete (globalThis as { document?: unknown }).document;
});

const words = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(words).join("");

/**
 * Search pressed on a message found in a long chat that isn't there any more: what it says at the
 * end, and its reads. `before`: on an engine that can't read a chat downwards.
 */
async function pressRemoved(before: boolean) {
  const { address } = await longChat();
  const me = await peer(address, {
    readsBack: true,
    // Removed once it was found, older than any: no message of the chat has its id.
    reshape: (frame) => {
      if (before && frame.t === "welcome") delete frame.historyBelow;
      const { hits } = (frame.value ?? {}) as { hits?: { messageId: string; createdAt: number }[] };
      for (const hit of hits ?? []) Object.assign(hit, { messageId: "removed", createdAt: 1 });
    },
  });
  const viewer = createEngineSession(me.client, {}, me.clock);
  const reads: unknown[] = [];
  const apply = (command: { type: string }) => {
    if (command.type === "loadEarlier") reads.push(command);
    return viewer.apply(parseBridgeCommand(command) as never);
  };
  bridge = {
    info: { engine: true },
    getState: () => me.client.state,
    subscribe: (listener: () => void) => me.client.store.subscribe(listener),
    invoke: apply,
    send: apply,
  } as unknown as ClawtrateBridge;
  const opened = vi.fn();
  const view = () =>
    createElement(SearchPalette, {
      ...{ state: me.client.state, mac: true, onOpen: opened, onClose: () => {} },
    });
  let tree!: Renderer;
  await act(async () => {
    tree = create(view());
  });
  /** Draws the palette with the state as it is, until `found` finds something in it. */
  const drawn = <T>(found: () => T | undefined) =>
    vi.waitFor(
      async () => {
        await act(async () => tree.update(view()));
        const result = found();
        if (result === undefined) throw new Error("Not yet.");
        return result;
      },
      { timeout: 30_000, interval: 20 },
    );
  const [field] = tree.root.findAllByProps({ role: "combobox" });
  await act(async () => {
    (field!.props.onChange as (event: unknown) => void)({ target: { value: "Note 101" } });
  });
  const row = await drawn(() =>
    tree.root
      .findAllByProps({ "data-testid": "search-option" })
      .find((each) => typeof each.props.onClick === "function" && words(each).includes("Note 101")),
  );
  await act(async () => (row.props.onClick as () => void)());
  const said = await drawn(() =>
    [MISSING, "This message is earlier than the 200 messages this conversation shows"].find(
      (line) => words(tree.root).includes(line),
    ),
  );
  expect(opened).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
  viewer.dispose();
  return { said, reads: reads.length };
}

it("#5979: Search looks for a removed message through the whole chat, then says that it is missing", async () => {
  const { said, reads } = await pressRemoved(false);
  expect(said).toBe(MISSING);
  expect(reads).toBeGreaterThan(3);
  expect(reads).toBeLessThanOrEqual(COUNT / 50);
}, 60_000);

it("#5979: with an engine from before, Search says as before that a message is further back than a chat shows", async () => {
  const { said, reads } = await pressRemoved(true);
  expect(said).toContain("earlier than the 200 messages");
  expect(reads).toBe(1);
}, 60_000);
