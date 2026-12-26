// A message on its way is kept in the browser's storage until its engine has answered (#5864), and
// what an app that ended left there comes back to its box. The real composer; the bridge is a stand-in.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer, type Notice } from "../src/Composer.tsx";
import { forgetWords, readDraft, writeDraft } from "../src/kept-drafts.ts";
import type { KeptSend } from "../src/kept-sends.ts";
import { addQuote, quotesAt } from "../src/quotes.ts";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();
/** Each change to the storage, in order, and whether it has room. */
let writes: string[] = [];
let room = (_name: string) => true;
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
    setItem: (name: string, value: string) => {
      if (!room(name)) throw new Error("QuotaExceededError");
      kept.set(name, value);
      writes.push(`set ${name}`);
    },
    removeItem: (name: string) => {
      if (kept.delete(name)) writes.push(`remove ${name}`);
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  kept.clear();
  writes = [];
  room = () => true;
  linking = undefined;
  listing = undefined;
});

const none = () => {};
/** What the reading of a message's linked chats waits for. */
let linking: Promise<unknown> | undefined;
/** What the reading of the "/" menu waits for. */
let listing: Promise<unknown> | undefined;
const SENDING = "clawtrate.draft-sending.";
const sendings = () =>
  [...kept].flatMap(([name, value]) =>
    name.startsWith(SENDING) ? [JSON.parse(value) as KeptSend] : [],
  );
/** A message an app that ended left on its way in the chat `t1` of `engine`. */
const left = (engine: string, more: Partial<KeptSend> = {}) => {
  const send = { id: "send-1", at: 1, text: "Water the beds", handTo: null };
  const all = { ...send, chips: [], tasks: [], files: [], quotes: [], ...more };
  kept.set(`${SENDING}engine:${engine}|t1|${all.id}`, JSON.stringify(all));
};

let engines = 0;
/** An engine of the test's own, so none sees another's drafts. */
const engineId = () => `sends-${++engines}`;

/** The real composer of the chat `t1`, on a bridge that answers with `take`. */
async function box(engine: string, take: (command: BridgeCommand) => unknown) {
  const sent: BridgeCommand[] = [];
  const said: Omit<Notice, "id">[] = [];
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
  const connection = { ...initialState.connection, gatewayId: engine, ...may };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  const invoke = async (command: BridgeCommand) => {
    if (command.type === "listArchived") return { tasks: [], more: false };
    if (command.type === "readComposerMenu") {
      await listing;
      return [];
    }
    if (command.type === "linkTasks") {
      await linking;
      return command.keys.map((key) => ({ link: { gateway: engine, key }, title: "Beds" }));
    }
    sent.push(command);
    return take(command);
  };
  const bridge = {
    ...{ getState: () => state, subscribe: () => none, info: { kind: "desktop" } },
    ...{ invoke, send: invoke },
  } as unknown as ClawtrateBridge;
  const value = { engine: true, gatewayId: engine, tasks: [{ key: "t9", title: "Beds" }] };
  const items = [{ id: "m1", messageId: "m1", role: "user", timestamp: 1, blocks: [] }];
  const transcript = { items, runs: [], outbox: [], questions: [], pendingCards: [] };
  let tree!: ReturnType<typeof create>;
  await act(
    () =>
      void (tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(ThreadLinksContext, {
            value: { ...value, bot: none } as never,
            children: createElement(Composer, {
              ...{ bot: { id: "ada", name: "Ada" }, gateway: `engine:${engine}` },
              ...{ gatewayId: engine, taskKey: "t1", transcript, connected: true, canAnswer: true },
              ...{ newTasks: true, notesHost: {}, quoteWrap: {}, notices: [], limits: null },
              ...{ focusRef: { current: null }, onAnnounce: none, onReview: none },
              ...{ onNotice: (notice: Omit<Notice, "id">) => said.push(notice) },
              ...{ onDismissNotice: none, onClearNotices: none },
            } as unknown as ComponentProps<typeof Composer>),
          }),
        }),
      )),
  );
  type Field = { value: string; onChange(event: unknown): void; onKeyDown(event: unknown): void };
  const field = () =>
    tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as Field;
  /** Enter in the box as it is drawn now, also once it is drawn anew. */
  const enter = () => {
    const { onKeyDown } = field();
    const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
    const at = { preventDefault: none, stopPropagation: none, currentTarget };
    return () => onKeyDown({ ...at, key: "Enter", nativeEvent: {} });
  };
  return {
    sent,
    said,
    enter,
    press: () => act(async () => enter()()),
    type: (text: string) =>
      act(() => field().onChange({ target: { value: text, selectionStart: text.length } })),
    words: () => readDraft(`engine:${engine}|t1`),
    close: () => act(() => tree.unmount()),
  };
}
const sends = (sent: BridgeCommand[]) =>
  sent.flatMap((command) => (command.type === "sendMessage" ? [command] : []));

it("#5864: a message is kept with all it holds before its box is empty, and until its engine has it", async () => {
  const engine = engineId();
  const answer = Promise.withResolvers<unknown>();
  kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(["t9"]));
  const reply = { messageId: "m1", at: 0, comment: "This one" };
  const place = { gatewayId: engine, taskKey: "t1" };
  addQuote(place, { title: "Ada", where: null, text: "Beds first.", cut: false, reply });
  const at = await box(engine, () => answer.promise);
  await at.type("Water the beds");
  writes = [];
  await at.press();
  expect(at.words()).toBe("");
  const [command] = sends(at.sent);
  expect(sendings()).toMatchObject([
    {
      ...{ id: command!.sendId, text: "Water the beds", tasks: ["t9"] },
      quotes: [{ text: "Beds first." }],
    },
  ]);
  const place1 = writes.indexOf(`set ${SENDING}engine:${engine}|t1|${command!.sendId}`);
  expect(place1).toBeGreaterThan(-1);
  expect(place1).toBeLessThan(writes.indexOf(`remove clawtrate.draft.engine:${engine}|t1`));
  await act(async () => answer.resolve({ messageId: "m2" }));
  expect(sendings()).toEqual([]);
  expect(at.said).toEqual([]);
  await at.close();
});

it.each([
  ["the storage has says so as it goes", true],
  ["no storage took doesn't, so it is given back as the app ends", false],
])("#5864: a message %s", async (_, has) => {
  const at = await box(engineId(), () => new Promise(none));
  await at.type("Water the beds");
  room = (name) => has || !name.startsWith(SENDING);
  await at.press();
  expect(sendings()).toHaveLength(has ? 1 : 0);
  expect(sends(at.sent).map(({ kept }) => kept)).toEqual([has ? true : undefined]);
  await at.close();
});

it("#5864: one its engine refuses is back in the box, and kept nowhere else", async () => {
  const at = await box(engineId(), () => Promise.reject(new Error("Not now.")));
  await at.type("Water the beds");
  await at.press();
  expect(at.words()).toBe("Water the beds");
  expect(sendings()).toEqual([]);
  await at.close();
});

it("#5864: a storage with no room for the words twice keeps them once the box is empty", async () => {
  const engine = engineId();
  const at = await box(engine, () => new Promise(none));
  await at.type("Water the beds");
  room = (name) => !name.startsWith(SENDING) || !kept.has(`clawtrate.draft.engine:${engine}|t1`);
  await at.press();
  expect(sendings()).toMatchObject([{ text: "Water the beds" }]);
  await at.close();
});

it("#5864: words that are a secret's answer are never kept", async () => {
  const engine = engineId();
  writeDraft(`engine:${engine}|t1`, "hunter2", true);
  const at = await box(engine, () => new Promise(none));
  await at.press();
  expect(sends(at.sent)).toHaveLength(1);
  expect(sends(at.sent)[0]!.kept).toBeUndefined();
  expect(JSON.stringify([...kept])).not.toContain("hunter2");
  expect(sendings()).toEqual([]);
  await at.close();
});

it.each([
  ["sent", "", null],
  ["not-sent", "Water the beds", "This message wasn't sent."],
  ["unsure", "Water the beds", "Couldn't confirm this message."],
] as const)(
  "#5864: at the next start the engine is asked for the message, and says %s",
  async (found, words, title) => {
    const engine = engineId();
    left(engine);
    const at = await box(engine, () => ({ found }));
    expect(at.sent).toEqual([{ type: "findSent", key: "t1", sendId: "send-1" }]);
    expect(at.words()).toBe(words);
    expect(at.said.map((notice) => notice.title)).toEqual(title === null ? [] : [title]);
    expect(sendings()).toEqual([]);
    await at.close();
  },
);

it("#5864: it comes back in front of what is in the box, with its chips, chats, files and quotes", async () => {
  const engine = engineId();
  const quote = { id: "q-1", title: "Ada", where: null, text: "Beds first.", cut: false };
  const info = { id: "f1", fileName: "plan.txt", mimeType: "text/plain", sizeBytes: 2 };
  const file = { name: "plan.txt", mimeType: "text/plain", bytes: 2, info };
  left(engine, {
    tasks: ["t9"],
    chips: [{ kind: "skill", name: "review", insert: "/review" }],
    files: [file, { ...file, name: "bed.png", info: null }],
    quotes: [quote],
  });
  kept.set(`clawtrate.draft.engine:${engine}|t1`, "And the ferns");
  const at = await box(engine, () => ({ found: "not-sent" }));
  expect(at.words()).toBe("Water the beds\nAnd the ferns");
  const of = (part: string) => kept.get(`clawtrate.draft-${part}.engine:${engine}|t1`) ?? "";
  expect(JSON.parse(of("tasks"))).toEqual(["t9"]);
  expect(JSON.parse(of("chips"))).toMatchObject([{ insert: "/review" }]);
  expect(JSON.parse(of("engine-files"))).toEqual([info]);
  // Its bytes were in the app that ended: its own mark says so, and it is there to add again.
  expect(JSON.parse(of("files"))).toEqual(["plan.txt", "bed.png"]);
  expect(quotesAt({ gatewayId: engine, taskKey: "t1" })).toEqual([quote]);
  await at.close();
});

it("#5864: ended before the box was empty, its words are there once", async () => {
  const engine = engineId();
  left(engine);
  kept.set(`clawtrate.draft.engine:${engine}|t1`, "Water the beds");
  const at = await box(engine, () => ({ found: "not-sent" }));
  expect(at.words()).toBe("Water the beds");
  await at.close();
});

it("#5864: several come back in the order they were pressed, with one word on them", async () => {
  const engine = engineId();
  left(engine, { id: "send-2", at: 2, text: "Second" });
  left(engine, { id: "send-1", at: 1, text: "First" });
  const at = await box(engine, () => ({ found: "not-sent" }));
  expect(at.words()).toBe("First\nSecond");
  expect(at.said).toHaveLength(1);
  await at.close();
});

it("#5864: one that made a new chat comes back unconfirmed, and nothing is sent by itself", async () => {
  const engine = engineId();
  left(engine, { newTask: true });
  const at = await box(engine, none);
  expect(at.sent).toEqual([]);
  expect(at.words()).toBe("Water the beds");
  expect(at.said).toMatchObject([{ title: "Couldn't confirm this message." }]);
  await at.close();
});

it("#5864: while the engine can't be asked it stays kept, and goes with its chat", async () => {
  const engine = engineId();
  left(engine);
  const at = await box(engine, () => Promise.reject(new Error("Not connected to the engine.")));
  expect(at.words()).toBe("");
  expect(at.said).toEqual([]);
  expect(sendings()).toHaveLength(1);
  await at.close();
  forgetWords(engine, "t2");
  expect(sendings()).toHaveLength(1);
  forgetWords(engine, "t1");
  expect(sendings()).toEqual([]);
});

it("#5864: a message still on its way here isn't asked for as its chat is opened again", async () => {
  const engine = engineId();
  const first = await box(engine, () => new Promise(none));
  await first.type("Water the beds");
  await first.press();
  await first.close();
  const again = await box(engine, () => ({ found: "not-sent" }));
  expect(again.sent).toEqual([]);
  expect(again.words()).toBe("");
  expect(sendings()).toHaveLength(1);
  await again.close();
});

it("#5864: a second Enter before the emptied box is drawn sends nothing again", async () => {
  const engine = engineId();
  kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(["t9"]));
  const at = await box(engine, () => new Promise(none));
  await at.type("Water the beds");
  const [first, second] = [at.enter(), at.enter()];
  await act(async () => {
    first();
    // Right as the first is out, before React draws the box without its words.
    while (sends(at.sent).length === 0) await null;
    second();
  });
  expect(sends(at.sent)).toHaveLength(1);
  expect(at.said).toEqual([]);
  // The same words typed again are a message of their own.
  await at.type("Water the beds");
  await at.press();
  expect(sends(at.sent)).toHaveLength(2);
  await at.close();
});

it("#5864: a second Enter while a command's kind is still read sends it once", async () => {
  const engine = engineId();
  kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(["t9"]));
  const read = Promise.withResolvers<void>();
  const at = await box(engine, () => new Promise(none));
  await at.type("/water the beds");
  listing = read.promise;
  await at.press();
  await at.press();
  expect(sends(at.sent)).toEqual([]);
  await act(async () => read.resolve());
  expect(sends(at.sent)).toMatchObject([{ linkKeys: ["t9"] }]);
  expect(at.said).toEqual([]);
  expect(at.words()).toBe("");
  await at.close();
});

it("#5864: the same words typed behind a message before it is out are the next one's, and Enter sends them once", async () => {
  const engine = engineId();
  kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(["t9"]));
  const read = Promise.withResolvers<void>();
  linking = read.promise;
  const at = await box(engine, () => new Promise(none));
  await at.type("ok");
  await at.press();
  await at.type("ok ok");
  // Pressed as the first goes out, in the box as it was drawn before.
  const early = at.enter();
  await act(async () => {
    read.resolve();
    while (sends(at.sent).length === 0) await null;
    early();
  });
  expect(sends(at.sent)).toHaveLength(1);
  expect(at.words()).toBe("ok");
  await at.press();
  expect(sends(at.sent)).toMatchObject([{ linkKeys: ["t9"] }, { text: "ok" }]);
  expect(at.words()).toBe("");
  await at.close();
});
