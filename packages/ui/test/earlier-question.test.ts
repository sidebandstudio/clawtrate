// A question an earlier run left open, beside the one the bot waits on now: which one the chat goes
// to, what its card sends and when. On the engine client's fold of the task's events and with the
// real card and message box; no engine, and the bridge is a stand-in.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Transcript,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { loadingTranscript, transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { BotRequests } from "../src/cards/BotRequests.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { pendingCards } from "../src/cards/placement.ts";
import { QuestionCardView } from "../src/cards/QuestionCard.tsx";
import { focusPending } from "../src/cards/TranscriptCards.tsx";
import { Composer } from "../src/Composer.tsx";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

type Told = [kind: string, payload: object];
const starts = (run: string, ordinal: number): Told[] => [
  [
    "message.sent",
    { messageId: `m-${run}`, role: "person", text: "Paint it.", ordinal, startsTurn: run },
  ],
  ["turn.began", { turnId: run, canSteer: true }],
];
/** The same question with the same choices, whichever run asks it. */
const asks = (run: string, more: object = {}): Told => [
  "request.changed",
  {
    ...{ turnId: run, requestId: "color", kind: "question", prompt: "Which color?" },
    options: [
      { id: "blue", label: "Blue" },
      { id: "green", label: "Green" },
    ],
    ...{ status: "open", ...more },
  },
];
const ends = (run: string): Told => ["turn.ended", { turnId: run, status: "stopped" }];
const chat = (...told: Told[]): Transcript =>
  transcriptOf(
    "t1",
    applyEvents(
      fromSnapshot({
        ...{ t: "task.snapshot", taskId: "t1", sequence: 0, earlier: false },
        task: { id: "t1", botId: "ada", title: "Shed", status: "idle", waitingFor: null },
        ...{ messages: [], turns: [], items: [], requests: [] },
      } as never),
      told.map(
        ([kind, payload], at) =>
          ({
            ...{ sequence: at + 1, eventId: `e${at}`, commandId: `c${at}`, taskId: "t1" },
            ...{ kind, payload, occurredAt: (at + 1) * 10 },
          }) as never,
      ),
    ),
    5000,
  );
const STOPPED = [...starts("one", 1), asks("one"), ends("one")];
const WORKING = [...STOPPED, ...starts("two", 2)];
const ASKED_AGAIN = [...WORKING, asks("two")];

const MAY = { canApprove: true, canAnswer: true };
const ids = (transcript: Transcript) => pendingCards(transcript, MAY).map(({ id }) => id);

it("#6447: Review goes to the question the bot waits on now, and the earlier one stays after it", () => {
  expect(ids(chat(...ASKED_AGAIN))).toEqual(["two:color", "one:color"]);
  // With nothing newer, the earlier one is still where Review goes.
  for (const told of [STOPPED, WORKING]) expect(ids(chat(...told))).toEqual(["one:color"]);
  // Two of the run that waits keep the order they were asked in.
  const both = chat(...ASKED_AGAIN, asks("two", { requestId: "size" }));
  expect(ids(both)).toEqual(["two:color", "two:size", "one:color"]);
});

const OTHERS = {
  you: { team: true, answer: false, decline: false },
  canAnswer: [{ name: "Robin", owner: true }],
};
it("#6447: Review stays off an answer someone else has to give, and goes to the earlier question", () => {
  const theirs = chat(...WORKING, asks("two", OTHERS));
  expect(ids(theirs)).toEqual(["one:color"]);
});

const CONNECTION = {
  ...initialState.connection,
  ...{ gatewayId: "e1", target: 1, connectedAt: 9 },
  ...{ status: "connected", engine: true, canAnswer: true, canOperate: true, queueSends: true },
};
const none = () => {};
type Props = {
  "aria-checked"?: boolean;
  disabled?: boolean;
  onClick(): void;
  onChange(event: unknown): void;
  onKeyDown(event: unknown): void;
};

function bridgeOn(refuses: () => string | null, transcripts: Record<string, Transcript> = {}) {
  const sent: BridgeCommand[] = [];
  const state = {
    ...initialState,
    ...{ connection: CONNECTION, transcripts },
  } as unknown as ClawtrateState;
  const invoke = async (command: BridgeCommand) => {
    if (command.type === "listArchived") return { tasks: [], more: false };
    if (command.type === "readComposerMenu") return [];
    sent.push(command);
    const why = refuses();
    if (why !== null) throw new Error(why);
    return null;
  };
  const bridge = {
    ...{ getState: () => state, subscribe: () => () => {}, info: { kind: "desktop" } },
    ...{ invoke, send: invoke },
  } as unknown as ClawtrateBridge;
  return { sent, bridge, invoke };
}

/** The card of `run`'s question, in `first`. */
async function card(run: string, first: Transcript, answerOnly = false) {
  let why: string | null = null;
  const { sent, bridge, invoke } = bridgeOn(() => why);
  const drawn = (transcript: Transcript) => {
    const value = {
      ...{ taskKey: "t1", bot: { id: "ada", name: "Ada" }, bots: [], connection: CONNECTION },
      ...{ transcript, connected: true, invoke },
      runOf: (id: string | null) => transcript.runs.find((each) => each.id === id),
    } as unknown as CardEnv;
    const asked = transcript.questions.find(({ runId }) => runId === run)!;
    const view = createElement(QuestionCardView, { card: asked, domId: "q", answerOnly });
    return createElement(BridgeProvider, {
      bridge,
      children: createElement(CardEnvContext.Provider, { value }, view),
    });
  };
  let tree!: ReturnType<typeof create>;
  await act(() => void (tree = create(drawn(first))));
  const buttons = () => tree.root.findAll((each) => each.type === "button");
  const button = (words: string) => {
    const found = buttons().find((each) => textOf(each).includes(words));
    return found?.props as unknown as Props | undefined;
  };
  return {
    sent,
    button,
    refuse: (words: string) => void (why = words),
    press: (words: string) => act(async () => button(words)!.onClick()),
    says: () => textOf(tree.root.findAll((each) => each.type === "section")[0]!),
    now: (transcript: Transcript) => act(() => tree.update(drawn(transcript))),
    close: () => act(() => tree.unmount()),
  };
}
const NEW = "Send as new message";

it("#6447: a choice on an earlier question is only marked, and goes by its own button as a new message", async () => {
  for (const [told, words] of [
    [STOPPED, "This run ended. Your answer goes as a new message."],
    [
      ASKED_AGAIN,
      "This run ended. Your answer goes as a new message and waits until the current run is done.",
    ],
  ] as const) {
    const at = await card("one", chat(...told));
    expect(at.says()).toContain(words);
    expect(at.button(NEW)?.disabled).toBe(true);
    await at.press("Blue");
    expect(at.sent).toEqual([]);
    expect(at.button("Blue")?.["aria-checked"]).toBe(true);
    await at.press(NEW);
    expect(at.sent).toMatchObject([{ type: "answerQuestion", questionId: "one:color" }]);
    expect(at.sent[0]).not.toHaveProperty("liveOnly");
    await at.close();
  }
});

it("#6447: a choice on the question the bot waits on goes at once, for that run alone", async () => {
  const at = await card("two", chat(...ASKED_AGAIN));
  expect(at.says()).not.toContain("This run ended.");
  expect(at.button(NEW)).toBeUndefined();
  await at.press("Blue");
  expect(at.sent).toMatchObject([
    { type: "answerQuestion", questionId: "two:color", liveOnly: true },
  ]);
  await at.close();
});

it("#6447: a choice the run was over for stays on its card, to send as a new message", async () => {
  const at = await card("one", chat(...starts("one", 1), asks("one")));
  at.refuse("The run that asked is over. You can still send your answer as a new message.");
  await at.press("Green");
  expect(at.sent).toHaveLength(1);
  await at.now(chat(...STOPPED));
  expect(at.says()).toContain("The run that asked is over.");
  expect(at.button("Green")?.["aria-checked"]).toBe(true);
  expect(at.button(NEW)?.disabled).toBe(false);
  await at.close();
});

it("#6447: a question answered away from its chat takes its choice at once, as before", async () => {
  const at = await card("one", chat(...STOPPED), true);
  await at.press("Blue");
  expect(at.sent).toMatchObject([{ type: "answerQuestion", questionId: "one:color" }]);
  expect(at.sent[0]).not.toHaveProperty("liveOnly");
  await at.close();
});

it.each([
  ["none are loaded", () => []],
  ["only later ones are loaded", (runs: Transcript["runs"]) => runs.slice(1)],
])(
  "#6447: a question is never said to be over by a run that isn't loaded, where %s",
  async (_, of) => {
    const all = chat(...ASKED_AGAIN);
    const some = { ...all, runs: of(all.runs) };
    const at = await card("one", some);
    expect(at.says()).not.toContain("This run ended.");
    expect(at.button(NEW)).toBeUndefined();
    await at.press("Blue");
    expect(at.sent).toMatchObject([{ type: "answerQuestion", questionId: "one:color" }]);
    expect(at.sent[0]).not.toHaveProperty("liveOnly");
    await at.close();
    // Review keeps the order they were asked in, as without the runs.
    expect(ids(some)).toEqual(["one:color", "two:color"]);
  },
);

it("#6447: a question drawn in another bot's chat goes by its own task's runs, and shows once they are loaded", async () => {
  // The chat it is drawn in knows nothing of the run that asks.
  const lead = chat(...starts("lead", 1));
  const drawnWith = async (theirs: Transcript) => {
    const { sent, bridge, invoke } = bridgeOn(() => null, { theirs });
    const value = {
      ...{ taskKey: "t1", bot: { id: "ada", name: "Ada" }, bots: [], connection: CONNECTION },
      ...{ transcript: lead, connected: true, invoke, runOf: () => undefined },
    } as unknown as CardEnv;
    const bot = { id: "bo", name: "Bo" } as ComponentProps<typeof BotRequests>["bot"];
    const children = createElement(BotRequests, { taskKey: "theirs", bot, env: value });
    let tree!: ReturnType<typeof create>;
    await act(() => void (tree = create(createElement(BridgeProvider, { bridge, children }))));
    const says = (tag: string) => tree.root.findAll(({ type }) => type === tag).map(textOf);
    return { sent, tree, says };
  };
  const loading = await drawnWith(loadingTranscript("theirs"));
  expect([loading.says("p"), loading.says("section")]).toEqual([["Loading…"], []]);
  await act(() => loading.tree.unmount());
  const { sent, tree, says } = await drawnWith(chat(...starts("one", 1), asks("one")));
  expect(says("section")).toHaveLength(1);
  expect(says("section")[0]).not.toContain("This run ended.");
  const blue = tree.root.findAll((each) => each.type === "button" && textOf(each).includes("Blue"));
  await act(async () => (blue[0]!.props as unknown as Props).onClick());
  expect(sent).toMatchObject([
    { type: "answerQuestion", key: "theirs", questionId: "one:color", liveOnly: true },
  ]);
  await act(() => tree.unmount());
});

it("#6447: words typed for the waiting question are for its run alone, and after Stop they are a new message", async () => {
  for (const [told, live] of [
    [ASKED_AGAIN, true],
    [STOPPED, undefined],
  ] as const) {
    const { sent, bridge } = bridgeOn(() => null);
    const value = { engine: true, gatewayId: "e1", tasks: [], bot: none } as never;
    const composer = createElement(Composer, {
      ...{ bot: { id: "ada", name: "Ada" }, gateway: "engine:earlier", gatewayId: "e1" },
      ...{ taskKey: "t1", transcript: chat(...told), connected: true, canAnswer: true },
      ...{ newTasks: true, notesHost: {}, quoteWrap: {}, notices: [], limits: null },
      ...{ focusRef: { current: null }, onAnnounce: none, onReview: none, onNotice: none },
      ...{ onDismissNotice: none, onClearNotices: none },
      needsYou: { kind: "question", text: "Ada asked you a question" },
    } as unknown as ComponentProps<typeof Composer>);
    let tree!: ReturnType<typeof create>;
    await act(
      () =>
        void (tree = create(
          createElement(BridgeProvider, {
            bridge,
            children: createElement(ThreadLinksContext, { value, children: composer }),
          }),
        )),
    );
    const field = () =>
      tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as Props;
    await act(() => field().onChange({ target: { value: "Blue", selectionStart: 4 } }));
    const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
    const key = { key: "Enter", nativeEvent: {}, preventDefault: none, stopPropagation: none };
    await act(async () => field().onKeyDown({ ...key, currentTarget }));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "answerQuestion" });
    expect((sent[0] as { liveOnly?: true }).liveOnly).toBe(live);
    await act(() => tree.unmount());
  }
});

it.each([
  ["longer than the chat", 900, "center"],
  ["that fits", 300, null],
])("#6447: Review shows the first choice under a question %s", (_, bottom, then) => {
  const moves: unknown[] = [];
  const focused = vi.fn();
  const box = (at: number) => () => ({ top: 0, bottom: at });
  class Part {
    parentElement = null;
    closest(): unknown {
      return null;
    }
  }
  vi.stubGlobal("Element", Part);
  const part = (more: object) => Object.assign(new Part(), more);
  const first = part({
    ...{ getBoundingClientRect: box(bottom), focus: focused },
    scrollIntoView: ({ block }: { block: string }) => moves.push(["first", block]),
  });
  const scroller = { getBoundingClientRect: box(600) };
  const element = part({
    ...{ matches: () => false, querySelector: () => first },
    closest: (selector: string) => (selector === ".transcript" ? scroller : null),
    scrollIntoView: ({ block }: { block: string }) => moves.push(["card", block]),
  });
  vi.stubGlobal("document", { getElementById: () => element });
  vi.stubGlobal("getComputedStyle", () => ({ scrollPaddingBottom: "32px" }));
  focusPending({ kind: "question", id: "two:color" });
  expect(moves).toEqual([["card", "start"], ...(then ? [["first", then]] : [])]);
  expect(focused).toHaveBeenCalledOnce();
});
