// A message on its way is kept in the browser's storage until its engine has answered (#5864), and
// what an app that ended left there comes back to its box. The real composer; the bridge is a stand-in.
import {
  HostReplyLost,
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type OutgoingMessage,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import * as theme from "../src/appearance/designer/theme-command.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  CAME_BACK,
  Composer,
  EDIT_WORDS,
  joinEdit,
  leaveEdit,
  waitsItsTurn,
  type Notice,
} from "../src/Composer.tsx";
import { whyBack } from "../src/draft-why.ts";
import { editing as editingAt, holdsDraft } from "../src/editing.ts";
import { readDraftHandTo, writeDraftHandTo } from "../src/hand-to.ts";
import {
  ENTRY,
  entryValue,
  keptDraft,
  forgetWords,
  isSecretDraft,
  readDraft,
  writeDraft,
} from "../src/kept-drafts.ts";
import {
  attachedAs,
  keepFiles,
  keptFilesOf,
  refusedFilesOf,
  takesOff,
  unsureFilesOf,
} from "../src/kept-files.ts";
import { keepsSend, keepSend, useNoRoom, waitingSends, type KeptSend } from "../src/kept-sends.ts";
import { addQuote, quotePlaces, quotesAt } from "../src/quotes.ts";
import { OpenSettings } from "../src/settings-close.ts";
import { NO_ROOM_TO_SETTLE, takeBackBeforeSettling } from "../src/settle-waiting.ts";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { setReadingAsk } from "../src/work/reading-ask.ts";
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
  node = null;
  Object.assign(document, { activeElement: null, execCommand: undefined });
});

/** The message box as the page has it; null where a test needs none. */
let node: object | null = null;
const none = () => {};
/** What is kept is looked at just after the box is drawn. */
const looked = () => act(() => new Promise<void>((resolve) => setTimeout(resolve)));
/** What the reading of a message's linked chats waits for. */
let linking: Promise<unknown> | undefined;
/** What the reading of the "/" menu waits for. */
let listing: Promise<unknown> | undefined;
const SENDING = "clawtrate.draft-sending.";
/** The messages kept here on their way, of `engine` alone where it is given. */
const sendings = (engine?: string) =>
  [...kept].flatMap(([name, value]) =>
    name.startsWith(engine === undefined ? SENDING : `${SENDING}engine:${engine}|`)
      ? [JSON.parse(value) as KeptSend]
      : [],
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

const items = [{ id: "m1", messageId: "m1", role: "user", timestamp: 1, blocks: [] }];
const QUIET = { items, runs: [], outbox: [], questions: [], pendingCards: [] } as object;
/** The real composer of the chat `t1`, on a bridge that answers with `take`. */
async function box(
  engine: string,
  take: (command: BridgeCommand) => unknown,
  transcript: object | null = QUIET,
  connected = true,
  appId?: string,
  subscriptions?: Promise<unknown>,
  listedAsking = false,
) {
  const sent: BridgeCommand[] = [];
  const said: Omit<Notice, "id">[] = [];
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
  const connection = { ...initialState.connection, gatewayId: engine, ...may };
  const apps = [{ id: "garden", name: "Garden", icon: "leaf", tint: "green" }];
  /** As the engine lists the chat, with a question open there or none. */
  const listed = (asks: boolean) => {
    const waits = asks && { waitingFor: "question" };
    return { ada: [{ key: "t1", botId: "ada", title: "Garden", ...waits }] };
  };
  const tasksByBot = listedAsking ? listed(true) : initialState.tasksByBot;
  let state = { ...initialState, connection, apps, tasksByBot } as unknown as ClawtrateState;
  const readers = new Set<() => void>();
  const subscribe = (reader: () => void) => {
    readers.add(reader);
    return () => void readers.delete(reader);
  };
  const invoke = async (command: BridgeCommand) => {
    if (command.type === "listArchived") return { tasks: [], more: false };
    if (command.type === "listAskableSubscriptions") return subscriptions;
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
    ...{ getState: () => state, subscribe },
    info: { kind: "desktop", engine: !!subscriptions },
    ...{ invoke, send: invoke },
  } as unknown as ClawtrateBridge;
  const value = { engine: true, gatewayId: engine, tasks: [{ key: "t9", title: "Beds" }] };
  let tree!: ReturnType<typeof create>;
  const opened = vi.fn();
  const drawn = (online: boolean, notices: Notice[] = []) =>
    createElement(OpenSettings.Provider, { value: opened }, chat(online, notices));
  const chat = (online: boolean, notices: Notice[]) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(ThreadLinksContext, {
        value: { ...value, bot: none } as never,
        children: createElement(Composer, {
          ...{ bot: { id: "ada", name: "Ada" }, gateway: `engine:${engine}` },
          ...{ gatewayId: engine, taskKey: "t1", canAnswer: true },
          transcript: transcript ?? undefined,
          recordedQuestions:
            online && transcript !== null && "questions" in transcript
              ? transcript.questions
              : undefined,
          appId,
          ...{ connected: online, newTasks: true, notesHost: {}, quoteWrap: {}, notices },
          ...{ limits: null, focusRef: { current: null }, onAnnounce: none, onReview: none },
          ...{ onNotice: (notice: Omit<Notice, "id">) => said.push(notice) },
          ...{ onDismissNotice: none, onClearNotices: none },
        } as unknown as ComponentProps<typeof Composer>),
      }),
    });
  const createNodeMock = ({ type }: { type: string }) => (type === "textarea" ? node : null);
  await act(() => void (tree = create(drawn(connected), { createNodeMock })));
  await looked();
  type Field = { value: string; onChange(event: unknown): void; onKeyDown(event: unknown): void };
  const field = () =>
    tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as Field;
  const change = (value: string, nativeEvent?: object) =>
    field().onChange({ target: { value, selectionStart: value.length }, nativeEvent });
  /** Enter in the box as it is drawn now, also once it is drawn anew. */
  const enter = (newTask = false) => {
    const { onKeyDown } = field();
    const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
    const at = { preventDefault: none, stopPropagation: none, currentTarget };
    const shortcut = newTask ? { shiftKey: true, metaKey: true, ctrlKey: true } : {};
    return () => onKeyDown({ ...at, ...shortcut, key: "Enter", nativeEvent: {} });
  };
  return {
    sent,
    said,
    opened,
    change,
    value: () => field().value,
    locked: () => !!(field() as { readOnly?: boolean }).readOnly,
    enter,
    async press() {
      await act(async () => enter()());
      await looked();
    },
    async type(text: string) {
      await act(() => change(text));
      await looked();
    },
    /** Presses Edit on the message that waits. */
    async edit() {
      const [button] = tree.root.findAll(
        ({ type, props }) => type === "button" && props.children === "Edit",
      );
      await act(async () => (button!.props.onClick as () => void)());
      await looked();
    },
    /** What the line above the box says while a waiting message is edited there; null for none. */
    line() {
      const [row] = tree.root.findAllByProps({ "data-testid": "editing-waiting" });
      return row ? row.findAllByProps({ role: "status" })[0]!.props.children : null;
    },
    /** Presses Cancel on that line, or on the first message that waits. `detail`: which click it is. */
    async cancel(detail = 1, on = "editing-waiting") {
      const [row] = tree.root.findAllByProps({ "data-testid": on });
      const button = row!.findAll(
        ({ type, props }) => type === "button" && props.children === "Cancel",
      )[0]!;
      await act(async () => (button.props.onClick as (event: object) => void)({ detail }));
      await looked();
    },
    async weekButton() {
      const notices = said.map((notice, index) => ({ ...notice, id: String(index) }));
      await act(() => tree.update(drawn(connected, notices)));
      const buttons = tree.root.findAll(
        ({ type, props }) => type === "button" && props.children === "Send once anyway",
      );
      const [button] = buttons;
      return {
        count: buttons.length,
        disabled: button?.props.disabled,
        says: (text: string) =>
          tree.root.findAll(({ props }) => props.children === text).length > 0,
        async press() {
          await act(async () => (button!.props.onClick as () => void)());
          await looked();
        },
      };
    },
    async remove(name: string) {
      const button = tree.root.findAllByProps({ "aria-label": `Remove ${name}` })[0]!;
      await act(async () => (button.props.onClick as () => void)());
      await looked();
    },
    async online(on: boolean) {
      await act(() => tree.update(drawn(on)));
      await looked();
    },
    words: () => readDraft(`engine:${engine}|t1`),
    goesTo: () => readDraftHandTo(`engine:${engine}|t1`)?.name ?? null,
    placeholder: () => (field() as unknown as { placeholder: string }).placeholder,
    close: () => act(() => tree.unmount()),
    /** The engine lists the chat with a question open there, or with none any more. */
    async asked(asks = true) {
      state = { ...state, tasksByBot: listed(asks) } as unknown as ClawtrateState;
      await act(() => readers.forEach((reader) => reader()));
      await looked();
    },
    /** The chat is read, or has changed. */
    async chat(now: object) {
      transcript = now;
      await act(() => tree.update(drawn(connected)));
      await looked();
    },
  };
}
const JUNIPER = { botId: "juniper", name: "Juniper", insert: "@Juniper" };
const sends = (sent: BridgeCommand[]) =>
  sent.flatMap((command) => (command.type === "sendMessage" ? [command] : []));
/** Right as the first message is out, before React draws again. No timer could end a wait for it. */
async function out(sent: BridgeCommand[]) {
  for (let turn = 0; sends(sent).length === 0; turn += 1) {
    if (turn === 1_000) throw new Error("The message never went out.");
    await null;
  }
}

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
  expect([keepsSend(command!.sendId!), keepsSend("another")]).toEqual([true, false]);
  expect(place1).toBeLessThan(writes.indexOf(`remove clawtrate.draft-entry.engine:${engine}|t1`));
  await act(async () => answer.resolve({ messageId: "m2" }));
  expect(sendings()).toEqual([]);
  expect(at.said).toEqual([]);
  await at.close();
});

it.each([
  ["the storage has says so as it goes", true],
  ["no storage took doesn't, so it is given back as the app ends", false],
])("#5864: a message %s", async (_, has) => {
  const answer = Promise.withResolvers<unknown>();
  const at = await box(engineId(), () => answer.promise);
  await at.type("Water the beds");
  room = (name) => has || !name.startsWith(SENDING);
  await at.press();
  expect(sendings()).toHaveLength(has ? 1 : 0);
  expect(sends(at.sent).map(({ kept }) => kept)).toEqual([has ? true : undefined]);
  // Until it is answered it looks for room every five seconds, in the tests after this one too.
  await act(async () => answer.resolve({ messageId: "m2" }));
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

it("#6971: a message whose quote its engine refuses is back in the box, words, quote and comment", async () => {
  const engine = engineId();
  const reply = { messageId: "m1", at: 13, comment: "This one", tags: true as const };
  const place = { gatewayId: engine, taskKey: "t1" };
  addQuote(place, { title: "Ada", where: null, text: "beside", cut: false, reply });
  const refused = "That passage doesn't match the reply.";
  const at = await box(engine, () => Promise.reject(new Error(refused)));
  await at.type("Water the beds");
  await at.press();
  expect(sends(at.sent)).toMatchObject([{ quotes: [{ ...reply, text: "beside" }] }]);
  expect(at.words()).toBe("Water the beds");
  expect(quotesAt(place)).toMatchObject([{ text: "beside", reply }]);
  expect(sendings()).toEqual([]);
  expect(JSON.stringify(at.said)).toContain(refused);
  await at.close();
});

it("#5864: a storage with no room for the words twice keeps them once the box is empty", async () => {
  const engine = engineId();
  const at = await box(engine, () => new Promise(none));
  await at.type("Water the beds");
  room = (name) =>
    !name.startsWith(SENDING) || !kept.has(`clawtrate.draft-entry.engine:${engine}|t1`);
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
  // Nor once it was refused and goes again.
  await at.close();
  writeDraft(`engine:${engine}|t1`, "hunter2", true);
  const again = await box(engine, () => Promise.reject(new Error("Not now.")));
  await again.press();
  await again.press();
  expect(sends(again.sent)).toHaveLength(2);
  expect(writes.filter((each) => each.includes(SENDING))).toEqual([]);
  await again.close();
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

it("#5864: what is kept says once its box is empty of it", async () => {
  const engine = engineId();
  kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(["t9"]));
  const read = Promise.withResolvers<void>();
  linking = read.promise;
  const at = await box(engine, () => new Promise(none));
  await at.type("Water the beds");
  await at.press();
  expect(at.words()).toBe("Water the beds");
  expect(sendings().map(({ emptied }) => emptied)).toEqual([undefined]);
  await act(async () => read.resolve());
  expect(at.words()).toBe("");
  expect(sendings().map(({ emptied }) => emptied)).toEqual([true]);
  await at.close();
});

it.each([
  ["in its chat, and in its box still", "sent", undefined, "And the ferns", []],
  [
    "in its chat, and the same words typed again",
    "sent",
    true,
    "Water the beds\nAnd the ferns",
    [],
  ],
  [
    "not in its chat, and the same words typed again",
    "not-sent",
    true,
    "Water the beds\nWater the beds\nAnd the ferns",
    ["This message wasn't sent."],
  ],
] as const)("#5864: one that is %s", async (_, found, emptied, words, titles) => {
  const engine = engineId();
  left(engine, { ...(emptied && { emptied }), tasks: ["t9"] });
  kept.set(`clawtrate.draft.engine:${engine}|t1`, "Water the beds\nAnd the ferns");
  if (!emptied) kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(["t9"]));
  const at = await box(engine, () => ({ found }));
  expect(at.words()).toBe(words);
  expect(kept.has(`clawtrate.draft-tasks.engine:${engine}|t1`)).toBe(found === "not-sent");
  expect(at.said.map(({ title }) => title)).toEqual(titles);
  expect(sendings()).toEqual([]);
  await at.close();
});

it("#5864: one of links alone is back with the bot it goes to", async () => {
  const engine = engineId();
  left(engine, { text: "", handTo: JUNIPER, tasks: ["t9"], emptied: true });
  const at = await box(engine, () => ({ found: "not-sent" }));
  expect([at.words(), at.goesTo()]).toEqual(["", "Juniper"]);
  expect(kept.get(`clawtrate.draft-tasks.engine:${engine}|t1`)).toBe('["t9"]');
  await at.close();
});

it.each([
  ["words", (key: string) => writeDraft(key, "And the ferns")],
  ["a bot chosen for the next", (key: string) => writeDraftHandTo(key, { ...JUNIPER, botId: "x" })],
  ["a chat", (key: string) => void kept.set(`clawtrate.draft-tasks.${key}`, '["t9"]')],
])("#5864: one for another bot waits while its box holds %s", async (_, fill) => {
  const engine = engineId();
  left(engine, { handTo: JUNIPER, emptied: true });
  fill(`engine:${engine}|t1`);
  const asked = vi.fn(() => ({ found: "not-sent" }));
  const at = await box(engine, asked);
  const [words, to] = [at.words(), at.goesTo()];
  const why = {
    title: "This message wasn't sent.",
    reason: "Clawtrate closed before it went out. It's back here.",
  };
  expect(words).not.toContain("Water the beds");
  expect(sendings()).toMatchObject([{ text: "Water the beds", handTo: JUNIPER, said: why }]);
  expect(at.said).toEqual([]);
  await at.close();
  // It waits over a restart, and isn't asked for again.
  const again = await box(engine, asked);
  expect([again.words(), again.goesTo()]).toEqual([words, to]);
  expect(asked).toHaveBeenCalledTimes(1);
  expect(sendings()).toMatchObject([{ said: why }]);
  await again.close();
});

it("#5864: one that waits goes in with its bot and its sentence once the box is free", async () => {
  const engine = engineId();
  left(engine, { handTo: JUNIPER, emptied: true });
  writeDraft(`engine:${engine}|t1`, "And the ferns");
  const at = await box(engine, ({ type }) => (type === "findSent" ? { found: "unsure" } : {}));
  expect([at.words(), at.goesTo()]).toEqual(["And the ferns", null]);
  await at.press();
  expect(sends(at.sent)).toMatchObject([{ text: "And the ferns" }]);
  expect(sends(at.sent)[0]!.handTo).toBeUndefined();
  expect([at.words(), at.goesTo()]).toEqual(["Water the beds", "Juniper"]);
  expect(at.said).toMatchObject([{ title: "Couldn't confirm this message.", back: true }]);
  expect(sendings()).toEqual([]);
  await at.close();
});

it("#5864: one its engine refuses keeps its bot while words for the chat's own are in the box", async () => {
  const engine = engineId();
  const answer = Promise.withResolvers<unknown>();
  writeDraftHandTo(`engine:${engine}|t1`, JUNIPER);
  const at = await box(engine, () => answer.promise);
  await at.type("Water the beds");
  await at.press();
  await at.type("And the ferns");
  await act(async () => answer.reject(new Error("Not now.")));
  expect([at.words(), at.goesTo()]).toEqual(["And the ferns", null]);
  expect(at.said).toEqual([]);
  const said = { title: "Couldn't send this message.", reason: "Not now." };
  expect(sendings()).toMatchObject([{ text: "Water the beds", handTo: JUNIPER, said }]);
  await at.type("");
  expect([at.words(), at.goesTo()]).toEqual(["Water the beds", "Juniper"]);
  expect(at.said).toEqual([{ ...said, back: true }]);
  await at.close();
});

it("#5864: one is never put in with a secret", async () => {
  const engine = engineId();
  left(engine, { emptied: true });
  writeDraft(`engine:${engine}|t1`, "hunter2", true);
  const at = await box(engine, () => ({ found: "not-sent" }));
  expect(at.words()).toBe("hunter2");
  expect(sendings()).toMatchObject([{ text: "Water the beds" }]);
  await at.type("");
  expect(at.words()).toBe("Water the beds");
  expect(JSON.stringify([...kept])).not.toContain("hunter2");
  await at.close();
});

/** The chat `t1` as its bot asks "Which bed?" there, `secret` or not. */
const asking = (secret = false) => {
  const event = (sequence: number, kind: string, payload: object) => ({
    ...{ sequence, eventId: `e${sequence}`, commandId: `c${sequence}`, taskId: "t1" },
    ...{ kind, payload, occurredAt: sequence },
  });
  const status = { status: "waiting", waitingFor: "question" };
  const task = { id: "t1", botId: "ada", title: "Garden", ...status };
  const empty = { messages: [], turns: [], items: [], requests: [] };
  const at = { t: "task.snapshot", taskId: "t1", sequence: 0, earlier: false, task };
  const sent = { messageId: "m1", role: "person", text: "Hi", ordinal: 1, startsTurn: "u1" };
  const asks = { turnId: "u1", requestId: "q1", kind: "question", prompt: "Which bed?" };
  const record = applyEvents(fromSnapshot({ ...at, ...empty } as never), [
    event(1, "message.sent", sent),
    event(2, "turn.began", { turnId: "u1", canSteer: false }),
    event(3, "request.changed", {
      ...asks,
      options: [],
      status: "open",
      ...(secret && { secret }),
    }),
  ] as never);
  return transcriptOf("t1", record, 50);
};

it.each([
  ["unsent", "North", "North"],
  ["sending", undefined, ""],
  ["refused", "North", "North"],
  ["disconnected", "pending", "North"],
  ["disconnected", "South", "North"],
  ["disconnected", "secret", ""],
  ["restored", "North", ""],
  ["restored", "South", "North"],
  ["restored", "option", "North"],
  ["edited", "North", "North"],
  ["sending", "secret", ""],
  ["returned", "reply", ""],
  ["storage full", "reply", ""],
] as const)("#7010: %s answer with %s in the record", async (state, recorded, left) => {
  const engine = engineId();
  const home = `engine:${engine}|t1`;
  const chat = asking();
  const reply = Promise.withResolvers<void>();
  const open = () => box(engine, () => reply.promise, chat);
  const restored = state === "restored" || state === "edited";
  kept.set(ENTRY + home, entryValue("North", "u1:q1", restored));
  room = () => state !== "storage full" && recorded !== "secret";
  if (restored) chat.questions = [];
  let at = await open();
  if (restored) expect(whyBack(home)).toMatchObject([CAME_BACK.unsure]);
  else if (state !== "unsent") await at.press();
  if (state === "disconnected") await at.online(false);
  if (state === "refused") await act(async () => reply.reject(new Error("Closed")));
  if (state === "edited") {
    await at.type("N");
    await at.type("North");
  }
  if (recorded === "reply") {
    expect(kept.get(ENTRY + home)).toBe(entryValue("North", "u1:q1", state === "returned"));
    await at.close();
    at = await open();
    await at.press();
    expect(at.sent).toEqual([]);
    expect(at.locked()).toBe(true);
    await act(async () => reply.resolve());
  } else {
    if (recorded === "secret" && state === "sending") chat.questions = asking(true).questions;
    else if (recorded !== "pending") {
      const card = asking(recorded === "secret").questions[0]!;
      const answer = recorded === "option" ? { optionId: "south" } : { text: recorded };
      chat.questions = [{ ...card, status: "answered", raw: { answer } }];
    }
    await at.online(true);
    if (recorded === undefined) await act(async () => reply.resolve());
  }
  expect(at.locked()).toBe(false);
  expect(at.value()).toBe(left);
  if (recorded === "pending") expect(whyBack(home)).toMatchObject([CAME_BACK.unsure]);
  else expect(kept.get(ENTRY + home)).toBe(left ? entryValue(left, null) : undefined);
  if (recorded === "secret") expect(JSON.stringify([...kept])).not.toContain("North");
  await at.close();
});

it.each([
  ["reply after leaving", "Revised", null],
  ["reply", "North", "u1:q2"],
  ["record", "Revised", null],
  ["secret record", "Revised", null],
] as const)("#7010: a %s leaves another window's %s for %s alone", async (how, words, meant) => {
  const engine = engineId();
  const home = `engine:${engine}|t1`;
  const chat = asking();
  const reply = Promise.withResolvers<void>();
  kept.set(ENTRY + home, entryValue("North", "u1:q1"));
  const at = await box(engine, () => reply.promise, chat);
  await at.press();
  if (how === "reply after leaving") await at.close();
  vi.resetModules();
  const other = await import("../src/secret-draft.ts");
  other.writeWords(home, words, { answers: null, meant });
  writes = [];
  if (how.endsWith("record")) {
    const raw = { answer: { text: "North" } };
    const card = asking(how === "secret record").questions[0]!;
    chat.questions = [{ ...card, status: "answered", raw }];
    await at.online(true);
  }
  await act(async () => reply.resolve());
  expect(kept.get(ENTRY + home)).toBe(entryValue(words, meant));
  expect(writes).toEqual([]);
  if (how !== "reply after leaving") {
    expect(at.value()).toBe(words);
    expect(at.locked()).toBe(false);
    await at.close();
  }
});

it("#7010: a sent answer the storage had no room for leaves none of its earlier words", async () => {
  const engine = engineId();
  const reply = Promise.withResolvers<void>();
  const at = await box(engine, () => reply.promise, asking());
  await at.type("Nor");
  room = () => false;
  await at.type("North");
  await at.press();
  await act(async () => reply.resolve());
  expect(at.value()).toBe("");
  expect(kept.get(`${ENTRY}engine:${engine}|t1`)).toBeUndefined();
  await at.close();
});

it.each(["success", "refusal", "edited"])(
  "#7010: after 30 seconds a late reply respects the draft (%s)",
  async (end) => {
    const engine = engineId();
    const home = `engine:${engine}|t1`;
    const reply = Promise.withResolvers<void>();
    const at = await box(engine, () => reply.promise, asking());
    await at.type("North");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => at.enter()());
      await act(async () => void (await vi.advanceTimersByTimeAsync(29_999)));
      expect(at.locked()).toBe(true);
      await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
      expect(at.locked()).toBe(false);
      expect(whyBack(home)).toMatchObject([CAME_BACK.unsure]);
      if (end === "edited") await act(() => at.change("Revised"));
      await act(async () =>
        end === "refusal" ? reply.reject(new Error("Closed")) : reply.resolve(),
      );
      expect(at.value()).toBe(end === "success" ? "" : end === "edited" ? "Revised" : "North");
      expect(whyBack(home)).toEqual([]);
      if (end === "refusal") {
        expect(kept.get(ENTRY + home)).toBe(entryValue("North", "u1:q1"));
        expect(at.said).toMatchObject([{ title: "Couldn't send this answer." }]);
      }
    } finally {
      vi.useRealTimers();
      await at.close();
    }
  },
);

it("#5864: one queued behind a question comes back as that, and not as its answer", async () => {
  const engine = engineId();
  const chat = asking();
  left(engine, { emptied: true, queueFor: chat.questions![0]!.id });
  const at = await box(engine, () => ({ found: "not-sent" }), chat);
  expect(at.words()).toBe("Water the beds");
  expect(at.placeholder()).toBe("Queue a message for Ada");
  await at.press();
  expect(at.sent.at(-1)).toMatchObject({ type: "sendMessage", mode: "queue" });
  await at.close();
});

it.each([
  ["a question", false],
  ["a question for a secret", true],
])(
  "#5864: one waits while its box answers %s, and is a message once that is over",
  async (_, secret) => {
    const engine = engineId();
    left(engine, { emptied: true });
    const at = await box(engine, () => ({ found: "not-sent" }), asking(secret));
    expect(at.words()).toBe("");
    expect(sendings()).toMatchObject([{ said: { title: "This message wasn't sent." } }]);
    await at.close();
    const later = await box(engine, () => ({}));
    expect(later.words()).toBe("Water the beds");
    expect(keptDraft(`engine:${engine}|t1`)).toBe("Water the beds");
    await later.press();
    expect(later.sent).toMatchObject([{ type: "sendMessage", text: "Water the beds" }]);
    await later.close();
  },
);

it.each([
  ["refused", "its box is still empty"],
  ["refused", "its answer is begun"],
  ["asked for", "its box is still empty"],
  ["asked for", "its answer is begun"],
])(
  "#6206: a message %s once its chat was left waits beside a question that came meanwhile, while %s",
  async (how, then) => {
    const engine = engineId();
    if (how === "asked for") left(engine, { emptied: true });
    const answer = Promise.withResolvers<unknown>();
    const at = await box(engine, () => answer.promise);
    if (how === "refused") {
      await at.type("Water the beds");
      await at.press();
    }
    await at.close();
    await at.asked();
    const comesBack = async () => {
      await act(async () =>
        how === "refused"
          ? answer.reject(new Error("Not now."))
          : answer.resolve({ found: "not-sent" }),
      );
      await looked();
    };
    const begun = then === "its answer is begun" ? "The north one" : "";
    if (begun === "") await comesBack();
    const open = await box(engine, none, asking());
    if (begun !== "") {
      await open.type(begun);
      await comesBack();
    }
    expect(open.words()).toBe(begun);
    expect(sendings()).toMatchObject([{ text: "Water the beds", said: {} }]);
    await open.type("The south one");
    await open.press();
    expect(open.sent).toMatchObject([{ type: "answerQuestion" }]);
    await open.close();
    // The question is over.
    const later = await box(engine, none);
    expect(later.words()).toBe("Water the beds");
    expect(sendings()).toEqual([]);
    await later.close();
  },
);

/** A refused message that waits beside a question, and the answer begun to that, in a chat left since. */
const leftAsking = async (engine: string, begun: string) => {
  left(engine, {
    emptied: true,
    said: { title: "Couldn't send this message.", reason: "Not now." },
  });
  const at = await box(engine, none, asking());
  if (begun !== "") await at.type(begun);
  expect(at.words()).toBe(begun);
  expect(sendings()).toHaveLength(1);
  await at.close();
};
const BEHIND = { ...QUIET, status: "ready", behind: true };

it.each([
  ["isn't read yet", "its box is empty", null],
  ["isn't read yet", "its answer is begun", null],
  ["is from before the connection came back", "its box is empty", BEHIND],
  ["is from before the connection came back", "its answer is begun", BEHIND],
])(
  "#6206: a waiting message stays beside an open question in a chat opened again that %s, while %s",
  async (_how, then, unread) => {
    const engine = engineId();
    const begun = then === "its answer is begun" ? "The north one" : "";
    await leftAsking(engine, begun);
    const again = await box(engine, none, unread, true, undefined, undefined, true);
    expect(again.words()).toBe(begun);
    expect(sendings()).toHaveLength(1);
    await again.chat(asking());
    expect(again.words()).toBe(begun);
    expect(sendings()).toHaveLength(1);
    await again.type("The south one");
    await again.press();
    expect(again.sent).toMatchObject([{ type: "answerQuestion" }]);
    await again.asked(false);
    await again.chat(QUIET);
    expect(again.words()).toBe("Water the beds");
    expect(sendings()).toEqual([]);
    await again.close();
  },
);

it("#6206: a waiting message is in its box once the engine lists no question, before the chat is read", async () => {
  const engine = engineId();
  await leftAsking(engine, "");
  const again = await box(engine, none, null, true, undefined, undefined, true);
  expect(again.words()).toBe("");
  await again.asked(false);
  expect(again.words()).toBe("Water the beds");
  expect(sendings()).toEqual([]);
  await again.close();
});

it("#6206: a waiting message stays apart from a begun answer whose question has gone, until the box is empty", async () => {
  const engine = engineId();
  await leftAsking(engine, "The north one");
  const again = await box(engine, none);
  expect(again.words()).toBe("The north one");
  expect(sendings()).toMatchObject([{ text: "Water the beds" }]);
  await again.type("");
  expect(again.words()).toBe("Water the beds");
  expect(sendings()).toEqual([]);
  await again.close();
});

it.each(["refused", "asked for"])(
  "#5864: one that is %s is on the disk as a draft before it is kept no more",
  async (how) => {
    const engine = engineId();
    if (how === "asked for") left(engine, { emptied: true });
    const at = await box(engine, ({ type }) =>
      type === "findSent" ? { found: "not-sent" } : Promise.reject(new Error("Not now.")),
    );
    if (how === "refused") {
      await at.type("Water the beds");
      await at.press();
    }
    expect(at.words()).toBe("Water the beds");
    const removed = writes.findLastIndex((each) => each.startsWith(`remove ${SENDING}`));
    const draft = writes.lastIndexOf(`set clawtrate.draft-entry.engine:${engine}|t1`);
    expect(draft).toBeGreaterThan(-1);
    expect(draft).toBeLessThan(removed);
    await at.close();
  },
);

it("#5864: a storage with no room for the words twice has them as a draft once they are kept no more", async () => {
  const engine = engineId();
  const draft = `clawtrate.draft-entry.engine:${engine}|t1`;
  left(engine, { emptied: true });
  room = (name) => name !== draft || sendings().length === 0;
  const at = await box(engine, () => ({ found: "not-sent" }));
  expect(keptDraft(`engine:${engine}|t1`)).toBe("Water the beds");
  expect(sendings()).toEqual([]);
  await at.close();
});

it("#5864: one refused after its chat was deleted writes nothing under it", async () => {
  const engine = engineId();
  const answer = Promise.withResolvers<unknown>();
  const at = await box(engine, () => answer.promise);
  await at.type("Water the beds");
  await at.press();
  await at.close();
  forgetWords(engine, "t1");
  await act(async () => answer.reject(new Error("This chat was deleted.")));
  expect([...kept.keys()]).toEqual([]);
  expect(at.words()).toBe("");
  expect(at.said).toEqual([]);
});

it("#5864: where windows can't see each other's locks, only one pressed before this one began is asked for", async () => {
  const { platform, userAgent, language, languages } = globalThis.navigator;
  vi.stubGlobal("navigator", { platform, userAgent, language, languages });
  const engine = engineId();
  left(engine, { at: Date.now() + 1000 });
  left(engine, { id: "send-2", text: "And the ferns" });
  const at = await box(engine, () => ({ found: "not-sent" }));
  expect(at.sent).toEqual([{ type: "findSent", key: "t1", sendId: "send-2" }]);
  expect(at.words()).toBe("And the ferns");
  expect(sendings()).toMatchObject([{ text: "Water the beds" }]);
  await at.close();
});

it("#5864: several come back in the order they were pressed, with one word on them", async () => {
  const engine = engineId();
  left(engine, { id: "send-2", at: 2, text: "Second" });
  left(engine, { id: "send-1", at: 1, text: "First" });
  const at = await box(engine, () => ({ found: "not-sent" }));
  expect(at.words()).toBe("First\nSecond");
  expect(new Set(at.said.map(({ title }) => title)).size).toBe(1);
  await at.close();
});

it("#5864: those that come back live stand as they were pressed, whichever came first, before what was typed since", async () => {
  const engine = engineId();
  const answers = new Map<string, (error: Error) => void>();
  const at = await box(engine, (command) => {
    const { text } = command as { text: string };
    return new Promise((_, refuse) => void answers.set(text, refuse));
  });
  for (const text of ["First", "Second", "Third"]) {
    await at.type(text);
    await at.press();
  }
  await at.type("And the ferns");
  for (const text of ["Third", "First", "Second"])
    await act(async () => answers.get(text)!(new Error("Not now.")));
  expect(at.words()).toBe("First\nSecond\nThird\nAnd the ferns");
  // Changed since, what came back counts as typed.
  await at.type("First and last");
  await at.press();
  await at.type("Then more");
  await act(async () => answers.get("First and last")!(new Error("Not now.")));
  expect(at.words()).toBe("First and last\nThen more");
  await at.close();
});

it.each([
  [{ found: "taken-back", reason: "" }, "Message taken back.", null],
  [{ found: "not-sent", reason: "Not now." }, "Couldn't send this message.", "Not now."],
] as const)(
  "#5864: a page loaded again says why its message came back, as the one before would",
  async (became, title, reason) => {
    const engine = engineId();
    left(engine, { emptied: true });
    const at = await box(engine, () => became);
    expect(at.words()).toBe("Water the beds");
    expect(at.said).toEqual([{ title, reason, back: true }]);
    await at.close();
  },
);

it("#5864: one taken back is in its box again, and nothing more is said than that", async () => {
  const taken = Object.assign(new Error(""), { kind: "send-taken-back" });
  const at = await box(engineId(), () => Promise.reject(taken));
  await at.type("Water the beds");
  await at.press();
  expect(at.words()).toBe("Water the beds");
  expect(at.said).toEqual([{ title: "Message taken back.", reason: null, back: true }]);
  await at.close();
});

it.each([
  ["kept is asked for once its host is back, and not given back before", true],
  ["not kept is back as one that may have arrived", false],
])("#5864: one whose browser lost its host and that is %s", async (_, has) => {
  const engine = engineId();
  const at = await box(engine, () => Promise.reject(new HostReplyLost()));
  await at.type("Water the beds");
  room = (name) => has || !name.startsWith(SENDING);
  await at.press();
  expect(at.words()).toBe(has ? "" : "Water the beds");
  expect(at.said.map(({ title }) => title)).toEqual(has ? [] : ["Couldn't confirm this message."]);
  expect(sendings()).toHaveLength(has ? 1 : 0);
  await at.close();
  if (!has) return;
  const later = await box(engine, () => ({ found: "sent" }));
  expect(later.sent).toMatchObject([{ type: "findSent" }]);
  expect(later.words()).toBe("");
  expect(sendings()).toEqual([]);
  await later.close();
});

it.each(["engine", "removed page", "disk", "gone", "window only"])(
  "#8066: a refused question reopened beside another PDF keeps its own file and page (%s)",
  async (where) => {
    const engine = engineId();
    const scope = `engine:${engine}`;
    const local = { id: "local", fileName: "plan.pdf", mimeType: "application/pdf", sizeBytes: 2 };
    const saved = { ...local, id: "saved" };
    const ask = {
      gatewayId: engine,
      taskKey: "t1",
      page: 3,
      chip: true,
      slot: null,
      file: { key: "plan", name: local.fileName, type: local.mimeType, bytes: local.sizeBytes },
      attach: async () => local,
      onSent: none,
    };
    const other = {
      ...ask,
      page: 8,
      file: { ...ask.file, key: "other", name: "another.pdf" },
      attach: vi.fn(async () => ({ ...local, id: "other", fileName: "another.pdf" })),
      onSent: vi.fn(),
    };
    const weekLimit = {
      botId: "ada",
      botName: "Ada",
      tokens: 1000,
      mayChange: true,
      resetsAt: Date.now() + 86400000,
    };
    const onEngine = where === "engine" || where === "removed page";
    const files = {
      kept: onEngine ? [{ id: local.id, file: saved }] : [],
      missing: where === "gone" ? [{ id: local.id, why: "gone" }] : [],
    };
    setReadingAsk(ask);
    const at = await box(engine, (command) => {
      if (command.type === "sendMessage")
        throw Object.assign(new Error("Weekly limit reached."), { weekLimit, files });
    });
    try {
      await at.type("Explain this page");
      await at.press();
      expect(sends(at.sent)).toMatchObject([
        { text: "Page 3\n\nExplain this page", attachmentIds: ["local"] },
      ]);
      expect(at.words()).toBe("Explain this page");
      if (where === "removed page") await at.remove("Page 3");
    } finally {
      await at.close();
      setReadingAsk(null);
    }
    if (where === "disk")
      keepFiles(
        scope,
        "t1",
        keptFilesOf(scope, "t1").map((file) => ({ ...file, onDisk: true })),
      );
    // The second window sees only what the first wrote to storage, never its live chips.
    const stored = new Map(kept);
    keepFiles(scope, "t1", []);
    for (const [name, value] of stored) kept.set(name, value);
    setReadingAsk(other);
    const again = await box(engine, () => ({ messageId: "yes" }));
    try {
      expect(again.value()).toBe("Explain this page");
      await again.press();
      expect(other.attach).not.toHaveBeenCalled();
      expect(other.onSent).not.toHaveBeenCalled();
      if (where === "gone" || where === "window only") {
        expect(sends(again.sent)).toHaveLength(0);
        expect(again.words()).toBe("Explain this page");
        expect((await again.weekButton()).says("Wasn't kept. Add it again.")).toBe(true);
      } else {
        const text = where === "removed page" ? "Explain this page" : "Page 3\n\nExplain this page";
        const sent = sends(again.sent);
        expect(sent).toMatchObject([{ text, attachmentIds: [onEngine ? saved.id : local.id] }]);
        expect(sent[0]!.engineFiles).toEqual(onEngine ? [saved] : []);
      }
    } finally {
      await again.close();
      setReadingAsk(null);
    }
  },
);

it("#8066: a question waiting beside the box still has its page after recovery", async () => {
  const engine = engineId();
  const info = { id: "saved", fileName: "plan.pdf", mimeType: "application/pdf", sizeBytes: 2 };
  const file = { name: info.fileName, mimeType: info.mimeType, bytes: 2, info };
  const reading = { key: "plan", page: 3 };
  left(engine, { emptied: true, files: [{ ...file, reading }] });
  const at = await box(engine, ({ type }) =>
    type === "findSent" ? { found: "not-sent" } : { messageId: "yes" },
  );
  try {
    expect(keptFilesOf(`engine:${engine}`, "t1")).toMatchObject([{ reading }]);
    await at.press();
    expect(sends(at.sent)).toMatchObject([
      { text: "Page 3\n\nWater the beds", attachmentIds: [info.id] },
    ]);
  } finally {
    await at.close();
  }
});

it("#8066: clearing the question leaves no unsent draft for a missing PDF alone", async () => {
  const engine = engineId();
  const info = { id: "saved", fileName: "plan.pdf", mimeType: "application/pdf", sizeBytes: 2 };
  const file = { ...info, reading: { key: "plan", page: 3 }, missing: "gone" };
  kept.set(`clawtrate.draft-engine-files.engine:${engine}|t1`, JSON.stringify([file]));
  const at = await box(engine, none);
  try {
    const { typedFor } = await import("../src/bots/forget-typed.ts");
    await at.type("Explain this page");
    expect(typedFor(engine).chats).toBe(1);
    await at.type("");
    expect(typedFor(engine).chats).toBe(0);
  } finally {
    await at.close();
  }
});

it("#8066: an unreadable page keeps its own file blocked without losing other attachments", () => {
  const scope = `engine:${engineId()}`;
  const info = { id: "saved", fileName: "plan.pdf", mimeType: "application/pdf", sizeBytes: 2 };
  const other = { ...info, id: "other", fileName: "second.pdf" };
  kept.set(
    `clawtrate.draft-engine-files.${scope}|t1`,
    JSON.stringify([{ ...info, reading: { key: "plan", page: -1 } }, other]),
  );
  const [blocked, normal] = keptFilesOf(scope, "t1");
  expect(blocked).toMatchObject({ missing: "gone", reading: { page: null } });
  expect(normal?.info).toEqual(other);
  expect(normal?.reading).toBeUndefined();
});

it.each([
  "closed",
  "another file",
  "another page",
  "still open",
  "no page",
  "remove page",
  "host",
  "missing",
  "removed",
])(
  "#7323: Send once anyway keeps the refused PDF and page exactly once, or says what is missing (%s)",
  async (view) => {
    const engine = engineId();
    const first = Promise.withResolvers<never>();
    const info = { id: "local", fileName: "plan.pdf", mimeType: "application/pdf", sizeBytes: 2 };
    const file = { key: "plan", name: info.fileName, type: info.mimeType, bytes: 2 };
    const ask = {
      gatewayId: engine,
      taskKey: "t1",
      page: 3,
      chip: view !== "no page",
      file,
      slot: null,
      attach: vi.fn(async () => info),
      onSent: vi.fn(),
    };
    const other = {
      ...ask,
      file: { ...file, key: "other", name: "next.pdf" },
      attach: vi.fn(async () => ({ ...info, id: "other" })),
      onSent: vi.fn(),
    };
    setReadingAsk(ask);
    const at = await box(engine, (cmd) =>
      cmd.type === "sendMessage" && !cmd.pastWeekLimit ? first.promise : {},
    );
    try {
      await at.type("Explain this page");
      await at.press();
      const text = ask.chip ? "Page 3\n\nExplain this page" : "Explain this page";
      expect(sends(at.sent)).toMatchObject([{ text, attachmentIds: ["local"] }]);
      const saved = { ...info, id: "saved" };
      await act(async () => {
        if (view === "closed" || view === "missing" || view === "host") setReadingAsk(null);
        if (view === "another file" || view === "removed") setReadingAsk(other);
        if (view === "another page" || view === "no page")
          setReadingAsk({ ...ask, page: 8, chip: true });
        const weekLimit = {
          botId: "ada",
          botName: "Ada",
          tokens: 1000,
          mayChange: true,
          resetsAt: Date.now() + 86400000,
        };
        const files =
          view === "missing"
            ? { kept: [], missing: [{ id: info.id, why: "gone" }] }
            : { kept: view === "host" ? [] : [{ id: info.id, file: saved }], missing: [] };
        first.reject(Object.assign(new Error("Weekly limit reached."), { weekLimit, files }));
      });
      await looked();
      expect(at.words()).toBe("Explain this page");
      expect(at.sent.some(({ type }) => type === "releaseAttachments")).toBe(false);
      if (view === "removed") await at.remove("plan.pdf");
      if (view === "remove page") await at.remove("Page 3");
      const once = await at.weekButton();
      if (view === "missing" || view === "removed") {
        expect(once.disabled).toBe(true);
        expect(
          once.says(
            view === "missing" ? "Wasn't kept. Add it again." : "plan.pdf is no longer attached.",
          ),
        ).toBe(true);
        expect(sends(at.sent)).toHaveLength(1);
        return;
      }
      expect(once.disabled).toBe(false);
      await once.press();
      expect(sends(at.sent)).toMatchObject([
        { text, attachmentIds: ["local"] },
        {
          text: view === "remove page" ? "Explain this page" : text,
          attachmentIds: [view === "host" ? info.id : saved.id],
          engineFiles: view === "host" ? [] : [saved],
          pastWeekLimit: true,
        },
      ]);
      expect(ask.attach).toHaveBeenCalledTimes(1);
      expect(other.attach).not.toHaveBeenCalled();
      expect(other.onSent).not.toHaveBeenCalled();
    } finally {
      await at.close();
      setReadingAsk(null);
    }
  },
);

it.each([
  ["plan.pdf", "next.pdf", 8, "second"],
  ["plan.pdf", "plan.pdf", 3, "first"],
] as const)(
  "#7323: Send once anyway waits for one returned PDF and sends just its page (%s, %s, keep page %i)",
  async (one, two, page, keep) => {
    const engine = engineId();
    const first = Promise.withResolvers<never>();
    const second = Promise.withResolvers<never>();
    const read = (id: string, name: string, page: number) => {
      const type = "application/pdf";
      setReadingAsk({
        gatewayId: engine,
        taskKey: "t1",
        page,
        chip: true,
        slot: null,
        file: { key: name, name, type, bytes: 2 },
        attach: async () => ({ id, fileName: name, mimeType: type, sizeBytes: 2 }),
        onSent: none,
      });
    };
    read("first", one, 3);
    const at = await box(engine, (cmd) => {
      if (cmd.type !== "sendMessage" || cmd.pastWeekLimit) return {};
      return cmd.attachmentIds?.[0] === "first" ? first.promise : second.promise;
    });
    try {
      await at.type("Explain the table");
      await at.press();
      await act(() => read("second", two, 8));
      await at.type("Check the total");
      await at.press();
      expect(sends(at.sent)).toMatchObject([
        { text: "Page 3\n\nExplain the table", attachmentIds: ["first"] },
        { text: "Page 8\n\nCheck the total", attachmentIds: ["second"] },
      ]);
      const weekLimit = {
        botId: "ada",
        botName: "Ada",
        tokens: 1000,
        mayChange: true,
        resetsAt: Date.now() + 86400000,
      };
      for (const reply of [second, first]) {
        await act(async () =>
          reply.reject(Object.assign(new Error("Weekly limit reached."), { weekLimit })),
        );
        await looked();
      }
      const both = await at.weekButton();
      expect(both.count).toBe(0);
      expect(
        both.says(
          "More than one message came back with a file. Keep one file and check the words before sending.",
        ),
      ).toBe(true);
      await at.press();
      expect(sends(at.sent)).toHaveLength(2);
      await at.remove(keep === "second" ? "plan.pdf, Page 3" : "plan.pdf, 2 of 2 · Page 8");
      const once = await at.weekButton();
      expect([once.count, once.disabled]).toEqual([1, false]);
      const words = at.words();
      expect(words).toContain("Explain the table");
      expect(words).toContain("Check the total");
      await once.press();
      expect(sends(at.sent)).toHaveLength(3);
      expect(sends(at.sent)[2]).toMatchObject({
        text: `Page ${page}\n\n${words}`,
        attachmentIds: [keep],
        pastWeekLimit: true,
      });
    } finally {
      await at.close();
      setReadingAsk(null);
    }
  },
);

it("#5864: a question about an open file is kept before the file is attached, and its file is named as it comes back", async () => {
  const engine = engineId();
  const file = { key: "f", name: "plan.pdf", type: "application/pdf", bytes: 2 };
  const ask = { gatewayId: engine, taskKey: "t1", page: null, chip: false, file, slot: null };
  setReadingAsk({ ...ask, attach: () => new Promise(none), onSent: none });
  const at = await box(engine, () => ({}));
  await at.type("Which beds?");
  await at.press();
  expect(at.words()).toBe("");
  expect(sends(at.sent)).toEqual([]);
  expect(sendings()).toMatchObject([
    { text: "Which beds?", emptied: true, files: [{ name: "plan.pdf", info: null }] },
  ]);
  const [send] = sendings();
  await at.close();
  setReadingAsk(null);
  // As the next page finds it.
  kept.clear();
  left(engine, { ...send!, id: "send-1", at: 1 });
  const later = await box(engine, () => ({ found: "not-sent" }));
  expect(later.words()).toBe("Which beds?");
  expect(JSON.parse(kept.get(`clawtrate.draft-files.engine:${engine}|t1`)!)).toEqual(["plan.pdf"]);
  await later.close();
});

it.each([true, false])(
  "#7324: Start as new task leaves an open PDF and the draft ready to send here (page shown: %s)",
  async (chip) => {
    const engine = engineId();
    const file = { key: "plan", name: "plan.pdf", type: "application/pdf", bytes: 2 };
    const info = { id: "local", fileName: file.name, mimeType: file.type, sizeBytes: file.bytes };
    const attach = vi.fn(async () => info);
    const ask = { gatewayId: engine, taskKey: "t1", page: 3, chip, file, slot: null };
    setReadingAsk({ ...ask, attach, onSent: none });
    const at = await box(engine, () => ({}));
    try {
      const words = "Explain this page";
      await at.type(words);
      await act(() => at.enter(true)());
      await looked();
      expect(at.sent).toEqual([]);
      expect(attach).not.toHaveBeenCalled();
      expect(at.words()).toBe(words);
      expect(at.said).toEqual([
        {
          title: "Couldn't start a new task.",
          reason: "A new task can't take files yet. Send them in this task, or remove them first.",
        },
      ]);
      await at.press();
      expect(sends(at.sent)).toMatchObject([
        { text: chip ? `Page 3\n\n${words}` : words, attachmentIds: [info.id] },
      ]);
      expect(attach).toHaveBeenCalledTimes(1);
    } finally {
      await at.close();
      setReadingAsk(null);
    }
  },
);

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
  const at = await box(engine, () =>
    Promise.reject(
      new Error(
        "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
      ),
    ),
  );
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
    await out(at.sent);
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

it.each(["same", "edited", "retyped", "left", "back", "unsupported"])(
  "#7155: a late /theme acts only on its own draft (%s)",
  async (change) => {
    const engine = engineId();
    const home = `engine:${engine}|t1`;
    const read = Promise.withResolvers<unknown>();
    const first = await box(engine, none, QUIET, true, undefined, read.promise);
    await first.type("/theme");
    await first.press();
    expect(first.opened).not.toHaveBeenCalled();
    const left = change === "left" || change === "back";
    if (left) await first.close();
    const current = left ? await box(change === "back" ? engine : engineId(), none) : first;
    if (change !== "same") await current.type("Bring tea.");
    if (change === "retyped") await current.type("/theme");
    await act(async () => read.resolve(change === "unsupported" ? null : { subscriptions: [] }));
    expect(first.opened).toHaveBeenCalledTimes(change === "same" ? 1 : 0);
    if (change === "same") expect(first.opened).toHaveBeenCalledWith("appearance");
    expect(sends(first.sent)).toEqual([]);
    const expected = change === "same" ? "" : change === "retyped" ? "/theme" : "Bring tea.";
    expect(current.value()).toBe(expected);
    expect(current.words()).toBe(expected);
    expect(keptDraft(home)).toBe(change === "left" ? "/theme" : expected);
    await current.close();
  },
);

it("#7155: a late theme failure still says why beside the new words in the same chat", async () => {
  const answer = Promise.withResolvers<theme.ThemeCommandEnd>();
  const run = vi.fn(() => answer.promise);
  const useCommand = theme.useThemeCommand;
  const hook = vi.spyOn(theme, "useThemeCommand").mockImplementation(function useWaitingCommand() {
    return { ...useCommand(), run };
  });
  try {
    const read = Promise.resolve({ subscriptions: [] });
    const at = await box(engineId(), none, QUIET, true, undefined, read);
    await at.type("/theme blue skies");
    await at.press();
    expect(run).toHaveBeenCalledOnce();
    await at.type("Bring tea.");
    await act(async () => answer.resolve({ failure: "No model available." }));
    expect(at.said).toEqual([{ title: "No model available.", reason: null }]);
    expect(at.value()).toBe("Bring tea.");
    expect(at.words()).toBe("Bring tea.");
    expect(at.opened).not.toHaveBeenCalled();
    await at.close();
  } finally {
    hook.mockRestore();
  }
});

it("#7155: words placed in the draft as Appearance opens survive the command finishing", async () => {
  const engine = engineId();
  const home = `engine:${engine}|t1`;
  const read = Promise.withResolvers<unknown>();
  const at = await box(engine, none, QUIET, true, undefined, read.promise);
  at.opened.mockImplementation(() => at.change("Bring tea."));
  await at.type("/theme");
  await at.press();
  await act(async () => read.resolve({ subscriptions: [] }));
  expect(at.opened).toHaveBeenCalledWith("appearance");
  expect(at.value()).toBe("Bring tea.");
  expect(at.words()).toBe("Bring tea.");
  expect(keptDraft(home)).toBe("Bring tea.");
  await at.close();
});

it("#7155: a late command list cannot send a command after its words were replaced", async () => {
  const engine = engineId();
  kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(["t9"]));
  const read = Promise.withResolvers<void>();
  const at = await box(engine, none);
  await at.type("/water the beds");
  listing = read.promise;
  await at.press();
  await at.type("Bring tea.");
  await act(async () => read.resolve());
  expect(sends(at.sent)).toEqual([]);
  expect(at.value()).toBe("Bring tea.");
  expect(keptDraft(`engine:${engine}|t1`)).toBe("Bring tea.");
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
    await out(at.sent);
    early();
  });
  expect(sends(at.sent)).toHaveLength(1);
  expect(at.words()).toBe("ok");
  await at.press();
  expect(sends(at.sent)).toMatchObject([{ linkKeys: ["t9"] }, { text: "ok" }]);
  expect(at.words()).toBe("");
  await at.close();
});

it.each([
  ["and none is lost", null],
  ["and each keeps its bot", JUNIPER],
])(
  "#5864: a message refused after all its words were replaced comes back beside the new ones, %s",
  async (_, handTo) => {
    const engine = engineId();
    const key = `engine:${engine}|t1`;
    kept.set(`clawtrate.draft-tasks.${key}`, JSON.stringify(["t9"]));
    if (handTo) writeDraftHandTo(key, handTo);
    const [read, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<unknown>()];
    linking = read.promise;
    const at = await box(engine, () => answer.promise);
    await at.type("First");
    await at.press();
    // While its linked chat is read, the person writes something else.
    await at.type("Second");
    await act(async () => read.resolve());
    expect(sends(at.sent)).toMatchObject([{ text: expect.stringMatching(/^First/) }]);
    expect(at.words()).toBe("Second");
    await act(async () => answer.reject(new Error("Not now.")));
    await looked();
    if (!handTo) expect(at.words()).toBe("First\nSecond");
    else {
      // Its own bot's words never go in with those for this one.
      expect([at.words(), at.goesTo()]).toEqual(["Second", null]);
      expect(sendings()).toMatchObject([{ text: "First", handTo, said: { reason: "Not now." } }]);
      await at.type("");
      expect([at.words(), at.goesTo()]).toEqual(["First", "Juniper"]);
    }
    expect(sendings()).toEqual([]);
    await at.close();
  },
);

it("#5864: another bot chosen while a message still reads its links is kept for the words typed since", async () => {
  const engine = engineId();
  const key = `engine:${engine}|t1`;
  kept.set(`clawtrate.draft-tasks.${key}`, JSON.stringify(["t9"]));
  const [read, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<unknown>()];
  linking = read.promise;
  const at = await box(engine, () => answer.promise);
  await at.type("First");
  await at.press();
  await at.type("Second");
  writeDraftHandTo(key, JUNIPER);
  await act(async () => read.resolve());
  expect(sends(at.sent)[0]).not.toHaveProperty("handTo");
  await act(async () => answer.reject(new Error("Not now.")));
  await looked();
  expect([at.words(), at.goesTo()]).toEqual(["Second", "Juniper"]);
  expect(sendings()).toMatchObject([{ text: "First", handTo: null, said: { reason: "Not now." } }]);
  await at.close();
});

it("#5864: while its chat is open, a message whose engine doesn't answer in time is asked for again, less and less often", async () => {
  const engine = engineId();
  left(engine);
  const late = Promise.withResolvers<unknown>();
  let answer: (() => unknown) | undefined;
  const slow = () => Promise.reject(new Error("No answer in time."));
  const at = await box(engine, () => answer?.() ?? late.promise);
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    answer = slow;
    await act(async () => late.reject(new Error("No answer in time.")));
    for (const pause of [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]) {
      const asked = at.sent.length;
      await wait(pause - 1);
      expect(at.sent).toHaveLength(asked);
      await wait(1);
      expect(at.sent).toHaveLength(asked + 1);
    }
    expect([at.words(), sendings().length]).toEqual(["", 1]);
    answer = () => ({ found: "not-sent" });
    await wait(60_000);
    expect(at.words()).toBe("Water the beds");
    expect(sendings()).toEqual([]);
    const all = at.sent.length;
    expect(at.sent.every((each) => each.type === "findSent" && each.sendId === "send-1")).toBe(
      true,
    );
    await wait(300_000);
    expect(at.sent).toHaveLength(all);
    await at.close();
  } finally {
    vi.useRealTimers();
  }
});

it("#5864: a chat that was closed asks no more", async () => {
  const engine = engineId();
  left(engine);
  const late = Promise.withResolvers<unknown>();
  const at = await box(engine, () => late.promise);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await at.close();
    await act(async () => late.reject(new Error("No answer in time.")));
    await act(async () => void (await vi.advanceTimersByTimeAsync(300_000)));
    expect(at.sent).toHaveLength(1);
    expect(sendings()).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("#5864: one that comes back to wait while the box is empty goes into it at once", async () => {
  const engine = engineId();
  const at = await box(engine, () => new Promise(none));
  const send = { id: "send-1", at: 1, text: "Water the beds", handTo: null };
  // Sent by the box this chat had before it was opened again.
  const before = keepSend(`engine:${engine}|t1`, {
    ...send,
    ...{ chips: [], tasks: [], files: [], quotes: [] },
  });
  const said = { title: "Couldn't send this message.", reason: "Not now." };
  await act(async () => void expect(before.waits(said, [])).toBe(true));
  await looked();
  expect(at.words()).toBe("Water the beds");
  expect(at.said).toEqual([{ ...said, back: true }]);
  expect(sendings()).toEqual([]);
  await at.close();
});

it("#5864: nothing is written any more for a chat deleted while its message reads its links", async () => {
  const engine = engineId();
  kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(["t9"]));
  const [read, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<unknown>()];
  linking = read.promise;
  const at = await box(engine, () => answer.promise);
  await at.type("Water the beds");
  await at.press();
  expect(sendings()).toHaveLength(1);
  await act(async () => forgetWords(engine, "t1"));
  await act(async () => read.resolve());
  expect(sendings()).toEqual([]);
  await act(async () => answer.reject(new Error("Not now.")));
  await looked();
  expect(sendings()).toEqual([]);
  expect([...kept.values()].join("\n")).not.toContain("Water the beds");
  await at.close();
});

it.each([
  ["in front of them", null],
  ["beside the box where they are for another bot", JUNIPER],
])(
  "#5864: words typed over a message whose linked chats can't be read don't replace it: it is back %s",
  async (_, handTo) => {
    const engine = engineId();
    const key = `engine:${engine}|t1`;
    kept.set(`clawtrate.draft-tasks.${key}`, JSON.stringify(["t9"]));
    const read = Promise.withResolvers<void>();
    linking = read.promise;
    const at = await box(engine, () => ({}));
    await at.type("First");
    await at.press();
    await at.type("Second");
    if (handTo) writeDraftHandTo(key, handTo);
    await act(async () => read.reject(new Error("Not now.")));
    await looked();
    expect(sends(at.sent)).toEqual([]);
    const reason = "Its linked chats couldn't be read. Send it again.";
    expect(at.said).toEqual([{ title: "Couldn't send this message.", reason }]);
    if (!handTo) {
      expect(at.words()).toBe("First\nSecond");
      expect(sendings()).toEqual([]);
    } else {
      expect([at.words(), at.goesTo()]).toEqual(["Second", "Juniper"]);
      expect(sendings()).toMatchObject([{ text: "First", handTo: null, said: { reason } }]);
    }
    await at.close();
  },
);

it("#5864: a message whose linked chats can't be read stays in the box as it is, once", async () => {
  const engine = engineId();
  kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(["t9"]));
  const read = Promise.withResolvers<void>();
  linking = read.promise;
  const at = await box(engine, () => ({}));
  await at.type("First");
  await at.press();
  await at.type("First and second");
  await act(async () => read.reject(new Error("Not now.")));
  await looked();
  expect(at.words()).toBe("First and second");
  expect(sendings()).toEqual([]);
  await at.close();
});

it("#5864: Enter again in a chat opened anew while its message still reads its links sends it once", async () => {
  const engine = engineId();
  kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(["t9"]));
  const read = Promise.withResolvers<void>();
  linking = read.promise;
  const first = await box(engine, () => new Promise(none));
  await first.type("Water the beds");
  await first.press();
  await first.close();
  const again = await box(engine, () => new Promise(none));
  expect(again.words()).toBe("Water the beds");
  await again.press();
  await act(async () => read.resolve());
  await looked();
  expect([...sends(first.sent), ...sends(again.sent)]).toHaveLength(1);
  expect(again.words()).toBe("");
  // The next one goes as ever.
  await again.type("Then rake them");
  await again.press();
  expect(sends(again.sent)).toMatchObject([{ text: "Then rake them" }]);
  await again.close();
});

it.each([
  ["the first", ["send-1", "send-2"]],
  ["the second", ["send-2", "send-1"]],
])(
  "#5864: files, links and quotes of two messages stand in the order of their words, with %s back first",
  async (_, order) => {
    const engine = engineId();
    const quote = (id: string) => ({ id, title: "Ada", where: null, text: id, cut: false });
    const file = (name: string) => ({ name, mimeType: "text/plain", bytes: 2, info: null });
    const holds = (each: string) => ({
      ...{ emptied: true as const, tasks: [`t-${each}`] },
      ...{ files: [file(`${each}.txt`)], quotes: [quote(`q-${each}`)] },
    });
    left(engine, { text: "First", ...holds("a") });
    left(engine, { id: "send-2", at: 2, text: "Second", ...holds("b") });
    const answers = new Map(order.map((id) => [id, Promise.withResolvers<unknown>()]));
    const at = await box(engine, (command) =>
      command.type === "findSent" ? answers.get(command.sendId)!.promise : {},
    );
    for (const id of order) {
      await act(async () => answers.get(id)!.resolve({ found: "not-sent" }));
      await looked();
    }
    expect(at.words()).toBe("First\nSecond");
    const names = keptFilesOf(`engine:${engine}`, "t1").map(({ name }) => name);
    expect(names).toEqual(["a.txt", "b.txt"]);
    const tasks = kept.get(`clawtrate.draft-tasks.engine:${engine}|t1`)!;
    expect(JSON.parse(tasks)).toEqual(["t-a", "t-b"]);
    const quotes = quotesAt({ gatewayId: engine, taskKey: "t1" }).map(({ id }) => id);
    expect(quotes).toEqual(["q-a", "q-b"]);
    await at.close();
  },
);

it("#5864: one that came back while the box handed a file over goes in once that is out", async () => {
  const engine = engineId();
  left(engine, { emptied: true });
  const file = { key: "f", name: "plan.pdf", type: "application/pdf", bytes: 2 };
  const ask = { gatewayId: engine, taskKey: "t1", page: null, chip: false, file, slot: null };
  const attached = Promise.withResolvers<{ id: string }>();
  setReadingAsk({ ...ask, attach: () => attached.promise as never, onSent: none });
  const found = Promise.withResolvers<unknown>();
  const at = await box(engine, ({ type }) => (type === "findSent" ? found.promise : {}));
  await at.type("Which beds?");
  await at.press();
  await act(async () => found.resolve({ found: "not-sent" }));
  await looked();
  expect(at.words()).toBe("");
  expect(sendings().filter(({ said }) => said)).toHaveLength(1);
  await act(async () => attached.resolve({ id: "a1" }));
  await looked();
  expect(sends(at.sent)).toMatchObject([{ text: "Which beds?" }]);
  expect(at.words()).toBe("Water the beds");
  expect(sendings()).toEqual([]);
  setReadingAsk(null);
  await at.close();
});

/** The clock of the test's own, with what goes on beside it still going on. */
async function clocked(work: (wait: (ms: number) => Promise<void>) => Promise<void>) {
  const toFake = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] as const;
  vi.useFakeTimers({ toFake: [...toFake], shouldAdvanceTime: true });
  try {
    await work((ms) => act(async () => void (await vi.advanceTimersByTimeAsync(ms))));
  } finally {
    vi.useRealTimers();
  }
}

it.each([
  ["doesn't answer", () => new Promise(none)],
  ["can't say each time", () => Promise.reject(new Error("No answer in time."))],
])(
  "#5864: a message whose engine %s for two minutes is back in its box as one that may have arrived",
  async (_, ask) => {
    await clocked(async (wait) => {
      const engine = engineId();
      left(engine, { emptied: true });
      const at = await box(engine, ask);
      await wait(100_000);
      expect([at.words(), at.said, sendings().length]).toEqual(["", [], 1]);
      await wait(30_000);
      expect(at.words()).toBe("Water the beds");
      const reason = "It may have arrived. Look in the chat before you send it again.";
      expect(at.said).toEqual([{ title: "Couldn't confirm this message.", reason, back: true }]);
      expect(sendings()).toEqual([]);
      const asked = at.sent.length;
      await wait(120_000);
      expect(at.sent).toHaveLength(asked);
      expect(at.sent.every(({ type }) => type === "findSent")).toBe(true);
      await at.close();
    });
  },
);

it("#5864: time without a connection is none of the two minutes", async () => {
  await clocked(async (wait) => {
    const engine = engineId();
    left(engine, { emptied: true });
    const gone = () =>
      Promise.reject(
        new Error(
          "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
        ),
      );
    const away = await box(engine, gone, QUIET, false);
    await wait(600_000);
    expect([away.words(), sendings().length]).toEqual(["", 1]);
    await away.close();
    const at = await box(engine, gone);
    await wait(100_000);
    expect([at.words(), sendings().length]).toEqual(["", 1]);
    await wait(30_000);
    expect([at.words(), sendings()]).toEqual(["Water the beds", []]);
    await at.close();
  });
});

/** Whether the row of the message `id`, on its way, says that there is no room to keep it. */
async function rowOf(id: string) {
  let says = false;
  const Row = () => {
    says = useNoRoom({ id, onItsWay: true } as OutgoingMessage);
    return null;
  };
  let tree!: ReturnType<typeof create>;
  await act(() => void (tree = create(createElement(Row))));
  return { says: () => says, close: () => act(() => tree.unmount()) };
}

it("#5864: a message there is no room to keep says so after five seconds, is kept once there is room, and goes once", async () => {
  await clocked(async (wait) => {
    const answer = Promise.withResolvers<unknown>();
    const at = await box(engineId(), () => answer.promise);
    await at.type("Water the beds");
    room = (name) => !name.startsWith(SENDING);
    await at.press();
    const row = await rowOf(sends(at.sent)[0]!.sendId!);
    await wait(3_000);
    expect(row.says()).toBe(false);
    await wait(3_000);
    expect([row.says(), sendings()]).toEqual([true, []]);
    room = () => true;
    await wait(6_000);
    expect(row.says()).toBe(false);
    expect(sendings()).toMatchObject([{ text: "Water the beds", emptied: true }]);
    await act(async () => answer.resolve({ messageId: "m2" }));
    await wait(20_000);
    expect(sendings()).toEqual([]);
    expect(sends(at.sent)).toHaveLength(1);
    await row.close();
    await at.close();
  });
});

it("#5864: with room, or once its engine has it, nothing is said of space", async () => {
  await clocked(async (wait) => {
    for (const full of [false, true]) {
      room = (name) => !full || !name.startsWith(SENDING);
      const answer = Promise.withResolvers<unknown>();
      const at = await box(engineId(), () => answer.promise);
      await at.type("Water the beds");
      await at.press();
      const row = await rowOf(sends(at.sent)[0]!.sendId!);
      if (full) await act(async () => answer.resolve({ messageId: "m2" }));
      await wait(20_000);
      expect([row.says(), sendings().length]).toEqual([false, full ? 0 : 1]);
      await act(async () => answer.resolve({ messageId: "m2" }));
      await row.close();
      await at.close();
    }
  });
});

it("#5864: of a secret's answer nothing is said of space, and no copy is ever written", async () => {
  await clocked(async (wait) => {
    const engine = engineId();
    writeDraft(`engine:${engine}|t1`, "hunter2", true);
    const at = await box(engine, () => new Promise(none));
    room = (name) => !name.startsWith(SENDING);
    await at.press();
    const row = await rowOf(sends(at.sent)[0]!.sendId!);
    await wait(10_000);
    expect(row.says()).toBe(false);
    room = () => true;
    await wait(20_000);
    expect(sendings()).toEqual([]);
    expect(JSON.stringify([...kept])).not.toContain("hunter2");
    await row.close();
    await at.close();
  });
});

/** The chat `t1` with a message that waits for the turn before it, and what Edit gives back of it. */
const PLAN = { id: "f1", fileName: "plan.txt", mimeType: "text/plain", sizeBytes: 2 };
const BACK = { text: "Water the beds", links: ["t9"], attachments: [PLAN] };
const REPLY = { messageId: "m1", at: 0, text: "Beds first.", comment: "This one", from: "Ada" };
const WAITS = {
  ...QUIET,
  outbox: [
    {
      ...{ id: "m2", text: BACK.text, mode: "queue", status: "queued", runId: "r2" },
      ...{ messageSeq: null, leftAt: 1, createdAt: 1, error: null, quotes: [REPLY] },
      attachments: [{ fileName: "plan.txt", mimeType: "text/plain", sizeBytes: 2 }],
    },
  ],
} as object;
/** A bridge that says what Edit would give back, and answers the rest with `take`. */
const editing = (take: (command: BridgeCommand) => unknown) => (command: BridgeCommand) =>
  command.type === "takeBackMessage" && command.look ? BACK : take(command);
/** What the box of `engine` holds of it. */
const inBox = (engine: string) => {
  const of = (part: string) => kept.get(`clawtrate.draft-${part}.engine:${engine}|t1`) ?? "[]";
  return {
    words: readDraft(`engine:${engine}|t1`),
    files: JSON.parse(of("engine-files")),
    links: JSON.parse(of("tasks")),
    quotes: quotesAt({ gatewayId: engine, taskKey: "t1" }).map(({ text, reply }) => [
      text,
      reply?.comment,
    ]),
  };
};
const WHOLE = {
  ...{ words: BACK.text, files: [PLAN], links: ["t9"], quotes: [["Beds first.", "This one"]] },
};
const EMPTY = { words: "", files: [], links: [], quotes: [] };
const unanswered = () =>
  Object.assign(
    new Error(
      "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
    ),
    { kind: "send-unsure" },
  );

it("#6634: editing an untagged waiting message beside an app keeps it untagged", async () => {
  const back = { text: "Another thing", attachments: [] };
  const at = await box(engineId(), () => back, WAITS, true, "garden");
  await at.edit();
  await at.press();
  expect(sends(at.sent)).toMatchObject([{ text: back.text }]);
  expect(sends(at.sent)[0]).not.toHaveProperty("app");
  await at.close();
});

it("#6634: the next draft stays untagged when the app chat reopens", async () => {
  const engine = engineId();
  const open = () => box(engine, () => ({ messageId: "sent" }), QUIET, true, "garden");
  const at = await open();
  await at.type("Add a chart");
  await at.press();
  expect(sends(at.sent)[0]?.app).toBe("garden");
  await at.type("Another thing");
  await at.close();
  const again = await open();
  await again.press();
  expect(sends(again.sent)).toMatchObject([{ text: "Another thing" }]);
  expect(sends(again.sent)[0]).not.toHaveProperty("app");
  await again.close();
});

it.each(["before", "after"])(
  "#8352: an app removed from an empty box %s another window writes about it stays off",
  async (when) => {
    const engine = engineId();
    const home = `engine:${engine}|t1`;
    const at = await box(engine, () => ({ messageId: "sent" }), QUIET, true, "garden");
    if (when === "before") await at.remove("Garden");
    kept.set(ENTRY + home, entryValue("Add a chart", null));
    kept.set(`clawtrate.draft-app.${home}`, "garden");
    if (when === "after") await at.remove("Garden");
    expect(at.value()).toBe("");
    await at.type("Another thing");
    expect(keptDraft(home)).toBe("Add a chart\nAnother thing");
    expect(kept.get(`clawtrate.draft-app.${home}`)).toBe("");
    await at.press();
    expect(sends(at.sent)).toMatchObject([{ text: "Another thing" }]);
    expect(sends(at.sent)[0]).not.toHaveProperty("app");
    expect(keptDraft(home)).toBe("Add a chart");
    expect(kept.get(`clawtrate.draft-app.${home}`)).toBe("");
    await at.close();
  },
);

it("#6634: the first send takes the app even while the engine has yet to answer", async () => {
  const answer = Promise.withResolvers<unknown>();
  const at = await box(engineId(), () => answer.promise, QUIET, true, "garden");
  await at.type("Add a chart");
  await at.press();
  await at.type("Another thing");
  await at.press();
  expect(sends(at.sent).map((command) => command.app)).toEqual(["garden", undefined]);
  await act(async () => answer.resolve({ messageId: "m2" }));
  await at.close();
});

it("#6634: returning a send to words for another app keeps both without an app", async () => {
  const engine = engineId();
  left(engine, { app: "garden", text: "Add a chart" });
  writeDraft(`engine:${engine}|t1`, "Show my lifts");
  kept.set(`clawtrate.draft-app.engine:${engine}|t1`, "workouts");
  const at = await box(engine, () => ({ messageId: "m2" }));
  expect(at.words()).toBe("Add a chart\nShow my lifts");
  await at.press();
  expect(sends(at.sent)[0]).not.toHaveProperty("app");
  await at.close();
});

it("#6634: an edited message keeps its app through reopening and sends it only once", async () => {
  const engine = engineId();
  const back = { text: "Change the title", app: "garden", attachments: [] };
  const at = await box(engine, () => back, WAITS);
  await at.edit();
  await at.close();
  const again = await box(engine, () => ({ messageId: "sent" }));
  await again.type("Change the heading");
  await again.press();
  await again.type("One more");
  await again.press();
  expect(sends(again.sent).map((command) => command.app)).toEqual(["garden", undefined]);
  await again.close();
});

it("#6634: editing a message about an unavailable app still sends its words", async () => {
  const back = { text: "Change the title", app: "gone", attachments: [] };
  const at = await box(engineId(), () => back, WAITS);
  await at.edit();
  await at.press();
  expect(sends(at.sent)).toMatchObject([{ text: back.text }]);
  expect(sends(at.sent)[0]).not.toHaveProperty("app");
  await at.close();
});

it("#5884: Edit keeps the whole message on this device before it leaves its chat, and until the box has it", async () => {
  const engine = engineId();
  const answer = Promise.withResolvers<unknown>();
  const at = await box(
    engine,
    editing(() => answer.promise),
    WAITS,
  );
  await at.edit();
  const [copy, ...more] = sendings();
  expect(more).toEqual([]);
  expect(copy).toMatchObject({
    ...{ edit: "m2", text: BACK.text, tasks: ["t9"], files: [{ info: PLAN }] },
    quotes: [{ text: "Beds first.", reply: { messageId: "m1", comment: "This one" } }],
  });
  const command = { type: "takeBackMessage", key: "t1", messageId: "m2", replyQuotes: true };
  expect(at.sent).toEqual([
    { ...command, look: true },
    { ...command, editId: copy!.id },
  ]);
  expect(inBox(engine)).toEqual(EMPTY);
  await act(async () => answer.resolve(BACK));
  await looked();
  expect(inBox(engine)).toEqual(WHOLE);
  expect([sendings(), at.said]).toEqual([[], []]);
  await at.close();
});

it.each([
  ["the engine's answer", unanswered],
  ["the web app's own connection", () => new HostReplyLost()],
])(
  "#5884: with %s lost, Edit's message is back in the box once, whole, when the connection is",
  async (_, lost) => {
    const engine = engineId();
    let there = false;
    const take = async (command: BridgeCommand) => {
      if (command.type === "takeBackMessage") throw lost();
      if (!there)
        throw new Error(
          "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
        );
      return { found: "taken-back", reason: "" };
    };
    const at = await box(engine, editing(take), WAITS);
    await at.edit();
    const [copy] = sendings();
    await at.online(false);
    // Nobody knows yet: it is in no box, and nothing is said to have failed.
    expect([inBox(engine), at.said]).toEqual([EMPTY, []]);
    expect(sendings()).toEqual([copy]);
    there = true;
    await at.online(true);
    const ask = { type: "findSent", key: "t1", sendId: copy!.id, edit: "m2" };
    expect(at.sent.slice(2)).toEqual([ask, ask]);
    expect(inBox(engine)).toEqual(WHOLE);
    // As Edit would have had it there (#6500).
    expect([at.line(), at.said]).toEqual([EDIT_WORDS.line, []]);
    expect(sendings()).toEqual([]);
    await at.close();
    const again = await box(engine, none);
    expect([again.sent, inBox(engine)]).toEqual([[], WHOLE]);
    await again.close();
  },
);

/** What an app that ended during Edit left of the message. */
const cut = (engine: string) => {
  const { fileName: name, mimeType, sizeBytes: bytes } = PLAN;
  const { messageId, at, comment, text } = REPLY;
  const reply = { messageId, at, comment };
  left(engine, {
    ...{ edit: "m2", emptied: true, tasks: ["t9"], files: [{ name, mimeType, bytes, info: PLAN }] },
    quotes: [{ id: "q-1", title: "Ada", where: null, text, cut: false, reply }],
  });
};

it("#5884: when the app closes during Edit, the message is back in the box at the next start, before what is there", async () => {
  const engine = engineId();
  cut(engine);
  kept.set(`clawtrate.draft.engine:${engine}|t1`, "And the ferns");
  const at = await box(engine, () => ({ found: "taken-back", reason: "" }));
  expect(at.sent).toEqual([{ type: "findSent", key: "t1", sendId: "send-1", edit: "m2" }]);
  expect(inBox(engine)).toEqual({ ...WHOLE, words: "Water the beds\nAnd the ferns" });
  expect(at.said.map(({ title }) => title)).toEqual(["Message taken back."]);
  expect(sendings()).toEqual([]);
  await at.close();
});

it("#5884: a message that Edit didn't take out stays in its chat, and the box stays as it is", async () => {
  const engine = engineId();
  cut(engine);
  kept.set(`clawtrate.draft.engine:${engine}|t1`, "Water the beds");
  const at = await box(engine, () => ({ found: "sent" }), WAITS);
  expect(inBox(engine)).toEqual({ ...EMPTY, words: "Water the beds" });
  expect([sendings(), at.said]).toEqual([[], []]);
  await at.close();
});

it("#5884: one queued behind a question goes back to the box as that, and not as its answer", async () => {
  const engine = engineId();
  const chat = asking();
  const [{ quotes: _, ...waits }] = (WAITS as { outbox: [OutgoingMessage] }).outbox;
  const outbox = [{ ...waits, attachments: [] }];
  let there = false;
  const take = (command: BridgeCommand) => {
    if (command.type === "takeBackMessage") {
      if (command.look) return { text: BACK.text, attachments: [] };
      throw unanswered();
    }
    if (!there)
      throw new Error(
        "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
      );
    return { found: "taken-back", reason: "" };
  };
  const at = await box(engine, take, { ...chat, outbox });
  await at.edit();
  expect(sendings()).toMatchObject([{ queueFor: chat.questions![0]!.id }]);
  await at.online(false);
  there = true;
  await at.online(true);
  expect(at.words()).toBe(BACK.text);
  expect(at.placeholder()).toBe("Queue a message for Ada");
  await at.close();
});

it("#5884: an Edit the engine refuses says so, and leaves nothing on this device", async () => {
  const engine = engineId();
  const refused = () => Promise.reject(new Error("That message is not waiting."));
  const at = await box(engine, editing(refused), WAITS);
  await at.edit();
  expect(at.said).toEqual([
    { title: "Couldn't take this message back.", reason: "That message is not waiting." },
  ]);
  expect([inBox(engine), sendings()]).toEqual([EMPTY, []]);
  await at.close();
});

it("#5884: a device with room for the words only once has them in the draft after Edit", async () => {
  const engine = engineId();
  const draft = `clawtrate.draft-entry.engine:${engine}|t1`;
  const at = await box(
    engine,
    editing(() => BACK),
    WAITS,
  );
  room = (name) => name !== draft || sendings().length === 0;
  await at.edit();
  expect([keptDraft(`engine:${engine}|t1`), sendings()]).toEqual([BACK.text, []]);
  await at.close();
});

it("#5884: a device with room for the quotes only once has them in the draft after Edit", async () => {
  const engine = engineId();
  const quotes = `clawtrate.draft-quotes.engine:${engine}|t1`;
  const at = await box(
    engine,
    editing(() => BACK),
    WAITS,
  );
  room = (name) => name !== quotes || sendings().length === 0;
  await at.edit();
  expect(kept.get(quotes)).toContain("This one");
  expect(quotePlaces().filter(({ gatewayId }) => gatewayId === engine)).toEqual([]);
  expect(sendings()).toEqual([]);
  await at.close();
});

it("#7144: without room for a copy, Edit only looks and the whole message can be edited once there is room", async () => {
  const engine = engineId();
  room = (name) => !name.startsWith(SENDING);
  const at = await box(
    engine,
    editing(() => BACK),
    WAITS,
  );
  await at.edit();
  expect(at.sent).toEqual([
    { type: "takeBackMessage", key: "t1", messageId: "m2", replyQuotes: true, look: true },
  ]);
  expect(at.said).toEqual([
    { title: "Couldn't take this message back.", reason: NO_ROOM_TO_SETTLE },
  ]);
  expect([inBox(engine), sendings()]).toEqual([EMPTY, []]);
  room = () => true;
  await at.edit();
  expect(inBox(engine)).toEqual(WHOLE);
  expect(sendings()).toEqual([]);
  await at.close();
});

/** Stop and settle on the chat `t1` of `engine`, closed, with that message in it. */
const settling = (engine: string, take: () => Promise<unknown>) => {
  const sent: BridgeCommand[] = [];
  const invoke = async (command: BridgeCommand) => {
    sent.push(command);
    const look = command.type === "takeBackMessage" && command.look;
    return look ? { ...BACK, quotes: [REPLY] } : take();
  };
  const bridge = { invoke, getState: () => initialState } as unknown as ClawtrateBridge;
  const stamp = { gatewayId: engine, target: 1 };
  const done = takeBackBeforeSettling(bridge, "t1", stamp, { count: 1, last: "m2" });
  return { sent, done, stamp };
};

it.each([
  ["the engine's answer", unanswered],
  ["the web app's own connection", () => new HostReplyLost()],
])(
  "#5883: with %s lost, a message Stop and settle takes back is in the box once, whole, when its chat is opened",
  async (_, lost) => {
    const engine = engineId();
    const { sent, done, stamp } = settling(engine, () => Promise.reject(lost()));
    // It isn't settled then.
    await expect(done).rejects.toThrow(lost().message);
    const [copy, ...more] = sendings();
    expect(more).toEqual([]);
    expect(copy).toMatchObject({ edit: "m2", text: BACK.text, tasks: ["t9"] });
    const taking = { type: "takeBackMessage", key: "t1", messageId: "m2", replyQuotes: true };
    expect(sent).toEqual([
      { ...taking, settling: stamp, look: true },
      { ...taking, settling: stamp, editId: copy!.id },
    ]);
    expect(inBox(engine)).toEqual(EMPTY);
    await looked();
    const at = await box(engine, () => ({ found: "taken-back", reason: "" }));
    expect(at.sent).toEqual([{ type: "findSent", key: "t1", sendId: copy!.id, edit: "m2" }]);
    expect(inBox(engine)).toEqual(WHOLE);
    expect(sendings()).toEqual([]);
    await at.close();
  },
);

it("#5883: a message Stop and settle can't take back leaves no copy on this device", async () => {
  const engine = engineId();
  const refused = () => Promise.reject(new Error("That message is not waiting."));
  await expect(settling(engine, refused).done).rejects.toThrow("That message is not waiting.");
  expect([inBox(engine), sendings()]).toEqual([EMPTY, []]);
});

it("#5883: a device with room for the words only once has them in the draft after Stop and settle", async () => {
  const engine = engineId();
  const draft = `clawtrate.draft-entry.engine:${engine}|t1`;
  room = (name) => name !== draft || sendings().length === 0;
  await settling(engine, async () => ({ ...BACK, quotes: [REPLY] })).done;
  expect([keptDraft(`engine:${engine}|t1`), sendings()]).toEqual([BACK.text, []]);
  expect(inBox(engine)).toMatchObject({ words: BACK.text, files: [PLAN], links: ["t9"] });
  // Where the box looks: a chat on the engine names no session.
  const [quote] = quotesAt({ gatewayId: engine, taskKey: "t1" });
  expect(quote?.reply?.comment).toBe("This one");
});

const SIDES = ["north", "south"];
/** Two messages that wait in the chat `t1` of `engine`, each with a file of the same name. */
const queueOf = (
  engine: string,
  take = (back: () => unknown) => back(),
  sides = SIDES,
  /** An engine from before it said when each was written. */
  older = false,
) => {
  const waits = (side: string, i: number) => ({
    ...{ id: `m${i + 2}`, text: `Count ${side}`, ...(!older && { at: 1_000 + i }) },
    attachments: [{ ...PLAN, id: side, fileName: "count.txt" }],
  });
  const queue = sides.map(waits);
  const read = () => ({ count: queue.length, last: queue.at(-1)?.id ?? null });
  const invoke = async (command: BridgeCommand) => {
    if (command.type === "waitingToSettle") return read();
    if (command.type !== "takeBackMessage") throw new Error(command.type);
    expect(command.messageId).toBe(queue.at(-1)?.id);
    return command.look ? queue.at(-1) : take(() => queue.pop());
  };
  const bridge = { invoke, getState: () => initialState } as unknown as ClawtrateBridge;
  const stamp = { gatewayId: engine, target: 1 };
  const add = (side: string) => void queue.push(waits(side, queue.length + 5));
  return { queue, add, settle: () => takeBackBeforeSettling(bridge, "t1", stamp, read()) };
};
const rowsOf = (engine: string) =>
  waitingSends([`engine:${engine}|t1`]).map(({ send: { text, handTo, files } }) => [
    text,
    handTo,
    ...files.map(({ name, info }) => `${name} ${info?.id}`),
  ]);
const COUNTS = [
  ["Count north", null, "count.txt north"],
  ["Count south", null, "count.txt south"],
];
const forJuniper = (engine: string) => {
  writeDraft(`engine:${engine}|t1`, "Reserve the keys.");
  writeDraftHandTo(`engine:${engine}|t1`, JUNIPER);
};

it("#6649: Stop and settle keeps two waiting messages in order, each with its own file, beside a draft for another bot", async () => {
  const engine = engineId();
  forJuniper(engine);
  const { queue, settle } = queueOf(engine);
  await settle();
  expect(queue).toEqual([]);
  // Opened, and once more as after a restart.
  for (let open = 0; open < 2; open++) {
    const at = await box(engine, () => ({ found: "unsure" }));
    expect([at.words(), at.goesTo(), at.sent]).toEqual(["Reserve the keys.", "Juniper", []]);
    expect(keptFilesOf(`engine:${engine}`, "t1")).toEqual([]);
    expect(rowsOf(engine)).toEqual(COUNTS);
    await at.close();
  }
  // Once the draft went to its bot, both are in the box for this one. Neither is sent by itself.
  const at = await box(engine, () => ({ messageId: "m9" }));
  await at.press();
  expect(sends(at.sent)).toMatchObject([
    { text: "Reserve the keys.", handTo: "juniper", attachmentIds: [] },
  ]);
  expect([at.words(), at.goesTo()]).toEqual(["Count north\n\nCount south", null]);
  expect(keptFilesOf(`engine:${engine}`, "t1").map(({ info }) => info?.id)).toEqual([
    "north",
    "south",
  ]);
  expect(rowsOf(engine)).toEqual([]);
  await at.close();
});

it("#6649: with each answer to Stop and settle lost, the messages still wait in the order they were written", async () => {
  const engine = engineId();
  forJuniper(engine);
  const { queue, settle } = queueOf(engine, (back) => {
    back();
    throw new HostReplyLost();
  });
  // The question is asked again after each.
  for (const left of [1, 0]) {
    await expect(settle()).rejects.toThrow(new HostReplyLost().message);
    expect(queue).toHaveLength(left);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const at = await box(engine, () => ({ found: "taken-back", reason: "" }));
  expect([at.words(), at.goesTo(), sends(at.sent)]).toEqual(["Reserve the keys.", "Juniper", []]);
  expect(rowsOf(engine)).toEqual(COUNTS);
  await at.close();
});

it.each(["before", "after"])(
  "#6649: a bot chosen %s the message leaves its chat keeps its draft apart",
  async (when) => {
    const engine = engineId();
    writeDraft(`engine:${engine}|t1`, "Reserve the keys.");
    if (when === "before") forJuniper(engine);
    await queueOf(engine, (back) => {
      forJuniper(engine);
      return back();
    }).settle();
    expect(readDraft(`engine:${engine}|t1`)).toBe("Reserve the keys.");
    expect(readDraftHandTo(`engine:${engine}|t1`)).toEqual(JUNIPER);
    expect(rowsOf(engine)).toEqual(COUNTS);
  },
);

it("#6649: with no room to keep a message apart, Stop and settle leaves it in its chat and says so", async () => {
  const engine = engineId();
  forJuniper(engine);
  room = (name) => !name.startsWith(SENDING);
  const { queue, settle } = queueOf(engine);
  await expect(settle()).rejects.toThrow(NO_ROOM_TO_SETTLE);
  expect(queue).toHaveLength(2);
  expect(readDraft(`engine:${engine}|t1`)).toBe("Reserve the keys.");
  expect(readDraftHandTo(`engine:${engine}|t1`)).toEqual(JUNIPER);
});

it("#6649: a bot named in the words of a draft for this one still gets the waiting messages in front", async () => {
  const engine = engineId();
  writeDraft(`engine:${engine}|t1`, "@Juniper asked about the keys.");
  await queueOf(engine).settle();
  expect(readDraft(`engine:${engine}|t1`)).toBe(
    "Count north\n\nCount south\n\n@Juniper asked about the keys.",
  );
  expect(rowsOf(engine)).toEqual([]);
});

/** A draft for the chat's own bot, with a file of the same name as those that wait. */
const ordinary = (engine: string) => {
  const scope = `engine:${engine}`;
  writeDraft(`${scope}|t1`, "Still typing");
  keepFiles(scope, "t1", [
    { ...attachedAs({ ...PLAN, id: "mine", fileName: "count.txt" }), onEngine: true },
  ]);
};
const drafted = (engine: string) => ({
  words: readDraft(`engine:${engine}|t1`),
  to: readDraftHandTo(`engine:${engine}|t1`),
  files: keptFilesOf(`engine:${engine}`, "t1").map(({ info }) => info?.id),
});
it.each(["sent", "not-sent"] as const)(
  "#6470: Take back after a lost answer keeps the file and newer draft separate across restart until %s",
  async (found) => {
    const engine = engineId();
    const home = `engine:${engine}|t1`;
    ordinary(engine);
    const other = `engine:${engine}|t2`;
    writeDraft(other, "Another task");
    const at = await box(engine, (command) => {
      if (command.type === "sendMessage") throw unanswered();
      if (command.type === "findSent") return { found: "unsure" };
    });
    await at.press();
    const [command] = sends(at.sent);
    expect(command).toMatchObject({ text: "Still typing", attachmentIds: ["mine"] });
    const sendId = command!.sendId;
    expect(sendId).toBeTruthy();
    expect(waitingSends([home])).toMatchObject([
      { asked: true, send: { id: sendId, files: [{ info: { id: "mine" } }] } },
    ]);
    expect(at.value()).toBe("");
    await at.online(false);
    await at.type("A new draft");
    await at.close();
    const again = await box(engine, () => ({ found }));
    expect(again.sent).toContainEqual({ type: "findSent", key: "t1", sendId });
    expect(sends(again.sent)).toEqual([]);
    expect(drafted(engine)).toEqual({ words: "A new draft", to: null, files: [] });
    await again.type("");
    expect(drafted(engine)).toEqual(
      found === "sent"
        ? { words: "", to: null, files: [] }
        : { words: "Still typing", to: null, files: ["mine"] },
    );
    expect(readDraft(other)).toBe("Another task");
    expect(sendings()).toEqual([]);
    await again.close();
  },
);

it.each(["typed", "returned", "returned at quota"])(
  "#6470: a checked send with identical words in the draft stays separate only when %s",
  async (how) => {
    const engine = engineId();
    const home = `engine:${engine}|t1`;
    const words = "Water the beds";
    left(engine, {
      checking: true,
      ...(how !== "returned at quota" && { emptied: true as const }),
      ...(how !== "typed" && { back: words.length }),
      ...(how === "returned" && { said: CAME_BACK["not-sent"] }),
    });
    kept.set(ENTRY + home, entryValue(words, null));
    const at = await box(engine, () => ({ found: how === "typed" ? "not-sent" : "unsure" }));
    expect(at.words()).toBe(words);
    if (how === "typed") {
      expect(sendings()).toMatchObject([{ checking: true, said: {} }]);
      await at.type("");
      expect(at.words()).toBe(words);
    }
    expect(sendings()).toEqual([]);
    expect(sends(at.sent)).toEqual([]);
    await at.close();
  },
);

const lostReply = () => new HostReplyLost();
/** Loses the answer to each take-back named here, counted from the first, once it is done. */
const losing = (...which: number[]) => {
  let taken = 0;
  return (back: () => unknown) => {
    const message = back();
    if (which.includes(++taken)) throw lostReply();
    return message;
  };
};
/** Opens the chat, which answers what became of each in the order `first` has them. */
const reopened = async (engine: string, first: string[] = []) => {
  const waits = new Map(first.map((edit) => [edit, Promise.withResolvers<void>()]));
  const at = await box(engine, async (command) => {
    if (command.type !== "findSent") throw new Error(command.type);
    await waits.get(command.edit!)?.promise;
    return { found: "taken-back", reason: "" };
  });
  for (const edit of first) {
    waits.get(edit)!.resolve();
    await looked();
  }
  return at;
};

it.each([
  ["the first is confirmed first", ["m2", "m3"]],
  ["the second is confirmed first", ["m3", "m2"]],
])(
  "#6649: after a lost answer, both messages are in order in front of an ordinary draft when %s",
  async (_, first) => {
    const engine = engineId();
    ordinary(engine);
    const { queue, settle } = queueOf(engine, losing(1));
    await expect(settle()).rejects.toThrow(lostReply().message);
    // Asked again, from the question or from the menu.
    await settle();
    expect(queue).toEqual([]);
    const whole = {
      ...{ words: "Count north\n\nCount south\n\nStill typing", to: null },
      files: ["north", "south", "mine"],
    };
    for (const each of [first, []]) {
      const at = await reopened(engine, each);
      expect(drafted(engine)).toEqual(whole);
      expect([sends(at.sent), sendings()]).toEqual([[], []]);
      await at.close();
    }
  },
);

it("#6649: with the answer for the one in the middle lost, three messages are in order in front of an ordinary draft", async () => {
  const engine = engineId();
  ordinary(engine);
  const { settle } = queueOf(engine, losing(2), ["north", "east", "south"]);
  await expect(settle()).rejects.toThrow(lostReply().message);
  await settle();
  const at = await reopened(engine);
  expect(drafted(engine)).toEqual({
    ...{ words: "Count north\n\nCount east\n\nCount south\n\nStill typing", to: null },
    files: ["north", "east", "south", "mine"],
  });
  expect([sends(at.sent), sendings()]).toEqual([[], []]);
  await at.close();
});

it.each([1, 2])(
  "#6649: an engine that doesn't say when a message was written has them in order too, with the answer %s lost",
  async (which) => {
    const engine = engineId();
    ordinary(engine);
    const { settle } = queueOf(engine, losing(which), ["north", "east", "south"], true);
    await expect(settle()).rejects.toThrow(lostReply().message);
    await settle();
    const at = await reopened(engine);
    const { words, files } = drafted(engine);
    expect(words.split(/\n+/)).toEqual([
      ...["Count north", "Count east", "Count south", "Still typing"],
    ]);
    expect(files).toEqual(["north", "east", "south", "mine"]);
    expect([sends(at.sent), sendings()]).toEqual([[], []]);
    await at.close();
  },
);

it("#6649: a take-back that never reached the engine leaves each message once, in order", async () => {
  const engine = engineId();
  ordinary(engine);
  let lost = true;
  const { settle } = queueOf(engine, (back) => {
    if (!lost) return back();
    lost = false;
    throw lostReply();
  });
  await expect(settle()).rejects.toThrow(lostReply().message);
  const [never] = sendings();
  await settle();
  // Under the id that never came, the engine says that the message can't be taken out.
  const at = await box(engine, (command) =>
    command.type === "findSent" && command.sendId === never!.id
      ? { found: "sent" }
      : { found: "taken-back", reason: "" },
  );
  expect(drafted(engine)).toEqual({
    ...{ words: "Count north\n\nCount south\n\nStill typing", to: null },
    files: ["north", "south", "mine"],
  });
  expect([sends(at.sent), sendings()]).toEqual([[], []]);
  await at.close();
});

it("#6649: a message written after a lost answer comes after the one that was lost", async () => {
  const engine = engineId();
  forJuniper(engine);
  const { add, settle } = queueOf(engine, losing(1), ["north"]);
  await expect(settle()).rejects.toThrow(lostReply().message);
  add("south");
  await settle();
  const at = await reopened(engine);
  expect(rowsOf(engine)).toEqual(COUNTS);
  expect([drafted(engine).words, sends(at.sent)]).toEqual(["Reserve the keys.", []]);
  await at.close();
});

it("#6649: in an open chat, a message taken back behind a lost answer is in the box with it", async () => {
  const engine = engineId();
  ordinary(engine);
  const at = await reopened(engine);
  const { settle } = queueOf(engine, losing(1));
  await expect(settle()).rejects.toThrow(lostReply().message);
  await act(settle);
  await looked();
  expect(drafted(engine)).toEqual({
    ...{ words: "Count north\n\nCount south\n\nStill typing", to: null },
    files: ["north", "south", "mine"],
  });
  expect([sends(at.sent), sendings()]).toEqual([[], []]);
  await at.close();
});

/** `engine` after a restart of the app: what its storage has, and nothing that was only in memory. */
const restarted = (engine: string) => {
  const next = engineId();
  for (const [name, value] of [...kept]) {
    if (!name.includes(`engine:${engine}|`)) continue;
    // Under ids of its own: the page that ended still waits for its answers in this one.
    const { id } = name.startsWith(SENDING) ? (JSON.parse(value) as KeptSend) : { id: "" };
    const now = name.replace(`engine:${engine}|`, `engine:${next}|`);
    if (id === "") kept.set(now, value);
    else kept.set(`${now}-next`, value.replace(id, `${id}-next`));
  }
  return next;
};

it.each(["refusal", "recovery", "little space"])(
  "#6900: closing on either side of the draft write during %s returns one message and keeps the next one",
  async (when) => {
    const engine = engineId();
    const key = `engine:${engine}|t1`;
    const answer = Promise.withResolvers<unknown>();
    const words = "Water the beds";
    const next = `${words}\nAnd the ferns`;
    const whole = `${words}\n${next}`;
    if (when === "refusal") {
      const at = await box(engine, () => answer.promise);
      await at.type(words);
      await at.press();
      await at.type(next);
      await at.close();
    } else {
      left(engine, { emptied: true, handTo: JUNIPER });
      kept.set(ENTRY + key, entryValue(next, null));
      writeDraftHandTo(key, JUNIPER);
    }
    const cuts: string[] = [];
    const write = localStorage.setItem.bind(localStorage);
    const spy = vi.spyOn(localStorage, "setItem").mockImplementation((name, value) => {
      if (
        when === "little space" &&
        name.startsWith(SENDING) &&
        value.length > kept.get(name)!.length
      )
        throw new Error("QuotaExceededError");
      if (name !== ENTRY + key || value !== entryValue(whole, null)) return write(name, value);
      cuts.push(restarted(engine));
      write(name, value);
      cuts.push(restarted(engine));
    });
    try {
      if (when === "refusal") await act(async () => answer.reject(new Error("Not now.")));
      else await (await box(engine, () => ({ found: "unsure" }))).close();
    } finally {
      spy.mockRestore();
    }
    expect(cuts).toHaveLength(2);
    for (const cut of cuts) {
      const again = await box(cut, () => ({ found: "unsure" }));
      expect(again.words()).toBe(whole);
      expect(again.goesTo()).toBe(when === "refusal" ? null : "Juniper");
      if (when !== "refusal")
        expect(again.said).toContainEqual({ ...CAME_BACK.unsure, back: true });
      expect(sends(again.sent)).toEqual([]);
      await again.close();
      const last = await box(restarted(cut), none);
      expect(last.words()).toBe(whole);
      expect(last.sent).toEqual([]);
      await last.close();
    }
  },
);

it("#6649: with no room for a copy, Stop and settle leaves a message in its chat beside an ordinary draft too", async () => {
  const engine = engineId();
  ordinary(engine);
  const before = drafted(engine);
  room = (name) => !name.startsWith(SENDING);
  const { queue, settle } = queueOf(engine, losing(1));
  await expect(settle()).rejects.toThrow(NO_ROOM_TO_SETTLE);
  expect([queue.length, sendings(), drafted(engine)]).toEqual([2, [], before]);
  // Once there is room, both are taken back: the first as its answer is lost, too.
  room = () => true;
  await expect(settle()).rejects.toThrow(lostReply().message);
  expect([queue.length, sendings().map(({ text }) => text)]).toEqual([1, ["Count south"]]);
  await settle();
  const at = await reopened(engine);
  expect(drafted(engine)).toEqual({
    ...{ words: "Count north\n\nCount south\n\nStill typing", to: null },
    files: ["north", "south", "mine"],
  });
  await at.close();
});

it.each([
  ["two messages", losing(1), SIDES, "Count north\n\nCount south\n\nStill typing"],
  [
    "three messages with the middle one lost",
    losing(2),
    ["north", "east", "south"],
    "Count north\n\nCount east\n\nCount south\n\nStill typing",
  ],
])(
  "#6649: a restart after only the first of %s is confirmed keeps them in order",
  async (_, take, sides, words) => {
    const engine = engineId();
    ordinary(engine);
    const { settle } = queueOf(engine, take, sides);
    await expect(settle()).rejects.toThrow(lostReply().message);
    await settle();
    // The engine has said what became of the first alone as the app ends.
    const first = await box(engine, (command) =>
      command.type === "findSent" && command.edit === "m2"
        ? { found: "taken-back", reason: "" }
        : new Promise(none),
    );
    await first.close();
    const next = restarted(engine);
    const at = await reopened(next);
    expect(drafted(next)).toEqual({ words, to: null, files: [...sides, "mine"] });
    expect([sends(at.sent), rowsOf(next)]).toEqual([[], []]);
    expect([...kept.keys()].filter((name) => name.startsWith(`${SENDING}engine:${next}|`))).toEqual(
      [],
    );
    await at.close();
  },
);

it("#6649: an earlier message shows while the engine is asked for a later one, and goes in right after it", async () => {
  const engine = engineId();
  ordinary(engine);
  const { settle } = queueOf(engine, losing(1));
  await expect(settle()).rejects.toThrow(lostReply().message);
  await settle();
  const later = Promise.withResolvers<unknown>();
  const at = await box(engine, (command) =>
    command.type === "findSent" && command.edit === "m3"
      ? later.promise
      : { found: "taken-back", reason: "" },
  );
  expect(rowsOf(engine)).toEqual([COUNTS[0]]);
  expect(drafted(engine)).toEqual({ words: "Still typing", to: null, files: ["mine"] });
  await act(async () => later.resolve({ found: "taken-back", reason: "" }));
  await looked();
  expect(drafted(engine)).toEqual({
    ...{ words: "Count north\n\nCount south\n\nStill typing", to: null },
    files: ["north", "south", "mine"],
  });
  expect([rowsOf(engine), sendings(), sends(at.sent)]).toEqual([[], [], []]);
  await at.close();
});

it("#6649: a later message that turns out to be in its chat still lets the earlier one into the box", async () => {
  const engine = engineId();
  ordinary(engine);
  const { settle } = queueOf(engine, losing(1));
  await expect(settle()).rejects.toThrow(lostReply().message);
  await settle();
  const at = await box(engine, (command) =>
    command.type === "findSent" && command.edit === "m3"
      ? { found: "sent" }
      : { found: "taken-back", reason: "" },
  );
  expect(drafted(engine)).toEqual({
    ...{ words: "Count north\n\nStill typing", to: null },
    files: ["north", "mine"],
  });
  expect([rowsOf(engine), sendings()]).toEqual([[], []]);
  await at.close();
});

it("#6649: an older engine's messages stay in order when Stop and settle is cut short after the newest", async () => {
  const engine = engineId();
  forJuniper(engine);
  let tries = 0;
  const cut = (back: () => unknown) => {
    if (++tries === 2) throw new Error("Not now.");
    return back();
  };
  const { queue, add, settle } = queueOf(engine, cut, SIDES, true);
  await expect(settle()).rejects.toThrow("Not now.");
  expect([queue.length, rowsOf(engine)]).toEqual([1, [COUNTS[1]]]);
  const clock = vi.spyOn(Date, "now");
  try {
    clock.mockReturnValue(Date.now() + 10_000);
    await settle();
    expect(rowsOf(engine)).toEqual(COUNTS);
    // That one is over: what is written after it comes after it.
    clock.mockReturnValue(Date.now() + 10_000);
    add("east");
    await settle();
  } finally {
    clock.mockRestore();
  }
  expect(rowsOf(engine)).toEqual([...COUNTS, ["Count east", null, "count.txt east"]]);
  expect([drafted(engine).words, drafted(engine).to]).toEqual(["Reserve the keys.", JUNIPER]);
});

it("#6649: an older engine's message written after a lost answer comes after the one that was lost", async () => {
  const engine = engineId();
  forJuniper(engine);
  const { add, settle } = queueOf(engine, losing(1), SIDES, true);
  await expect(settle()).rejects.toThrow(lostReply().message);
  add("east");
  await settle();
  const at = await reopened(engine);
  expect(rowsOf(engine)).toEqual([...COUNTS, ["Count east", null, "count.txt east"]]);
  await at.close();
});

it.each([
  ["comes back", false],
  ["is lost too", true],
])(
  "#6649: a take-back that never arrived and whose second answer %s leaves the message once, though the engine says nothing for minutes",
  async (_, again) => {
    const engine = engineId();
    ordinary(engine);
    let tries = 0;
    const { queue, settle } = queueOf(
      engine,
      (back) => {
        if (++tries === 1) throw lostReply();
        const message = back();
        if (again) throw lostReply();
        return message;
      },
      ["north"],
    );
    await expect(settle()).rejects.toThrow(lostReply().message);
    const [never] = sendings();
    if (again) await expect(settle()).rejects.toThrow(lostReply().message);
    else await settle();
    expect(queue).toEqual([]);
    // One copy at most, under the id it was first asked for.
    const copies = sendings().map(({ id }) => id);
    await clocked(async (wait) => {
      const at = await box(engine, () => new Promise(none));
      await wait(130_000);
      const { words, files, to } = drafted(engine);
      expect([words.split(/\n+/), files, to]).toEqual([
        ["Count north", "Still typing"],
        ["north", "mine"],
        null,
      ]);
      expect([sends(at.sent), sendings()]).toEqual([[], []]);
      await at.close();
    });
    expect(copies).toEqual(again ? [never!.id] : []);
  },
);

it("#6649: a take-back asked for again while the first may still arrive never drops the only copy", async () => {
  const engine = engineId();
  ordinary(engine);
  let tries = 0;
  const { settle } = queueOf(engine, () => {
    throw ++tries === 1
      ? lostReply()
      : new Error(
          "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
        );
  }, ["north"]);
  await expect(settle()).rejects.toThrow(lostReply().message);
  await expect(settle()).rejects.toThrow(
    "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
  );
  expect(sendings()).toMatchObject([{ edit: "m2", text: "Count north" }]);
  const at = await reopened(engine);
  expect(drafted(engine)).toEqual({
    ...{ words: "Count north\n\nStill typing", to: null },
    files: ["north", "mine"],
  });
  await at.close();
});

it("#6649: a message the open chat has put back while Stop and settle asked again is there once", async () => {
  const engine = engineId();
  ordinary(engine);
  let tries = 0;
  let open: Awaited<ReturnType<typeof box>> | undefined;
  const { settle } = queueOf(
    engine,
    async (back) => {
      if (++tries === 1) throw lostReply();
      // The chat asks under the same id first, and has the message in its box.
      open = await reopened(engine);
      return back();
    },
    ["north"],
  );
  await expect(settle()).rejects.toThrow(lostReply().message);
  await settle();
  const { words, files } = drafted(engine);
  expect([words.split(/\n+/), files, sendings()]).toEqual([
    ["Count north", "Still typing"],
    ["north", "mine"],
    [],
  ]);
  await open!.close();
});

it("#6649: a message that waits for a later one goes in once that one is out of the box", async () => {
  const engine = engineId();
  left(engine, { edit: "m1", emptied: true, text: "Count north" });
  const earlier = Promise.withResolvers<unknown>();
  const taking = Promise.withResolvers<unknown>();
  const at = await box(
    engine,
    (command) =>
      command.type === "findSent"
        ? earlier.promise
        : command.type === "takeBackMessage" && command.look
          ? BACK
          : taking.promise,
    WAITS,
  );
  await at.type("Still typing");
  await at.edit();
  // The engine says that the first is out while the other's Edit is on its way.
  await act(async () => earlier.resolve({ found: "taken-back", reason: "" }));
  await looked();
  expect([at.words(), rowsOf(engine).map(([text]) => text)]).toEqual([
    "Still typing",
    ["Count north"],
  ]);
  await act(async () => taking.resolve(BACK));
  await looked();
  // The other is edited apart from the draft, and nothing goes in with it (#6500).
  expect([at.words(), rowsOf(engine).map(([text]) => text)]).toEqual([BACK.text, ["Count north"]]);
  await at.cancel();
  await looked();
  expect(at.words()).toBe("Count north\nStill typing");
  expect(sends(at.sent)).toHaveLength(1);
  expect(sendings()).toEqual([]);
  await at.close();
});

it("#6455: Reopen keeps the blank lines and files of Stop and settle across two restarts and sends once on request", async () => {
  const engine = engineId();
  ordinary(engine);
  writeDraft(`engine:${engine}|t1`, "Still typing\n\nOne more thought");
  const { settle } = queueOf(engine, losing(1));
  await expect(settle()).rejects.toThrow(lostReply().message);
  await settle();

  const words = "Count north\n\nCount south\n\nStill typing\n\nOne more thought";
  const files = ["north", "south", "mine"];
  const next = restarted(engine);
  const first = await reopened(next);
  expect(drafted(next)).toEqual({ words, files, to: null });
  expect(sends(first.sent)).toEqual([]);
  await first.close();

  const last = restarted(next);
  const again = await box(last, () => ({ messageId: "m9" }));
  expect(drafted(last)).toEqual({ words, files, to: null });
  expect(again.sent).toEqual([]);
  await again.press();
  expect(sends(again.sent)).toMatchObject([{ text: words, attachmentIds: files }]);
  await again.close();
});

/** What stands in the box before Edit: words, a file named as the message's, a link and a quote. */
const DRAFT = {
  ...{ words: "Half a thought", files: [{ ...PLAN, id: "mine" }], links: ["t9"] },
  quotes: [["Then rake them.", undefined]],
};
const begun = (engine: string) => {
  writeDraft(`engine:${engine}|t1`, DRAFT.words);
  keepFiles(`engine:${engine}`, "t1", [{ ...attachedAs({ ...PLAN, id: "mine" }), onEngine: true }]);
  kept.set(`clawtrate.draft-tasks.engine:${engine}|t1`, JSON.stringify(DRAFT.links));
  const quote = { title: "plan.md", where: "line 3", text: "Then rake them.", cut: false };
  addQuote({ gatewayId: engine, taskKey: "t1" }, quote);
};
const EDITS = `${EDIT_WORDS.line} ${EDIT_WORDS.back}`;
const answers = editing(({ type }) =>
  type === "takeBackMessage"
    ? BACK
    : type === "findSent"
      ? { found: "taken-back", reason: "" }
      : { messageId: "m3" },
);
/** The message as it goes back to its chat. */
const AGAIN = {
  ...{ mode: "queue", attachmentIds: ["f1"], engineFiles: [PLAN], linkKeys: ["t9"] },
  quotes: [{ messageId: "m1", text: "Beds first.", comment: "This one" }],
};
/** The chat with another message waiting there. */
const ANOTHER = {
  ...QUIET,
  outbox: (WAITS as { outbox: OutgoingMessage[] }).outbox.map((message) => ({
    ...{ ...message, id: "m5", text: "Feed the ferns", quotes: [], attachments: [] },
  })),
};
/** The row of a message that Cancel left beside the box. */
const CANCELED = {
  ...{ canceled: true, text: BACK.text, tasks: ["t9"] },
  said: { title: "Message taken back.", reason: null },
};
/** What Edit and what is set aside for it leave on this device. */
const leftOf = () => [...kept.keys()].filter((name) => /aside|editing|sending/.test(name));

it("#6500: Edit takes the message out and has it alone in the box, and Cancel puts it back whole, once", async () => {
  const engine = engineId();
  begun(engine);
  const at = await box(engine, answers, WAITS);
  await at.edit();
  expect([inBox(engine), at.line()]).toEqual([WHOLE, EDITS]);
  // Out of its chat, so nothing starts it meanwhile, and kept here as it was.
  const { edits } = JSON.parse(kept.get(`clawtrate.draft-editing.engine:${engine}|t1`)!);
  expect(edits).toMatchObject([{ original: { text: BACK.text, tasks: ["t9"] } }]);
  expect(at.sent).toMatchObject([
    { type: "takeBackMessage", look: true },
    { type: "takeBackMessage", editId: edits[0].from },
  ]);
  await at.type("Water the pots");
  await at.cancel();
  expect(sends(at.sent)).toMatchObject([{ ...AGAIN, sendId: edits[0].original.id }]);
  // Its passage goes beside the words, as `AGAIN` has it, and not in them too.
  const [{ text }] = sends(at.sent) as unknown as [{ text: string }];
  expect([text.startsWith(BACK.text), text.includes(REPLY.text)]).toEqual([true, false]);
  expect([inBox(engine), at.line(), at.value()]).toEqual([DRAFT, null, DRAFT.words]);
  expect([leftOf(), at.said]).toEqual([[], []]);
  await at.close();
});

it("#6500: Send sends the corrected message alone, and the draft is back whole", async () => {
  const engine = engineId();
  begun(engine);
  const at = await box(engine, answers, WAITS);
  await at.edit();
  await at.type("Water the pots");
  await at.press();
  expect(sends(at.sent)).toMatchObject([{ attachmentIds: ["f1"], linkKeys: ["t9"] }]);
  expect(sends(at.sent)[0]!.text).toContain("Water the pots");
  expect(sends(at.sent)[0]!.text).not.toContain(DRAFT.words);
  expect([inBox(engine), at.line(), at.said]).toEqual([DRAFT, null, []]);
  expect(leftOf()).toEqual([]);
  await at.close();
});

it("#6500: with no draft in the box none is promised", async () => {
  const engine = engineId();
  const at = await box(engine, answers, WAITS);
  await at.edit();
  expect([inBox(engine), at.line()]).toEqual([WHOLE, EDIT_WORDS.line]);
  await at.cancel();
  expect([inBox(engine), at.line(), sends(at.sent).length]).toEqual([EMPTY, null, 1]);
  await at.close();
});

it.each([
  ["before", () => Promise.reject(new Error("That message is not waiting."))],
  ["as", editing(() => Promise.reject(new Error("That message is not waiting.")))],
])(
  "#6500: a message the bot starts %s Edit takes it out stays sent, and the draft isn't touched",
  async (_, take) => {
    const engine = engineId();
    begun(engine);
    const at = await box(engine, take, WAITS);
    await at.edit();
    expect(at.said).toEqual([
      { title: "Couldn't take this message back.", reason: "That message is not waiting." },
    ]);
    expect([inBox(engine), at.line(), sends(at.sent)]).toEqual([DRAFT, null, []]);
    expect(leftOf()).toEqual([]);
    await at.close();
  },
);

it("#6500: what is typed while Edit takes the message out is set aside with the draft", async () => {
  const engine = engineId();
  const taking = Promise.withResolvers<unknown>();
  const at = await box(
    engine,
    editing(({ type }) => (type === "takeBackMessage" ? taking.promise : { messageId: "m3" })),
    WAITS,
  );
  await at.type("Half a");
  await at.edit();
  await at.type("Half a thought");
  await act(async () => taking.resolve(BACK));
  await looked();
  expect([inBox(engine), at.line()]).toEqual([WHOLE, EDITS]);
  await at.cancel();
  expect([at.words(), at.line()]).toEqual(["Half a thought", null]);
  await at.close();
});

it("#6500: with Edit's answer lost, the message waits beside the draft, and is edited once the box is empty", async () => {
  const engine = engineId();
  writeDraft(`engine:${engine}|t1`, "Half a thought");
  const lost = editing(({ type }) => {
    if (type === "takeBackMessage") throw unanswered();
    return type === "findSent" ? { found: "taken-back", reason: "" } : { messageId: "m3" };
  });
  const at = await box(engine, lost, WAITS);
  await at.edit();
  await at.online(false);
  await at.online(true);
  expect([at.words(), at.line()]).toEqual(["Half a thought", null]);
  expect(sendings()).toMatchObject([{ text: BACK.text, said: { title: "Message taken back." } }]);
  await at.type("");
  expect([inBox(engine), at.line(), sendings()]).toEqual([WHOLE, EDIT_WORDS.line, []]);
  await at.cancel();
  expect(sends(at.sent)).toMatchObject([AGAIN]);
  expect([inBox(engine), leftOf()]).toEqual([EMPTY, []]);
  await at.close();
});

it("#6500: canceled with no connection, the message waits beside the draft, and nothing goes by itself", async () => {
  const engine = engineId();
  writeDraft(`engine:${engine}|t1`, "Half a thought");
  const at = await box(engine, answers, WAITS);
  await at.edit();
  await at.type("Water the pots");
  await at.online(false);
  await at.cancel();
  expect([at.words(), at.line()]).toEqual(["Half a thought", null]);
  expect(sendings()).toMatchObject([CANCELED]);
  await at.online(true);
  expect(sends(at.sent)).toEqual([]);
  await at.type("");
  expect([inBox(engine), at.line(), sendings()]).toEqual([WHOLE, null, []]);
  await at.close();
});

it.each([
  ["never went", "not-sent", [[BACK.text, null, "plan.txt f1"]]],
  ["went", "sent", []],
])(
  "#6500: closed while Cancel's message is on its way, the next start asks under its id, and it %s: never lost, never twice",
  async (_, found, rows) => {
    const engine = engineId();
    begun(engine);
    const at = await box(
      engine,
      editing(({ type }) => (type === "sendMessage" ? new Promise(none) : BACK)),
      WAITS,
    );
    await at.edit();
    await at.cancel();
    const [{ sendId }] = sends(at.sent) as unknown as [{ sendId: string }];
    expect(sendings()).toMatchObject([{ id: sendId, text: BACK.text }]);
    await at.close();
    const next = restarted(engine);
    const again = await box(next, () => ({ found }));
    expect(again.sent).toEqual([{ type: "findSent", key: "t1", sendId: `${sendId}-next` }]);
    expect([inBox(next), again.line(), rowsOf(next)]).toEqual([DRAFT, null, rows]);
    await again.close();
  },
);

it("#6500: closed right as Cancel kept the message, the next start has it and the draft once each", async () => {
  const engine = engineId();
  begun(engine);
  const at = await box(engine, answers, WAITS);
  await at.edit();
  await at.close();
  const next = restarted(engine);
  const { original } = editingAt(`engine:${next}|t1`)!;
  kept.set(`${SENDING}engine:${next}|t1|${original.id}`, JSON.stringify(original));
  const again = await box(next, () => ({ found: "not-sent" }));
  expect([inBox(next), again.line()]).toEqual([DRAFT, null]);
  expect(rowsOf(next)).toEqual([[BACK.text, null, "plan.txt f1"]]);
  await again.close();
});

it("#6500: with Cancel's answer lost, the message is asked for under its id, and isn't sent again", async () => {
  const engine = engineId();
  begun(engine);
  const at = await box(
    engine,
    editing(({ type }) => {
      if (type === "sendMessage") throw new HostReplyLost();
      return type === "findSent" ? { found: "sent" } : BACK;
    }),
    WAITS,
  );
  await at.edit();
  await at.cancel();
  await at.online(false);
  await at.online(true);
  const [{ sendId }] = sends(at.sent) as unknown as [{ sendId: string }];
  expect(at.sent).toContainEqual({ type: "findSent", key: "t1", sendId });
  expect(sends(at.sent)).toHaveLength(1);
  expect([inBox(engine), at.line(), leftOf()]).toEqual([DRAFT, null, []]);
  await at.close();
});

it("#6500: a file taken off while editing is back with Cancel, and let go of with Send", async () => {
  const engine = engineId();
  const at = await box(engine, answers, WAITS);
  const released = () => at.sent.filter(({ type }) => type === "releaseAttachments");
  await at.edit();
  await at.remove("plan.txt");
  expect([inBox(engine).files, released()]).toEqual([[], []]);
  await at.cancel();
  expect(sends(at.sent)).toMatchObject([AGAIN]);
  expect(released()).toEqual([]);
  await at.edit();
  await at.remove("plan.txt");
  await at.press();
  expect(sends(at.sent)[1]).toMatchObject({ attachmentIds: [] });
  expect(released()).toEqual([{ type: "releaseAttachments", attachmentIds: ["f1"] }]);
  await at.close();
});

it.each([
  ["goes back to its chat", WAITS, []],
  ["stays beside the draft", QUIET, [[BACK.text, null, "plan.txt f1"]]],
])(
  "#6500: a file taken off the draft where that couldn't be saved stays off while a message is edited, and after that %s",
  async (_, chat, beside) => {
    const engine = engineId();
    begun(engine);
    const [scope, home] = [`engine:${engine}`, `engine:${engine}|t1`];
    const gone = { ...attachedAs({ ...PLAN, id: "gone" }), onEngine: true as const };
    const mine = keptFilesOf(scope, "t1");
    keepFiles(scope, "t1", [...mine, gone]);
    // The draft's own list can't be written, but for the while that Edit has set it aside.
    const isList = (name: string) => /-(engine-files|file-order)\..*\|t1$/.test(name);
    room = (name) => !isList(name) || [...kept.keys()].some((each) => each.includes("|aside-"));
    expect(takesOff(home, gone)).toBe(true);
    keepFiles(scope, "t1", mine);
    const at = await box(engine, answers, WAITS);
    await at.edit();
    expect([inBox(engine), at.line()]).toEqual([WHOLE, EDITS]);
    await at.chat(chat);
    await at.cancel();
    expect(keptFilesOf(scope, "t1").map(({ key }) => key)).toEqual(["mine"]);
    expect([unsureFilesOf(home).size, at.words()]).toEqual([0, DRAFT.words]);
    expect(rowsOf(engine)).toEqual(beside);
    await at.close();
  },
);

it.each([
  ["goes in with the draft", joinEdit],
  ["waits beside it", leaveEdit],
])(
  "#6500: a file taken off the edited message that couldn't be removed is gone once that %s",
  async (_, end) => {
    const engine = engineId();
    begun(engine);
    const [scope, home] = [`engine:${engine}`, `engine:${engine}|t1`];
    const at = await box(engine, answers, WAITS);
    await at.edit();
    await at.close();
    const locked = vi.spyOn(localStorage, "removeItem").mockImplementation(() => {
      throw new Error("NoModificationAllowedError");
    });
    room = () => false;
    expect(takesOff(home, keptFilesOf(scope, "t1")[0]!)).toBe(false);
    locked.mockRestore();
    room = () => true;
    expect(end(home)).toBe(true);
    expect(keptFilesOf(scope, "t1").map(({ key }) => key)).toEqual(["mine"]);
    expect(sendings().flatMap(({ files }) => files)).toEqual([]);
  },
);

it.each([
  ["beside a draft it waits whole on its row", true],
  ["with no draft it is in the box whole", false],
])(
  "#6500: a file taken off the edited message that couldn't be removed is back with Cancel: %s",
  async (_, draft) => {
    const engine = engineId();
    if (draft) begun(engine);
    const [scope, home] = [`engine:${engine}`, `engine:${engine}|t1`];
    const at = await box(engine, answers, WAITS);
    await at.edit();
    await act(async () => {
      const locked = vi.spyOn(localStorage, "removeItem").mockImplementation(() => {
        throw new Error("NoModificationAllowedError");
      });
      room = () => false;
      expect(takesOff(home, keptFilesOf(scope, "t1")[0]!)).toBe(false);
      locked.mockRestore();
      room = () => true;
    });
    expect(refusedFilesOf(home)).toHaveLength(1);
    // Nothing is before it by now, so it isn't sent.
    await at.chat(QUIET);
    await at.cancel();
    expect([inBox(engine), refusedFilesOf(home)]).toEqual([draft ? DRAFT : WHOLE, []]);
    expect(rowsOf(engine)).toEqual(draft ? [[BACK.text, null, "plan.txt f1"]] : []);
    expect(sends(at.sent)).toEqual([]);
    await at.close();
  },
);

it("#6500: a secret being typed is set aside in this window alone, and is one again after", async () => {
  const engine = engineId();
  const [{ quotes: _, ...waits }] = (WAITS as { outbox: [OutgoingMessage] }).outbox;
  const chat = { ...asking(true), outbox: [{ ...waits, attachments: [] }] };
  const at = await box(engine, () => ({ text: BACK.text, attachments: [] }), chat);
  await at.type("hunter2");
  await at.edit();
  expect([at.words(), at.line()]).toEqual([BACK.text, EDITS]);
  await at.type("Water the pots");
  // The message is no answer, and is kept as any is.
  expect(keptDraft(`engine:${engine}|t1`)).toBe("Water the pots");
  await at.cancel();
  expect(at.words()).toBe("hunter2");
  expect(isSecretDraft(`engine:${engine}|t1`)).toBe(true);
  expect(sends(at.sent)).toMatchObject([{ text: BACK.text }]);
  expect(JSON.stringify([...kept, at.sent])).not.toContain("hunter2");
  await at.close();
});

it.each([
  ["Send sends what was made of it", "Water the pots"],
  ["Cancel puts it back as it was", BACK.text],
])(
  "#6500: after a restart the message and the line are there, nothing has gone out, and %s",
  async (_, text) => {
    const engine = engineId();
    begun(engine);
    const at = await box(engine, answers, WAITS);
    await at.edit();
    await at.type("Water the pots");
    await at.close();
    const next = restarted(engine);
    const again = await box(next, answers, ANOTHER);
    expect([again.line(), inBox(next)]).toEqual([EDITS, { ...WHOLE, words: "Water the pots" }]);
    expect([again.sent, sendings()]).toEqual([[], []]);
    if (text === BACK.text) await again.cancel();
    else await again.press();
    expect(sends(again.sent)).toHaveLength(1);
    expect(sends(again.sent)[0]!.text).toContain(text);
    expect([again.line(), inBox(next)]).toEqual([null, DRAFT]);
    await again.close();
  },
);

it("#6500: a box emptied while editing still has the message to bring back after a restart", async () => {
  const engine = engineId();
  const at = await box(engine, answers, WAITS);
  await at.edit();
  await at.type("");
  await at.remove("plan.txt");
  await at.close();
  const next = restarted(engine);
  const again = await box(next, answers, ANOTHER);
  expect([again.line(), again.words()]).toEqual([EDIT_WORDS.line, ""]);
  await again.cancel();
  expect(sends(again.sent)).toMatchObject([AGAIN]);
  expect([again.line(), inBox(next)]).toEqual([null, EMPTY]);
  await again.close();
});

it("#6500: a second message edited has the first set aside, and each goes back in turn", async () => {
  const engine = engineId();
  begun(engine);
  const [first] = (WAITS as { outbox: [OutgoingMessage] }).outbox;
  const second = { ...first, id: "m3", text: "Feed the ferns", quotes: [], attachments: [] };
  const back = { text: "Feed the ferns", attachments: [] };
  const at = await box(
    engine,
    (command) => (command.type === "takeBackMessage" && command.messageId === "m3" ? back : BACK),
    { ...WAITS, outbox: [first, second] },
  );
  await at.edit();
  await at.type("Water the pots");
  await at.chat({ ...WAITS, outbox: [second] });
  await at.edit();
  expect([inBox(engine), at.line()]).toEqual([{ ...EMPTY, words: "Feed the ferns" }, EDITS]);
  await at.cancel();
  expect([inBox(engine), at.line()]).toEqual([{ ...WHOLE, words: "Water the pots" }, EDITS]);
  await at.cancel();
  expect([inBox(engine), at.line()]).toEqual([DRAFT, null]);
  expect(sends(at.sent)).toMatchObject([{ text: "Feed the ferns" }, AGAIN]);
  await at.close();
});

it("#6500: whichever write the storage refuses, the draft and the message are each there whole, once", async () => {
  for (let refused = 0, all = false; !all; refused += 1) {
    const engine = engineId();
    begun(engine);
    const at = await box(engine, answers, WAITS);
    let count = 0;
    room = () => count++ !== refused;
    await at.edit();
    all = count <= refused;
    room = () => true;
    const taken = at.sent.some((each) => each.type === "takeBackMessage" && !each.look);
    const edits = at.line() !== null;
    const rows = rowsOf(engine).map(([text]) => text);
    expect([refused, inBox(engine)]).toEqual([refused, edits ? WHOLE : DRAFT]);
    expect([refused, rows]).toEqual([refused, taken && !edits ? [BACK.text] : []]);
    if (!taken)
      expect(at.said).toEqual([
        { title: "Couldn't take this message back.", reason: NO_ROOM_TO_SETTLE },
      ]);
    if (edits) await at.cancel();
    expect([refused, inBox(engine)]).toEqual([refused, DRAFT]);
    expect([refused, sends(at.sent).length]).toEqual([refused, edits ? 1 : 0]);
    await at.close();
  }
});

it("#6500: with no room to keep the message on its way, Cancel says so and it stays in the box", async () => {
  const engine = engineId();
  begun(engine);
  const at = await box(engine, answers, WAITS);
  await at.edit();
  room = (name) => !name.startsWith(SENDING);
  await at.cancel();
  expect([inBox(engine), at.line(), sends(at.sent)]).toEqual([WHOLE, EDITS, []]);
  expect(at.said).toEqual([
    { title: "Couldn't bring your draft back.", reason: NO_ROOM_TO_SETTLE },
  ]);
  room = () => true;
  await at.cancel();
  expect([inBox(engine), at.line(), sends(at.sent).length]).toEqual([DRAFT, null, 1]);
  await at.close();
});

it("#6500: a corrected message the engine refuses waits behind the draft, and is back once that is out", async () => {
  const engine = engineId();
  writeDraft(`engine:${engine}|t1`, "Half a thought");
  const at = await box(
    engine,
    editing(({ type }) => {
      if (type === "sendMessage") throw new Error("Not now.");
      return BACK;
    }),
    WAITS,
  );
  await at.edit();
  await at.press();
  expect([inBox(engine), at.line()]).toEqual([{ ...EMPTY, words: "Half a thought" }, null]);
  expect(sendings()).toMatchObject([
    { alone: true, text: BACK.text, said: { reason: "Not now." } },
  ]);
  await at.type("");
  expect([inBox(engine), sendings()]).toEqual([WHOLE, []]);
  await at.close();
});

it("#6500: with its chat deleted here both are gone, and deleted elsewhere both are there to read", async () => {
  const engine = engineId();
  begun(engine);
  writeDraft(`engine:${engine}|t10`, "Another chat");
  const at = await box(engine, answers, WAITS);
  await at.edit();
  await at.close();
  const away = restarted(engine);
  forgetWords(engine, "t1");
  const names = [...kept.keys()].filter((name) => name.includes(`engine:${engine}|`));
  expect([names.length, readDraft(`engine:${engine}|t10`)]).toEqual([1, "Another chat"]);
  expect(names[0]).toMatch(/\|t10$/);

  expect(joinEdit(`engine:${away}|t1`)).toBe(true);
  const { words, files, quotes } = inBox(away);
  expect(words).toBe(`${BACK.text}\n\n${DRAFT.words}`);
  expect(files).toEqual([...WHOLE.files, ...DRAFT.files]);
  expect(quotes).toHaveLength(2);
});

it("#6500: Stop and settle keeps what was made of the message beside the draft, never in with it", async () => {
  const engine = engineId();
  writeDraft(`engine:${engine}|t1`, "Half a thought");
  const at = await box(engine, answers, WAITS);
  await at.edit();
  await at.type("Water the pots");
  await at.close();
  // Another waits there by then.
  const { done } = settling(engine, async () => ({ ...BACK, quotes: [REPLY] }));
  await done;
  expect(at.words()).toBe(`${BACK.text}\n\nHalf a thought`);
  expect(sendings()).toMatchObject([{ alone: true, text: "Water the pots" }]);
});

it("#6500: after an app from before this emptied the box, the draft set aside is there to come back", async () => {
  const engine = engineId();
  begun(engine);
  const at = await box(engine, answers, WAITS);
  await at.edit();
  await at.close();
  const next = restarted(engine);
  // It knows the parts of the box alone, and empties them as its message goes.
  for (const name of [...kept.keys()])
    if (name.endsWith(`engine:${next}|t1`) && !name.includes("editing")) kept.delete(name);
  const again = await box(next, answers);
  expect([again.line(), again.words(), again.sent]).toEqual([EDITS, "", []]);
  await again.cancel();
  expect([again.line(), inBox(next)]).toEqual([null, DRAFT]);
  await again.close();
});

it("#6500: another chat with the same title keeps its own draft, and has nothing of the message", async () => {
  const engine = engineId();
  begun(engine);
  const other = `engine:${engine}|t2`;
  writeDraft(other, "Half a thought");
  const at = await box(engine, answers, WAITS);
  await at.edit();
  expect([readDraft(other), editingAt(other), holdsDraft(`${other}|aside-0`)]).toEqual([
    ...["Half a thought", null, false],
  ]);
  await at.press();
  expect([readDraft(other), inBox(engine)]).toEqual(["Half a thought", DRAFT]);
  await at.close();
});

it("#6500: a chat archived while its message is edited has both once it is opened again", async () => {
  const engine = engineId();
  begun(engine);
  const at = await box(engine, answers, WAITS);
  await at.edit();
  await at.type("Water the pots");
  await at.close();
  const again = await box(engine, answers, ANOTHER);
  expect([again.words(), again.line(), again.sent]).toEqual(["Water the pots", EDITS, []]);
  await again.cancel();
  expect([inBox(engine), leftOf()]).toEqual([DRAFT, []]);
  expect(sends(again.sent)).toMatchObject([AGAIN]);
  await again.close();
});

it("#6500: canceled with nothing before it, the message stays beside the draft and the bot isn't started", async () => {
  const engine = engineId();
  begun(engine);
  const at = await box(engine, answers, WAITS);
  await at.edit();
  await at.type("");
  // The turn it waited behind has ended meanwhile.
  await at.chat(QUIET);
  await at.cancel();
  expect([inBox(engine), at.line(), sends(at.sent)]).toEqual([DRAFT, null, []]);
  expect(sendings()).toMatchObject([CANCELED]);
  expect(rowsOf(engine)).toEqual([[BACK.text, null, "plan.txt f1"]]);
  await at.close();
  const next = restarted(engine);
  const again = await box(next, answers);
  expect([inBox(next), again.line(), again.sent]).toEqual([DRAFT, null, []]);
  // `restarted` leaves what the page before it kept, under its own engine.
  expect(sendings(next)).toMatchObject([CANCELED]);
  expect(rowsOf(next)).toEqual([[BACK.text, null, "plan.txt f1"]]);
  await again.close();
});

it("#6500: canceled with nothing before it and no draft, the message is in the box as a draft, and nothing is sent", async () => {
  const engine = engineId();
  const at = await box(engine, answers, WAITS);
  await at.edit();
  await at.type("");
  await at.chat(QUIET);
  await at.cancel();
  expect([inBox(engine), at.line(), leftOf()]).toEqual([WHOLE, null, []]);
  // Nor by a second press of the key that pressed Cancel.
  await at.press();
  expect(sends(at.sent)).toEqual([]);
  await at.close();
});

it("#6500: canceled while the bot has a turn, the message goes back to its chat", async () => {
  const engine = engineId();
  const at = await box(engine, answers, WAITS);
  await at.edit();
  await at.chat({ ...asking(), outbox: [] });
  await at.cancel();
  expect(sends(at.sent)).toMatchObject([AGAIN]);
  await at.close();
  // One that asks where to go holds nothing up, so the bot would start another at once.
  const row = (more: object) => ({ status: "queued", ...more }) as OutgoingMessage;
  expect([row({}), row({ meantFor: {} }), row({ status: "sent" })].map(waitsItsTurn)).toEqual([
    true,
    false,
    false,
  ]);
});

it("#6500: the second click of a double click on Cancel neither removes the message nor ends another edit", async () => {
  const engine = engineId();
  begun(engine);
  const [first] = (WAITS as { outbox: [OutgoingMessage] }).outbox;
  const at = await box(engine, answers, WAITS);
  await at.edit();
  await at.type("Water the pots");
  await at.chat({ ...WAITS, outbox: [{ ...first, id: "m3" }] });
  await at.edit();
  await at.cancel(1);
  await at.cancel(2);
  // The first is edited still, with what was made of it.
  expect([at.line(), at.words(), sends(at.sent).length]).toEqual([EDITS, "Water the pots", 1]);
  await at.cancel(1);
  await at.cancel(2, "shelf-row");
  expect(at.sent.filter(({ type }) => type === "cancelQueued")).toEqual([]);
  expect(inBox(engine)).toEqual(DRAFT);
  await at.cancel(1, "shelf-row");
  expect(at.sent.filter(({ type }) => type === "cancelQueued")).toHaveLength(1);
  await at.close();
});

it.each(["Send", "Cancel"])(
  "#6500: a second Enter right after %s doesn't send the draft that has just come back, and one after typing does",
  async (how) => {
    const engine = engineId();
    begun(engine);
    const at = await box(engine, answers, WAITS);
    const once = async () => {
      await at.edit();
      if (how === "Send") await at.press();
      else await at.cancel();
    };
    await once();
    await at.press();
    expect([inBox(engine), sends(at.sent).length]).toEqual([DRAFT, 1]);
    // Half a second later it is meant.
    const later = performance.now() + 500;
    const clock = vi.spyOn(performance, "now").mockReturnValue(later);
    await at.press();
    clock.mockRestore();
    expect(sends(at.sent)).toHaveLength(2);
    expect(sends(at.sent)[1]!.text).toContain(DRAFT.words);

    await at.type("Half a thought");
    await once();
    await at.type("Half a thought more");
    await at.press();
    expect(sends(at.sent)).toHaveLength(4);
    expect(sends(at.sent)[3]!.text).toContain("Half a thought more");
    await at.close();
  },
);

it.each(["Send", "Edit"])(
  "#6500: a letter typed as %s swaps the drafts goes into the one shown next, and changes nothing of the other",
  async (how) => {
    const engine = engineId();
    begun(engine);
    const taking = Promise.withResolvers<unknown>();
    let shown = () => "";
    const field: object = Object.defineProperty(
      {
        ...{ isConnected: true, parentElement: null, selectionStart: 0, selectionEnd: 0 },
        ...{ closest: () => null, checkVisibility: () => true, setSelectionRange: none },
        focus: () => void Object.assign(document, { activeElement: field }),
      } as object,
      "value",
      { get: () => shown() },
    );
    node = field;
    const at = await box(
      engine,
      editing(({ type }) => (type === "takeBackMessage" ? taking.promise : { messageId: "m3" })),
      WAITS,
    );
    shown = at.value;
    const execCommand = (_: string, __: boolean, words: string) =>
      at.change(at.value() + words, { inputType: "insertText", data: words });
    Object.assign(document, { execCommand });
    /** What the page does before it is drawn anew, as the box has `words`. */
    const swapping = (words: string, work: () => void, then = none) =>
      act(async () => {
        work();
        for (let turn = 0; at.words() !== words; turn += 1) {
          if (turn === 1_000) throw new Error("The drafts were never swapped.");
          await null;
        }
        at.change(`${at.value()}!`, { inputType: "insertText", data: "!" });
        then();
      });
    await at.edit();
    // Enter there is for the draft that is still shown, which isn't in the box any more.
    const edited = () => taking.resolve(BACK);
    if (how === "Edit") await swapping(BACK.text, edited, () => at.enter()());
    else await act(async () => edited());
    await looked();
    if (how === "Edit") {
      expect([at.words(), at.line(), sends(at.sent)]).toEqual([`${BACK.text}!`, EDITS, []]);
      expect(readDraft(`engine:${engine}|t1|aside-0`)).toBe(DRAFT.words);
      return at.close();
    }
    const links = Promise.withResolvers<void>();
    linking = links.promise;
    await act(async () => at.enter()());
    await swapping(DRAFT.words, links.resolve);
    await looked();
    expect(sends(at.sent)).toHaveLength(1);
    expect(sends(at.sent)[0]!.text).toContain(BACK.text);
    expect(sends(at.sent)[0]!.text).not.toContain("!");
    expect(inBox(engine)).toEqual({ ...DRAFT, words: `${DRAFT.words}!` });
    await at.close();
  },
);
