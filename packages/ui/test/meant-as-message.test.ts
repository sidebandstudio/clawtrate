// Words that stood in the message box as a bot's question came (#6328): they go as the message they
// were, through the real composer. No engine; the bridge is a stand-in.
import {
  initialState,
  scriptedSpeech,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer, followDraft, storeAgain } from "../src/Composer.tsx";
import { entryOf, entryValue } from "../src/kept-drafts.ts";
import { ThreadLinksContext, type ThreadLinks } from "../src/ThreadLink.tsx";
import { act, create, setUpRailWorld, storage, textOf } from "./rail-harness.ts";

setUpRailWorld();
beforeAll(() => {
  Object.defineProperty(globalThis.localStorage, "length", { get: () => storage.size });
  globalThis.localStorage.key = (at) => [...storage.keys()][at] ?? null;
  const { setItem, removeItem } = globalThis.localStorage;
  const size = (key: string) => (storage.has(key) ? key.length + storage.get(key)!.length : 0);
  globalThis.localStorage.setItem = (key, value) => {
    const more = key.length + value.length - size(key);
    if (more > room) throw new Error("QuotaExceededError");
    room -= more;
    setItem(key, value);
  };
  globalThis.localStorage.removeItem = (key) => {
    room += size(key);
    removeItem(key);
  };
});
/** Characters the storage takes still, names and values; a write past that is refused. */
let room = Infinity;
afterEach(() => void (room = Infinity));
const LINE = "This goes as a message, not as the answer.";
const BUTTON = "Send as the answer";
const BEGUN = "Also water the";
/** What Dictate hears. */
const HEARD = "Also the ferns.";
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 5))));

const event = (sequence: number, kind: string, payload: object) =>
  ({
    ...{ sequence, eventId: `e${sequence}`, commandId: `c${sequence}`, taskId: "t1" },
    ...{ kind, payload, occurredAt: sequence },
  }) as never;
const empty = fromSnapshot({
  ...{ t: "task.snapshot", taskId: "t1", sequence: 0, earlier: false },
  task: { id: "t1", botId: "ada", title: "Garden", status: "waiting", waitingFor: "question" },
  ...{ messages: [], turns: [], items: [], requests: [] },
} as never);
type Record_ = typeof empty;
/** The bot at work, before it asks. */
const atWork = (canSteer = false) =>
  applyEvents(empty, [
    event(1, "message.sent", {
      ...{ messageId: "m1", role: "person", text: "Hi", ordinal: 1, startsTurn: "u1" },
    }),
    event(2, "turn.began", { turnId: "u1", canSteer }),
  ]);
const working = atWork();
const asks = (record: Record_, at: number, requestId: string, more: object = {}) =>
  applyEvents(record, [
    event(at, "request.changed", {
      ...{ turnId: "u1", requestId, kind: "question", prompt: `Which ${requestId}?` },
      ...{ options: [], status: "open", ...more },
    }),
  ]);
const asked = asks(working, 3, "q1");
/** The first question, answered on another device. */
const closed = applyEvents(asked, [
  event(4, "request.answered", { turnId: "u1", requestId: "q1", answer: { text: "Fern" } }),
]);
/** And the bot asks once more. */
const askedAgain = asks(closed, 5, "q2");
const stopped = applyEvents(asked, [event(4, "turn.ended", { turnId: "u1", status: "stopped" })]);

/** Another chat of the engine's, which a message can link. */
const LISTED: ThreadLinks = {
  ...{ engine: true, gatewayId: "e1", open() {}, bot: () => null },
  tasks: [{ key: "t9", botId: "ada", title: "Beds", updatedAt: 1 }],
};
let boxes = 0;
const HERE = { Composer, followDraft, storeAgain, BridgeProvider, ThreadLinksContext };
/** A window of the app: the modules as it loads them, over the one storage. Also one loaded again. */
async function openWindow(): Promise<typeof HERE> {
  vi.resetModules();
  const { Composer, followDraft, storeAgain } = await import("../src/Composer.tsx");
  const { BridgeProvider } = await import("../src/bridge.tsx");
  const { ThreadLinksContext } = await import("../src/ThreadLink.tsx");
  return { Composer, followDraft, storeAgain, BridgeProvider, ThreadLinksContext };
}
/** One composer of the chat `task` over `record`. `refuse` refuses what it sent last. */
async function box(
  record: Record_,
  more: {
    gateway?: string;
    task?: string;
    queueSends?: boolean;
    tasks?: string[];
    /** The window it is drawn in. */
    on?: typeof HERE;
    /** What Dictate hears before it is done. */
    heard?: string;
  } = {},
) {
  const { Composer, BridgeProvider, ThreadLinksContext } = more.on ?? HERE;
  const { gateway = `engine:meant-${++boxes}`, task = "t1", queueSends = true, tasks = [] } = more;
  const hears = more.heard
    ? [{ after: 0, event: { kind: "words" as const, text: more.heard, final: true } }]
    : [];
  const sent: BridgeCommand[] = [];
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true, queueSends };
  const on = { gatewayId: "e1", target: 1, connectedAt: 9 };
  const connection = { ...initialState.connection, ...on, ...may };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  let refuse = (_: Error) => {};
  const bridge = {
    ...{ getState: () => state, subscribe: () => () => {}, info: { kind: "desktop" } },
    speech: scriptedSpeech([{ after: 0, event: { kind: "ready" } }, ...hears], {
      onFinish: () => [{ after: 0, event: { kind: "words", text: HEARD, final: true } }],
    }),
    invoke: (command: BridgeCommand) => {
      const { type } = command;
      if (type === "linkTasks")
        return Promise.resolve(
          command.keys.map((key) => ({ link: { gateway: "e1", key }, title: "Beds" })),
        );
      if (type !== "answerQuestion" && type !== "sendMessage")
        return Promise.resolve(type === "listArchived" ? { tasks: [], more: false } : null);
      sent.push(command);
      return new Promise((_, no) => (refuse = no));
    },
  } as unknown as ClawtrateBridge;
  const home = `${gateway}|${task}`;
  if (tasks.length > 0) storage.set(`clawtrate.draft-tasks.${home}`, JSON.stringify(tasks));
  const none = () => {};
  let last = record;
  const draw = (now: Record_, connected = true) => {
    last = now;
    const composer = createElement(Composer, {
      ...{ bot: { id: "ada", name: "Ada" }, gateway, gatewayId: "e1", taskKey: task },
      ...{ transcript: transcriptOf("t1", now, 50), connected, canAnswer: true },
      ...{ notesHost: {}, notices: [], needsYou: null, limits: null, onNotice: none },
      ...{ focusRef: { current: null }, onReview: none, onDismissNotice: none },
      ...{ onClearNotices: none, onAnnounce: none },
    } as unknown as ComponentProps<typeof Composer>);
    const children = createElement(ThreadLinksContext.Provider, { value: LISTED }, composer);
    return createElement(BridgeProvider, { bridge, children });
  };
  let tree!: ReturnType<typeof create>;
  await act(() => void (tree = create(draw(record))));
  await settle();
  type Field = Record<"onChange" | "onKeyDown", (event: unknown) => void> & { value: string };
  const found = (testId: string) =>
    tree.root.findAll(
      (node) => typeof node.type === "string" && node.props["data-testid"] === testId,
    )[0];
  const field = () => found("composer-input")!.props as unknown as Field;
  const change = (value: string, inputType = "insertText") =>
    act(() =>
      field().onChange({
        target: { value, selectionStart: value.length },
        nativeEvent: { inputType },
      }),
    );
  return {
    gateway,
    sent: () => sent.splice(0),
    value: () => field().value,
    /** The line over the box, and what Send says it does. */
    says: () => {
      const line = found("as-message");
      return line ? textOf(line.findAllByProps({ className: "shelf-text" })[0]!) : null;
    },
    sendName: () => found("send")!.props["aria-label"],
    type: (value: string) => change(value),
    paste: (value: string) => change(value, "insertFromPaste"),
    /** ⌘Z, after which the field holds `value`. */
    undo: (value: string) => change(value, "historyUndo"),
    show: (now: Record_, connected = true) => act(() => tree.update(draw(now, connected))),
    /** The chat is left, and opened again as `now`. */
    async reopen(now = last) {
      await act(() => tree.unmount());
      await act(() => void (tree = create(draw(now))));
      await settle();
    },
    async asAnswer() {
      const [button] = found("as-message")!.findAll(
        (node) => node.type === "button" && textOf(node).trim() === BUTTON,
      );
      await act(() => (button!.props.onClick as () => void)());
      await settle();
    },
    async press(testId: string) {
      await act(() => (found(testId)!.props.onClick as (event: object) => void)({ detail: 0 }));
      await settle();
    },
    async unlink() {
      const [remove] = tree.root.findAllByProps({ "aria-label": "Remove Beds" });
      await act(() => (remove!.props.onClick as () => void)());
    },
    async enter() {
      const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
      const at = { preventDefault: none, stopPropagation: none, currentTarget };
      await act(() => field().onKeyDown({ ...at, key: "Enter", nativeEvent: {} }));
      await settle();
    },
    async refuse() {
      refuse(new Error("Not now."));
      await settle();
    },
    end: () => act(() => tree.unmount()),
  };
}
type Box = Awaited<ReturnType<typeof box>>;
/** The app starts again: only what the browser's storage has of the chat's draft is there. */
async function restarted(on: Box, record: Record_): Promise<Box> {
  await on.end();
  const gateway = `engine:meant-${++boxes}`;
  for (const [name, value] of [...storage])
    if (name.endsWith(`.${on.gateway}|t1`))
      storage.set(name.replace(`${on.gateway}|`, `${gateway}|`), value);
  return box(record, { gateway });
}
const MESSAGE = (text: string) => [{ type: "sendMessage", text, mode: "queue" }];
const ANSWER = (questionId = "u1:q1") => [{ type: "answerQuestion", questionId }];

/** Enter sends what is in the box as a message that waits, and the box says so before. */
async function goesAsMessage(on: Box, text = BEGUN) {
  expect([on.value(), on.says(), on.sendName()]).toEqual([text, LINE, "Send when it's done"]);
  await on.enter();
  expect(on.sent()).toMatchObject(MESSAGE(text));
  expect([on.value(), on.says()]).toEqual(["", null]);
}
/** Enter answers the question with what is in the box. */
async function answers(on: Box, text: string, questionId?: string) {
  expect([on.value(), on.says(), on.sendName()]).toEqual([text, null, "Send answer"]);
  await on.enter();
  const sent = on.sent();
  expect(sent).toMatchObject(ANSWER(questionId));
  expect(JSON.stringify(sent)).toContain(text);
}

it("#6328: half a sentence in the box as a question comes goes as a message that waits, and the next words answer", async () => {
  const on = await box(working);
  await on.type(BEGUN);
  expect(on.says()).toBeNull();
  await on.show(asked);
  await goesAsMessage(on);
  await on.type("The north one");
  await answers(on, "The north one");
  await on.end();
});

it("#6328: typed on after the question came, it is a message still", async () => {
  const on = await box(working);
  await on.type(BEGUN);
  await on.show(asked);
  await on.type(`${BEGUN} beans`);
  await goesAsMessage(on, `${BEGUN} beans`);
  await on.end();
});

it("#6328: pasted words are for what the box was for as they went in, as typed ones are", async () => {
  const on = await box(working);
  await on.paste(BEGUN);
  await on.show(asked);
  await goesAsMessage(on);
  await on.paste("The north one");
  await answers(on, "The north one");
  await on.end();
});

it("#6328: a question that comes while the engine is away takes no words begun before it, and an answer begun before that is one still", async () => {
  const on = await box(working);
  await on.type(BEGUN);
  await on.show(working, false);
  await on.show(asked);
  await goesAsMessage(on);
  await on.type("The north one");
  await on.show(asked, false);
  await on.show(asked);
  await answers(on, "The north one");
  await on.end();
});

it("#6328: an answer refused because its question closed is back as a message, and never answers the next one", async () => {
  const on = await box(asked);
  await on.type("The north one");
  await on.enter();
  expect(on.sent()).toMatchObject(ANSWER());
  await on.show(closed);
  await on.refuse();
  expect([on.value(), on.says()]).toEqual(["The north one", null]);
  await on.show(askedAgain);
  await goesAsMessage(on, "The north one");
  await on.end();
});

it("#6328: it is a message also once the chat was left and opened again, and after a restart", async () => {
  // The question came while the chat was open, and while it wasn't.
  for (const first of [asked, working]) {
    let on = await box(working);
    await on.type(BEGUN);
    await on.show(first);
    await on.reopen(asked);
    expect(on.says()).toBe(LINE);
    on = await restarted(on, asked);
    await goesAsMessage(on);
    await on.end();
  }
});

it("#6328: an answer begun after the question came is one also once the chat was left, and after a restart", async () => {
  let on = await box(asked);
  await on.type("The north one");
  await on.reopen();
  expect(on.says()).toBeNull();
  on = await restarted(on, asked);
  await answers(on, "The north one");
  await on.end();
});

it("#6328: a message that came back is one as a question comes, also once the chat was left", async () => {
  const on = await box(working);
  await on.type(BEGUN);
  await on.enter();
  expect(on.sent()).toHaveLength(1);
  await on.refuse();
  expect(on.value()).toBe(BEGUN);
  await on.show(asked);
  expect(on.says()).toBe(LINE);
  await on.reopen();
  await goesAsMessage(on);
  await on.end();
});

it("#6328: a message that comes back while the question is open is one also once the chat was left", async () => {
  const on = await box(working);
  await on.type(BEGUN);
  await on.show(asked);
  await on.enter();
  expect(on.sent()).toMatchObject(MESSAGE(BEGUN));
  await on.refuse();
  expect([on.value(), on.says()]).toEqual([BEGUN, LINE]);
  await on.reopen();
  await goesAsMessage(on);
  await on.end();
});

it.each([true, false])(
  "#6328: Send as the answer sends the words as the answer at once, and nothing waits (the engine queues: %s)",
  async (queueSends) => {
    const running = queueSends ? working : atWork(true);
    const on = await box(running, { queueSends });
    await on.type("The north one");
    await on.show(queueSends ? asked : asks(running, 3, "q1"));
    await on.asAnswer();
    const sent = on.sent();
    expect(sent).toMatchObject(ANSWER());
    expect(JSON.stringify(sent)).toContain("The north one");
    expect([on.value(), on.says()]).toEqual(["", null]);
    // Refused, it is back in the box, and the answer still, also once the chat was left.
    await on.refuse();
    expect([on.value(), on.says()]).toEqual(["The north one", null]);
    await on.reopen();
    await answers(on, "The north one");
    await on.end();
  },
);

it("#6328: once the box was empty, what is typed answers the open question", async () => {
  const on = await box(working);
  await on.type(BEGUN);
  await on.show(asked);
  await on.type("");
  expect(on.says()).toBeNull();
  await on.type("The north one");
  await answers(on, "The north one");
  await on.end();
});

it("#6328: Undo brings the words back as what they were", async () => {
  const on = await box(working);
  await on.type(BEGUN);
  await on.show(asked);
  await on.type("");
  await on.type("The north one");
  await on.type("");
  await on.undo("The north one");
  expect(on.says()).toBeNull();
  await on.undo("");
  await on.undo(BEGUN);
  await goesAsMessage(on);
  await on.end();
});

it("#6328: with the question closed elsewhere the line goes, and the words are a message like any other", async () => {
  const on = await box(working);
  await on.type(BEGUN);
  await on.show(asked);
  expect(on.says()).toBe(LINE);
  await on.show(closed);
  expect([on.value(), on.says()]).toEqual([BEGUN, null]);
  await on.enter();
  expect(on.sent()).toMatchObject([{ type: "sendMessage", text: BEGUN }]);
  await on.end();
});

it("#6328: another question changes nothing of a message, and doesn't take the answer to the one before", async () => {
  // Begun before the first question, begun as its answer, and made its answer.
  for (const how of ["message", "answer", "made"]) {
    const on = await box(how === "answer" ? asked : working);
    await on.type(BEGUN);
    await on.show(asked);
    if (how === "made") {
      // The engine didn't take it as the answer.
      await on.asAnswer();
      expect(on.sent()).toMatchObject(ANSWER());
      await on.refuse();
    }
    expect([on.value(), on.says()]).toEqual([BEGUN, how === "message" ? LINE : null]);
    await on.show(askedAgain);
    await goesAsMessage(on);
    await on.type("The south one");
    await answers(on, "The south one", "u1:q2");
    await on.end();
  }
});

it("#6328: words beside a chat linked before the question came are a message also without it", async () => {
  const on = await box(working, { tasks: ["t9"] });
  await on.show(asked);
  await on.type(BEGUN);
  // With it they can't be an answer, so nothing is offered.
  expect(on.says()).toBeNull();
  await on.unlink();
  await goesAsMessage(on);
  await on.end();
});

it("#6328: words said to Dictate are for what the box was for as it began", async () => {
  for (const before of [working, asked]) {
    const on = await box(before);
    await on.press("dictate");
    await on.show(asked);
    await on.press("dictation-done");
    await settle();
    if (before === working) await goesAsMessage(on, HEARD);
    else await answers(on, HEARD);
    await on.end();
  }
});

it("#6328: beside a turn that takes messages, on an engine that can't queue one, it waits as one with a file does", async () => {
  const on = await box(atWork(true), { queueSends: false });
  await on.type(BEGUN);
  await on.show(asks(atWork(true), 3, "q1"));
  expect([on.says(), on.sendName()]).toEqual([LINE, "Wait"]);
  await on.enter();
  expect(on.sent()).toMatchObject([{ type: "sendMessage", text: BEGUN, mode: "auto" }]);
  await on.end();
});

it("#6328: once the asking run has ended, words begun before its question are sent at once", async () => {
  const on = await box(working);
  await on.type(BEGUN);
  await on.show(stopped);
  expect([on.says(), on.sendName()]).toEqual([LINE, "Send"]);
  await on.enter();
  expect(on.sent()).toMatchObject([{ type: "sendMessage", text: BEGUN }]);
  await on.end();
});

it("#6328: a question for a secret keeps its own rules, and never has the line", async () => {
  const on = await box(working);
  await on.type(BEGUN);
  await on.show(asks(working, 3, "q1", { secret: true }));
  expect(on.says()).toBeNull();
  await on.enter();
  expect(on.sent()).toMatchObject([{ type: "sendMessage", text: BEGUN }]);
  await on.type("made-up-gate-key");
  expect(on.says()).toBeNull();
  await on.enter();
  expect(on.sent()).toMatchObject(ANSWER());
  await on.end();
});

it("#6328: what a new bot's chat holds is for the same once that chat is listed", async () => {
  for (const isAnswer of [true, false]) {
    const first = await box(isAnswer ? asked : working, { task: "agent:ada:main" });
    const { gateway } = first;
    await first.type("The north one");
    await first.show(asked);
    await first.end();
    followDraft(gateway, "e1", "agent:ada:main", "t1");
    expect(storage.has(`clawtrate.draft-entry.${gateway}|agent:ada:main`)).toBe(false);
    const on = await box(asked, { gateway });
    if (isAnswer) await answers(on, "The north one");
    else await goesAsMessage(on, "The north one");
    await on.end();
  }
});

it("#6328: a message typed on in one window while another begins the answer is a message still, once its window is loaded again", async () => {
  const gateway = `engine:meant-${++boxes}`;
  const a = await box(working, { gateway, on: await openWindow() });
  const b = await box(working, { gateway, on: await openWindow() });
  await a.type(BEGUN);
  await a.show(asked);
  await b.show(asked);
  await b.type("The north one");
  await a.type(`${BEGUN} beans`);
  await a.end();
  const again = await box(asked, { gateway, on: await openWindow() });
  await goesAsMessage(again, `${BEGUN} beans`);
  await answers(b, "The north one");
  await again.end();
  await b.end();
});

it("#6328: an answer typed on in one window while another begins a message is the answer still, once its window is loaded again", async () => {
  const gateway = `engine:meant-${++boxes}`;
  const a = await box(working, { gateway, on: await openWindow() });
  const b = await box(asked, { gateway, on: await openWindow() });
  await b.type("The north");
  // This window hasn't heard of the question yet.
  await a.type(BEGUN);
  await b.type("The north one");
  await b.end();
  const again = await box(asked, { gateway, on: await openWindow() });
  await answers(again, "The north one");
  await a.show(asked);
  await goesAsMessage(a);
  await again.end();
  await a.end();
});

it("#6328: a message a window was loaded with stays one there as another window begins the answer, and the chat opened again shows that answer as one", async () => {
  const gateway = `engine:meant-${++boxes}`;
  const b = await box(working, { gateway, on: await openWindow() });
  const first = await box(working, { gateway, on: await openWindow() });
  await first.type(BEGUN);
  await first.end();
  const a = await box(asked, { gateway, on: await openWindow() });
  await b.show(asked);
  await b.type("The north one");
  await a.show(asked);
  expect([a.value(), a.says(), a.sendName()]).toEqual([BEGUN, LINE, "Send when it's done"]);
  // Nothing was typed in this window, so what the other one keeps is what is there now.
  await a.reopen();
  await answers(a, "The north one");
  await a.end();
  await b.end();
});

/** More words than the storage has room for beside a short draft, where what they are for would fit. */
const LONG = "The north one, behind the shed. ".repeat(20).trim();
const LITTLE = 80;
const NORTH = "The north one";
/** What a box with `words` shows: as the answer, or as a message. */
const shown = (words: string, isAnswer: boolean) =>
  isAnswer ? [words, null, "Send answer"] : [words, LINE, "Send when it's done"];
const showsNow = (on: Box) => [on.value(), on.says(), on.sendName()];
/** What a window opened now shows of the chat. */
async function opened(gateway: string, record = asked) {
  const on = await box(record, { gateway, on: await openWindow() });
  const shows = showsNow(on);
  await on.end();
  return shows;
}

it.each(
  ["pasted", "undone", "dictated"].flatMap((how) => [
    [how, "message", "answer"],
    [how, "answer", "message"],
  ]),
)(
  "#6328: with no room for words %s in another window, the %s kept there stays one, and once there is room they are kept as the %s",
  async (how, kept) => {
    const gateway = `engine:meant-${++boxes}`;
    const isAnswer = kept === "answer";
    const [words, other] = [isAnswer ? NORTH : BEGUN, await openWindow()];
    const a = await box(isAnswer ? asked : working, { gateway, on: await openWindow() });
    const b = await box(isAnswer ? working : asked, { gateway, on: other, heard: LONG });
    if (how !== "pasted") {
      await b.paste(LONG);
      await b.type("");
    }
    await a.type(words);
    if (how === "dictated") await b.press("dictate");
    room = LITTLE;
    if (how === "pasted") await b.paste(LONG);
    else if (how === "undone") await b.undo(LONG);
    else await b.reopen();
    await b.show(asked);
    expect(showsNow(b)).toEqual(shown(LONG, !isAnswer));
    expect(await opened(gateway)).toEqual(shown(words, isAnswer));
    // Refused once more, then taken.
    const again = () => other.storeAgain(`${gateway}|t1`, { gatewayId: "e1", taskKey: "t1" });
    again();
    expect(await opened(gateway)).toEqual(shown(words, isAnswer));
    expect(showsNow(b)).toEqual(shown(LONG, !isAnswer));
    room = Infinity;
    again();
    expect(await opened(gateway)).toEqual(shown(LONG, !isAnswer));
    await a.end();
    await b.end();
  },
);

it("#6328: words kept with no room for the question they answer are a message, never the answer to the one kept before", async () => {
  const gateway = `engine:meant-${++boxes}`;
  const early = asks(working, 3, "the-one-asked-first");
  const later = applyEvents(early, [
    event(4, "request.answered", {
      ...{ turnId: "u1", requestId: "the-one-asked-first", answer: { text: "Fern" } },
    }),
  ]);
  const now = asks(later, 5, "q2");
  const a = await box(now, { gateway, on: await openWindow() });
  // This window hasn't heard that its question closed.
  const b = await box(early, { gateway, on: await openWindow() });
  await a.type("The south one");
  room = 0;
  await b.type(NORTH);
  expect(await opened(gateway, now)).toEqual(shown(NORTH, false));
  await a.end();
  await b.end();
});

it("#6328: words dictated as a message that go in with an answer another window kept are a message together", async () => {
  const gateway = `engine:meant-${++boxes}`;
  const a = await box(asked, { gateway, on: await openWindow() });
  const b = await box(working, { gateway, on: await openWindow(), heard: HEARD });
  await a.type(NORTH);
  await b.press("dictate");
  await b.end();
  expect(await opened(gateway)).toEqual(shown(`${NORTH}\n\n${HEARD}`, false));
  await a.end();
});

const STAND_IN = "agent:ada:main";
const SOUTH = "The south one";
it.each([
  ["an answer", "a message", STAND_IN],
  ["a message", "an answer", STAND_IN],
  ["an answer", "an answer to it too", STAND_IN],
  ["an answer", "a message", "t1"],
  ["an answer", "an answer to it too", "t1"],
])(
  "#6328: as a new bot's chat is listed, %s of this window put in with %s another kept (at %s) answers only where both do",
  async (own, others, where) => {
    const gateway = `engine:meant-${++boxes}`;
    const here = await openWindow();
    const [mine, theirs] = [own !== "a message", others !== "a message"];
    const a = await box(mine ? asked : working, { gateway, task: where, on: here });
    const b = await box(theirs ? asked : working, {
      ...{ gateway, task: where, on: await openWindow() },
    });
    await a.type(NORTH);
    await b.type(BEGUN);
    await a.end();
    const texts = [NORTH, BEGUN];
    if (where === "t1") {
      const standIn = await box(asked, { gateway, task: STAND_IN, on: here });
      await standIn.type(SOUTH);
      await standIn.end();
      texts.push(SOUTH);
    }
    here.followDraft(gateway, "e1", STAND_IN, "t1");
    const together = texts.join("\n\n");
    expect(await opened(gateway)).toEqual(shown(together, mine && theirs));
    // Each is kept once, in the one draft.
    for (const text of texts)
      expect(
        [...storage].filter(([name, value]) => name.includes(gateway) && value.includes(text)),
      ).toEqual([
        [
          `clawtrate.draft-entry.${gateway}|t1`,
          entryValue(together, mine && theirs ? "u1:q1" : null),
        ],
      ]);
    await b.end();
  },
);

it("#6328: an answer that can't move for want of room is no answer with the message another window kept, which stays one", async () => {
  const gateway = `engine:meant-${++boxes}`;
  const here = await openWindow();
  const a = await box(asked, { gateway, task: STAND_IN, on: here });
  const b = await box(working, { gateway, task: STAND_IN, on: await openWindow() });
  await a.type(NORTH);
  await b.type(BEGUN);
  await a.end();
  room = 0;
  here.followDraft(gateway, "e1", STAND_IN, "t1");
  const still = await box(asked, { gateway, task: STAND_IN, on: here });
  expect(showsNow(still)).toEqual(shown(`${NORTH}\n\n${BEGUN}`, false));
  await still.end();
  const later = await box(asked, { gateway, task: STAND_IN, on: await openWindow() });
  expect(showsNow(later)).toEqual(shown(BEGUN, false));
  await later.end();
  await b.end();
});

/** What the storage holds after each change `change` makes to it: there if the app ends right then. */
async function endsIn(gateway: string, change: () => Promise<void>) {
  const { setItem, removeItem } = globalThis.localStorage;
  const ends: Map<string, string>[] = [];
  const save = () => void ends.push(new Map(storage));
  globalThis.localStorage.setItem = (key, value) => (setItem(key, value), save());
  globalThis.localStorage.removeItem = (key) => (removeItem(key), save());
  try {
    await change();
  } finally {
    Object.assign(globalThis.localStorage, { setItem, removeItem });
  }
  const name = `clawtrate.draft-entry.${gateway}|t1`;
  return ends.map((end) => ({ end, words: entryOf(end.get(name) ?? "").words }));
}
/** The app starts again with `end` alone: what the box shows over `record`, and what Enter sends. */
async function startsWith(gateway: string, end: Map<string, string>, record: Record_) {
  storage.clear();
  for (const [name, value] of end) storage.set(name, value);
  const on = await box(record, { gateway, on: await openWindow() });
  const shows = showsNow(on);
  await on.enter();
  const [sent] = on.sent();
  await on.end();
  return { shows, answered: sent?.type === "answerQuestion" ? sent.questionId : null };
}

it.each([
  ["a message over an answer", asked, NORTH, working, BEGUN, null],
  ["the answer to an earlier question over an answer", askedAgain, SOUTH, asked, NORTH, null],
  ["an answer over a message", working, BEGUN, asked, NORTH, "u1:q1"],
] as const)(
  "#6864: wherever the app ends as one window writes %s, no words answer a question they weren't for",
  async (_, first, was, second, now, answered) => {
    const gateway = `engine:meant-${++boxes}`;
    const a = await box(first, { gateway, on: await openWindow() });
    const b = await box(second, { gateway, on: await openWindow() });
    await a.type(was);
    const ends = await endsIn(gateway, () => b.type(now));
    await a.end();
    await b.end();
    expect(ends.some(({ words }) => words === now)).toBe(true);
    const asks = first === askedAgain ? askedAgain : asked;
    for (const { end, words } of ends)
      if (words === now)
        expect(await startsWith(gateway, end, asks)).toEqual({
          ...{ shows: shown(now, answered !== null), answered },
        });
  },
);

it("#6864: wherever the app ends as a refused answer is back beside the answer to another question, together they are a message", async () => {
  const gateway = `engine:meant-${++boxes}`;
  const on = await box(asked, { gateway, on: await openWindow() });
  await on.type(NORTH);
  await on.enter();
  expect(on.sent()).toMatchObject(ANSWER());
  await on.show(askedAgain);
  await on.type(SOUTH);
  const ends = await endsIn(gateway, () => on.refuse());
  await on.end();
  const all = `${NORTH}\n${SOUTH}`;
  const joined = ends.filter(({ words }) => words === all);
  expect(joined.length).toBeGreaterThan(0);
  for (const { end } of joined)
    expect(await startsWith(gateway, end, askedAgain)).toEqual({
      ...{ shows: shown(all, false), answered: null },
    });
});

it("#6864: words with a question kept apart, as a build in between had them, are a message", async () => {
  const gateway = `engine:meant-${++boxes}`;
  storage.set(`clawtrate.draft.${gateway}|t1`, NORTH);
  storage.set(`clawtrate.draft-answers.${gateway}|t1`, "u1:q1");
  expect(await opened(gateway)).toEqual(shown(NORTH, false));
});
