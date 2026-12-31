// The answer to a question its program marks as a secret (#4124), typed in the message box: never in the
// browser's storage, and never sent as anything else, through the real composer. No engine; the bridge is a stand-in.
import {
  initialState,
  scriptedSpeech,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer, followDraft, keepTakenBack } from "../src/Composer.tsx";
import { sayWhy, whyBack } from "../src/draft-why.ts";
import { ENTRY, entryOf, entryValue, readDraft } from "../src/kept-drafts.ts";
import {
  earlierWords,
  mayGo,
  SECRET_WORDS,
  secretAnswerTo,
  writeWords,
} from "../src/secret-draft.ts";
import { ThreadLinksContext, type ThreadLinks } from "../src/ThreadLink.tsx";
import { act, create, setUpRailWorld, storage, textOf } from "./rail-harness.ts";

setUpRailWorld();
// What waits beside the box is looked for among all that is stored.
beforeAll(() => {
  Object.defineProperty(globalThis.localStorage, "length", { get: () => storage.size });
  globalThis.localStorage.key = (at) => [...storage.keys()][at] ?? null;
});
const KEY = "made-up-gate-key";
const CLOSED = `${SECRET_WORDS.closed.title} ${SECRET_WORDS.closed.text}`;
const OPEN = `${SECRET_WORDS.open.title} ${SECRET_WORDS.open.text}`;
const kept = () => [...storage.values()].join();
/** The words kept as a draft, and those of messages that are on their way or wait for the box. */
const under = (start: string) =>
  [...storage].flatMap(([name, value]) => (name.startsWith(start) ? [value] : [])).join();
const draft = () =>
  [...storage]
    .flatMap(([name, value]) =>
      name.startsWith(ENTRY)
        ? [entryOf(value).words]
        : name.startsWith("clawtrate.draft.")
          ? [value]
          : [],
    )
    .join();
const sends = () => under("clawtrate.draft-sending.");
/** Another chat of the engine's, which a message can link. */
const LISTED: ThreadLinks = {
  ...{ engine: true, gatewayId: "e1", open() {}, bot: () => null },
  tasks: [{ key: "t2", botId: "ada", title: "Beds", updatedAt: 1 }],
};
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
/** The bot at work, before it asks. */
const working = applyEvents(empty, [
  event(1, "message.sent", {
    ...{ messageId: "m1", role: "person", text: "Hi", ordinal: 1, startsTurn: "u1" },
  }),
  event(2, "turn.began", { turnId: "u1", canSteer: false }),
]);
const asked = (secret: boolean) =>
  applyEvents(working, [
    event(3, "request.changed", {
      ...{ turnId: "u1", requestId: "q1", kind: "question", prompt: "Which key?" },
      ...{ options: [], status: "open", ...(secret && { secret }) },
    }),
  ]);
const elsewhere = event(4, "request.answered", {
  ...{ turnId: "u1", requestId: "q1", answer: { text: "Another one" } },
});

const skipped = event(4, "request.skipped", { turnId: "u1", requestId: "q1" });
/** The bot asks once more, a question of its own. */
const again = (secret: boolean) =>
  event(5, "request.changed", {
    ...{ turnId: "u1", requestId: "q2", kind: "question", prompt: "Which bed?" },
    ...{ options: [], status: "open", ...(secret && { secret }) },
  });

/** A message of the person's that waits for the run to end. */
const queued = (text: string) =>
  event(4, "message.sent", {
    ...{ messageId: "m2", role: "person", text, ordinal: 2, startsTurn: "u2" },
  });

/** What the engine says of the subscriptions a theme can be asked of; null where it takes no `/theme`. */
let askable: { subscriptions: string[] } | null = null;
/** What the reading of a message's linked chats waits for. */
let linking: Promise<unknown> | undefined;
/** What the engine says became of a message that an app which ended had left on its way. */
let became: Promise<unknown> | undefined;
/** The line over the box while something waits for the person, and what its Review does. */
let needs: { kind: string; text: string } | null = null;
let reviews = 0;
afterEach(() => {
  linking = undefined;
  became = undefined;
  needs = null;
  reviews = 0;
  isOneCard = false;
});

/** Whether a chat's open questions are the parts of one card. */
let isOneCard = false;
const onOneCard = (transcript: ReturnType<typeof transcriptOf>) => {
  const [card] = transcript.questions;
  if (!isOneCard || !card) return transcript;
  const questions = transcript.questions
    .flatMap((each) => each.questions)
    .map((each, at) => ({ ...each, id: `answer-${at}` }));
  return { ...transcript, questions: [{ ...card, questions }] };
};

let boxes = 0;
/**
 * One composer over the question of `record`. What it sends is refused once `refuse` is called.
 * `beside`: what is kept beside its draft, by part. `words`: what the browser kept of its draft.
 * `left`: a message an app that ended had on its way there.
 */
async function box(
  record: ReturnType<typeof asked>,
  beside: Record<string, unknown> = {},
  words = "",
  engine = true,
  left?: object,
) {
  storage.clear();
  const sent: BridgeCommand[] = [];
  const queries: string[] = [];
  const notices: { title: string; reason: string | null }[] = [];
  let connected = true;
  let takenBack = "";
  const on = { gatewayId: "e1", target: 1, connectedAt: 9 };
  const may = { status: "connected", engine, canAnswer: true, canOperate: true };
  const connection = { ...initialState.connection, ...on, ...may };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  let refuse = (_: Error) => {};
  const bridge = {
    ...{ getState: () => state, subscribe: () => () => {} },
    info: { kind: "desktop", ...(askable && { engine: true }) },
    speech: scriptedSpeech(
      [
        { after: 0, event: { kind: "ready" } },
        { after: 0, event: { kind: "words", text: KEY, final: false } },
      ],
      {
        onFinish: () => [{ after: 0, event: { kind: "words", text: KEY, final: true } }],
      },
    ),
    invoke: (command: BridgeCommand) => {
      const { type } = command;
      if (type === "readComposerMenu") {
        queries.push(command.query ?? "");
        return Promise.resolve([]);
      }
      if (type === "linkTasks")
        return Promise.resolve(linking).then(() =>
          command.keys.map((key) => ({ link: { gateway: "e1", key }, title: "" })),
        );
      if (type === "findSent" && became) return became;
      if (type === "listAskableSubscriptions") return Promise.resolve(askable);
      if (type === "takeBackMessage") return Promise.resolve({ text: takenBack, attachments: [] });
      if (type !== "answerQuestion" && type !== "sendMessage" && type !== "createTask")
        return Promise.resolve(type === "listArchived" ? { tasks: [], more: false } : null);
      sent.push(command);
      return new Promise((_, no) => (refuse = no));
    },
  } as unknown as ClawtrateBridge;
  const gateway = `engine:box-${++boxes}`;
  const home = `${gateway}|t1`;
  for (const [part, value] of Object.entries(beside))
    storage.set(`clawtrate.draft-${part}.${gateway}|t1`, JSON.stringify(value));
  if (words) storage.set(`clawtrate.draft.${home}`, words);
  if (left) storage.set(`clawtrate.draft-sending.${home}|left`, JSON.stringify(left));
  const none = () => {};
  /** Its record as the box is given it. A gateway holds a message back until its run ends. */
  const given = (now: typeof record) => {
    const transcript = onOneCard(transcriptOf("t1", now, 50));
    const outbox = transcript.outbox.map((each) => ({ ...each, status: "held" as const }));
    return engine ? transcript : { ...transcript, outbox };
  };
  let last = record;
  const draw = (now: typeof record) => {
    last = now;
    const composer = createElement(Composer, {
      ...{ bot: { id: "ada", name: "Ada" }, gateway, gatewayId: "e1", taskKey: "t1" },
      ...{ transcript: given(now), connected, canAnswer: connected },
      ...{
        notesHost: {},
        notices: [],
        needsYou: needs,
        limits: null,
        focusRef: { current: null },
      },
      // As the conversation does with what is said of words that came back.
      onNotice: ({ back, ...notice }: (typeof notices)[number] & { back?: true }) => {
        notices.push(notice);
        if (back) sayWhy(home, notice);
      },
      ...{ onReview: () => (reviews += 1), onDismissNotice: none, onClearNotices: none },
      onAnnounce: none,
    } as unknown as ComponentProps<typeof Composer>);
    const children = createElement(
      ThreadLinksContext.Provider,
      { value: { ...LISTED, engine } },
      composer,
    );
    return createElement(BridgeProvider, { bridge, children });
  };
  let tree!: ReturnType<typeof create>;
  await act(() => void (tree = create(draw(record))));
  type Field = Record<"onChange" | "onSelect" | "onKeyDown", (event: unknown) => void> & {
    value: string;
  };
  const found = (testId: string) =>
    tree.root.findAll(
      (node) => typeof node.type === "string" && node.props["data-testid"] === testId,
    )[0];
  const field = () => found("composer-input")!.props as unknown as Field;
  return {
    /** Edit on the message that waits, whose words are `text`. */
    async takeBack(text: string) {
      takenBack = text;
      const [edit] = tree.root.findAll(
        (node) => node.type === "button" && textOf(node).trim() === "Edit",
      );
      await act(() => (edit!.props.onClick as () => void)());
      await settle();
    },
    sent: () => sent.splice(0),
    /** What is said over the box of the words in it. */
    why: () => whyBack(home).map(({ title }) => title),
    /** Picks `label` from the menu beside Send. */
    async pick(label: string) {
      const [chip] = tree.root.findAll(
        ({ type, props }) =>
          type === "button" && String(props["aria-label"]).startsWith("How to send:"),
      );
      await act(() => (chip!.props.onClick as () => void)());
      const [menu] = tree.root.findAllByProps({ label: "How to send" });
      const rows = menu!.props.entries as { label: string; onSelect(): void }[];
      await act(() => rows.find((row) => row.label === label)!.onSelect());
    },
    notices: () => notices.splice(0).map(({ title, reason }) => `${title} ${reason}`),
    /** What the box says of words that stay in it, and whether Send can be pressed. */
    says: () => {
      const line = found("secret-stays");
      return line ? textOf(line.findAllByProps({ className: "shelf-text" })[0]!) : null;
    },
    async clear() {
      await this.over("Clear");
    },
    /** Presses `name` in the line about words that stay in the box. */
    async over(name: string) {
      const [button] = found("secret-stays")!.findAll(
        (node) => node.type === "button" && textOf(node).trim() === name,
      );
      await act(() => (button!.props.onClick as () => void)());
    },
    /** Whether the line that a question waits stands over the box too. */
    asksAbove: () => found("needs-you") !== undefined,
    /** Another window of the app writes the chat's draft. */
    elsewhere: (words: string) => void storage.set(ENTRY + home, entryValue(words, null)),
    /** The chat is left and opened again, as it is now. */
    async reopen() {
      await act(() => tree.unmount());
      await act(() => void (tree = create(draw(last))));
      await settle();
    },
    canSend: () => found("send")!.props.disabled === false,
    async press(testId: string) {
      await act(() => (found(testId)!.props.onClick as (event: object) => void)({ detail: 0 }));
      await settle();
    },
    connect: (now: boolean, record: Parameters<typeof draw>[0]) =>
      act(() => {
        connected = now;
        tree.update(draw(record));
      }),
    queries,
    props: () => found("composer-input")!.props,
    heard: () => textOf(found("dictation-words")!),
    echoes: () =>
      tree.root.findAll(
        (node) =>
          typeof node.type === "string" &&
          [textOf(node), node.props.title, node.props["aria-label"]].some(
            (value) => typeof value === "string" && value.includes(KEY),
          ),
      ).length,
    reveals: () => tree.root.findAllByProps({ "aria-label": "Show answer" }).length,
    toggle: (name: string) =>
      act(() => {
        const button = tree.root.findAllByProps({ "aria-label": name })[0]!;
        (button.props.onClick as () => void)();
      }),
    field: () => found("composer-input")!.props,
    value: () => field().value,
    placeholder: () => found("composer-input")!.props.placeholder,
    type: (value: string) =>
      act(() => field().onChange({ target: { value, selectionStart: value.length } })),
    /** ⌘Z, after which the field holds `value`. */
    undo: (value: string) =>
      act(() =>
        field().onChange({
          target: { value, selectionStart: value.length },
          nativeEvent: { inputType: "historyUndo" },
        }),
      ),
    /** Typed or pasted over all that is in the box. */
    async typeOver(value: string) {
      await this.selectAll();
      await this.type(value);
    },
    selectAll: () => {
      const all = { value: field().value, selectionStart: 0, selectionEnd: field().value.length };
      return act(() => field().onSelect({ currentTarget: all }));
    },
    async send(keys: object = {}) {
      const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
      const at = { preventDefault: none, stopPropagation: none, currentTarget };
      await act(() => field().onKeyDown({ ...at, key: "Enter", nativeEvent: {}, ...keys }));
      await settle();
    },
    show: (now: typeof record) => act(() => tree.update(draw(now))),
    async refuse() {
      refuse(new Error("That question is no longer open."));
      await settle();
    },
    end: () => act(() => tree.unmount()),
  };
}

it("#7038: the box offers to show a retained answer after its question closes, until cleared", async () => {
  const record = asked(true);
  const on = await box(record);
  expect(on.reveals()).toBe(0);
  await on.type(KEY);
  expect(on.reveals()).toBe(1);
  await on.show(applyEvents(record, [skipped]));
  expect(on.canSend()).toBe(false);
  await on.toggle("Show answer");
  expect(on.value()).toBe(KEY);
  expect(on.props().style).toBeUndefined();
  await on.type("");
  expect(on.reveals()).toBe(0);
  await on.end();
});

it("#8028: the message box keeps both ends of a private answer on send and refusal", async () => {
  const on = await box(asked(true));
  const words = ` ${KEY}  `;
  await on.type(words);
  await on.send();
  expect(on.sent()).toMatchObject([{ type: "answerQuestion", answers: { answer: [words] } }]);
  await on.refuse();
  expect(on.value()).toBe(words);
  expect(kept()).not.toContain(KEY);
  await on.type("");
  await on.end();
});

it("#7038: secret answers stay masked through corrections, refusal, a new question and Undo", async () => {
  const record = asked(true);
  const on = await box(record);
  const mask = { WebkitTextSecurity: "disc" };
  expect(on.props()).toMatchObject({ style: mask, autoComplete: "off", spellCheck: false });
  await on.type(KEY);
  await on.toggle("Show answer");
  const words = KEY + "\nnext line";
  await on.typeOver(words);
  expect(on.props().style).toBeUndefined();
  expect(on.props().spellCheck).toBe(false);
  await on.send();
  expect(on.sent()).toMatchObject([{ type: "answerQuestion", answers: { answer: [words] } }]);
  await on.refuse();
  expect(on.value()).toBe(words);
  expect(on.echoes()).toBe(0);
  expect(on.props().style).toMatchObject(mask);
  await on.toggle("Show answer");
  await on.show(applyEvents(record, [skipped, again(true)]));
  expect(on.props().style).toMatchObject(mask);
  await on.show(applyEvents(record, [skipped, again(false)]));
  expect(on.props().style).toMatchObject(mask);
  await on.toggle("Show answer");
  await on.clear();
  expect(on.props().style).toBeUndefined();
  expect(on.props().spellCheck).toBeUndefined();
  await on.undo(words);
  expect(on.props().style).toMatchObject(mask);
  expect(on.echoes()).toBe(0);
  await on.end();
});

it("#7038: the suggestion menu never gets secret words, even on Undo after the question closes", async () => {
  for (const prefix of ["@", "/"]) {
    const record = asked(true);
    const on = await box(record);
    await on.type(prefix + KEY);
    await on.show(applyEvents(record, [skipped]));
    await on.clear();
    await on.undo(prefix + KEY);
    expect(on.queries).toEqual([]);
    await on.end();
    const plain = await box(asked(false));
    await plain.type(prefix + "example");
    expect(plain.queries).toEqual(["example"]);
    await plain.end();
  }
});

it("#7038: Dictate hides the live secret even after its question closes and keeps ordinary words visible", async () => {
  for (const secret of [false, true]) {
    const record = asked(secret);
    const on = await box(record);
    await on.press("dictate");
    await on.show(applyEvents(record, [skipped]));
    expect(on.heard()).toBe(secret ? "" : KEY);
    await on.press("dictation-done");
    await settle();
    expect(on.value()).toBe(KEY);
    if (secret) expect(on.props().style).toMatchObject({ WebkitTextSecurity: "disc" });
    await on.end();
  }
});

it("#4124: a secret answer typed in the message box is never stored, nor when it is refused after its question went", async () => {
  for (const goes of [false, true]) {
    const record = asked(true);
    const on = await box(record);
    await on.type(KEY);
    expect(kept()).not.toContain(KEY);
    await on.send();
    expect(on.value()).toBe("");
    if (goes) await on.show(applyEvents(record, [elsewhere]));
    await on.refuse();
    expect(on.value()).toBe(KEY);
    expect(kept()).not.toContain(KEY);
    // The box holds part of it for as long as it isn't empty.
    await on.type(`${KEY}s`);
    expect(kept()).not.toContain(KEY);
    await on.type("");
    await on.end();
  }
});

it("#4124: the answer to any other question is there after a restart, also once it was refused", async () => {
  const on = await box(asked(false));
  await on.type("Coast path");
  expect(kept()).toContain("Coast path");
  await on.send();
  expect([draft(), sends()]).toEqual(["Coast path", ""]);
  await on.refuse();
  expect(kept()).toContain("Coast path");
  await on.end();
});

type Box = Awaited<ReturnType<typeof box>>;
/** The keys that send: Enter, as it would after the run, and as a new task. */
const KEYS = [{}, { altKey: true }, { shiftKey: true, metaKey: true, ctrlKey: true }];

it("#4124: a secret answer whose question was answered elsewhere or skipped stays in the box until that is empty, and nothing sends it", async () => {
  for (const [ends, next] of [
    [elsewhere, []],
    [skipped, []],
    [elsewhere, [again(false)]],
    [elsewhere, [again(true)]],
  ] as const) {
    const record = asked(true);
    const on = await box(record);
    await on.type(KEY);
    expect([on.says(), on.canSend()]).toEqual([null, true]);
    await on.show(applyEvents(record, [ends, ...next]));
    expect([on.says(), on.canSend()]).toEqual([CLOSED, false]);
    for (const keys of KEYS) await on.send(keys);
    await on.press("send");
    // Typed on, it is still one.
    await on.type(`${KEY}s`);
    for (const keys of KEYS) await on.send(keys);
    expect(on.sent()).toEqual([]);
    expect(on.value()).toBe(`${KEY}s`);
    expect(kept()).not.toContain(KEY);
    await on.type("");
    expect(on.says()).toBeNull();
    await on.end();
  }
});

it("#6447: a secret answer whose run ends with the question open stays in the box, goes nowhere and is never stored", async () => {
  const stopped = event(4, "turn.ended", { turnId: "u1", status: "stopped" });
  const on = await box(asked(true));
  await on.type(KEY);
  await on.show(applyEvents(asked(true), [stopped]));
  expect([on.value(), on.says(), on.canSend()]).toEqual([KEY, CLOSED, false]);
  for (const keys of KEYS) await on.send(keys);
  expect([on.sent(), kept()]).toEqual([[], ""]);
  // Begun once its run is over, words are a message as anywhere else.
  await on.clear();
  await on.type(BEGUN);
  await on.send();
  expect(on.sent()).toMatchObject([{ type: "sendMessage", text: BEGUN }]);
  await on.end();
});

it("#4124: once the box was emptied, by hand or with Clear, what is typed next is a message like any other", async () => {
  for (const empties of [(on: Box) => on.type(""), (on: Box) => on.clear()]) {
    const record = asked(true);
    const on = await box(record);
    await on.type(KEY);
    await on.show(applyEvents(record, [elsewhere]));
    expect(on.says()).toBe(CLOSED);
    await empties(on);
    expect([on.value(), on.says()]).toEqual(["", null]);
    await on.type("Water the beds");
    expect(on.says()).toBeNull();
    expect(kept()).toContain("Water the beds");
    await on.send();
    expect(on.sent()).toMatchObject([{ type: "sendMessage", text: "Water the beds" }]);
    await on.end();
  }
});

it("#4124: while its question is open, a secret answer goes to it alone, not as a message, to another bot or with a linked chat", async () => {
  const open = await box(asked(true));
  await open.type(KEY);
  for (const keys of KEYS.slice(1)) await open.send(keys);
  expect(open.sent()).toEqual([]);
  expect(open.notices()).toEqual([OPEN, OPEN]);
  await open.send();
  expect(open.sent()).toMatchObject([{ type: "answerQuestion", questionId: "u1:q1" }]);
  await open.end();
  for (const beside of [
    { tasks: ["t2"] },
    { "hand-to": { botId: "bo", name: "Bo", insert: "@Bo" } },
  ]) {
    const on = await box(asked(true), beside);
    await on.type(KEY);
    expect(on.says()).toBe(OPEN);
    for (const keys of KEYS) await on.send(keys);
    expect(on.sent()).toEqual([]);
    expect(on.value()).toBe(KEY);
    expect(kept()).not.toContain(KEY);
    await on.end();
  }
});

it("#4124: a refused secret answer is never stored, and stays one once its question is gone", async () => {
  const record = asked(true);
  const on = await box(record);
  await on.type(KEY);
  for (const _ of [1, 2]) {
    await on.send();
    expect(on.sent()).toMatchObject([{ type: "answerQuestion" }]);
    await on.refuse();
    expect(on.value()).toBe(KEY);
    expect(kept()).not.toContain(KEY);
  }
  await on.send();
  await on.show(applyEvents(record, [elsewhere]));
  await on.refuse();
  on.sent();
  for (const keys of KEYS) await on.send(keys);
  expect(on.sent()).toEqual([]);
  expect(on.value()).toBe(KEY);
  expect(kept()).not.toContain(KEY);
  await on.end();
});

it("#4124: a message refused while a secret is asked for waits beside the box, and is back in it once that is free", async () => {
  for (const typed of [false, true]) {
    const on = await box(applyEvents(empty, []));
    await on.type("Water the beds");
    await on.send();
    expect(on.sent()).toMatchObject([{ type: "sendMessage" }]);
    await on.show(asked(true));
    if (typed) await on.type(KEY);
    await on.refuse();
    // Never in with a secret, nor in its place.
    expect([on.value(), on.says(), on.canSend()]).toEqual([typed ? KEY : "", null, typed]);
    expect([draft(), sends()]).toEqual(["", expect.stringContaining("Water the beds")]);
    await on.show(applyEvents(asked(true), [elsewhere]));
    await settle();
    if (typed) {
      expect([on.value(), on.says()]).toEqual([KEY, CLOSED]);
      await on.clear();
    }
    // It is asked for and locked first, over several steps.
    for (let step = 0; step < 100 && sends() !== ""; step += 1) await settle();
    expect([on.value(), on.says(), draft(), sends()]).toEqual([
      ...["Water the beds", null, "Water the beds", ""],
    ]);
    expect(kept()).not.toContain(KEY);
    await on.end();
  }
});

it("#4124: a secret answer refused, or sent again, once its question closed is in no stored value", async () => {
  const record = asked(true);
  const gone = applyEvents(record, [elsewhere]);
  for (const refused of [false, true]) {
    const on = await box(record);
    await on.type(KEY);
    if (refused) await on.send();
    await on.show(gone);
    if (refused) await on.refuse();
    expect(on.why()).toEqual(refused ? ["Couldn't send this answer."] : []);
    on.sent();
    for (const keys of KEYS) await on.send(keys);
    await on.press("send");
    expect(on.sent()).toEqual([]);
    expect([on.value(), on.says()]).toEqual([KEY, CLOSED]);
    // Not as a draft, with why it is back, or as a message on its way.
    expect(kept()).not.toContain(KEY);
    expect([draft(), sends(), under("clawtrate.draft-why.")]).toEqual(["", "", ""]);
    await on.end();
    expect(kept()).not.toContain(KEY);
  }
});

it("#4124: a message queued beside an open question for a secret is kept until it went, and the answer typed before isn't", async () => {
  const on = await box(asked(true));
  await on.type(KEY);
  await on.pick("Send when it's done");
  // Typed as the answer, it is no message by that.
  await on.send();
  expect([on.sent(), on.value()]).toEqual([[], KEY]);
  await on.clear();
  await on.type("Water the beds");
  expect(on.says()).toBeNull();
  expect(draft()).toBe("Water the beds");
  await on.send();
  expect(on.sent()).toMatchObject([{ type: "sendMessage", text: "Water the beds" }]);
  expect(on.value()).toBe("");
  // The app ends before the engine has it.
  await on.end();
  expect([draft(), sends()]).toEqual(["", expect.stringContaining("Water the beds")]);
  expect(kept()).not.toContain(KEY);
});

it("#4124: a secret answer that begins like a command goes to its question", async () => {
  askable = { subscriptions: ["claude"] };
  try {
    for (const answer of [`/theme ${KEY}`, `/${KEY} beds`]) {
      const on = await box(asked(true));
      await on.type(answer);
      await on.send();
      expect(on.sent()).toMatchObject([{ type: "answerQuestion", questionId: "u1:q1" }]);
      expect(on.value()).toBe("");
      await on.refuse();
      expect(on.value()).toBe(answer);
      expect(kept()).not.toContain(KEY);
      await on.end();
    }
  } finally {
    askable = null;
  }
});

it("#4124: a secret answer that Undo brings back is one again, also once its question has closed", async () => {
  for (const next of [[], [again(false)], [again(true)]]) {
    const record = asked(true);
    const on = await box(record);
    for (const text of ["made", KEY, ""]) await on.type(text);
    await on.show(applyEvents(record, [elsewhere, ...next]));
    for (const text of [KEY, "made"]) {
      await on.undo(text);
      expect([on.value(), on.says(), kept()]).toEqual([text, CLOSED, ""]);
      for (const keys of KEYS) await on.send(keys);
      expect(on.sent()).toEqual([]);
    }
    await on.end();
  }
});

it("#4124: a message that Undo brings back beside an earlier secret answer is a message", async () => {
  const record = asked(true);
  const on = await box(record);
  for (const text of [KEY, ""]) await on.type(text);
  await on.show(applyEvents(record, [elsewhere]));
  for (const text of [BEGUN, ""]) await on.type(text);
  await on.undo(BEGUN);
  expect([on.value(), on.says(), draft()]).toEqual([BEGUN, null, BEGUN]);
  await on.send();
  expect(on.sent()).toMatchObject([{ type: "sendMessage", text: BEGUN }]);
  await on.end();
});

it("#4124: a secret answer typed while the computer can't be reached is one too", async () => {
  const record = asked(true);
  const on = await box(record);
  await on.connect(false, record);
  await on.type(KEY);
  expect(kept()).not.toContain(KEY);
  expect(on.says()).toBeNull();
  const gone = applyEvents(record, [elsewhere]);
  await on.connect(true, gone);
  expect(on.says()).toBe(CLOSED);
  // It stands until the box is empty, also while the computer is away again.
  await on.connect(false, gone);
  expect(on.says()).toBe(CLOSED);
  await on.connect(true, gone);
  expect(on.says()).toBe(CLOSED);
  await on.send();
  expect(on.sent()).toEqual([]);
  await on.end();
});

it("#4124: a secret answer said to Dictate is one, also when its question went before the words came", async () => {
  const record = asked(true);
  const on = await box(record);
  await on.press("dictate");
  await on.show(applyEvents(record, [elsewhere]));
  await on.press("dictation-done");
  await settle();
  expect(on.value()).toBe(KEY);
  expect(kept()).not.toContain(KEY);
  for (const keys of KEYS) await on.send(keys);
  expect(on.sent()).toEqual([]);
  await on.end();
});

const BEGUN = "Water the beds";
/** A box with a message half typed when the bot asks for a secret. */
const begun = async () => {
  const on = await box(working);
  await on.type(BEGUN);
  await on.show(asked(true));
  return on;
};

it("#4124: a message half typed when a secret is asked for is never its answer: Enter sends it as the message it is", async () => {
  const on = await begun();
  expect([on.value(), on.says()]).toEqual([BEGUN, null]);
  expect(kept()).toContain(BEGUN);
  await on.send();
  expect(on.sent()).toMatchObject([{ type: "sendMessage", text: BEGUN }]);
  // Kept until it went, as any message is.
  expect(sends()).toContain(BEGUN);
  await on.end();
});

it("#4124: typed on after a secret is asked for, nothing goes: only what was there before is kept, and Clear brings that back", async () => {
  for (const closes of [false, true]) {
    const on = await begun();
    for (const text of [`${BEGUN} ${KEY}`, `Water ${KEY} the beds`, `${KEY} the be`]) {
      await on.type(text);
      expect(on.says()).toBe(OPEN);
      for (const keys of KEYS) await on.send(keys);
      expect(on.sent()).toEqual([]);
      // As it stood, also after a restart, whatever became of it in the box.
      expect(kept()).toContain(BEGUN);
      expect(kept()).not.toContain(KEY);
    }
    if (closes) await on.show(applyEvents(asked(true), [elsewhere]));
    if (closes) expect(on.says()).toBe(CLOSED);
    // What was selected before says nothing of the message that is back.
    await on.selectAll();
    await on.clear();
    expect([on.value(), on.says()]).toEqual([BEGUN, null]);
    expect(kept()).toContain(BEGUN);
    if (!closes) {
      await on.type(`${BEGUN} ${KEY}`);
      expect(on.says()).toBe(OPEN);
      await on.clear();
    }
    await on.send();
    expect(on.sent()).toMatchObject([{ type: "sendMessage", text: BEGUN }]);
    await on.end();
  }
});

it("#4124: with the message taken out of the box the answer goes alone, and the message is back", async () => {
  // Typed over all of it, also with letters both share, or typed beside it and the message removed.
  for (const answer of [KEY, `Wa${KEY}ds`]) {
    for (const over of [true, false]) {
      const on = await begun();
      if (over) await on.typeOver(answer);
      else for (const text of [`${BEGUN}${KEY}`, `ds${KEY}`, KEY]) await on.type(text);
      expect(on.says()).toBeNull();
      await on.send();
      const text = over ? answer : KEY;
      expect(on.sent()).toMatchObject([{ type: "answerQuestion", questionId: "u1:q1" }]);
      expect([on.value(), on.says()]).toEqual(["", null]);
      expect(kept()).toContain(BEGUN);
      // Refused, it is in the box again, and the message is still kept.
      await on.refuse();
      expect([on.value(), on.says()]).toEqual([text, null]);
      expect(kept()).toContain(BEGUN);
      expect(kept()).not.toContain(KEY);
      await on.send();
      expect(on.sent()).toMatchObject([{ type: "answerQuestion", questionId: "u1:q1" }]);
      await on.show(applyEvents(asked(true), [elsewhere]));
      expect([on.value(), on.says()]).toEqual([BEGUN, null]);
      expect(draft()).toBe(BEGUN);
      await on.end();
    }
  }
});

it("#4124: a message set aside for a secret outlives the box emptied by hand, and is back once the question went or after a restart", async () => {
  // Typed on first, or taken out at once.
  for (const texts of [[`${BEGUN} ${KEY}`, ""], [""]]) {
    for (const ends of [elsewhere, skipped, null]) {
      const on = await begun();
      for (const text of texts) await on.type(text);
      // Not back while the question stands: the answer would land behind it.
      expect([on.value(), on.says(), draft()]).toEqual(["", null, BEGUN]);
      await on.type(KEY);
      expect([on.says(), on.canSend(), draft()]).toEqual([null, true, BEGUN]);
      await on.type("");
      expect([on.value(), draft()]).toEqual(["", BEGUN]);
      if (ends) await on.show(applyEvents(asked(true), [ends]));
      const now = ends ? on : await box(asked(true), {}, draft());
      expect([now.value(), now.says(), draft()]).toEqual([BEGUN, null, BEGUN]);
      await now.send();
      expect(now.sent()).toMatchObject([{ type: "sendMessage", text: BEGUN }]);
      expect([now.value(), draft()]).toEqual(["", ""]);
      await on.end();
    }
  }
});

it("#4124: a message set aside never comes back into a secret answer, only once that is gone too", async () => {
  for (const empties of [(on: Box) => on.type(""), (on: Box) => on.clear()]) {
    const on = await begun();
    await on.typeOver(KEY);
    await on.show(applyEvents(asked(true), [elsewhere]));
    expect([on.value(), on.says(), draft()]).toEqual([KEY, CLOSED, BEGUN]);
    await empties(on);
    expect([on.value(), on.says(), draft()]).toEqual([BEGUN, null, BEGUN]);
    await on.end();
  }
});

it("#4124: a secret answer typed on while the message before it goes out leaves nothing of that set aside", () => {
  storage.clear();
  for (const [key, first] of [
    ["sent-1", ""],
    ["sent-2", "Mow the lawn"],
  ] as const) {
    // One set aside earlier stays so.
    if (first) writeWords(key, first, { answers: null });
    if (first) writeWords(key, "", { answers: "q0" });
    writeWords(key, BEGUN, { answers: null });
    writeWords(key, `${BEGUN} ${KEY}`, { answers: "q1" });
    writeWords(key, KEY, { answers: null, sent: BEGUN });
    expect([readDraft(key), secretAnswerTo(key), earlierWords(key)]).toEqual([KEY, "q1", first]);
    expect(draft()).toBe(first);
    expect(kept()).not.toContain(KEY);
  }
});

/** Pairs of a secret and a message that look alike. */
const ALIKE = [
  ["sesame", "say hello"],
  ["Hello1234", "Hello there"],
  ["on-sunday", "see you sunday"],
  ["sesame", "sesame"],
  ["later", "call later today"],
  ["a", "call a friend"],
  ["ok", "book a table, ok"],
] as const;
/** The message is all that is kept. */
const onlyKept = (message: string) =>
  expect([...storage.values()].join("\n")).toBe(entryValue(message, null));

it("#4124: a message that comes back while a secret is typed stays whole", async () => {
  for (const engine of [true, false])
    for (const [secret, message] of ALIKE) {
      const record = applyEvents(asked(true), [queued(message)]);
      const on = await box(record, {}, "", engine);
      await on.type(secret);
      await on.takeBack(message);
      const text = engine ? `${message}\n\n${secret}` : `${secret}\n${message}`;
      expect([on.value(), on.says()]).toEqual([text, OPEN]);
      onlyKept(message);
      for (const keys of KEYS) await on.send(keys);
      expect(on.sent()).toEqual([]);
      await on.clear();
      expect([on.value(), on.says()]).toEqual([message, null]);
      onlyKept(message);
      await on.end();
    }
});

it("#4124: a message refused with no room to wait stays whole beside a secret, and is back with Clear", async () => {
  const store = globalThis.localStorage;
  const { setItem } = store;
  for (const [secret, message] of ALIKE) {
    const on = await box(applyEvents(empty, []));
    await on.type(message);
    store.setItem = (name, value) => {
      if (name.startsWith("clawtrate.draft-sending.")) throw new Error("full");
      setItem(name, value);
    };
    try {
      await on.send();
      await on.show(asked(true));
      await on.type(secret);
      await on.refuse();
      expect([on.value(), on.says(), draft()]).toEqual([`${message}\n${secret}`, OPEN, message]);
      for (const keys of KEYS) await on.send(keys);
      expect(on.sent().slice(1)).toEqual([]);
      await on.clear();
      expect([on.value(), draft()]).toEqual([message, message]);
    } finally {
      store.setItem = setItem;
    }
    await on.end();
  }
});

it("#4124: a message that comes back to a chat with no box open stays whole beside a secret", () => {
  for (const [at, [secret, message]] of ALIKE.entries()) {
    storage.clear();
    const home = `back-${at}|t1`;
    writeWords(home, secret, { answers: "q1" });
    keepTakenBack(
      ...([`back-${at}`, { gatewayId: "e1", taskKey: "t1" }] as const),
      { id: "m2", text: message } as never,
      { text: message, attachments: [] },
    );
    expect([readDraft(home), earlierWords(home)]).toEqual([`${message}\n\n${secret}`, message]);
    expect(draft()).toBe(message);
    expect(mayGo(home, "hold", { id: "q1" })).toBe(false);
  }
});

it("#4124: a draft that joins another while one holds a secret keeps the message whole", () => {
  for (const [at, [secret, message]] of ALIKE.entries())
    for (const listed of [true, false]) {
      storage.clear();
      const scope = `joins-${at}-${listed}`;
      const [was, now] = [`${scope}|stand-in`, `${scope}|listed`];
      writeWords(listed ? now : was, secret, { answers: "q1" });
      writeWords(listed ? was : now, message, { answers: null });
      followDraft(scope, null, "stand-in", "listed");
      expect([readDraft(was), earlierWords(was)]).toEqual(["", ""]);
      expect(readDraft(now)).toBe(listed ? secret : `${message}\n\n${secret}`);
      expect([earlierWords(now), draft(), secretAnswerTo(now)]).toEqual([message, message, "q1"]);
      // Alone in the box the secret may go, beside the message it may not.
      expect(mayGo(now, "hold", { id: "q1" })).toBe(listed);
    }
});

it("#4124: where nothing tells the place of what came back beside a secret, nothing of it is kept and nothing goes", () => {
  for (const [at, [secret, message]] of ALIKE.entries()) {
    storage.clear();
    const key = `untold-${at}`;
    writeWords(key, secret, { answers: "q1" });
    // Also with a place that doesn't fit.
    for (const place of [undefined, { from: 0, to: 1 }]) {
      const text = `${message}\n${readDraft(key)}`;
      writeWords(key, text, { answers: null, message: true, at: place });
      expect([readDraft(key), earlierWords(key), kept()]).toEqual([text, "", ""]);
    }
    writeWords(key, message, { answers: "q1" });
    expect(mayGo(key, "hold", { id: "q1" })).toBe(false);
  }
});

it("#4124: an answer refused while another question's secret is typed goes to neither until Clear", async () => {
  for (const [second, first] of ALIKE) {
    const record = asked(true);
    const on = await box(record);
    await on.type(first);
    await on.send();
    expect(on.sent()).toMatchObject([{ type: "answerQuestion", questionId: "u1:q1" }]);
    const next = applyEvents(record, [elsewhere, again(true)]);
    await on.show(next);
    await on.type(second);
    expect(on.says()).toBeNull();
    await on.refuse();
    expect([on.value(), on.says()]).toEqual([`${first}\n${second}`, OPEN]);
    for (const keys of KEYS) await on.send(keys);
    expect([on.sent(), kept()]).toEqual([[], ""]);
    await on.clear();
    expect([on.value(), on.says()]).toEqual(["", null]);
    await on.type(second);
    await on.send();
    expect(on.sent()).toMatchObject([{ type: "answerQuestion", questionId: "u1:q2" }]);
    await on.end();
  }
});

it("#4124: words said to Dictate before a secret was asked for don't go with it", async () => {
  const on = await box(working);
  await on.press("dictate");
  await on.show(asked(true));
  await on.type("sesame");
  await on.press("dictation-done");
  await settle();
  expect(on.value()).toContain("sesame");
  expect(on.value()).toContain(KEY);
  expect(on.says()).toBe(OPEN);
  for (const keys of KEYS) await on.send(keys);
  expect([on.sent(), kept()]).toEqual([[], ""]);
  await on.end();
});

it("#4124: a message refused with no connection while a secret is asked for waits beside the box too", async () => {
  const on = await box(applyEvents(empty, []));
  await on.type(BEGUN);
  await on.send();
  await on.show(asked(true));
  await on.connect(false, asked(true));
  await on.refuse();
  expect([on.value(), draft(), sends()]).toEqual(["", "", expect.stringContaining(BEGUN)]);
  await on.type(KEY);
  expect(kept()).not.toContain(KEY);
  await on.connect(true, asked(true));
  await on.send();
  expect(on.sent().slice(1)).toMatchObject([{ type: "answerQuestion", questionId: "u1:q1" }]);
  await on.end();
});

it("#4124: a secret answer refused once a message was begun stands alone in the box, and the message is back with Clear", async () => {
  const on = await box(asked(true));
  await on.type(KEY);
  await on.send();
  await on.show(applyEvents(asked(true), [elsewhere]));
  await on.type(BEGUN);
  expect(draft()).toBe(BEGUN);
  await on.refuse();
  expect([on.value(), on.says(), kept()]).toEqual([KEY, CLOSED, entryValue(BEGUN, null)]);
  await on.clear();
  expect([on.value(), on.says(), draft()]).toEqual([BEGUN, null, BEGUN]);
  await on.end();
});

/** The pairs whose secret isn't the message itself, letter by letter. */
const APART = ALIKE.filter(([secret, message]) => secret !== message);
/** A message an app that ended had on its way, with a linked chat and a file. */
const LEFT = {
  ...{ id: "left", at: 1, handTo: null, chips: [], tasks: ["t2"], quotes: [] },
  files: [{ name: "plan.txt", mimeType: "text/plain", bytes: 2, info: null }],
};
const tasks = () => under("clawtrate.draft-tasks.");

it("#4124: a secret answer typed over a message whose linked chats can't be read stays alone, and the message is back with Clear", async () => {
  for (const [secret, message] of APART) {
    const read = Promise.withResolvers<void>();
    linking = read.promise;
    const on = await box(applyEvents(empty, []), { tasks: ["t2"] });
    await on.type(message);
    await on.send();
    await on.show(asked(true));
    await on.typeOver(secret);
    await act(async () => read.reject(new Error("Not now.")));
    await settle();
    expect(on.sent()).toEqual([]);
    expect(on.notices()).toEqual([
      "Couldn't send this message. Its linked chats couldn't be read. Send it again.",
    ]);
    expect([on.value(), draft(), sends(), tasks()]).toEqual([secret, message, "", '["t2"]']);
    await on.clear();
    expect([on.value(), on.says(), draft()]).toEqual([message, null, message]);
    await on.end();
  }
});

it("#4124: a message whose linked chats are read as a secret is typed in the chat opened again goes alone, and the secret to its question", async () => {
  for (const [secret, message] of APART) {
    const read = Promise.withResolvers<void>();
    linking = read.promise;
    const on = await box(applyEvents(empty, []), { tasks: ["t2"] });
    await on.type(message);
    await on.send();
    await on.reopen();
    await on.show(asked(true));
    await on.typeOver(secret);
    await act(async () => read.resolve());
    await settle();
    const [went, ...more] = on.sent();
    expect([went, more]).toMatchObject([{ type: "sendMessage", linkKeys: ["t2"] }, []]);
    expect((went as { text: string }).text.startsWith(message)).toBe(true);
    expect([on.value(), on.says(), draft(), tasks()]).toEqual([secret, null, "", ""]);
    expect(JSON.parse(sends())).toMatchObject({ text: message, emptied: true });
    await on.send();
    expect(on.sent()).toMatchObject([{ type: "answerQuestion", questionId: "u1:q1" }]);
    expect(on.value()).toBe("");
    await on.end();
  }
});

it("#4124: once the message in front of a secret answer is out, what is left there is the whole answer, or nothing of it goes", async () => {
  for (const [typed, left, says] of [
    [`${BEGUN} ${KEY}`, KEY, null],
    // Nothing tells for certain where the answer begins.
    [`${BEGUN}${KEY}`, `${BEGUN}${KEY}`, OPEN],
  ] as const) {
    const read = Promise.withResolvers<void>();
    linking = read.promise;
    const on = await box(applyEvents(empty, []), { tasks: ["t2"] });
    await on.type(BEGUN);
    await on.send();
    await on.show(asked(true));
    await on.type(typed);
    await act(async () => read.resolve());
    await settle();
    expect(on.sent()).toMatchObject([{ type: "sendMessage" }]);
    expect([on.value(), on.says(), draft()]).toEqual([left, says, ""]);
    expect(kept()).not.toContain(KEY);
    await on.send();
    expect(on.sent()).toMatchObject(says ? [] : [{ type: "answerQuestion" }]);
    await on.end();
  }
});

it("#4124: a message that comes back while a secret answer is on its way waits beside it, and is back once both are free", async () => {
  for (const [secret, message] of ALIKE) {
    const said = Promise.withResolvers<unknown>();
    became = said.promise;
    const on = await box(asked(true), {}, "", true, { ...LEFT, text: message, emptied: true });
    await on.type(secret);
    await on.send();
    expect(on.sent().at(-1)).toMatchObject({ type: "answerQuestion" });
    await act(async () => said.resolve({ found: "not-sent" }));
    await settle();
    const waits = () => {
      expect([draft(), tasks()]).toEqual(["", ""]);
      const why = { title: "This message wasn't sent." };
      expect(JSON.parse(sends())).toMatchObject({ text: message, tasks: ["t2"], said: why });
    };
    expect(on.value()).toBe("");
    waits();
    await on.refuse();
    expect(on.value()).toBe(secret);
    waits();
    await on.show(applyEvents(asked(true), [elsewhere]));
    expect([on.value(), on.says()]).toEqual([secret, CLOSED]);
    waits();
    await on.clear();
    for (let step = 0; step < 100 && sends() !== ""; step += 1) await settle();
    expect([on.value(), draft(), sends(), tasks()]).toEqual([message, message, "", '["t2"]']);
    await on.end();
  }
});

it("#4124: a message still in its box as the app ended is told apart from the secret typed over it", async () => {
  for (const found of ["sent", "not-sent"])
    for (const [secret, message] of APART) {
      const said = Promise.withResolvers<unknown>();
      became = said.promise;
      const left = { ...LEFT, text: message };
      const on = await box(asked(true), { tasks: ["t2"] }, message, true, left);
      await on.typeOver(secret);
      expect(draft()).toBe(message);
      await act(async () => said.resolve({ found }));
      await settle();
      const back = found === "sent" ? "" : message;
      expect([on.value(), draft(), sends()]).toEqual([secret, back, ""]);
      // What went with it is gone, and what is back is there once.
      expect(tasks()).toBe(found === "sent" ? "" : '["t2"]');
      if (found === "sent") {
        await on.send();
        expect(on.sent()).toMatchObject([{ type: "answerQuestion", questionId: "u1:q1" }]);
      } else await on.clear();
      expect([on.value(), draft()]).toEqual([back, back]);
      await on.end();
    }
});

it("#4124: a refused message is back whole beside a secret answer with its linked chats, and nothing goes", async () => {
  const store = globalThis.localStorage;
  const { setItem } = store;
  for (const [secret, message] of ALIKE) {
    const on = await box(applyEvents(empty, []), { tasks: ["t2"] });
    await on.type(message);
    store.setItem = (name, value) => {
      if (name.startsWith("clawtrate.draft-sending.")) throw new Error("full");
      setItem(name, value);
    };
    try {
      await on.send();
      await on.show(asked(true));
      await on.type(secret);
      await on.refuse();
      expect([on.value(), on.says()]).toEqual([`${message}\n${secret}`, OPEN]);
      expect([draft(), tasks(), sends()]).toEqual([message, '["t2"]', ""]);
      on.sent();
      for (const keys of KEYS) await on.send(keys);
      expect(on.sent()).toEqual([]);
    } finally {
      store.setItem = setItem;
    }
    await on.end();
  }
});

it("#4124: Clear leaves what another window of the app typed in the same chat", async () => {
  for (const [first, others, back] of [
    ["", "Rake the leaves", "Rake the leaves"],
    [BEGUN, `${BEGUN}\nRake the leaves`, `${BEGUN}\nRake the leaves`],
    [BEGUN, "Rake the leaves", `${BEGUN}\n\nRake the leaves`],
  ] as const) {
    const on = first ? await begun() : await box(asked(true));
    await on.typeOver(KEY);
    await on.show(applyEvents(asked(true), [elsewhere]));
    on.elsewhere(others);
    await on.clear();
    expect([on.value(), on.says(), draft()]).toEqual([back, null, back]);
    expect(kept()).not.toContain(KEY);
    await on.end();
  }
});

it("#4124: a message set aside for a secret in a new chat is there once as that chat is listed", () => {
  for (const [at, [secret, message]] of APART.entries()) {
    storage.clear();
    const scope = `new-${at}`;
    const [was, now] = [`${scope}|stand-in`, `${scope}|listed`];
    writeWords(was, message, { answers: null });
    writeWords(was, secret, { answers: "q1", at: { from: 0, to: secret.length } });
    followDraft(scope, null, "stand-in", "listed");
    expect([readDraft(now), earlierWords(now), draft()]).toEqual([secret, message, message]);
    expect([secretAnswerTo(now), mayGo(now, "hold", { id: "q1" })]).toEqual(["q1", true]);
  }
});

it("#4124: over a secret answer with something beside it one line says what to do, with Review and Clear", async () => {
  needs = { kind: "question", text: "Ada asked a question." };
  const on = await box(asked(true), { tasks: ["t2"] });
  expect([on.asksAbove(), on.says()]).toEqual([true, null]);
  await on.type(KEY);
  expect([on.asksAbove(), on.says()]).toEqual([false, OPEN]);
  await on.over("Review");
  expect(reviews).toBe(1);
  await on.clear();
  expect([on.value(), on.asksAbove(), on.says()]).toEqual(["", true, null]);
  await on.end();
});

const part = (at: number, requestId: string, secret: boolean) =>
  event(at, "request.changed", {
    ...{ turnId: "u1", requestId, kind: "question", prompt: secret ? "Which key?" : "Which gate?" },
    ...{ options: [], status: "open", ...(secret && { secret }) },
  });
const answeredPart = (at: number, requestId: string) =>
  event(at, "request.answered", { turnId: "u1", requestId, answer: { text: "North" } });
const CHOOSE = "Choose which question this answers.";

it("#4124: with several questions open and one of them for a secret, the box answers none, keeps nothing and says to choose", async () => {
  for (const first of ["ordinary", "secret"]) {
    const record = applyEvents(working, [
      part(3, "q1", first === "secret"),
      part(4, "q2", first !== "secret"),
    ]);
    const on = await box(record);
    expect(on.says()).toBeNull();
    await on.type(KEY);
    expect([first, on.says()?.trim(), kept()]).toEqual([first, CHOOSE, ""]);
    for (const keys of KEYS) await on.send(keys);
    await on.press("send");
    expect([on.sent(), on.notices(), on.value()]).toEqual([[], [], KEY]);
    await on.reopen();
    expect([on.value(), on.says()?.trim(), kept()]).toEqual([KEY, CHOOSE, ""]);
    await on.clear();
    expect([on.value(), on.says(), kept()]).toEqual(["", null, ""]);
    await on.end();
  }
});

it("#4124: with one card of several questions and one of them for a secret, the box says to choose too, and Review leads there", async () => {
  isOneCard = true;
  needs = { kind: "question", text: "Ada asked a question" };
  for (const first of ["ordinary", "secret"]) {
    const on = await box(
      applyEvents(working, [part(3, "q1", first === "secret"), part(4, "q2", first !== "secret")]),
    );
    expect(on.placeholder()).toBe("Answer above, or message Ada");
    await on.type(KEY);
    expect([first, on.says()?.trim(), on.asksAbove(), kept()]).toEqual([first, CHOOSE, false, ""]);
    for (const keys of KEYS) await on.send(keys);
    expect([on.sent(), on.notices()]).toEqual([[], []]);
    await on.over("Review");
    await on.clear();
    expect([on.value(), on.says(), kept()]).toEqual(["", null, ""]);
    await on.end();
  }
  expect(reviews).toBe(2);
});

it("#4124: once only the question for a secret is left, the box answers it, and with that closed nothing typed for it goes", async () => {
  const record = applyEvents(working, [part(3, "q1", false), part(4, "q2", true)]);
  const on = await box(record);
  await on.type(KEY);
  await on.show(applyEvents(record, [answeredPart(5, "q1")]));
  expect(on.says()).toBeNull();
  await on.send();
  expect(on.sent()).toMatchObject([{ type: "answerQuestion", questionId: "u1:q2" }]);
  expect(kept()).not.toContain(KEY);
  await on.end();
  // The other way round, what was typed beside the secret one goes to neither.
  const other = await box(record);
  await other.type(KEY);
  await other.show(applyEvents(record, [answeredPart(5, "q2")]));
  expect(other.says()).toBe(CLOSED);
  for (const keys of KEYS) await other.send(keys);
  expect([other.sent(), kept()]).toEqual([[], ""]);
  // Emptied, the box answers the ordinary one that is left, as ever.
  await other.clear();
  await other.type("North");
  await other.send();
  expect(other.sent()).toMatchObject([{ type: "answerQuestion", questionId: "u1:q1" }]);
  await other.end();
});

it("#6328: two ordinary questions open: the box answers the first, and its words are kept", async () => {
  const on = await box(applyEvents(working, [part(3, "q1", false), part(4, "q2", false)]));
  await on.type("North");
  expect([on.says(), draft()]).toEqual([null, "North"]);
  await on.send();
  expect(on.sent()).toMatchObject([{ type: "answerQuestion", questionId: "u1:q1" }]);
  await on.end();
});

const stops = event(8, "turn.stopping", { turnId: "u1" });
const stopped = [
  event(9, "request.skipped", { turnId: "u1", requestId: "q1" }),
  event(10, "turn.ended", { turnId: "u1", status: "stopped" }),
];

it("#4124: typed while the run that asks for a secret is being stopped, words are kept nowhere, and are the person's to send once its card closed", async () => {
  for (const opened of ["before", "then"]) {
    const stopping = applyEvents(asked(true), [stops]);
    const on = await box(opened === "before" ? asked(true) : stopping);
    if (opened === "before") await on.show(stopping);
    await on.type("Water bed 3");
    expect([on.says(), on.canSend(), kept()]).toEqual([null, false, ""]);
    for (const keys of KEYS) await on.send(keys);
    expect([on.sent(), on.notices()]).toEqual([[], []]);
    await on.show(applyEvents(stopping, stopped));
    expect([on.value(), on.says(), on.canSend(), kept()]).toEqual(["Water bed 3", null, true, ""]);
    await on.type("Water bed 3, please");
    expect(kept()).toBe("");
    await on.send();
    expect(on.sent()).toMatchObject([{ type: "sendMessage", text: "Water bed 3, please" }]);
    expect([on.value(), kept()]).toEqual(["", ""]);
    // Refused, it is back, and still kept nowhere.
    await on.refuse();
    expect([on.value(), kept().includes("Water bed 3")]).toEqual(["Water bed 3, please", false]);
    await on.send();
    expect(on.sent()).toMatchObject([{ type: "sendMessage", text: "Water bed 3, please" }]);
    // What is typed next is a message like any other.
    await on.type("Then the pots");
    expect(draft()).toBe("Then the pots");
    await on.end();
  }
});

it("#4124: Undo brings words typed while a run was being stopped back as that", async () => {
  const stopping = applyEvents(asked(true), [stops]);
  const on = await box(stopping);
  await on.type("Water bed 3");
  await on.type("");
  await on.show(applyEvents(stopping, stopped));
  await on.undo("Water bed 3");
  expect([on.value(), on.says(), kept()]).toEqual(["Water bed 3", null, ""]);
  await on.send();
  expect(on.sent()).toMatchObject([{ type: "sendMessage", text: "Water bed 3" }]);
  await on.end();
});

it("#4124: a secret answer begun before its run was stopped is never sent as a message, also typed on after", async () => {
  const stopping = applyEvents(asked(true), [stops]);
  const on = await box(asked(true));
  await on.type("made-up");
  await on.show(stopping);
  await on.type(KEY);
  expect(kept()).toBe("");
  await on.show(applyEvents(stopping, stopped));
  expect(on.says()).toBe(CLOSED);
  for (const keys of KEYS) await on.send(keys);
  expect([on.sent(), kept()]).toEqual([[], ""]);
  await on.end();
});

it("#4124: a message half typed before, and typed on while the run is being stopped, is in the box once and the person's to send", async () => {
  const stopping = applyEvents(asked(true), [stops]);
  const on = await begun();
  await on.show(stopping);
  await on.type(`${BEGUN} today`);
  expect(kept()).not.toContain("today");
  await on.show(applyEvents(stopping, stopped));
  expect([on.value(), on.says()]).toEqual([`${BEGUN} today`, null]);
  await on.send();
  expect(on.sent()).toMatchObject([{ type: "sendMessage", text: `${BEGUN} today` }]);
  expect([on.value(), draft()]).toEqual(["", ""]);
  await on.end();
});

it("#4124: words said to Dictate while the run is being stopped are the person's to send once its card closed, as typed ones are", async () => {
  const stopping = applyEvents(asked(true), [stops]);
  const over = applyEvents(stopping, stopped);
  // They come while the card is still open, or once it has closed.
  for (const comes of ["before", "after"]) {
    const on = await box(stopping);
    await on.press("dictate");
    if (comes === "after") await on.show(over);
    await on.press("dictation-done");
    await settle();
    if (comes === "before") {
      expect([on.value(), on.says(), on.canSend(), kept()]).toEqual([KEY, null, false, ""]);
      for (const keys of KEYS) await on.send(keys);
      expect(on.sent()).toEqual([]);
      await on.show(over);
    }
    expect([comes, on.value(), on.says(), on.canSend()]).toEqual([comes, KEY, null, true]);
    expect(kept()).toBe("");
    await on.send();
    expect(on.sent()).toMatchObject([{ type: "sendMessage", text: KEY }]);
    await on.end();
  }
});

it("#4124: a secret answer said to Dictate before its run was stopped goes nowhere, and stays in the field to be read, selected and copied", async () => {
  const stopping = applyEvents(asked(true), [stops]);
  const on = await box(asked(true));
  await on.press("dictate");
  await on.show(stopping);
  await on.press("dictation-done");
  await settle();
  await on.show(applyEvents(stopping, stopped));
  expect([on.value(), on.says(), kept()]).toEqual([KEY, CLOSED, ""]);
  for (const keys of KEYS) await on.send(keys);
  expect(on.sent()).toEqual([]);
  const { readOnly, disabled, onCopy, onCut } = on.field() as Record<string, unknown>;
  expect([readOnly, disabled, onCopy, onCut].filter(Boolean)).toEqual([]);
  await on.end();
});
