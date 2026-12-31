// Messages on their way as the app quits while its engine answers nothing (#5864): two chats' boxes,
// the main process's own count of what is on its way, and the next start on the same engine's home
// and the same storage. The composers, the engine and what goes between them are the app's own.
import type { BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSendsGoing } from "../../../apps/desktop/src/main/sends-going.ts";
import { bot, engine, peer, until, type Peer } from "../../engine-client/test/engine.ts";
import type { Composer, Notice } from "../src/Composer.tsx";
import { act, bridgeFor, create, setUpRailWorld, textOf, waitUntil } from "./rail-harness.ts";

setUpRailWorld();
/** The browser's storage: what outlives the app. */
const kept = new Map<string, string>();
/** Told after each change to it: the app can end there. */
let wrote = () => {};
beforeEach(() => {
  wrote = () => {};
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => {
      kept.set(name, value);
      wrote();
    },
    removeItem: (name: string) => {
      if (kept.delete(name)) wrote();
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  kept.clear();
});

const none = () => {};
const sendings = () =>
  [...kept.keys()].filter((name) => name.startsWith("clawtrate.draft-sending."));

/** The browser's locks of one page: all are let go of as it ends. */
function locksOfAPage() {
  const held = new Set<string>();
  return {
    async request(name: string, ...rest: unknown[]) {
      const take = rest.at(-1) as (lock: object | null) => unknown;
      if (held.has(name)) return take(null);
      held.add(name);
      try {
        return await take({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}

/** The app as it starts: a page that knows only what the storage kept, and a main process. */
async function start(me: Peer) {
  vi.resetModules();
  const { platform, userAgent, language, languages } = globalThis.navigator;
  const locks = locksOfAPage();
  vi.stubGlobal("navigator", { platform, userAgent, language, languages, locks });
  const { BridgeProvider } = await import("../src/bridge.tsx");
  const { Composer: Box } = await import("../src/Composer.tsx");
  const { MessageProvider, ThreadView } = await import("../src/Messages.tsx");
  const { ThreadLinksContext } = await import("../src/ThreadLink.tsx");
  const { readDraft } = await import("../src/kept-drafts.ts");
  let quits = false;
  const going = createSendsGoing(() => quits);
  const invoke = (command: BridgeCommand) => going.follow(command, me.apply(command as never));
  const bridge = { ...bridgeFor(me), invoke } as ClawtrateBridge;
  const { gatewayId } = me.client.state.connection;
  const gateway = `engine:${gatewayId}`;
  /** What each message that went, or came back, ended with in the page. */
  const said: Pick<Notice, "title" | "reason">[] = [];

  /** The chat `key`, opened as the shell opens it. */
  async function chat(botId: string, key: string) {
    await me.apply({ type: "openSession", key });
    await until(me.client, (state) => state.transcripts[key]?.status === "ready");
    const { bots, transcripts } = me.client.state;
    const value = { gatewayId, tasks: [], open: none, bot: () => null, engine: true };
    const props = {
      ...{ bot: bots.find(({ id }) => id === botId)!, gateway, gatewayId, taskKey: key },
      ...{ transcript: transcripts[key], connected: true, canAnswer: true, newTasks: true },
      ...{ notesHost: {}, notices: [], needsYou: null, limits: null },
      ...{ focusRef: { current: null }, onAnnounce: none, onReview: none },
      onNotice: ({ title, reason }: Omit<Notice, "id">) => void said.push({ title, reason }),
      ...{ onDismissNotice: none, onClearNotices: none },
    } as unknown as ComponentProps<typeof Composer>;
    let tree!: ReturnType<typeof create>;
    const children = createElement(ThreadLinksContext, {
      value: value as never,
      children: createElement(Box, props),
    });
    await act(
      async () => void (tree = create(createElement(BridgeProvider, { bridge, children }))),
    );
    type Field = { onChange(event: unknown): void; onKeyDown(event: unknown): void };
    const field = () =>
      tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as Field;
    return {
      words: () => readDraft(`${gateway}|${key}`),
      async send(text: string) {
        await act(() => field().onChange({ target: { value: text, selectionStart: text.length } }));
        const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
        const at = { preventDefault: none, stopPropagation: none, currentTarget };
        await act(async () => field().onKeyDown({ ...at, key: "Enter", nativeEvent: {} }));
        await waitUntil(() => asked(me, text), `${text} on its way`);
      },
      /** Presses Edit on the message that waits. */
      async edit() {
        const [button] = tree.root.findAll(
          (each) => each.type === "button" && textOf(each) === "Edit",
        );
        await act(async () => (button!.props as unknown as { onClick(): void }).onClick());
      },
      leave: () => act(() => tree.unmount()),
    };
  }
  /** The thread of the message `messageId` in a chat that is open. */
  async function thread(botId: string, key: string, messageId: string) {
    const draftKey = JSON.stringify([gateway, botId, key, messageId]);
    const transcript = me.client.state.transcripts[key]!;
    const may = { canOperate: true, connected: true, openThread: none, announce: none };
    const env = { taskKey: key, transcript, botName: "Ada", ...may };
    const view = createElement(ThreadView, { draftKey, messageId, onClose: none });
    const children = createElement(MessageProvider, { env, children: view });
    let tree!: ReturnType<typeof create>;
    await act(
      async () => void (tree = create(createElement(BridgeProvider, { bridge, children }))),
    );
    type Field = { onChange(event: unknown): void; onKeyDown(event: unknown): void };
    const field = () =>
      tree.root.findAllByProps({ "data-testid": "thread-input" })[0]!.props as unknown as Field;
    return {
      words: () => readDraft(draftKey),
      says: () => tree.root.findAllByProps({ className: "thread-error" }).map(textOf),
      async send(text: string) {
        await act(() => field().onChange({ target: { value: text } }));
        const event = { key: "Enter", preventDefault: none, nativeEvent: {} };
        await act(async () => field().onKeyDown(event));
        await waitUntil(() => asked(me, text), `${text} on its way`);
      },
      leave: () => act(() => tree.unmount()),
    };
  }
  return {
    said,
    chat,
    thread,
    going,
    /** As `before-quit` does: marked first, then its connections end, while the page still stands. */
    async quit() {
      quits = true;
      await act(async () => {
        me.client.stop();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    },
  };
}

/** Whether the command that sends `text` was written to the connection. */
const asked = (me: Peer, text: string) =>
  me.sockets.some(({ sent }) =>
    sent.some(
      ({ kind, payload }) =>
        kind === "message.send" && (payload as { text?: string }).text === text,
    ),
  );
const inChat = (me: Peer, key: string) =>
  me.client
    .record(key)!
    .messages.filter(({ role }) => role === "person")
    .map(({ text }) => text);

it("#5864: messages in two chats, on their way as the app quits with an engine that answers nothing, are in their chat or back in their box", async () => {
  const line = { dead: false };
  const first = await engine([[], [], []]);
  const me = await peer(first.address, { withhold: () => line.dead });
  const ada = await bot(me, "Ada");
  const [one, two] = [
    (await me.apply({ type: "newTask", botId: ada, label: "Beds" })).key,
    (await me.apply({ type: "newTask", botId: ada, label: "Ferns" })).key,
  ];
  const app = await start(me);
  // Both were open before the engine went silent.
  await (await app.chat(ada, two)).leave();
  const beds = await app.chat(ada, one);
  // The engine takes the first, and nothing it says arrives any more; then it takes nothing.
  me.hold.when = () => true;
  await beds.send("Water the beds");
  await expect
    .poll(() => me.hold.frames.some(({ frame }) => frame.t === "result"), { interval: 5 })
    .toBe(true);
  line.dead = true;
  await beds.send("Then rake them");
  await beds.leave();
  const ferns = await app.chat(ada, two);
  await ferns.send("Mist the ferns");
  expect(beds.words() + ferns.words()).toBe("");
  expect(sendings()).toHaveLength(3);
  expect(app.going.any()).toBe(true);
  await app.quit();
  await ferns.leave();
  await first.close();
  // The page was told of none, so it lets go of none.
  expect(app.said).toEqual([]);
  expect(sendings()).toHaveLength(3);

  const next = await engine([[], [], [], []], { home: first.home });
  const later = await peer(next.address);
  await until(later.client, (state) => state.tasksByBot[ada]?.length);
  const again = await start(later);
  const WHY = {
    title: "This message wasn't sent.",
    reason: "Clawtrate closed before it went out. It's back here.",
  };
  const bedsNow = await again.chat(ada, one);
  await waitUntil(() => bedsNow.words() !== "", "the words of the first chat");
  await waitUntil(() => sendings().length === 1, "the first chat's messages");
  expect(bedsNow.words()).toBe("Then rake them");
  expect(again.said).toEqual([WHY]);
  // The other chat's stay kept until it is opened.
  expect(sendings()[0]).toContain(`|${two}|`);
  await bedsNow.leave();
  const fernsNow = await again.chat(ada, two);
  await waitUntil(() => sendings().length === 0, "the second chat's message");
  expect(fernsNow.words()).toBe("Mist the ferns");
  expect(again.said).toEqual([WHY, WHY]);
  expect(asked(later, "Then rake them") || asked(later, "Mist the ferns")).toBe(false);
  expect([inChat(later, one), inChat(later, two)]).toEqual([["Water the beds"], []]);

  // Sent again by the person, each is there once.
  await fernsNow.send("Mist the ferns");
  await until(later.client, () => inChat(later, two).length > 0);
  expect(inChat(later, two)).toEqual(["Mist the ferns"]);
  expect(fernsNow.words()).toBe("");
  await waitUntil(() => sendings().length === 0, "its answer");
  await fernsNow.leave();
  // The app's page is loaded twice, which a busy machine takes its time for.
}, 40_000);

it("#5864: a reply in a thread and a message, both on their way at the same quit, are each back in their own box", async () => {
  const line = { dead: false };
  const first = await engine([[], [], []]);
  const me = await peer(first.address, { withhold: () => line.dead });
  const ada = await bot(me, "Ada");
  const { key } = await me.apply({ type: "newTask", botId: ada, label: "Beds" });
  const app = await start(me);
  const beds = await app.chat(ada, key);
  await beds.send("Which beds are dry?");
  await waitUntil(() => sendings().length === 0 && inChat(me, key).length === 1, "it in its chat");
  const root = me.client.record(key)!.messages.find(({ role }) => role === "person")!.id;
  line.dead = true;
  await beds.send("Water the beds");
  const replies = await app.thread(ada, key, root);
  await replies.send("All four of them");
  expect(beds.words() + replies.words()).toBe("");
  expect(sendings()).toHaveLength(2);
  await app.quit();
  expect(app.said).toEqual([]);
  expect(replies.says()).toEqual([]);
  expect(sendings()).toHaveLength(2);
  await replies.leave();
  await beds.leave();
  await first.close();

  const next = await engine([[], [], [], []], { home: first.home });
  const later = await peer(next.address);
  await until(later.client, (state) => state.tasksByBot[ada]?.length);
  const again = await start(later);
  const bedsNow = await again.chat(ada, key);
  await waitUntil(() => sendings().length === 1, "the message");
  expect(bedsNow.words()).toBe("Water the beds");
  const repliesNow = await again.thread(ada, key, root);
  await waitUntil(() => sendings().length === 0, "the reply");
  expect(repliesNow.words()).toBe("All four of them");
  expect(bedsNow.words()).toBe("Water the beds");
  const why = "This message wasn't sent. Clawtrate closed before it went out. It's back here.";
  expect(repliesNow.says()).toEqual([why]);
  expect(asked(later, "Water the beds") || asked(later, "All four of them")).toBe(false);

  // Sent again by the person, it is there once, as the reply it was.
  await repliesNow.send("All four of them");
  await waitUntil(() => inChat(later, key).length === 2, "the reply in its chat");
  expect(later.client.record(key)!.messages.filter(({ role }) => role === "person")).toMatchObject([
    { id: root },
    { text: "All four of them", replyTo: { messageId: root } },
  ]);
  await waitUntil(() => sendings().length === 0, "its answer");
  expect(repliesNow.words()).toBe("");
  expect(repliesNow.says()).toEqual([]);
  await repliesNow.leave();
  await bedsNow.leave();
}, 40_000);

it("#5864: a quit puts nothing in the box, and the next start puts back only what didn't arrive, once and in the order it was sent", async () => {
  const line = { dead: false };
  const first = await engine([[], [], []]);
  const me = await peer(first.address, { withhold: () => line.dead });
  const ada = await bot(me, "Ada");
  const { key } = await me.apply({ type: "newTask", botId: ada, label: "Beds" });
  const app = await start(me);
  const beds = await app.chat(ada, key);
  // Its answer is on its way back as the engine goes silent: the page can't know that it arrived.
  me.hold.when = () => true;
  await beds.send("Water the beds");
  await expect
    .poll(() => me.hold.frames.some(({ frame }) => frame.t === "result"), { interval: 5 })
    .toBe(true);
  line.dead = true;
  await beds.send("Then rake them");
  await beds.send("Then feed them");
  await app.quit();
  // Not in the box as the page ends, nor on the disk as typed words.
  expect([beds.words(), app.said]).toEqual(["", []]);
  const drafts = () => [...kept].filter(([name]) => /^clawtrate\.draft(-entry)?\./.test(name));
  expect(drafts()).toEqual([]);
  expect(sendings()).toHaveLength(3);
  await beds.leave();
  await first.close();

  const next = await engine([[], [], [], []], { home: first.home });
  const later = await peer(next.address);
  await until(later.client, (state) => state.tasksByBot[ada]?.length);
  const why = {
    title: "This message wasn't sent.",
    reason: "Clawtrate closed before it went out. It's back here.",
  };
  const again = await start(later);
  const now = await again.chat(ada, key);
  await waitUntil(() => sendings().length === 0, "all three messages");
  expect(now.words()).toBe("Then rake them\nThen feed them");
  expect(again.said).toEqual([why, why]);
  expect(inChat(later, key)).toEqual(["Water the beds"]);
  await again.quit();
  await now.leave();

  // They are a draft from here on: another start finds them as they are.
  const last = await peer(next.address);
  await until(last.client, (state) => state.tasksByBot[ada]?.length);
  const third = await start(last);
  const still = await third.chat(ada, key);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(still.words()).toBe("Then rake them\nThen feed them");
  expect(third.said).toEqual([]);
  expect(inChat(last, key)).toEqual(["Water the beds"]);
  await still.leave();
}, 40_000);

it.each([
  ["is gone from it once it is in its chat", "sent", "And the pots", 0],
  ["stands there once, with why, when it isn't", "not-sent", "All four of them\nAnd the pots", 1],
] as const)(
  "#5864: a reply its box still held as the app ended %s",
  async (_, found, words, lines) => {
    const home = await engine([[], []]);
    const me = await peer(home.address);
    const ada = await bot(me, "Ada");
    const { key } = await me.apply({ type: "newTask", botId: ada, label: "Beds" });
    const app = await start(me);
    const beds = await app.chat(ada, key);
    await beds.send("Which beds are dry?");
    await waitUntil(() => sendings().length === 0 && inChat(me, key).length === 1, "its chat");
    const root = me.client.record(key)!.messages.find(({ role }) => role === "person")!.id;
    const { gatewayId } = me.client.state.connection;
    const draft = JSON.stringify([`engine:${gatewayId}`, ada, key, root]);
    const bare = { handTo: null, chips: [], tasks: [], files: [], quotes: [] };
    const left = { id: "send-1", at: 1, text: "All four of them", ...bare };
    kept.set(`clawtrate.draft-sending.${draft}|send-1`, JSON.stringify(left));
    kept.set(`clawtrate.draft.${draft}`, "All four of them\nAnd the pots");
    vi.spyOn(me, "apply").mockImplementation((async () => ({ found })) as never);
    const replies = await app.thread(ada, key, root);
    await waitUntil(() => sendings().length === 0, "the reply");
    expect(replies.words()).toBe(words);
    expect(replies.says()).toHaveLength(lines);
    await replies.leave();
    await beds.leave();
  },
  40_000,
);

it("#6900: a thread reply restored just before closing stays once with its warning", async () => {
  const home = await engine([[], []]);
  const me = await peer(home.address);
  const ada = await bot(me, "Ada");
  const { key } = await me.apply({ type: "newTask", botId: ada, label: "Beds" });
  const app = await start(me);
  const beds = await app.chat(ada, key);
  await beds.send("Which beds are dry?");
  await waitUntil(() => sendings().length === 0 && inChat(me, key).length === 1, "its chat");
  const root = me.client.record(key)!.messages.find(({ role }) => role === "person")!.id;
  const draft = JSON.stringify([`engine:${me.client.state.connection.gatewayId}`, ada, key, root]);
  const send = { id: "reply", at: 1, text: "All four", handTo: null, emptied: true };
  const name = `clawtrate.draft-sending.${draft}|reply`;
  kept.set(name, JSON.stringify({ ...send, chips: [], tasks: [], files: [], quotes: [] }));
  kept.set(`clawtrate.draft.${draft}`, "And the pots");
  const asked = vi
    .spyOn(me, "apply")
    .mockImplementation((async () => ({ found: "unsure" })) as never);
  let cut = new Map<string, string>();
  const remove = localStorage.removeItem.bind(localStorage);
  const spy = vi.spyOn(localStorage, "removeItem").mockImplementation((key) => {
    if (key === name) cut = new Map(kept);
    remove(key);
  });
  const replies = await app.thread(ada, key, root);
  await waitUntil(() => sendings().length === 0, "the reply");
  spy.mockRestore();
  await replies.leave();
  await beds.leave();
  expect(cut.has(name)).toBe(true);
  kept.clear();
  for (const [key, value] of cut) kept.set(key, value);
  for (let open = 0; open < 2; open++) {
    const later = await start(me);
    const again = await later.thread(ada, key, root);
    await waitUntil(() => sendings().length === 0, "the reply after closing");
    expect(again.words()).toBe("All four\nAnd the pots");
    expect(again.says().join(" ")).toContain("It may have arrived");
    await again.leave();
  }
  expect(asked.mock.calls.every(([command]) => command.type === "findSent")).toBe(true);
}, 40_000);

it("#6623: wherever the app ends as Edit puts “And west” in an empty box, each later start has it there once, and it goes only when sent", async () => {
  // The first run never ends, so what is written behind it waits.
  const sleep = () => new Promise<void>(none);
  const home = await engine([[{ type: "pause", ms: 1 }], []], { agent: { clock: { sleep } } });
  const me = await peer(home.address);
  const ada = await bot(me, "Ada");
  const { key } = await me.apply({ type: "newTask", botId: ada, label: "Beds" });
  await me.apply({ type: "openSession", key });
  const send = (text: string) =>
    me.apply({ type: "sendMessage", key, text, mode: "queue", attachmentIds: [] });
  await send("Water the beds");
  await send("And west");
  const waits = (at: Peer) => at.client.state.transcripts[key]!.outbox.map(({ text }) => text);
  await until(me.client, () => waits(me).includes("And west"));
  const app = await start(me);
  const beds = await app.chat(ada, key);
  const ends = new Map<string, [string, string][]>();
  wrote = () => void ends.set(JSON.stringify([...kept]), [...kept]);
  await beds.edit();
  await waitUntil(() => beds.words() !== "" && sendings().length === 0, "it in the box");
  wrote = () => {};
  expect(beds.words()).toBe("And west");
  await app.quit();
  await beds.leave();

  // Both sides of the write are among them: kept with an empty box, and kept with its words in it.
  const box = [...ends.values()].flatMap((end) =>
    end.some(([name]) => name.startsWith("clawtrate.draft-sending."))
      ? [
          new Map(end).get(
            `clawtrate.draft-entry.engine:${me.client.state.connection.gatewayId}|${key}`,
          ),
        ]
      : [],
  );
  expect(new Set(box)).toEqual(new Set([undefined, "null\nAnd west"]));
  const words: string[][] = [];
  for (const end of ends.values()) {
    kept.clear();
    for (const [name, value] of end) kept.set(name, value);
    const found: string[] = [];
    for (const which of ["first", "second"]) {
      const later = await peer(home.address);
      await until(later.client, (state) => state.tasksByBot[ada]?.length);
      const again = await start(later);
      const now = await again.chat(ada, key);
      await waitUntil(() => sendings().length === 0, `the ${which} start's answer`);
      found.push(now.words());
      expect(asked(later, "And west")).toBe(false);
      expect(waits(later)).toEqual([]);
      if (which === "second" && end === [...ends.values()].at(-1)) {
        await now.send("And west");
        await until(later.client, () => waits(later).length > 0);
        // Once in the chat, as the person sent it.
        expect([now.words(), waits(later)]).toEqual(["", ["And west"]]);
      }
      await again.quit();
      await now.leave();
    }
    words.push(found);
  }
  expect(words).toEqual(words.map(() => ["And west", "And west"]));
}, 60_000);
