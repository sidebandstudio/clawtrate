// Messages on their way as the app quits while its engine answers nothing (#5864): two chats' boxes,
// the main process's own count of what is on its way, and the next start on the same engine's home
// and the same storage. The composers, the engine and what goes between them are the app's own.
import type { BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSendsGoing } from "../../../apps/desktop/src/main/sends-going.ts";
import { bot, engine, peer, until, type Peer } from "../../engine-client/test/engine.ts";
import type { Composer, Notice } from "../src/Composer.tsx";
import { act, bridgeFor, create, setUpRailWorld, waitUntil } from "./rail-harness.ts";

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
      leave: () => act(() => tree.unmount()),
    };
  }
  return {
    said,
    chat,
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
