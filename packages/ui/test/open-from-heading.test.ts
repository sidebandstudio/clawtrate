// The way from a message between bots to the other bot's task (#6717): on the card's first row, the
// first thing the keyboard comes to under its heading, however long the messages are. Made-up bots.
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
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

/** The card opened, with Moss's task in the list unless `listed` says otherwise. */
async function opened(card: ReactElement, listed = true) {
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
    openTask: (botId: string, key: string) => went.push(`${botId}/${key}`),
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
    if (onToggle) onToggle({ currentTarget: { open: true } });
    else setOpen(page, true);
  });
  /** Where the keyboard stops in the card, in order: its heading first. */
  const stops = details.findAll(({ type, props }) =>
    type === "a" ? props.href !== undefined : type === "button" || type === "summary",
  );
  const ways = stops.filter((each) => each.type === "button" && words(each) === "Open in Moss");
  return { details, stops, ways, went };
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
