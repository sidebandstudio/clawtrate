// Words that stood in the message box as a bot's question came (#6328): they go as the message they
// were, through the real composer. No engine; the bridge is a stand-in.
import {
  initialState,
  scriptedSpeech,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type DraftCopyState,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { unsentWords } from "../../../apps/desktop/src/main/unsent-words.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer, followDraft, storeAgain } from "../src/Composer.tsx";
import { draftCopy } from "../src/draft-copy.ts";
import { entryOf, entryValue } from "../src/kept-drafts.ts";
import { addLinkWords } from "../src/link-words.ts";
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
    accept?: boolean;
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
  const announced: string[] = [];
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
      if (more.accept) return Promise.resolve({ messageId: "m2" });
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
      onClearNotices: none,
      onAnnounce: (words: string) => void announced.push(words),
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
  const answerButton = () =>
    found("as-message")?.findAll(
      (node) => node.type === "button" && textOf(node).trim() === BUTTON,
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
    announced,
    sent: () => sent.splice(0),
    value: () => field().value,
    /** The line over the box, and what Send says it does. */
    says: () => {
      const line = found("as-message");
      return line ? textOf(line.findAllByProps({ className: "shelf-text" })[0]!) : null;
    },
    sendName: () => found("send")!.props["aria-label"],
    /** What it says under the field of words that a restart would lose; null for nothing. */
    keeps: () => {
      const line = tree.root.findAll(
        (node) => node.type === "p" && node.props.className === "attachments-note",
      )[0];
      return line ? textOf(line) : null;
    },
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
    answerButton,
    async asAnswer() {
      await act(() => (answerButton()!.props.onClick as () => void)());
      await settle();
    },
    async press(testId: string) {
      await act(() => (found(testId)!.props.onClick as (event: object) => void)({ detail: 0 }));
      await settle();
    },
    /** The rows of "How to send", once it is open, and a press on one. */
    rows: () =>
      tree.root.findAll(
        ({ type, props }) => type === "button" && String(props.role).startsWith("menuitem"),
      ),
    async menu() {
      const [word] = tree.root.findAllByProps({ className: "send-mode" });
      await act(() => (word!.props.onClick as () => void)());
    },
    async row(at: number) {
      await act(() => (this.rows()[at]!.props.onClick as () => void)());
      await settle();
    },
    async unlink() {
      const [remove] = tree.root.findAllByProps({ "aria-label": "Remove Beds" });
      await act(() => (remove!.props.onClick as () => void)());
    },
    async enter(altKey = false) {
      const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
      const at = { preventDefault: none, stopPropagation: none, currentTarget };
      await act(() => field().onKeyDown({ ...at, key: "Enter", altKey, nativeEvent: {} }));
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

it("#7142: Option-Return at rest sends and announces the same as Return", async () => {
  const send = async (altKey: boolean) => {
    const on = await box(empty, { accept: true });
    await on.type("Water the beds.");
    await on.enter(altKey);
    const commands = on
      .sent()
      .map((command) =>
        command.type === "sendMessage" ? { text: command.text, mode: command.mode } : command.type,
      );
    await on.end();
    return { commands, announced: on.announced };
  };
  const ordinary = await send(false);
  expect(ordinary.commands).toEqual([{ text: "Water the beds.", mode: "auto" }]);
  expect(ordinary.announced).not.toContain("Sends when it's done");
  expect(await send(true)).toEqual(ordinary);
});

it("#7142: Option-Return still queues and says so when a run offers Queue", async () => {
  const on = await box(atWork(true), { accept: true, queueSends: true });
  await on.type("Water the beds.");
  await on.enter(true);
  expect(on.sent()).toMatchObject([{ type: "sendMessage", mode: "queue" }]);
  expect(on.announced).toContain("Sends when it's done");
  await on.end();
});

it("#7142: Option-Return still steers when the run cannot queue", async () => {
  const on = await box(atWork(true), { accept: true, queueSends: false });
  await on.type("Water the beds.");
  await on.enter(true);
  expect(on.sent()).toMatchObject([{ type: "sendMessage", mode: "auto" }]);
  expect(on.announced).not.toContain("Sends when it's done");
  await on.end();
});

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

it("#5890: words for a question that takes only its choices are a message, and an answer refused with its question still open stays in the box", async () => {
  const on = await box(asks(working, 3, "q1", { optionsOnly: true }));
  await on.type("The north one");
  expect([on.says(), on.sendName()]).toEqual([null, "Wait"]);
  await on.enter();
  expect(on.sent()).toMatchObject([{ type: "sendMessage", text: "The north one" }]);
  await on.end();

  // As an app from before the mark has it.
  const older = await box(asked);
  await older.type("The north one");
  await older.enter();
  expect(older.sent()).toMatchObject(ANSWER());
  await older.refuse();
  expect(older.value()).toBe("The north one");
  await older.end();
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
    // In the box until the engine has it. Refused, it is the answer still, also once the chat was left.
    expect([on.value(), on.says()]).toEqual(["The north one", null]);
    await on.refuse();
    expect([on.value(), on.says()]).toEqual(["The north one", null]);
    await on.reopen();
    await answers(on, "The north one");
    await on.end();
  },
);

it("#7010: words from a link wait while the answer in the box is on its way", async () => {
  const on = await box(asked);
  await on.type(NORTH);
  await on.enter();
  expect(on.sent()).toMatchObject(ANSWER());
  await act(() => addLinkWords({ gatewayId: "e1", taskKey: "t1", text: "Try this" }));
  expect(on.value()).toBe(NORTH);
  await on.refuse();
  expect(on.value()).toBe(`${NORTH}\n\nTry this`);
  await on.end();
});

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

it("#7349: releasing Send as the answer over the next question sends nothing", async () => {
  const on = await box(working);
  await on.type(BEGUN);
  await on.show(asked);
  const held = on.answerButton();
  expect(held).toBeDefined();
  await on.show(asked);
  expect(on.answerButton()).toBe(held);
  // Another device answers and the bot asks again in one update. A press ends in a click
  // only if it ends on the very button it began on.
  await on.show(askedAgain);
  if (held === on.answerButton()) await on.asAnswer();
  expect(on.sent()).toEqual([]);
  expect([on.value(), on.says()]).toEqual([BEGUN, LINE]);
  await on.asAnswer();
  expect(on.sent()).toMatchObject(ANSWER("u1:q2"));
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
  await goesAsMessage(again, `${BEGUN} beans\nThe north one`);
  await answers(b, "The north one");
  await again.end();
  await b.end();
});

it("#6328: an answer typed on in one window while another begins a message is a message with that, once its window is loaded again", async () => {
  const gateway = `engine:meant-${++boxes}`;
  const a = await box(working, { gateway, on: await openWindow() });
  const b = await box(asked, { gateway, on: await openWindow() });
  await b.type("The north");
  // This window hasn't heard of the question yet.
  await a.type(BEGUN);
  await b.type("The north one");
  await b.end();
  const again = await box(asked, { gateway, on: await openWindow() });
  await goesAsMessage(again, `The north one\n${BEGUN}`);
  await a.show(asked);
  await goesAsMessage(a);
  await again.end();
  await a.end();
});

it("#6328: a message a window was loaded with stays one there as another window begins the answer, and the chat opened again shows both as a message", async () => {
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
  // Nothing was typed in this window, so what is kept now is what is there.
  await a.reopen();
  await goesAsMessage(a, `${BEGUN}\nThe north one`);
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
    [how, "message"],
    [how, "answer"],
  ]),
)(
  "#6328: with no room for words %s in another window, the %s kept there stays one, and once there is room they are kept with it as a message",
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
    expect(await opened(gateway)).toEqual(shown(`${words}\n${LONG}`, false));
    await a.end();
    await b.end();
  },
);

it("#6328: words with no room beside an answer another window kept leave that as it is, and are never part of it", async () => {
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
  expect(await opened(gateway, now)).toEqual(shown("The south one", true));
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

it("#6328: an answer that can't move for want of room is no answer with the message another window kept, and both stay as one", async () => {
  const gateway = `engine:meant-${++boxes}`;
  const here = await openWindow();
  const a = await box(asked, { gateway, task: STAND_IN, on: here });
  const b = await box(working, { gateway, task: STAND_IN, on: await openWindow() });
  await a.type(NORTH);
  await b.type(BEGUN);
  await a.end();
  // The extra newline takes the place of a join mark, so even a same-size write must fail.
  room = -1;
  here.followDraft(gateway, "e1", STAND_IN, "t1");
  const still = await box(asked, { gateway, task: STAND_IN, on: here });
  expect(showsNow(still)).toEqual(shown(`${NORTH}\n\n${BEGUN}`, false));
  await still.end();
  const later = await box(asked, { gateway, task: STAND_IN, on: await openWindow() });
  expect(showsNow(later)).toEqual(shown(`${NORTH}\n${BEGUN}`, false));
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
  ["a message beside an answer", asked, NORTH, working, BEGUN],
  ["the answer to an earlier question beside an answer", askedAgain, SOUTH, asked, NORTH],
  ["an answer beside a message", working, BEGUN, asked, NORTH],
] as const)(
  "#6864: wherever the app ends as one window writes %s, no words answer a question they weren't for",
  async (_, first, was, second, now) => {
    const gateway = `engine:meant-${++boxes}`;
    const a = await box(first, { gateway, on: await openWindow() });
    const b = await box(second, { gateway, on: await openWindow() });
    await a.type(was);
    const ends = await endsIn(gateway, () => b.type(now));
    await a.end();
    await b.end();
    const both = `${was}\n${now}`;
    expect(ends.some(({ words }) => words === both)).toBe(true);
    const asks = first === askedAgain ? askedAgain : asked;
    for (const { end, words } of ends)
      if (words === both)
        expect(await startsWith(gateway, end, asks)).toEqual({
          ...{ shows: shown(both, false), answered: null },
        });
  },
);

it("#6864: an answer refused once another question is open is a message, wherever the app ends", async () => {
  const gateway = `engine:meant-${++boxes}`;
  const on = await box(asked, { gateway, on: await openWindow() });
  await on.type(NORTH);
  await on.enter();
  expect(on.sent()).toMatchObject(ANSWER());
  await on.show(askedAgain);
  const ends = await endsIn(gateway, () => on.refuse());
  expect([on.value(), on.says()]).toEqual([NORTH, LINE]);
  await on.end();
  expect(ends.length).toBeGreaterThan(0);
  for (const { end } of ends)
    expect(await startsWith(gateway, end, askedAgain)).toEqual({
      ...{ shows: shown(NORTH, false), answered: null },
    });
});

const NOT_KEPT = "Won't be kept if Clawtrate closes.";
const OLDER = "Water the beds behind the shed, and the pots by the door";
/** A chat whose draft an earlier version kept, `left` characters short of full, as its box is drawn. */
async function olderDraft(left: number, record: Record_ = working, entry?: string) {
  const gateway = `engine:meant-${++boxes}`;
  const [alone, own] = [`clawtrate.draft.${gateway}|t1`, `clawtrate.draft-entry.${gateway}|t1`];
  storage.set(alone, OLDER);
  if (entry !== undefined) storage.set(own, entry);
  const on = await box(record, { gateway, on: await openWindow() });
  room = left;
  const names = () => [...storage.keys()].filter((name) => name === alone || name === own);
  /** What a start has in the box, and what it says of it. */
  const restart = async (now: Record_ = working) => {
    const again = await box(now, { gateway, on: await openWindow() });
    const seen = [again.value(), again.keeps()];
    await again.end();
    return seen;
  };
  return { ...on, gateway, alone, own, names, restart };
}

it("#6864: in a nearly full storage the newest words typed on an earlier version's draft are there after a restart", async () => {
  const on = await olderDraft(20);
  await on.type(`${OLDER}s`);
  expect([on.value(), on.keeps()]).toEqual([`${OLDER}s`, null]);
  expect(on.names()).toEqual([on.alone]);
  await on.type(`${OLDER}s too`);
  expect(await on.restart()).toEqual([`${OLDER}s too`, null]);
  await on.end();
});

it("#6864: wherever the app ends in a nearly full storage, an earlier version's draft is there as it was or as it is now", async () => {
  const on = await olderDraft(20);
  const ends = await endsIn(on.gateway, () => on.type(`${OLDER}s`));
  await on.end();
  expect(ends.length).toBeGreaterThan(0);
  room = Infinity;
  for (const { end } of ends) {
    storage.clear();
    for (const [name, value] of end) storage.set(name, value);
    expect([OLDER, `${OLDER}s`]).toContain((await on.restart())[0]);
  }
});

it("#6864: with an entry beside an earlier version's words and no room for one of both, all of it stays, and the box says so", async () => {
  const on = await olderDraft(5, working, entryValue("The north one", "u1:q1"));
  const both = `The north one\n${OLDER}`;
  expect(on.value()).toBe(both);
  const before = [...storage];
  await on.type(`${both}s`);
  expect([on.value(), on.keeps()]).toEqual([`${both}s`, NOT_KEPT]);
  expect([...storage]).toEqual(before);
  // Each once, and nothing of what wasn't kept.
  expect(await on.restart()).toEqual([both, null]);
  await on.end();
});

it("#6864: refused altogether, an earlier version's words stay as they were, and the box says that the new ones aren't kept", async () => {
  const on = await olderDraft(0);
  const before = [...storage];
  await on.type(`${OLDER}s`);
  expect([on.value(), on.keeps()]).toEqual([`${OLDER}s`, NOT_KEPT]);
  expect([...storage]).toEqual(before);
  expect(await on.restart()).toEqual([OLDER, null]);
  // Shorter it fits, and nothing says otherwise.
  await on.type("Water the beds");
  expect(on.keeps()).toBeNull();
  expect(await on.restart()).toEqual(["Water the beds", null]);
  await on.end();
});

it.each(["sent", "emptied"])(
  "#6864: with room again the words kept under the earlier name are one entry, and once %s nothing of them is left",
  async (how) => {
    for (const later of [true, false]) {
      const on = await olderDraft(20);
      await on.type(`${OLDER}s`);
      expect(on.names()).toEqual([on.alone]);
      if (later) {
        room = Infinity;
        await on.type(`${OLDER}s too`);
        expect(on.names()).toEqual([on.own]);
        expect(entryOf(storage.get(on.own)!)).toEqual({ words: `${OLDER}s too`, answers: null });
      }
      if (how === "sent") await on.enter();
      else await on.type("");
      expect([on.value(), on.names()]).toEqual(["", []]);
      expect(await on.restart()).toEqual(["", null]);
      await on.end();
    }
  },
);

it("#6864: an answer kept for want of room under the earlier name answers in its window, and is a message after a restart", async () => {
  const on = await olderDraft(60, asked);
  await on.type("");
  const older = "x".repeat(50);
  storage.set(on.alone, older);
  room = 20;
  await on.type(NORTH);
  // An earlier version's words are there again, with no room to take them into an entry.
  const both = `${older}\n${NORTH}`;
  expect(on.names()).toEqual([on.alone]);
  expect(storage.get(on.alone)).toBe(both);
  expect([on.says(), on.keeps()]).toEqual([null, null]);
  const again = await box(asked, { gateway: on.gateway, on: await openWindow() });
  await goesAsMessage(again, both);
  await again.end();
  await on.end();
});

it("#6864: a secret answer typed over an earlier version's words is kept nowhere, and those stay as they were", async () => {
  const on = await olderDraft(20);
  await on.show(asks(working, 3, "q1", { secret: true }));
  const before = [...storage];
  await on.type("made-up-gate-key");
  expect([...storage]).toEqual(before);
  expect(await on.restart()).toEqual([OLDER, null]);
  await on.end();
});

it("#6864: words with a question kept apart, as a build in between had them, are a message", async () => {
  const gateway = `engine:meant-${++boxes}`;
  storage.set(`clawtrate.draft.${gateway}|t1`, NORTH);
  storage.set(`clawtrate.draft-answers.${gateway}|t1`, "u1:q1");
  expect(await opened(gateway)).toEqual(shown(NORTH, false));
});

/**
 * A start of the desktop app on the folder `dir`: what is typed goes to the storage and to the
 * copy, and an empty storage takes the copy. `quit` ends it, and gives the names in the copy.
 */
async function desktop(dir: string) {
  let tell = (_: DraftCopyState) => {};
  const words = unsentWords(dir, (state) => tell(state));
  const page = draftCopy({
    draftCopy: words.copy,
    draftsAre: words.replace,
    draftsChanged: words.change,
    onDraftCopyState: (listener) => {
      tell = listener;
      return () => {};
    },
  });
  const { setItem, removeItem } = globalThis.localStorage;
  const told = (name: string, does: () => void) => {
    const was = storage.get(name) ?? null;
    does();
    page.changed(name, was, storage.get(name) ?? null, false);
  };
  globalThis.localStorage.setItem = (name, value) => told(name, () => setItem(name, value));
  globalThis.localStorage.removeItem = (name) => told(name, () => removeItem(name));
  await page.start();
  return async () => {
    await settle();
    words.now();
    Object.assign(globalThis.localStorage, { setItem, removeItem });
    return JSON.stringify((await words.copy())?.drafts);
  };
}

it("#6864: an answer of several lines comes back from the copy whole, to its own question alone", async () => {
  const lines = 'The north one\n\n"u1:q2"\nand the gate';
  for (const [now, questionId] of [
    [asked, transcriptOf("t1", asked, 50).questions[0]!.id],
    [askedAgain, null],
    [closed, null],
  ] as const) {
    storage.clear();
    const dir = tempDir("unsent-answers-");
    const gateway = `engine:meant-${++boxes}`;
    const quit = await desktop(dir);
    const on = await box(asked, { gateway, on: await openWindow() });
    await on.type(lines);
    await on.end();
    expect(await quit()).toContain("draft-entry");
    // The browser's storage is lost, and the bot has gone on by the next start.
    storage.clear();
    const end = await desktop(dir);
    const again = await box(now, { gateway, on: await openWindow(), accept: true });
    expect([again.value(), again.says()]).toEqual([lines, now === askedAgain ? LINE : null]);
    await again.enter();
    const [sent] = again.sent();
    expect(sent).toMatchObject(
      questionId === null
        ? { type: "sendMessage", text: lines }
        : { type: "answerQuestion", questionId },
    );
    expect(JSON.stringify(sent)).toContain(JSON.stringify(lines).slice(1, -1));
    await again.end();
    // Sent, it is in neither, so no start brings it back.
    expect(await end()).not.toContain("draft-entry");
  }
});

it("#6864: a private answer typed in the box is in no copy, and none comes back", async () => {
  storage.clear();
  const dir = tempDir("unsent-answers-");
  const gateway = `engine:meant-${++boxes}`;
  const quit = await desktop(dir);
  const on = await box(asks(working, 3, "q1", { secret: true }), { gateway });
  await on.type("made-up-gate-key");
  await on.end();
  expect(await quit()).not.toContain("made-up");
  expect(JSON.stringify([...storage])).not.toContain("made-up");
});

it("#7273: another question in place of the one the open menu was for: Send answer there makes no answer to it", async () => {
  const on = await box(asked);
  await on.type("North");
  await on.menu();
  expect(on.rows()[0]!.props["aria-label"]).toBe("Send answer");
  await on.show(askedAgain);
  expect(on.rows()[0]!.props).toMatchObject({ "aria-label": "Send answer", "aria-disabled": true });
  await on.row(0);
  expect([on.rows(), on.value(), on.sent()]).toEqual([[], "North", []]);
  // The words are still no answer to the second one.
  await goesAsMessage(on, "North");
  await on.end();
});
