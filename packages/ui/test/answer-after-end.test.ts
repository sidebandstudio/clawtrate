// The message box under a question whose run has ended (#5356), on the engine client's fold of the
// task's events and in the real composer. No engine; the bridge is a stand-in.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type OutgoingMessage,
  type Transcript,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import { composerFor, secretAsked } from "../src/live.ts";
import { addQuote, type QuotePlace } from "../src/quotes.ts";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

const empty = fromSnapshot({
  ...{ t: "task.snapshot", taskId: "t1", sequence: 0, earlier: false },
  task: { id: "t1", botId: "ada", title: "Garden", status: "idle", waitingFor: null },
  ...{ messages: [], turns: [], items: [], requests: [] },
} as never);
type Told = [kind: string, payload: object];
const person = (messageId: string, ordinal: number, more: object = {}): Told => [
  "message.sent",
  { messageId, role: "person", text: `Words of ${messageId}`, ordinal, ...more },
];
const asks = (requestId: string, more: object = {}): Told => [
  "request.changed",
  {
    ...{ turnId: "u1", requestId, kind: "question", prompt: `Which ${requestId}?` },
    ...{ options: [], status: "open", ...more },
  },
];
const ends = (status: string, more: object = {}): Told => [
  "turn.ended",
  { turnId: "u1", status, ...more },
];
const STARTS: Told[] = [
  person("m1", 1, { startsTurn: "u1" }),
  ["turn.began", { turnId: "u1", canSteer: true }],
];
const chat = (...told: Told[]) =>
  transcriptOf(
    "t1",
    applyEvents(
      empty,
      [...STARTS, ...told].map(
        ([kind, payload], at) =>
          ({
            ...{ sequence: at + 1, eventId: `e${at}`, commandId: `c${at}`, taskId: "t1" },
            ...{ kind, payload, occurredAt: (at + 1) * 10 },
          }) as never,
      ),
    ),
    5000,
  );
const HERE = { bot: "Ada", connected: true, engine: true, canAnswer: true, chosen: null };
const ANSWERS = {
  placeholder: "Type your answer, or pick one above",
  mode: "hold",
  modeWord: "Answer",
  menu: "hold",
};
const AS_BEFORE = { placeholder: "Message Ada", mode: "send", modeWord: null, menu: "idle" };

it("#5356: typing an answer still counts once the run has ended, until the person sends a message instead", () => {
  const waiting = chat(asks("q1"));
  expect(composerFor(waiting, HERE)).toMatchObject(ANSWERS);
  for (const status of ["stopped", "finished"]) {
    const ended = chat(asks("q1"), ends(status));
    const { id } = ended.questions[0]!;
    const view = composerFor(ended, HERE);
    expect(view).toMatchObject({ ...ANSWERS, answers: { id }, stoppable: null, asMessage: true });
    expect(composerFor(ended, { ...HERE, queueFor: id })).toMatchObject({
      ...{ placeholder: "Message Ada", mode: "send", modeWord: "Message", menu: "hold" },
    });
    // Chosen for another question, it says nothing of this one.
    expect(composerFor(ended, { ...HERE, queueFor: "another" })).toMatchObject(ANSWERS);
  }
  // The older of two, as while the bot waits. A secret one takes none: it would be a message.
  const two = chat(asks("q1"), asks("q2", { secret: true }), ends("stopped"));
  expect(composerFor(two, HERE).answers?.id).toBe(two.questions[0]!.id);
  const secret = composerFor(chat(asks("q1", { secret: true }), ends("stopped")), HERE);
  expect(secret).toMatchObject({ placeholder: "Message Ada", mode: "send", answers: null });
});

it("#6256: a question that takes several answers says to choose above, while the run waits and once it has ended", () => {
  const options = [
    { id: "1", label: "North" },
    { id: "2", label: "South" },
  ];
  const several = asks("q1", { options, several: true });
  const placeholder = "Type here, or choose above";
  for (const told of [[several], [several, ends("stopped")]])
    expect(composerFor(chat(...told), HERE)).toMatchObject({ ...ANSWERS, placeholder });
});

it("#4124: words typed where a secret is asked for are its answer, however they begin and whatever is beside them", () => {
  const asks1 = chat(asks("q1", { secret: true }));
  const { id } = asks1.questions[0]!;
  // It may begin as a command does.
  expect(composerFor(asks1, { ...HERE, command: true })).toMatchObject({
    ...ANSWERS,
    answers: { id },
  });
  for (const more of [{}, { command: true }, { wordsOnly: false }])
    expect(secretAsked(asks1, { ...HERE, ...more })).toBe(id);
  expect(secretAsked(asks1, { ...HERE, connected: false, canAnswer: false })).toBe(id);
  // The person writes a message instead, or may not answer here.
  expect(secretAsked(asks1, { ...HERE, queueSends: true, queueFor: id })).toBeNull();
  expect(secretAsked(asks1, { ...HERE, canAnswer: false })).toBeNull();
  expect(secretAsked(chat(asks("q1")), HERE)).toBeNull();
  // Only the run that asked takes one.
  const over = [asks("q1", { secret: true }), ends("stopped")] as const;
  for (const told of [chat(...over), chat(...over, person("m2", 2))])
    expect(secretAsked(told, HERE)).toBeNull();
});

it.each<[string, Told[], object?]>([
  ["a message follows", [asks("q1"), ends("stopped"), person("m2", 2)]],
  [
    "another run follows",
    [
      ...[asks("q1"), ends("stopped"), person("m2", 2, { startsTurn: "u2" })],
      ["turn.began", { turnId: "u2", canSteer: true }],
      ["turn.ended", { turnId: "u2", status: "stopped" }],
    ],
  ],
  [
    "the bot said more",
    [
      asks("q1"),
      ["bot.message", { messageId: "b1", turnId: "u1", text: "Bye.", status: "whole", ordinal: 2 }],
      ends("finished"),
    ],
  ],
  [
    "the run's failure has a card of its own",
    [asks("q1"), ends("failed", { failure: { kind: "limit", message: "The plan is used up." } })],
  ],
  [
    "it was dismissed",
    [asks("q1"), ends("stopped"), ["request.skipped", { turnId: "u1", requestId: "q1" }]],
  ],
  ["the message has a file", [asks("q1"), ends("stopped")], { wordsOnly: false }],
  ["this device may not answer", [asks("q1"), ends("stopped")], { canAnswer: false }],
])("#5356: typed words are a message, as before, when %s", (_, told, more = {}) => {
  expect(composerFor(chat(...told), { ...HERE, ...more })).toMatchObject(AS_BEFORE);
});

it("#5356: a question that someone else answers, or that takes no words, leaves the message box alone", () => {
  const ended = chat(asks("q1"), ends("stopped"));
  const card = ended.questions[0]!;
  const item = card.questions[0]!;
  for (const change of [
    { you: { team: true, answer: false } },
    { questions: [{ ...item, allowsOther: false }] },
    { questions: [item, { ...item, id: "second" }] },
  ]) {
    const questions = [{ ...card, ...change } as typeof card];
    expect(composerFor({ ...ended, questions }, HERE)).toMatchObject(AS_BEFORE);
  }
});

it("#5356: offline, the message box says so, and without the engine nothing changes", () => {
  const ended = chat(asks("q1"), ends("stopped"));
  expect(composerFor(ended, { ...HERE, connected: false })).toMatchObject({
    placeholder: "Offline. Messages send when you reconnect.",
    mode: "send",
    menu: "idle",
  });
  // As the iPhone asks: its words are a message, also while the bot waits.
  const phone = composerFor(ended, { bot: "Ada", connected: true, chosen: null });
  expect(phone).toMatchObject({ placeholder: "Answer above, or message Ada", answers: null });
  expect(phone.asMessage).toBeUndefined();
});

type Row = { label: string; checked?: boolean; onSelect(): void };
type Props = {
  onChange(event: unknown): void;
  onKeyDown(event: unknown): void;
  onClick(): void;
  onClose(refocus: boolean): void;
  entries: Row[];
};
const none = () => {};

/** The real composer over `first`, on a bridge that keeps what is sent, or refuses it. */
async function box(first: Transcript) {
  const sent: BridgeCommand[] = [];
  let refuses = false;
  const on = { gatewayId: "e1", target: 1, connectedAt: 9 };
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
  const connection = { ...initialState.connection, ...on, ...may, queueSends: true };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  const take = async (command: BridgeCommand) => {
    if (command.type === "listArchived") return { tasks: [], more: false };
    if (command.type === "readComposerMenu") return [];
    sent.push(command);
    if (refuses) throw new Error("Not now.");
    return command.type === "createTask" ? { key: "t2" } : null;
  };
  const bridge = {
    ...{ getState: () => state, subscribe: () => () => {}, info: { kind: "desktop" } },
    ...{ invoke: take, send: take },
  } as unknown as ClawtrateBridge;
  const value = { engine: true, gatewayId: "e1", tasks: [], bot: none } as never;
  const composer = (transcript: Transcript) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(ThreadLinksContext, {
        value,
        children: createElement(Composer, {
          ...{ bot: { id: "ada", name: "Ada" }, gateway: "engine:ended", gatewayId: "e1" },
          ...{ taskKey: "t1", transcript, connected: true, canAnswer: true, newTasks: true },
          ...{ notesHost: {}, quoteWrap: {}, notices: [], limits: null },
          ...{ focusRef: { current: null }, onAnnounce: none, onReview: none, onNotice: none },
          ...{ onDismissNotice: none, onClearNotices: none },
          needsYou: { kind: "question", text: "Ada asked you a question" },
        } as unknown as ComponentProps<typeof Composer>),
      }),
    });
  let tree!: ReturnType<typeof create>;
  await act(() => void (tree = create(composer(first))));
  const all = (props: Record<string, unknown>) =>
    tree.root.findAllByProps(props).map((each) => each.props as unknown as Props);
  const field = () => all({ "data-testid": "composer-input" })[0]!;
  return {
    sent,
    refuse: (now: boolean) => void (refuses = now),
    now: (transcript: Transcript) => act(() => tree.update(composer(transcript))),
    type: (text: string) =>
      act(() => field().onChange({ target: { value: text, selectionStart: text.length } })),
    enter: async (keys: object = {}) => {
      const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
      const at = { preventDefault: none, stopPropagation: none, currentTarget };
      await act(() => field().onKeyDown({ ...at, key: "Enter", nativeEvent: {}, ...keys }));
    },
    /** How the words would go, as the word beside Send says it. */
    word: () =>
      ["Answer", "Message", "After", "Now"].find(
        (label) => all({ "aria-label": `How to send: ${label}` }).length > 0,
      ),
    openMenu: (label: string) =>
      act(() => all({ "aria-label": `How to send: ${label}` })[0]!.onClick()),
    menu: () => all({ label: "How to send" })[0]!.entries,
    closeMenu: () => act(() => all({ label: "How to send" })[0]!.onClose(false)),
    /** The props of the first `part` drawn that has them. */
    part: <P>(name: string) =>
      tree.root.findAll((each) => name in each.props)[0]!.props as unknown as P,
    /** Emptied first: a draft outlives its composer. */
    close: async () => {
      await act(() => field().onChange({ target: { value: "", selectionStart: 0 } }));
      await act(() => tree.unmount());
    },
  };
}
const types = (sent: BridgeCommand[]) => sent.map(({ type }) => type);

it("#5356: Enter answers the question of an ended run, and Send as message sends one message instead", async () => {
  const ended = chat(asks("q1"), ends("stopped"));
  const at = await box(ended);
  await at.type("Water the ferns.");
  await at.openMenu("Answer");
  const rows = at.menu().map(({ label, checked }) => [label, checked]);
  expect(rows.slice(0, 2)).toEqual([
    ["Send answer", true],
    ["Send as message", false],
  ]);
  await act(() => at.menu()[1]!.onSelect());
  expect(at.word()).toBe("Message");
  await at.enter();
  expect(types(at.sent)).toEqual(["sendMessage"]);
  at.sent.length = 0;

  // For that one message: the next words answer again, as the card is still the last thing here.
  await at.type("The north one.");
  await at.enter();
  expect(at.sent).toMatchObject([{ type: "answerQuestion", questionId: ended.questions[0]!.id }]);
  expect(JSON.stringify(at.sent)).toContain("The north one.");
  await at.close();
});

it.each([
  ["has ended", chat(asks("q1"), ends("stopped"))],
  ["waits", chat(asks("q1"))],
])(
  "#5356: a quote sent from its own box is a message while the asking run %s",
  async (_, asked) => {
    const at = await box(asked);
    const quote = at.part<{ place: QuotePlace; send(): void; full: boolean }>("full");
    // As its Send does: the quote is added and sent before the composer is drawn with it.
    await act(async () => {
      const reply = { messageId: "b1", at: 0, comment: "Is this right?" };
      addQuote(quote.place, { title: "Ada", where: null, text: "Beds first.", cut: false, reply });
      quote.send();
    });
    expect(at.sent).toMatchObject([
      { type: "sendMessage", quotes: [{ comment: "Is this right?" }] },
    ]);
    await at.close();
  },
);

it("#5356: an older run's open question doesn't keep the newest from being answered", () => {
  const later: Told[] = [
    ...[asks("q1"), ends("stopped"), person("m2", 2, { startsTurn: "u2" })],
    ["turn.began", { turnId: "u2", canSteer: true }],
    asks("q2", { turnId: "u2" }),
  ];
  const second = (transcript: Transcript) => transcript.questions[1]!.id;
  const waiting = chat(...later);
  expect(waiting.questions.map(({ status }) => status)).toEqual(["pending", "pending"]);
  const waits = composerFor(waiting, HERE);
  expect(waits).toMatchObject({ ...ANSWERS, answers: { id: second(waiting) } });
  const ended = chat(...later, ends("stopped", { turnId: "u2" }));
  const after = composerFor(ended, HERE);
  expect(after).toMatchObject({ ...ANSWERS, answers: { id: second(ended) } });
  // The newest answered, the older one stays open on its own card and takes no typed words.
  const done = chat(...later, asks("q2", { turnId: "u2", status: "answered" }));
  expect(composerFor(done, HERE).answers).toBeNull();
});

it.each<[string, Transcript, object, string]>([
  ["Option-Enter", chat(asks("q1"), ends("stopped")), { altKey: true }, "Message"],
  [
    "Start as new task",
    chat(asks("q1"), ends("stopped")),
    { shiftKey: true, metaKey: true, ctrlKey: true },
    "Message",
  ],
  ["Option-Enter while the bot waits", chat(asks("q1")), { altKey: true }, "After"],
])("#5356: words refused after %s come back as a message", async (_, asked, keys, word) => {
  const at = await box(asked);
  at.refuse(true);
  await at.type("Water the ferns.");
  expect(at.word()).toBe("Answer");
  await at.enter(keys);
  expect(types(at.sent)).not.toContain("answerQuestion");
  expect(at.sent).toHaveLength(1);
  expect(at.word()).toBe(word);
  await at.close();
});

it("#7407: a file waits for a run on another computer, in the queue and when taken back", async () => {
  const file = { id: "f1", name: "beds.pdf", type: "application/pdf", size: 12 };
  const running: Told[] = [
    ends("finished"),
    person("m2", 2, { startsTurn: "u2", worksOn: "studio" }),
    ["turn.began", { turnId: "u2", canSteer: true }],
  ];
  const waiting = (files: (typeof file)[]) =>
    chat(...running, person("m3", 3, { startsTurn: "u3", worksOn: "studio", files }));
  const at = await box(waiting([file]));
  const row = () => at.part<{ steers: boolean; onTakenBack(back: object): void }>("onTakenBack");
  expect(row().steers).toBe(false);
  await at.type("Just words");
  expect(at.word()).toBe("Now");
  await at.type("");
  await act(() =>
    row().onTakenBack({
      text: "Read this",
      attachments: [
        { id: file.id, fileName: file.name, mimeType: file.type, sizeBytes: file.size },
      ],
    }),
  );
  // A different waiting message with no files can still join, whatever is in the box.
  await at.now(waiting([]));
  expect(row().steers).toBe(true);
  expect(at.word()).toBe("After");
  await at.openMenu("After");
  expect(at.menu().map(({ label }) => label)).not.toContain("Tell it now");
  await at.closeMenu();
  await at.now(chat());
  expect(at.word()).toBe("Now");
  await at.now(chat(...running));
  await at.enter();
  expect(at.sent).toContainEqual(
    expect.objectContaining({
      type: "sendMessage",
      mode: "queue",
      attachmentIds: ["f1"],
    }),
  );
  await at.close();
});

it("#5356: a waiting message taken back to edit stays a message", async () => {
  const ended = chat(asks("q1"), ends("stopped"));
  const message = { id: "w1", text: "Water the ferns.", mode: "queue", status: "not-sent" };
  const outbox = [{ ...message, attachments: [], createdAt: 60 }] as unknown as OutgoingMessage[];
  const at = await box({ ...ended, outbox });
  const row = at.part<{ onTakenBack(back: object): void }>("onTakenBack");
  await act(async () => row.onTakenBack({ text: "Water the ferns.", attachments: [] }));
  await at.now(ended);
  expect(at.word()).toBe("Message");
  await at.enter();
  expect(at.sent).toMatchObject([{ type: "sendMessage", text: "Water the ferns." }]);
  await at.close();
});

it("#5356: a command typed by hand is sent as before once the run has ended, and a path answers", async () => {
  const at = await box(chat(asks("q1"), ends("stopped")));
  await at.type("/compact");
  expect(at.word()).toBeUndefined();
  await at.enter();
  expect(at.sent).toMatchObject([{ type: "sendMessage", text: "/compact" }]);
  at.sent.length = 0;
  await at.type("/tmp/notes");
  expect(at.word()).toBe("Answer");
  await at.enter();
  expect(types(at.sent)).toEqual(["answerQuestion"]);
  await at.close();
});

const BEDS = {
  options: [
    { id: "north", label: "North bed" },
    { id: "south", label: "South bed" },
  ],
};

it.each([
  ["waits", chat(asks("q1", BEDS))],
  ["has ended", chat(asks("q1", BEDS), ends("stopped"))],
])(
  "#9598: a letter of the card typed in the message box answers with that choice while the asking run %s",
  async (_, asked) => {
    const at = await box(asked);
    const answers: unknown[] = [];
    for (const words of ["b", "A)", "c", "b, I think"]) {
      await at.type(words);
      await at.enter();
      const [answer] = at.sent.splice(0) as { type: string; answers: Record<string, unknown[]> }[];
      expect(answer?.type).toBe("answerQuestion");
      answers.push(...Object.values(answer!.answers).flat());
    }
    expect(answers).toEqual([{ option: 1 }, { option: 0 }, "c", "b, I think"]);
    await at.close();
  },
);

it("#9598: beside a quote, a letter is a message and chooses nothing", async () => {
  const at = await box(chat(asks("q1", BEDS)));
  const quote = at.part<{ place: QuotePlace; full: boolean }>("full");
  await act(async () => {
    addQuote(quote.place, { title: "Ada", where: null, text: "Beds first.", cut: false });
  });
  await at.type("b");
  await at.enter();
  expect(at.sent).toMatchObject([
    { type: "sendMessage", text: expect.stringMatching(/Beds first\.\n\nb$/) },
  ]);
  await at.close();
});

it("#9598: beside a file, a letter is a message and chooses nothing", async () => {
  const asked = chat(asks("q1", BEDS));
  const message = { id: "w1", text: "b", mode: "queue", status: "not-sent" };
  const outbox = [{ ...message, attachments: [], createdAt: 60 }] as unknown as OutgoingMessage[];
  const at = await box({ ...asked, outbox });
  const row = at.part<{ onTakenBack(back: object): void }>("onTakenBack");
  const file = { id: "f1", fileName: "beds.pdf", mimeType: "application/pdf", sizeBytes: 12 };
  await act(async () => row.onTakenBack({ text: "b", attachments: [file] }));
  await at.now(asked);
  await at.enter();
  expect(at.sent).toMatchObject([{ type: "sendMessage", text: "b", attachmentIds: ["f1"] }]);
  await at.close();
});

it("#9598: a letter typed while an approval waits is a message and allows nothing", async () => {
  const options = [
    { id: "allow_once", label: "Allow" },
    { id: "decline", label: "Decline" },
  ];
  const unknown = [{ id: "go", label: "Go ahead" }, options[1]];
  // As an approval card, and drawn as a question for a choice its card doesn't know.
  for (const given of [options, unknown]) {
    const at = await box(chat(asks("q1", { kind: "approval", options: given })));
    for (const words of ["a", "A."]) {
      await at.type(words);
      await at.enter();
      expect(at.sent.splice(0)).toMatchObject([{ type: "sendMessage", text: words }]);
    }
    await at.close();
  }
});
