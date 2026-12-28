// What a waiting message quotes is back in the box with its words after Stop and settle (#6800), also
// once the app has started again, and goes out once when the person sends it. The real box and the
// menu's own take-back, on a real engine; the page's modules are loaded anew for each start.
import { randomUUID } from "node:crypto";
import {
  AttachmentStore,
  quotedMessage,
  type BridgeCommand,
  type ClawtrateBridge,
  type Quote,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import { createEngineSession, ENGINE_ATTACHMENTS } from "../../engine-client/src/index.ts";
import type { Composer } from "../src/Composer.tsx";
import { act, create, setUpRailWorld, textOf, waitUntil } from "./rail-harness.ts";

setUpRailWorld();
/** The browser's storage: what outlives the app. */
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
const PLAN: Quote = { title: "plan.pdf", text: "Beds first.", where: "page 3", cut: false };
const CELLS: Quote = {
  title: "trays.xlsx",
  text: "Tray | Seeds\nNorth | 40",
  where: "sheet Spring, rows 2–3",
  cut: false,
};
const WORDS = "And west, as @Otto said.";
const DOT =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** The app as it starts on the engine `me` is connected to, with the storage as it is. */
async function start(me: Peer, store: AttachmentStore) {
  vi.resetModules();
  const { BridgeProvider } = await import("../src/bridge.tsx");
  const { Composer: Box } = await import("../src/Composer.tsx");
  const { readDraft, writeDraft } = await import("../src/kept-drafts.ts");
  const { keptFilesOf } = await import("../src/kept-files.ts");
  const { takeBackBeforeSettling } = await import("../src/settle-waiting.ts");
  const { ThreadLinksContext } = await import("../src/ThreadLink.tsx");
  const { addQuote } = await import("../src/quotes.ts");
  const session = createEngineSession(me.client, { attachments: store });
  const sends: BridgeCommand[] = [];
  const invoke = (command: BridgeCommand) => {
    if (command.type === "sendMessage") sends.push(command);
    return session.apply(command as never);
  };
  const bridge = {
    ...{ getState: () => me.client.state, info: { kind: "desktop", version: "0.0.0-test" } },
    subscribe: (listener: (state: unknown) => void) => me.client.store.subscribe(listener),
    ...{ invoke, send: invoke },
  } as unknown as ClawtrateBridge;
  const { gatewayId } = me.client.state.connection;
  const gateway = `engine:${gatewayId}`;
  return {
    session,
    sends,
    /** Begins a message in the box of the chat `key`: its words, about a passage. */
    begin(key: string, words: string, quote: Quote) {
      writeDraft(`${gateway}|${key}`, words);
      addQuote({ gatewayId, taskKey: key }, quote);
    },
    /** What the menu's Stop and settle does once it is confirmed. */
    async stopAndSettle(key: string) {
      const asked = await session.apply({ type: "waitingToSettle", key, stamp: stamp(me.client) });
      expect(asked.count).toBe(1);
      await takeBackBeforeSettling(bridge, key, stamp(me.client), asked);
      await session.apply({ type: "archiveTask", key, stop: true, stamp: stamp(me.client) });
    },
    /** The box of the chat `key`, as the person sees it. */
    async box(botId: string, key: string) {
      await session.apply({ type: "openSession", key });
      await until(me.client, (state) => state.transcripts[key]?.status === "ready");
      const { bots, transcripts } = me.client.state;
      const props = {
        ...{ bot: bots.find(({ id }) => id === botId)!, gateway, gatewayId, taskKey: key },
        ...{ transcript: transcripts[key], connected: true, canAnswer: true, newTasks: true },
        ...{ notesHost: {}, notices: [], needsYou: null, limits: null },
        ...{ focusRef: { current: null }, onAnnounce: none, onReview: none },
        ...{ onNotice: none, onDismissNotice: none, onClearNotices: none },
      } as unknown as ComponentProps<typeof Composer>;
      const children = createElement(ThreadLinksContext, {
        value: { gatewayId, tasks: [], open: none, bot: () => null, engine: true } as never,
        children: createElement(Box, props),
      });
      let tree!: ReturnType<typeof create>;
      await act(
        async () => void (tree = create(createElement(BridgeProvider, { bridge, children }))),
      );
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
      const field = () =>
        tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as {
          value: string;
          onKeyDown(event: unknown): void;
        };
      return {
        shows: () => ({
          words: field().value,
          quotes: tree.root
            .findAll(({ props }) => props.className === "composer-quotes")
            .flatMap((list) => list.findAll(({ type }) => type === "li").map(textOf)),
          files: keptFilesOf(gateway, key).map(({ name }) => name),
        }),
        async send() {
          const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
          const at = { preventDefault: none, stopPropagation: none, currentTarget };
          await act(async () => field().onKeyDown({ ...at, key: "Enter", nativeEvent: {} }));
          await waitUntil(() => readDraft(`${gateway}|${key}`) === "", "the message out");
        },
        leave: () => act(() => tree.unmount()),
      };
    },
  };
}

it("#6800: after Stop and settle and a restart, a waiting message is back in the box with all it quotes and its files, and goes out once, whole", async () => {
  // The first run says something to quote, and never ends.
  const clock = { sleep: () => new Promise<void>(none) };
  const home = await engine(
    [
      [
        { type: "say", pieces: ["Trays are full."] },
        { type: "pause", ms: 1 },
      ],
      [],
    ],
    { agent: { clock } },
  );
  const me = await peer(home.address);
  const ada = await bot(me, "Ada");
  const store = new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS });
  const app = await start(me, store);
  const { key } = await app.session.apply({ type: "newTask", botId: ada, label: "Beds" });
  await app.session.apply({ type: "openSession", key });
  const own = (at: Peer) =>
    (at.client.record(key)?.messages ?? []).flatMap(({ role, text, quotes, files }) =>
      role === "person"
        ? [
            {
              text,
              quotes: (quotes ?? []).map(({ text, comment }) => [text, comment]),
              files: files.map(({ name }) => name),
            },
          ]
        : [],
    );
  const queue = { type: "sendMessage", key, mode: "queue" } as const;
  await app.session.apply({ ...queue, text: "Water the beds", attachmentIds: [] });
  const said = await until(me.client, () =>
    me.client.record(key)?.messages.find(({ role, text }) => role !== "person" && text !== ""),
  );
  const hold = (fileName: string, mimeType: string, base64: string) =>
    store.add({ fileName, mimeType }, Buffer.from(base64, "base64").length, () => base64).id;
  await app.session.apply({
    ...queue,
    text: quotedMessage([PLAN, CELLS], WORDS),
    attachmentIds: [
      hold("notes.txt", "text/plain", Buffer.from("notes").toString("base64")),
      hold("gate.png", "image/png", DOT),
    ],
    quotes: [{ messageId: said.id, at: 0, text: "Trays are full.", comment: "Since when?" }],
  });
  await until(me.client, () => own(me).length === 2);
  const [, waiting] = own(me);
  expect(waiting).toMatchObject({
    quotes: [["Trays are full.", "Since when?"]],
    files: ["notes.txt", "gate.png"],
  });

  await app.stopAndSettle(key);
  await until(me.client, (state) => !state.tasksByBot[ada]?.some((task) => task.key === key));
  await app.session.apply({ type: "restoreTask", key, stamp: stamp(me.client) });
  await until(me.client, (state) => state.tasksByBot[ada]?.some((task) => task.key === key));
  const whole = {
    words: WORDS,
    quotes: [
      expect.stringContaining("Trays are full."),
      expect.stringMatching(/plan\.pdf.*page 3.*Beds first\./s),
      expect.stringMatching(/trays\.xlsx.*sheet Spring, rows 2–3.*North \| 40/s),
    ],
    files: ["notes.txt", "gate.png"],
  };
  const first = await app.box(ada, key);
  expect(first.shows()).toEqual(whole);
  await first.leave();
  expect(app.sends).toEqual([]);
  me.client.stop();

  const later = await peer(home.address);
  await until(later.client, (state) => state.tasksByBot[ada]?.length);
  const files = new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS });
  const again = await start(later, files);
  const box = await again.box(ada, key);
  expect(box.shows()).toEqual(whole);
  // Putting it back sent nothing.
  expect(again.sends).toEqual([]);
  expect(own(later).map(({ text }) => text)).toEqual(["Water the beds"]);

  await box.send();
  await until(later.client, () => own(later).length > 1);
  expect(own(later)).toEqual([own(later)[0], waiting]);
  expect(again.sends).toHaveLength(1);
  expect(box.shows()).toMatchObject({ quotes: [], files: [] });
  await box.leave();
}, 40_000);

it("#6800: a passage already in the box stays with its words, after the message Stop and settle puts back, and both go out once", async () => {
  const clock = { sleep: () => new Promise<void>(none) };
  const home = await engine([[{ type: "pause", ms: 1 }], []], { agent: { clock } });
  const me = await peer(home.address);
  const ada = await bot(me, "Ada");
  const app = await start(me, new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS }));
  const { key } = await app.session.apply({ type: "newTask", botId: ada, label: "Beds" });
  await app.session.apply({ type: "openSession", key });
  const queue = { type: "sendMessage", key, mode: "queue" } as const;
  for (const text of ["Water the beds", quotedMessage([PLAN], WORDS)])
    await app.session.apply({ ...queue, text, attachmentIds: [] });
  await until(me.client, (state) => state.transcripts[key]?.outbox.length === 1);
  app.begin(key, "Then count these.", CELLS);
  await app.stopAndSettle(key);
  await app.session.apply({ type: "restoreTask", key, stamp: stamp(me.client) });
  const box = await app.box(ada, key);
  const words = `${WORDS}\n\nThen count these.`;
  expect(box.shows()).toEqual({
    words,
    quotes: [
      expect.stringMatching(/plan\.pdf.*Beds first\./s),
      expect.stringMatching(/trays\.xlsx.*North \| 40/s),
    ],
    files: [],
  });
  expect(app.sends).toEqual([]);
  await box.send();
  const own = () =>
    me.client.record(key)!.messages.flatMap(({ role, text }) => (role === "person" ? [text] : []));
  await until(me.client, () => own().length > 1);
  expect(own()).toEqual(["Water the beds", quotedMessage([PLAN, CELLS], words)]);
  expect(app.sends).toHaveLength(1);
  await box.leave();
}, 40_000);
