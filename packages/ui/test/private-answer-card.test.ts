// A private answer typed on its card: this device keeps nothing of it, whatever becomes of it, and
// the card says only what the engine recorded. The real card, on the engine client's fold; the
// bridge is a stand-in.
import {
  enforceState,
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { testRecord } from "../../engine/test/helpers.ts";
import type { CardEnv } from "../src/cards/context.tsx";
import { oldestPending } from "../src/cards/placement.ts";
import { act, create, setUpRailWorld, storage, textOf } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => {
  storage.clear();
  // Read by its keys too, as a browser's is.
  Object.defineProperty(globalThis.localStorage, "length", {
    configurable: true,
    get: () => storage.size,
  });
  globalThis.localStorage.key = (at) => [...storage.keys()][at] ?? null;
});

const WORDS = "stand-in-ember-thistle-640";
const UNDELIVERED = "The answer didn't reach Fern. Answer again.";
const OVER = "The answer didn't reach Fern. Fern has to ask again before you can answer.";

type Told = [kind: string, payload: object];
const Q = { turnId: "u1", requestId: "q1" };
const QUESTION = { kind: "question", prompt: "Which word?", options: [], status: "open" };
const asks = (secret = true): Told => [
  "request.changed",
  { ...Q, ...QUESTION, ...(secret && { secret }) },
];
const answered: Told = ["request.answered", { ...Q, answer: null, delivery: "sending" }];
const ends: Told = ["turn.ended", { turnId: "u1", status: "failed" }];
/** As an engine sends one when it doesn't say what became of it. */
const older: Told = ["request.answered", { ...Q, answer: { text: WORDS } }];
const came = (delivery: string, more: object = {}): Told => [
  "request.delivery",
  { ...Q, delivery, ...more },
];
const chat = (told: Told[], taskId = "t1"): Transcript =>
  transcriptOf(
    taskId,
    applyEvents(
      fromSnapshot({
        ...{ t: "task.snapshot", taskId, sequence: 0, earlier: false },
        task: { id: taskId, botId: "fern", title: "Shed", status: "idle", waitingFor: null },
        ...{ messages: [], turns: [], items: [], requests: [] },
      } as never),
      [
        [
          "message.sent",
          { messageId: "m1", role: "person", text: "Start", ordinal: 1, startsTurn: "u1" },
        ],
        ["turn.began", { turnId: "u1", canSteer: true }],
        ...told,
      ].map(
        ([kind, payload], at) =>
          ({
            ...{ sequence: at + 1, eventId: `e${at}`, commandId: `c${at}`, taskId },
            ...{ kind, payload, occurredAt: (at + 1) * 10 },
          }) as never,
      ),
    ),
    5000,
  );

/** The app as it starts: nothing in memory, and what the last one left in this device's storage. */
async function app() {
  vi.resetModules();
  const [{ BridgeProvider }, { CardEnvContext }, { QuestionCardView, UnsentAnswers }] =
    await Promise.all([
      import("../src/bridge.tsx"),
      import("../src/cards/context.tsx"),
      import("../src/cards/QuestionCard.tsx"),
    ]);
  const sent: BridgeCommand[] = [];
  let took = Promise.withResolvers<null>();
  const card = async (
    first: Transcript,
    {
      task = "t1",
      engine = "e1",
      answerOnly = false,
      recovery = false,
      othersChat = false,
      openRequests = null as string[] | null,
    } = {},
  ) => {
    const on = { gatewayId: engine, target: 1, connectedAt: 9 };
    const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
    const connection = { ...initialState.connection, ...on, ...may };
    const state = { ...initialState, connection } as unknown as ClawtrateState;
    const bridge = {
      ...{ getState: () => state, subscribe: () => () => {}, info: { kind: "desktop" } },
    } as unknown as ClawtrateBridge;
    const drawn = (transcript: Transcript) => {
      const value = {
        ...{ taskKey: task, bot: { id: "fern", name: "Fern" }, bots: [], connection, transcript },
        ...{
          transcripts: { [task]: transcript },
          othersChat,
          openRequests,
          connected: true,
          runOf: () => transcript.runs[0],
        },
        invoke: (command: BridgeCommand) => {
          sent.push(command);
          return (took = Promise.withResolvers<null>()).promise;
        },
      } as unknown as CardEnv;
      const view = recovery
        ? createElement(UnsentAnswers)
        : createElement(QuestionCardView, {
            card: transcript.questions[0]!,
            domId: "q",
            answerOnly,
          });
      return createElement(BridgeProvider, {
        bridge,
        children: createElement(CardEnvContext.Provider, { value }, view),
      });
    };
    let tree!: ReturnType<typeof create>;
    await act(() => void (tree = create(drawn(first))));
    type Drawn = {
      value: string;
      onChange(event: unknown): void;
      onKeyDown(event: unknown): void;
    };
    const those = (is: (tag: unknown) => boolean) =>
      tree.root.findAll((each) => is(each.type)).map((each) => each.props as unknown as Drawn);
    const none = () => {};
    const at = {
      field: () => tree.root.findAll((node) => node.type === "textarea")[0]!.props,
      reveals: () => tree.root.findAllByProps({ "aria-label": "Show answer" }).length,
      toggle: (name: string) =>
        act(() => {
          const button = tree.root.findAllByProps({ "aria-label": name })[0]!;
          (button.props.onClick as () => void)();
        }),
      option: () => tree.root.findAllByProps({ role: "radio" })[0]!.props,
      recovered: () => tree.root.findAllByProps({ className: "unsent-answer" }).map(textOf),
      fields: () => those((tag) => tag === "textarea").map(({ value }) => value),
      says: (words: string) =>
        tree.root.findAll((each) => typeof each.type === "string" && textOf(each).includes(words))
          .length > 0,
      now: (transcript: Transcript) => act(() => tree.update(drawn(transcript))),
      type: (value: string) =>
        act(() => those((tag) => tag === "textarea")[0]!.onChange({ target: { value } })),
      enter: () =>
        act(async () =>
          those((tag) => tag === "textarea")[0]!.onKeyDown({
            ...{ key: "Enter", nativeEvent: {}, preventDefault: none, stopPropagation: none },
          }),
        ),
      escape: (repeat = false) =>
        act(async () => {
          class Field {
            closest() {
              return { dataset: { question: first.questions[0]!.questions[0]!.id } };
            }
          }
          vi.stubGlobal("HTMLTextAreaElement", Field);
          try {
            those((tag) => tag === "section")[0]!.onKeyDown({
              key: "Escape",
              repeat,
              target: new Field(),
              nativeEvent: {},
              preventDefault: none,
              stopPropagation: none,
            });
          } finally {
            vi.unstubAllGlobals();
          }
        }),
      close: () => act(() => tree.unmount()),
    };
    return at;
  };
  const { deletedAnswers, discardAnswer } = await import("../src/cards/unsent-answers.ts");
  return {
    deletedAnswers,
    discardAnswer,
    sent,
    card,
    takes: () => act(async () => took.resolve(null)),
    fails: (name: string, words: string) =>
      act(async () => took.reject(Object.assign(new Error(words), { name }))),
  };
}
const kept = () => JSON.stringify([...storage]);

it("#7038: an empty answer reopened after a failed delivery has nothing to reveal", async () => {
  const here = await app();
  const at = await here.card(chat([asks(), answered, came("not-given", { reopened: true })]));
  expect(at.fields()).toEqual([""]);
  expect(at.reveals()).toBe(0);
  await at.type(WORDS);
  await at.toggle("Show answer");
  await at.type("");
  expect(at.reveals()).toBe(0);
  await at.type(WORDS);
  expect(at.field().style).toMatchObject({ WebkitTextSecurity: "disc" });
  expect(at.reveals()).toBe(1);
  await at.close();
});

it("#8028: the question card sends a private answer with its spaces intact", async () => {
  const here = await app();
  const at = await here.card(chat([asks()]));
  await at.type("   ");
  await at.enter();
  expect(here.sent).toEqual([]);
  const words = `  ${WORDS} `;
  await at.type(words);
  await at.enter();
  expect(here.sent).toMatchObject([{ type: "answerQuestion", answers: { answer: [words] } }]);
  await here.fails("OutcomeUnknownError", "The engine didn't confirm it.");
  expect(at.fields()).toEqual([words]);
  expect(kept()).toBe("[]");
  await at.close();
});

it("#7038: the card hides a multiline secret again on send, including when the answer comes back", async () => {
  const here = await app();
  const at = await here.card(chat([asks()]));
  const words = WORDS + "\nsecond line";
  expect(at.field()).toMatchObject({
    autoComplete: "off",
    spellCheck: false,
    autoCorrect: "off",
    autoCapitalize: "off",
    style: { WebkitTextSecurity: "disc" },
  });
  expect(at.field()["aria-describedby"]).toBeTruthy();
  expect(at.says("A screen reader may read")).toBe(true);
  await at.type(words);
  await at.toggle("Show answer");
  expect(at.field().style).toBeUndefined();
  expect(at.field().spellCheck).toBe(false);
  await at.toggle("Hide answer");
  expect(at.field().style).toMatchObject({ WebkitTextSecurity: "disc" });
  await at.toggle("Show answer");
  await at.enter();
  expect(here.sent).toMatchObject([{ type: "answerQuestion", answers: { answer: [words] } }]);
  expect(at.field().style).toMatchObject({ WebkitTextSecurity: "disc" });
  await here.fails("OutcomeUnknownError", "The engine didn't confirm it.");
  expect(at.fields()).toEqual([words]);
  expect(at.field().style).toMatchObject({ WebkitTextSecurity: "disc" });
  await at.close();
  const plain = await here.card(chat([asks(false)], "t2"), { task: "t2" });
  expect(plain.field().style).toBeUndefined();
  expect(plain.field().spellCheck).toBeUndefined();
  expect(plain.says("A screen reader may read")).toBe(false);
  await plain.close();
});

it("#7284: an answer stays masked when the same question returns without its secret mark", async () => {
  const here = await app();
  const at = await here.card(chat([asks()]));
  await at.type(WORDS);
  await at.toggle("Show answer");
  await at.now(chat([asks(false)]));
  expect(at.fields()).toEqual([WORDS]);
  expect(at.field().style).toMatchObject({ WebkitTextSecurity: "disc" });
  await at.type(WORDS + " more");
  expect(at.field().style).toMatchObject({ WebkitTextSecurity: "disc" });
  await at.enter();
  await here.takes();
  expect(at.field().style).toMatchObject({ WebkitTextSecurity: "disc" });
  expect(kept()).toBe("[]");
  await at.close();
});

it("#8105: a slow receipt leaves words typed after reopening the same question", async () => {
  const here = await app();
  const pending = chat([asks(false)]);
  const first = await here.card(pending, { answerOnly: true });
  await first.type("By the pond");
  await first.enter();
  await first.close();
  const reopened = await here.card(pending);
  await reopened.type("Beyond the garden gate");
  await here.takes();
  await reopened.close();
  expect(here.sent).toMatchObject([
    { type: "answerQuestion", answers: { answer: ["By the pond"] } },
  ]);
  expect(kept()).toContain("Beyond the garden gate");
  expect(kept()).not.toContain("By the pond");
});

it("#7284: a settled question in a Brief or embedded request leaves the unsent answer for its chat", async () => {
  const here = await app();
  // Both views draw the same answer-only card with the source task's key.
  const at = await here.card(chat([asks(false)]), { answerOnly: true });
  await at.type("By the pond");
  await at.now(
    chat([asks(false), ["request.answered", { ...Q, answer: { text: "In the shed" } }]]),
  );
  expect(at.says("In the shed")).toBe(true);
  await at.close();
  expect(kept()).toContain("By the pond");
});

it("#7038: a different question in the same card never shows the previous secret", async () => {
  const here = await app();
  const at = await here.card(chat([asks()]));
  await at.type(WORDS);
  await at.toggle("Show answer");
  await at.now(chat([["request.changed", { ...Q, ...QUESTION, requestId: "q2" }]]));
  expect(at.fields()).toEqual([""]);
  expect(at.field().style).toBeUndefined();
  await at.close();
});

it("#7038: a browser without a text mask hides the field contents until Show answer", async () => {
  vi.stubGlobal("CSS", { supports: () => false });
  try {
    const here = await app();
    const at = await here.card(chat([asks()]));
    await at.type(WORDS);
    expect(at.field().style).toMatchObject({ opacity: 0 });
    await at.toggle("Show answer");
    expect(at.field().style).toBeUndefined();
    expect(at.fields()).toEqual([WORDS]);
    vi.stubGlobal("CSS", {
      supports: (name: string, value: string) =>
        name === "-webkit-text-security" && value === "disc",
    });
    await at.toggle("Hide answer");
    expect(at.field().style).toEqual({ WebkitTextSecurity: "disc" });
    await at.close();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("#6447: a private answer typed on its card is never in this device's storage, whatever becomes of it, and an ordinary one is while it waits", async () => {
  const here = await app();
  const at = await here.card(chat([asks()]));
  await at.type(WORDS);
  expect(kept()).toBe("[]");
  await at.enter();
  expect(here.sent).toMatchObject([{ type: "answerQuestion", answers: { answer: [WORDS] } }]);
  expect(kept()).toBe("[]");
  // Not confirmed: the words are on the card still, for the person to send, and nowhere else.
  await here.fails(
    "OutcomeUnknownError",
    "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
  );
  expect([at.fields(), kept(), here.sent.length]).toEqual([[WORDS], "[]", 1]);
  await at.enter();
  await here.takes();
  await at.now(chat([asks(), answered]));
  expect([at.fields(), at.says("Sending your answer…"), kept()]).toEqual([[], true, "[]"]);
  await at.now(chat([asks(), answered, came("given")]));
  expect([at.fields(), at.says("You answered"), kept()]).toEqual([[], true, "[]"]);
  await at.close();

  const plain = await here.card(chat([asks(false)], "t2"), { task: "t2" });
  await plain.type("Plain words");
  expect(kept()).toContain("Plain words");
  await plain.close();
});

it("#5890: own words the engine refuses stay in the card's field with the reason, and a question that takes only its choices has no field", async () => {
  const reason = "This question takes only the answers it offers. Pick one of them.";
  const here = await app();
  // As an app from before the mark draws it.
  const at = await here.card(chat([asks(false)]));
  await at.type("Coast path");
  await at.enter();
  await here.fails("Error", reason);
  expect([at.fields(), at.says(reason), here.sent.length]).toEqual([["Coast path"], true, 1]);
  expect(kept()).toContain("Coast path");
  await at.close();

  const options = [{ id: "lake", label: "Lake loop" }];
  const request = { ...Q, ...QUESTION, options, optionsOnly: true };
  const closed = await here.card(chat([["request.changed", request]], "t2"), { task: "t2" });
  expect([closed.fields(), closed.says("Lake loop")]).toEqual([[], true]);
  await closed.close();
});

it("#6447: an app opened again finds a private question open and its field empty, and says the answer never arrived only where the engine does", async () => {
  const before = await app();
  const typed = await before.card(chat([asks()]));
  await typed.type(WORDS);
  await typed.enter();
  await typed.close();
  const lost = came("not-given", { reopened: true });
  for (const [told, fields, says] of [
    [[asks()], [""], null],
    [[asks(), answered, lost], [""], UNDELIVERED],
    [[asks(), answered, lost, ends], [], OVER],
    [[asks(), answered, came("unsure")], [], "Your answer may not have arrived."],
  ] as const) {
    const back = await app();
    const at = await back.card(chat([...told]));
    const spoken = [UNDELIVERED, OVER, "Your answer may not have arrived."].filter((each) =>
      at.says(each),
    );
    expect([at.fields(), spoken, kept()]).toEqual([fields, says === null ? [] : [says], "[]"]);
    expect(back.sent).toEqual([]);
    await at.close();
  }
});

it("#6447: words typed for a private question whose run ends are kept nowhere, and are gone from its card", async () => {
  const here = await app();
  const at = await here.card(chat([asks()]));
  await at.type(WORDS);
  await at.now(chat([asks(), ends]));
  expect([at.fields(), kept(), here.sent]).toEqual([[], "[]", []]);
  expect(at.says("This run ended. Fern has to ask again before you can answer.")).toBe(true);
  await at.close();
  // The same page, with the card drawn anew as it was while the run went: nothing held them.
  const again = await here.card(chat([asks()]));
  expect(again.fields()).toEqual([""]);
  await again.close();
});

it("#6447: with an engine that doesn't say what became of a private answer, nothing here says so or that it isn't kept", async () => {
  const { withOpenQuestions } = await import("../src/live.ts");
  const told = chat([asks(), older]);
  expect(withOpenQuestions(told, true, true).questions).toEqual([]);
  const at = await (await app()).card(told);
  for (const words of ["You answered", "Sending your answer…", "may not have arrived", "kept"])
    expect(at.says(words)).toBe(false);
  await at.close();
});

it("#6447: from the engine's record through the state's bounds to the card, what became of a private answer arrives and its words never do", async () => {
  const { withOpenQuestions } = await import("../src/live.ts");
  const record = testRecord();
  let ids = 0;
  const run = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `c-${(ids += 1)}`, kind, payload, at: 1000 + ids }).events;
  const taskId = String(run("task.create", { botId: "bot-1" })[0]!.taskId);
  const told = [...run("message.send", { taskId, text: "Start" })];
  const turnId = String(told[0]!.payload.startsTurn);
  const which = { turnId, requestId: "q1" };
  told.push(...run("turn.begin", { turnId, canSteer: false }));
  told.push(...run("turn.request", { ...which, ...QUESTION, secret: true }));
  const empty = fromSnapshot({
    ...{ t: "task.snapshot", taskId, sequence: 0, earlier: false },
    task: { id: taskId, botId: "fern", title: "Shed", status: "idle", waitingFor: null },
    ...{ messages: [], turns: [], items: [], requests: [] },
  } as never);
  const bounded = () => {
    const transcript = transcriptOf(taskId, applyEvents(empty, told as never), 5000);
    const state = { ...initialState, transcripts: { [taskId]: transcript } };
    return withOpenQuestions(enforceState(state).transcripts[taskId]!, true, true);
  };
  const back = await app();
  const at = await back.card(bounded());
  expect(at.fields()).toEqual([""]);

  // Lost, and asked again. Then given.
  const answer = () => told.push(...run("request.answer", { ...which, answer: { text: WORDS } }));
  answer();
  await at.now(bounded());
  expect([at.fields(), at.says("Sending your answer…")]).toEqual([[], true]);
  told.push(...run("request.forward", { ...which, stillAsks: true }));
  await at.now(bounded());
  expect([at.fields(), at.says(UNDELIVERED)]).toEqual([[""], true]);
  answer();
  told.push(...run("request.delivered", { turnId, requestIds: ["q1"], delivery: "given" }));
  await at.now(bounded());
  const { questions, items } = bounded();
  const { answeredAt } = record.view((state) => state.request(turnId, "q1"))!;
  expect(answeredAt).toEqual(expect.any(Number));
  expect(questions).toMatchObject([
    { status: "answered", delivery: "given", answeredAt, answers: null },
  ]);
  expect([at.fields(), at.says("You answered")]).toEqual([[], true]);
  expect(items.filter((item) => item.role === "user")).toHaveLength(1);
  expect(JSON.stringify([told, bounded()])).not.toContain(WORDS);
  await at.close();
});

it("#6447: nothing in a chat sends the person to a private question whose run is over, and an ordinary one still waits", () => {
  const may = { canApprove: true, canAnswer: true };
  const waits = { kind: "question", id: "u1:q1" };
  expect(oldestPending(chat([asks()]), may)).toEqual(waits);
  expect(oldestPending(chat([asks(), ends]), may)).toBeNull();
  expect(oldestPending(chat([asks(false), ends]), may)).toEqual(waits);
});

it("#7157: holding Escape clears a draft but only a new press skips the question", async () => {
  const here = await app();
  const at = await here.card(chat([asks(false)]));
  await at.type("By the pond");
  await at.escape();
  expect(at.fields()).toEqual([""]);
  await at.escape(true);
  expect(here.sent).toEqual([]);
  await at.escape();
  expect(here.sent).toMatchObject([{ type: "dismissQuestion", questionId: "u1:q1" }]);
  await here.takes();
  await at.close();
});

it("#7157: Escape while an answer is on its way leaves the words to try again", async () => {
  const here = await app();
  const at = await here.card(chat([asks(false)]));
  await at.type("By the gate");
  await at.enter();
  await at.escape();
  await here.fails("Error", "Couldn't send.");
  expect(at.fields()).toEqual(["By the gate"]);
  expect(here.sent).toMatchObject([{ type: "answerQuestion" }]);
  await at.close();
});

it.each(["normal", "full", "same window"])(
  "#7519: different answers survive reopening without sending unseen words (%s)",
  async (mode) => {
    const transcript = chat([asks(false)]);
    const card = transcript.questions[0]!;
    const item = card.questions[0]!;
    const questions = [
      { ...item, id: "where" },
      {
        ...item,
        id: "when",
        options: [{ index: 0, label: "Monday", description: null, value: null }],
      },
    ];
    const both = { ...transcript, questions: [{ ...card, questions }] };
    const first = await app();
    const a = await first.card(both);
    const second = await app();
    const b = await second.card(both);
    const full =
      mode === "normal"
        ? null
        : vi.spyOn(localStorage, "setItem").mockImplementation(() => {
            throw new Error("Full");
          });
    try {
      await a.type("Park");
    } finally {
      full?.mockRestore();
    }
    if (mode === "same window") {
      await act(() => (a.option().onClick as () => void)());
    } else {
      await act(() => (b.option().onClick as () => void)());
      expect(b.fields()[0]).toBe("");
      expect(a.option()["aria-checked"]).toBe(false);
      await a.type("Garden");
    }
    await a.close();
    await b.close();
    expect([...first.sent, ...second.sent]).toEqual([]);
    const again = await (await app()).card(both);
    expect(again.fields()[0]).toBe(mode === "same window" ? "Park" : "Garden");
    expect(again.option()["aria-checked"]).toBe(true);
    await again.type("");
    await again.close();
    const cleared = await (await app()).card(both);
    expect(cleared.fields()[0]).toBe("");
    expect(cleared.option()["aria-checked"]).toBe(true);
    await cleared.close();
  },
);

it("#7519: one private question keeps the entire card in its own window", async () => {
  const transcript = chat([asks(false)]);
  const question = transcript.questions[0]!;
  const item = question.questions[0]!;
  const questions = [item, { ...item, id: "other", secret: true as const }];
  const both = { ...transcript, questions: [{ ...question, questions }] };
  const a = await (await app()).card(both);
  await a.type("Garden");
  expect(kept()).not.toContain("Garden");
  // A later copy of the question may no longer carry the private mark.
  await a.now({
    ...transcript,
    questions: [{ ...question, questions: [item, { ...item, id: "other" }] }],
  });
  await a.type("Garden path");
  expect(kept()).not.toContain("Garden");
  const b = await (await app()).card(both);
  expect(b.fields()[0]).toBe("");
  await b.close();
  await a.close();
});

it("#8375: a question opened again shows the answer typed in another window since", async () => {
  const transcript = chat([asks(false)]);
  const [first, second] = [await app(), await app()];
  const a = await first.card(transcript);
  expect(a.fields()).toEqual([""]);
  await a.close();
  const b = await second.card(transcript);
  await b.type("Thursday morning");
  await b.close();
  const again = await first.card(transcript);
  expect(again.fields()).toEqual(["Thursday morning"]);
  await again.type("Friday");
  await again.close();
  const last = await second.card(transcript);
  expect(last.fields()).toEqual(["Friday"]);
  await last.close();
});

it("#7949: an answer typed here shows once its question closed on a page that isn't loaded, and once when it is", async () => {
  const at = await (await app()).card(chat([asks(false)]));
  await at.type("By the pond");
  await at.close();
  // Left before it closed, and opened again with that part of the chat not loaded.
  const again = await app();
  const latest = chat([]);
  // Still open, or the list of chats doesn't say every one.
  for (const openRequests of [["u1:q1"], null]) {
    const open = await again.card(latest, { recovery: true, openRequests });
    expect(open.recovered()).toEqual([]);
    await open.close();
  }
  for (const other of [{ task: "t2" }, { engine: "e2" }, { othersChat: true }]) {
    const elsewhere = await again.card(latest, { recovery: true, openRequests: [], ...other });
    expect(elsewhere.recovered()).toEqual([]);
    await elsewhere.close();
  }
  const page = await again.card(latest, { recovery: true, openRequests: [] });
  expect(page.recovered()).toEqual(["By the pond"]);
  expect(page.says("That question has closed.")).toBe(true);
  // Nothing here says that they never went.
  expect(page.says("Your unsent answer")).toBe(false);
  await page.now(
    chat([asks(false), ["request.answered", { ...Q, answer: { text: "In the shed" } }]]),
  );
  expect(page.recovered()).toEqual(["By the pond"]);
  expect(page.says("Your unsent answer")).toBe(true);
  await page.close();
});

it("#7949: words the bot has aren't offered once the older page shows its answer, nor hidden ones at all", async () => {
  const here = await app();
  const at = await here.card(chat([asks(false)]));
  await at.type(WORDS);
  await at.close();
  const page = await here.card(chat([]), { recovery: true, openRequests: [] });
  expect(page.recovered()).toEqual([WORDS]);
  await page.now(chat([asks(false), older]));
  expect(page.recovered()).toEqual([]);
  expect(kept()).toBe("[]");
  await page.close();
  const secret = await here.card(chat([asks()], "t2"), { task: "t2" });
  await secret.type("Hidden words");
  await secret.close();
  const hidden = await here.card(chat([], "t2"), {
    ...{ task: "t2", recovery: true, openRequests: [] },
  });
  expect(hidden.recovered()).toEqual([]);
  await hidden.close();
});

it("#7949: a receipt that arrives after the question closes leaves no answer to recover", async () => {
  const here = await app();
  const at = await here.card(chat([asks(false)]));
  await at.type("By the pond");
  await at.enter();
  await at.close();
  const closed = await here.card(chat([asks(false), older]), { recovery: true });
  expect(closed.recovered()).toEqual([]);
  await here.takes();
  expect(closed.recovered()).toEqual([]);
  await closed.close();
  expect(kept()).not.toContain("By the pond");
});

const home = "engine:e1|t1";

it.each(["discarded", "received by the bot"])(
  "#7949: a second window stops offering an answer in a deleted chat once it is %s",
  async (outcome) => {
    const first = await app();
    const at = await first.card(chat([asks(false)]));
    await at.type("By the pond");
    const second = await app();
    // Both windows have their own copy in memory before storage changes.
    expect(second.deletedAnswers(home).map(({ words }) => words)).toEqual(["By the pond"]);
    if (outcome === "discarded") {
      await at.close();
      const [answer] = first.deletedAnswers(home);
      first.discardAnswer(answer!);
    } else {
      await at.enter();
      expect(first.sent).toMatchObject([
        { type: "answerQuestion", answers: { answer: ["By the pond"] } },
      ]);
      await first.takes();
      await at.close();
    }
    expect(kept()).toBe("[]");
    expect(second.deletedAnswers(home)).toEqual([]);
  },
);

it("#7949: Discard doesn't put another window's different answer in the place of the one it took", async () => {
  const first = await app();
  const at = await first.card(chat([asks(false)]));
  await at.type("By the pond");
  await at.close();
  const second = await app();
  const other = await second.card(chat([asks(false)]));
  await other.type("Near the gate");
  await other.close();
  const words = (window: typeof first) => window.deletedAnswers(home).map((each) => each.words);
  expect(words(first)).toEqual(["By the pond"]);
  first.discardAnswer(first.deletedAnswers(home)[0]!);
  expect(words(first)).toEqual([]);
  for (const window of [second, await app()]) expect(words(window)).toEqual(["Near the gate"]);
});

it("#7949: a deleted chat still offers an answer that only this window could keep", async () => {
  const first = await app();
  const at = await first.card(chat([asks(false)]));
  const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  try {
    await at.type("By the pond");
  } finally {
    full.mockRestore();
  }
  await at.close();
  expect(kept()).toBe("[]");
  expect((await app()).deletedAnswers(home)).toEqual([]);
  expect(first.deletedAnswers(home).map(({ words }) => words)).toEqual(["By the pond"]);
});

it("#7949: Discard takes the words it was shown with, never newer ones", async () => {
  const here = await app();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const at = await here.card(chat([asks(false)]));
    await at.type("By the pond");
    const [first] = here.deletedAnswers(home);
    clock.mockReturnValue(now + 1);
    await at.type("Near the gate");
    await at.close();
    here.discardAnswer(first!);
    expect(here.deletedAnswers(home).map(({ words }) => words)).toEqual(["Near the gate"]);
    here.discardAnswer(here.deletedAnswers(home)[0]!);
    expect(kept()).toBe("[]");
  } finally {
    clock.mockRestore();
  }
});
