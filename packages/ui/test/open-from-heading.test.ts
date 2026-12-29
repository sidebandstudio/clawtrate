// The way from a message between bots to the other bot's task (#6717): on the card's first row, the
// first thing the keyboard comes to under its heading, however long the messages are. Beside the folded
// line once that bot replied (#6763). There, the message is placed by its height as drawn (#4887). Made-up
// bots.
import {
  emptyActivity,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { HandedCard } from "../src/cards/HandedCard.tsx";
import {
  BotMessageCardView,
  goBack,
  IncomingLine,
  ReceivedCardView,
  takeArrival,
  takeReturnPoint,
} from "../src/cards/MessagedCard.tsx";
import { CardScope } from "../src/cards/TranscriptCards.tsx";
import {
  act,
  create,
  setOpen,
  setUpOpenWatch,
  setUpRailWorld,
  type Instance,
} from "./rail-harness.ts";

setUpRailWorld();
setUpOpenWatch();
beforeAll(() => void vi.stubGlobal("HTMLDetailsElement", class {}));
afterAll(() => vi.unstubAllGlobals());

const AT = 1_795_000_000_000;
const HERE = "lark-task";
const THEIRS = "moss-task";
const [LARK, MOSS] = ["Lark", "Moss"].map((name) => ({ id: name.toLowerCase(), name })) as Bot[];
/** Several screens, with a link on each line for the keyboard to stop at. */
const long = (what: string) =>
  Array.from({ length: 300 }, (_, n) => `- ${what} [${n}](https://harbour.example/${n})`).join(
    "\n",
  );
const [ASK, REPLY] = [long("Count shelf"), long("Counted shelf")];

const read = { state: "available" as const, raw: null, load: () => {} };
const call = { stepId: "s1", runId: "r1", state: "replied", requestedAt: AT, resultAt: AT };
/** What Lark sent Moss and what came back, with the run the message started there. */
const sent = (over: object = {}) =>
  createElement(BotMessageCardView, {
    card: {
      ...{ ...call, id: "tool:c1", engine: true, text: ASK, reply: { text: REPLY } },
      recipient: {
        id: "moss",
        agentId: "moss",
        name: "Moss",
        sessionKey: THEIRS,
        source: "result",
      },
      ...{ recipientRunId: "moss-run", ...over },
    } as never,
    read,
  });
const item = {
  ...{ id: "m1", blocks: [{ kind: "text", text: ASK }], timestamp: AT },
  handedTo: { ...{ botId: "moss", taskKey: THEIRS }, answer: { messageId: "a1", at: AT } },
} as unknown as TranscriptItem;
/** A person's own message to Moss, in Lark's chat. */
const handed = createElement(HandedCard, { item, handed: { ...item.handedTo!, state: "open" } });
const reply = {
  ...{ itemId: "i1", text: REPLY, senderAgentId: "moss", timestamp: AT },
  sourceSessionKey: THEIRS,
} as never;
/** Moss's reply as a message of its own, and one that started no run. */
const received = createElement(ReceivedCardView, {
  message: reply,
  run: { id: "r2", state: "completed", steps: [] } as never,
});
const incoming = createElement(IncomingLine, { message: reply });

/** All the words `node` shows, its Markdown's too. */
const words = (node: Instance | string): string =>
  typeof node === "string"
    ? node
    : (node as Instance & { children: Array<Instance | string> }).children.map(words).join("");

/** The card opened, or `folded`, with Moss's task in the list unless `listed` says otherwise. */
async function opened(card: ReactElement, listed = true, folded = false) {
  const went: string[] = [];
  const state = {
    ...initialState,
    connection: { ...initialState.connection, status: "connected", engine: true },
    bots: [LARK, MOSS],
    tasksByBot: { moss: listed ? [{ key: THEIRS, botId: "moss", status: "idle" }] : [] },
  } as unknown as ClawtrateState;
  const answer = { items: [{ id: "a1", blocks: [{ kind: "text", text: REPLY }] }], runs: [] };
  const env = {
    ...{ taskKey: HERE, bot: LARK, bots: state.bots, connection: state.connection },
    transcript: { items: [], runs: [], approvals: [], questions: [] },
    ...{ runOf: () => undefined, transcripts: { [HERE]: answer } },
    openTask: (botId: string, key: string, answer?: { messageId: string }) =>
      went.push(answer ? `${botId}/${key}#${answer.messageId}` : `${botId}/${key}`),
  } as unknown as CardEnv;
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async () => ({ status: "unsupported" }),
  } as unknown as ClawtrateBridge;
  const page = { focus: () => {}, querySelector: () => null, contains: () => false };
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(CardEnvContext.Provider, { value: env, children: card }),
      }),
      { createNodeMock: ({ type }: { type: unknown }) => (type === "details" ? page : null) },
    );
  });
  const details = tree.root.findAll(({ type }) => type === "details")[0]!;
  await act(async () => {
    const onToggle = details.props.onToggle as ((event: unknown) => void) | undefined;
    if (onToggle) onToggle({ currentTarget: { open: !folded } });
    else setOpen(page, !folded);
  });
  /** Where the keyboard stops in the card, in order: its heading first. */
  const stops = details.findAll(({ type, props }) =>
    type === "a" ? props.href !== undefined : type === "button" || type === "summary",
  );
  const waysIn = (from: Instance) =>
    from.findAll((each) => each.type === "button" && words(each) === "Open in Moss");
  const ways = waysIn(details);
  /** Outside what the card opens to: what a folded one offers. */
  const beside = waysIn(tree.root).filter((each) => !ways.includes(each));
  return { details, stops, ways, beside, went };
}
const press = (button: Instance) =>
  act(async () =>
    (button.props.onClick as (event: object) => void)({ currentTarget: { closest: () => null } }),
  );

const CARDS: [string, ReactElement][] = [
  ["a bot's message with its reply", sent()],
  ["a person's message with the bot's reply", handed],
  ["a bot's reply as a message of its own", received],
  ["a bot's reply that started no run", incoming],
];
for (const [name, card] of CARDS)
  it(`#6717: in ${name}, the other bot's task is one key after the heading, before several screens of words`, async () => {
    const { details, stops, ways } = await opened(card);
    // The words are all there, each link a stop of its own.
    expect(words(details).includes("Counted shelf")).toBe(true);
    expect(stops.length).toBeGreaterThan(300);
    expect(stops[0]!.type).toBe("summary");
    expect(ways).toHaveLength(1);
    expect(stops.indexOf(ways[0]!)).toBe(1);
  });

it("#6717: from there it opens the very run the message started, and the way back is to this card", async () => {
  const { ways, went } = await opened(sent());
  await press(ways[0]!);
  expect(went).toEqual([`moss/${THEIRS}`]);
  expect(takeArrival("another-task")).toBeNull();
  expect(takeArrival(THEIRS)).toBe("moss-run");
  const back: string[] = [];
  expect(goBack(THEIRS, (botId, key) => back.push(`${botId}/${key}`))).toBe(true);
  expect(back).toEqual([`lark/${HERE}`]);
  expect(takeReturnPoint(HERE)?.domId).toMatch(/c1/u);

  const person = await opened(handed);
  await press(person.ways[0]!);
  expect(person.went).toEqual([`moss/${THEIRS}`]);
  expect(takeReturnPoint(HERE)?.domId).toBe("card-handed-m1");
});

it("#6717: a task that is gone, archived or not in this person's list keeps the words and offers no way there", async () => {
  const cards: [ReactElement, boolean][] = [
    ...["gone", "archived", "unlisted"].map((unavailable): [ReactElement, boolean] => [
      sent({ unavailable }),
      true,
    ]),
    [handed, false],
  ];
  for (const [card, listed] of cards) {
    const { details, ways } = await opened(card, listed);
    expect(words(details).includes("Counted shelf")).toBe(true);
    expect(ways).toEqual([]);
  }
});

const REPLIED: [string, ReactElement, RegExp, string | null][] = [
  ["a bot's message", sent(), /c1/u, "moss-run"],
  ["a person's message", handed, /^card-handed-m1$/u, null],
];
for (const [name, card, from, run] of REPLIED)
  it(`#6763: ${name} that was answered opens the other bot's task from its folded line, and the way back is to this card`, async () => {
    const { details, beside, went } = await opened(card, true, true);
    expect(details.props.open).toBe(false);
    expect(words(details.findAll(({ type }) => type === "summary")[0]!)).toContain("Replied");
    expect(beside).toHaveLength(1);
    await press(beside[0]!);
    expect(went).toEqual([`moss/${THEIRS}`]);
    expect(takeArrival(THEIRS)).toBe(run);
    const back: string[] = [];
    expect(goBack(THEIRS, (botId, key) => back.push(`${botId}/${key}`))).toBe(true);
    expect(back).toEqual([`lark/${HERE}`]);
    expect(takeReturnPoint(HERE)?.domId).toMatch(from);
    // Opened, the way there is in the card alone.
    const unfolded = await opened(card);
    expect(unfolded.ways).toHaveLength(1);
    expect(unfolded.beside).toEqual([]);
  });

it("#6763: a folded line offers no way to a task that can't be opened, or before a person's message is answered", async () => {
  for (const unavailable of ["gone", "archived", "unlisted"])
    expect((await opened(sent({ unavailable }), true, true)).beside).toEqual([]);
  // No run to arrive at: the opened card alone has the task.
  expect((await opened(sent({ recipientRunId: null }), true, true)).beside).toEqual([]);
  expect((await opened(handed, false, true)).beside).toEqual([]);
  const { answer: _, ...unanswered } = item.handedTo!;
  const working = createElement(HandedCard, { item, handed: { ...unanswered, state: "open" } });
  expect((await opened(working, true, true)).beside).toEqual([]);
});

it("#6802: a person's message opens the very answer in the other bot's task, folded and opened, by its id there and never this chat's copy", async () => {
  const at = (theirId?: string) =>
    createElement(HandedCard, {
      item,
      handed: {
        ...item.handedTo!,
        state: "open",
        answer: { ...item.handedTo!.answer!, ...(theirId && { theirId }) },
      },
    });
  for (const folded of [true, false]) {
    const { beside, ways, went } = await opened(at("j2"), true, folded);
    await press((folded ? beside : ways)[0]!);
    expect(went).toEqual([`moss/${THEIRS}#j2`]);
    expect(takeReturnPoint(HERE)?.domId).toBe("card-handed-m1");
    // From an engine that doesn't say which it was, the task alone: nothing is guessed.
    const older = await opened(at(), true, folded);
    await press((folded ? older.beside : older.ways)[0]!);
    expect(older.went).toEqual([`moss/${THEIRS}`]);
    // One that isn't in this person's list stays closed to them, however well it is named.
    const closed = await opened(at("j2"), false, folded);
    expect([...closed.beside, ...closed.ways]).toEqual([]);
  }
});

/** What a message takes up as it is written, before it is drawn, in a chat 600 high. */
const WRITTEN = 300;
for (const [what, drawn, block] of [
  ["a long one shows its line, at the top", 2400, "start"],
  ["a short one is in the middle", 400, "center"],
] as const)
  it(`#4887: the message opened in the other bot's task is placed as it is drawn, not as it is written: ${what}`, async () => {
    const { ways } = await opened(sent());
    await press(ways[0]!);
    const did: unknown[] = [];
    let height = WRITTEN;
    const chat = { clientHeight: 600, addEventListener() {}, removeEventListener() {} };
    const line = {
      ...{ open: false, parentElement: null, setAttribute() {}, removeAttribute() {} },
      // Opened, its Markdown is read and drawn.
      dispatchEvent: ({ type }: Event) => type === "toggle" && (height = drawn) > 0,
      getBoundingClientRect: () => ({ height }),
      closest: (selector: string) => (selector === ".transcript" ? chat : null),
      scrollIntoView: (to: { block: unknown }) => void did.push(to.block),
      querySelector: () => ({ focus: () => void did.push("focus") }),
    };
    for (const name of ["Element", "HTMLDetailsElement"]) vi.stubGlobal(name, class {});
    vi.stubGlobal("CSS", { escape: (text: string) => text });
    vi.spyOn(document, "querySelector").mockImplementation((selector) =>
      selector.includes("moss-run") ? (line as never) : null,
    );
    const bridge = {
      getState: () => initialState,
      subscribe: () => () => {},
      invoke: () => new Promise(() => {}),
    } as unknown as ClawtrateBridge;
    try {
      await act(async () => {
        create(
          createElement(BridgeProvider, {
            bridge,
            children: createElement(CardScope, {
              taskKey: THEIRS,
              transcript: {
                ...emptyActivity,
                ...{ linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: THEIRS },
                ...{ status: "ready", items: [], error: null, hasMore: false, live: null },
              } as unknown as Transcript,
              children: null,
            }),
          }),
        );
      });
      expect(line.open).toBe(true);
      expect(did).toEqual([block, "focus"]);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
