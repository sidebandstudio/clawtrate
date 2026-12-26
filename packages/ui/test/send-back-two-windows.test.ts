// A message that comes back to a chat this window no longer shows, while another window holds words
// for it (#5866). The real composer; the bridge is a stand-in, and the other window is what it wrote
// in the browser's storage.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import { readDraft } from "../src/kept-drafts.ts";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();
const kept = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => void kept.set(name, value),
    removeItem: (name: string) => void kept.delete(name),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  kept.clear();
});

const none = () => {};
const DRAFT = "engine:e1|t1";

/** The real composer of the chat `t1`, on a bridge whose send is answered by `answer`. */
async function box(answer: Promise<unknown>) {
  const sent: string[] = [];
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
  const connection = { ...initialState.connection, gatewayId: "e1", ...may };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  const invoke = async (command: BridgeCommand) => {
    if (command.type === "readComposerMenu" || command.type === "linkTasks") return [];
    if (command.type !== "sendMessage") return null;
    sent.push(command.text);
    return answer;
  };
  const bridge = {
    ...{ getState: () => state, subscribe: () => none, info: { kind: "web" } },
    ...{ invoke, send: invoke },
  } as unknown as ClawtrateBridge;
  const transcript = { items: [], runs: [], outbox: [], questions: [], pendingCards: [] };
  let tree!: ReturnType<typeof create>;
  await act(
    () =>
      void (tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(ThreadLinksContext, {
            value: { engine: true, gatewayId: "e1", tasks: [], bot: none } as never,
            children: createElement(Composer, {
              ...{ bot: { id: "ada", name: "Ada" }, gateway: "engine:e1", gatewayId: "e1" },
              ...{ taskKey: "t1", transcript, connected: true, canAnswer: true, newTasks: true },
              ...{ notesHost: {}, quoteWrap: {}, notices: [], limits: null },
              ...{ focusRef: { current: null }, onAnnounce: none, onReview: none },
              ...{ onNotice: none, onDismissNotice: none, onClearNotices: none },
            } as unknown as ComponentProps<typeof Composer>),
          }),
        }),
      )),
  );
  type Field = { onChange(event: unknown): void; onKeyDown(event: unknown): void };
  const field = () =>
    tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as Field;
  const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
  const at = { preventDefault: none, stopPropagation: none, currentTarget };
  return {
    sent,
    type: (value: string) =>
      act(() => field().onChange({ target: { value, selectionStart: value.length } })),
    press: () => act(async () => field().onKeyDown({ ...at, key: "Enter", nativeEvent: {} })),
    close: () => act(() => tree.unmount()),
  };
}

it("#5866: a message that comes back to a closed box stands above what another window wrote there since", async () => {
  const answer = Promise.withResolvers<unknown>();
  const at = await box(answer.promise);
  await at.type("Water the beds");
  await at.press();
  expect(at.sent).toEqual(["Water the beds"]);
  expect(kept.has(`clawtrate.draft.${DRAFT}`)).toBe(false);
  await at.close();
  kept.set(`clawtrate.draft.${DRAFT}`, "Pick the beans");
  await act(async () => answer.reject(new Error("The connection was lost.")));
  expect(kept.get(`clawtrate.draft.${DRAFT}`)).toBe("Water the beds\nPick the beans");
  expect(readDraft(DRAFT)).toBe("Water the beds\nPick the beans");
});
