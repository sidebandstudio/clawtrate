// Search left open while a bot writes: a word of the reply reads no message and matches no name again, and
// a new link still shows. Mounted over a stand-in bridge. Every name is made up.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  emptyActivity,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
  type Transcript,
} from "@clawtrate/core";

type Instance = { children: (Instance | string)[] };
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
// No page here: the palette finds no row to scroll to, and the avatars' keyframes are in already.
(globalThis as { document?: unknown }).document ??= Object.assign(new EventTarget(), {
  getElementById: (id: string) => (id === "avatar-keyframes" ? {} : null),
});

const bridge = {
  send: async () => {},
  invoke: () => new Promise(() => {}),
} as unknown as ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const { SearchPalette } = await import("../src/search/SearchPalette.tsx");

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
});
const text = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");

it("#7750: a word in the open chat makes Search read no message and match no name again", async () => {
  const reads = { messages: 0, names: 0 };
  const said = (id: number, words: string) => ({
    ...{ id: `i${id}`, role: "assistant", timestamp: 1, model: null },
    blocks: [
      {
        kind: "text",
        messageId: `m${id}`,
        get text() {
          reads.messages += 1;
          return words;
        },
      },
    ],
  });
  const messages = Array.from({ length: 50 }, (_, i) => said(i, `See https://beans.example/${i}`));
  const chat = (words: number, items = messages) =>
    ({
      ...{ ...emptyActivity, sessionKey: "beans-0", status: "ready", items, loadedAt: 1 },
      live: { runId: "r1", text: "word ".repeat(words) },
    }) as unknown as Transcript;
  const bots = Array.from({ length: 50 }, (_, i): Bot => ({
    ...{ id: `bot-${i}`, emoji: null, avatarUrl: null, theme: null, model: null },
    isDefault: false,
    get name() {
      reads.names += 1;
      return `Beans ${i}`;
    },
  }));
  const connection = {
    ...initialState.connection,
    ...{ status: "connected" as const, engine: true as const, gatewayId: "e", target: 1, hello: 1 },
  };
  const listed = { key: "beans-0", botId: "bot-0", title: "Soup" } as Task;
  const base: ClawtrateState = {
    ...{ ...initialState, connection, bots },
    tasksByBot: { "bot-0": [listed] },
  };
  const view = (transcript: Transcript) =>
    createElement(SearchPalette, {
      state: { ...base, transcripts: { "beans-0": transcript } },
      ...{ term: "beans", mac: true, onOpen, onClose },
    });
  const onOpen = () => {};
  const onClose = () => {};
  await act(async () => void (tree = create(view(chat(1)))));
  expect(text(tree!.root)).toContain("beans.example");
  expect(reads.messages).toBeGreaterThanOrEqual(50);

  reads.messages = reads.names = 0;
  for (let words = 2; words <= 6; words += 1)
    await act(async () => tree!.update(view(chat(words))));
  expect(reads).toEqual({ messages: 0, names: 0 });

  // One new message is read, alone, and its link is found; a message that goes takes its link.
  const added = said(50, "And https://beans.example/new");
  await act(async () => tree!.update(view(chat(7, [added]))));
  expect(reads.messages).toBe(1);
  expect(text(tree!.root)).toContain("https://beans.example/new");
  expect(text(tree!.root)).not.toContain("https://beans.example/0");
});
