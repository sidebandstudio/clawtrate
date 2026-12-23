// A bot's message once it is opened (#4887): drawn as a reply in the chat is, in every card and view
// that shows one, and read as Markdown only then. A person's own words stay as they typed them.
import { initialState, type Bot, type ClawtrateBridge, type TranscriptItem } from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { HandedCard } from "../src/cards/HandedCard.tsx";
import {
  BotMessageCardView,
  IncomingLine,
  ReceivedCardView,
  T3CodeCardView,
} from "../src/cards/MessagedCard.tsx";
import { BriefTurn } from "../src/StartedBy.tsx";
import { ExchangePage } from "../src/work/ExchangePage.tsx";
import { act, create, setUpRailWorld, type Instance, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
beforeAll(() => void vi.stubGlobal("HTMLDetailsElement", class {}));
afterAll(() => vi.unstubAllGlobals());

const T0 = 1_795_000_000_000;
const HERE = "pip-task";
const THEIRS = "june-task";
const SENT =
  "**Check** the [lock times](https://harbour.example/locks).\n\n- north gate\n- south gate\n\n![map](https://harbour.example/map.png) <img src=x>";

const BOTS = ["pip", "june"].map(
  (id) => ({ id, name: id === "pip" ? "Pip" : "June", role: "", status: "idle" }) as never,
) as Bot[];
const state = {
  ...initialState,
  connection: { ...initialState.connection, status: "connected", engine: true, gatewayId: "g" },
  bots: BOTS,
};
const SAID = BOTS.map(({ id }) => ({
  id,
  botId: id,
  text: SENT,
  taskKey: THEIRS,
  at: T0,
  files: [],
}));
const bridge = {
  getState: () => state,
  subscribe: () => () => {},
  send: async () => {},
  invoke: async () => ({ status: "page", asked: 1, earlier: null, messages: SAID }),
} as unknown as ClawtrateBridge;

const answered = { items: [{ id: "a1", blocks: [{ kind: "text", text: SENT }] }], runs: [] };
const env = {
  ...{ taskKey: HERE, bot: BOTS[0], bots: BOTS, connection: state.connection, connected: true },
  transcript: { items: [], runs: [], approvals: [], questions: [] },
  ...{ runOf: () => undefined, transcripts: { [HERE]: answered }, openTask: null },
} as unknown as CardEnv;
const read = { state: "available" as const, raw: null, load: () => {} };

const within = (element: ReactElement) =>
  createElement(BridgeProvider, {
    bridge,
    children: createElement(CardEnvContext.Provider, { value: env, children: element }),
  });

async function drawn(element: ReactElement): Promise<Renderer> {
  let tree!: Renderer;
  await act(async () => {
    tree = create(within(element), {
      createNodeMock: () => ({ focus: () => {}, querySelector: () => null, contains: () => false }),
    });
  });
  return tree;
}
/** The card as the browser opens or closes it. */
const toggle = (tree: Renderer, open: boolean) =>
  act(async () => {
    const card = tree.root.findAll((node) => node.type === "details")[0]!;
    (card.props.onToggle as (event: unknown) => void)({
      currentTarget: { open, contains: () => false },
    });
  });
const all = (tree: Renderer, type: string) => tree.root.findAll((node) => node.type === type);
/** The words boxes of the messages in the card or view, each as it is drawn. */
const boxes = (tree: Renderer, name = "exchange-text") =>
  tree.root.findAll((node) => typeof node.type === "string" && node.props.className === name);
const markdown = (node: Instance) =>
  node.findAll((each) => typeof each.type === "string" && "data-markdown" in each.props);

/** `SENT` drawn as a reply: its marks gone, its link one that leaves the app, nothing loaded. */
function expectReply(tree: Renderer) {
  expect(all(tree, "strong")[0]?.props.children).toBe("Check");
  expect(all(tree, "li").some((node) => node.props.children === "north gate")).toBe(true);
  const link = all(tree, "a").find((node) => node.props.href === "https://harbour.example/locks");
  expect(link?.props).toMatchObject({ target: "_blank", rel: "noreferrer noopener" });
  expect(all(tree, "img")).toEqual([]);
}

const call = { stepId: "s1", runId: "r1", state: "replied", requestedAt: T0, resultAt: T0 };
const sentCard = {
  ...{ ...call, id: "tool:c1", engine: true, text: SENT, reply: { text: SENT } },
  recipient: { id: "june", name: "June", sessionKey: null, source: "arguments" },
} as never;
const t3 = { sent: SENT, tool: "start", title: null, project: "p1", computer: null };
const t3Card = { ...call, id: "tool:c2", state: "sent", call: t3 } as never;
const incoming = { itemId: "i1", text: SENT, senderAgentId: "june", timestamp: T0 } as never;
const done = { id: "r1", state: "completed", steps: [] } as never;

describe("a bot's message, opened", () => {
  const cards: Array<[string, ReactElement]> = [
    ["a message to another bot", createElement(BotMessageCardView, { card: sentCard, read })],
    ["a message to T3 Code", createElement(T3CodeCardView, { card: t3Card, read })],
    [
      "a message from another bot",
      createElement(ReceivedCardView, { message: incoming, run: done }),
    ],
    ["a reply that started no run", createElement(IncomingLine, { message: incoming })],
  ];
  for (const [name, element] of cards)
    it(`#4887: ${name} is drawn as a reply once its card is open, and read as Markdown only then`, async () => {
      const tree = await drawn(element);
      expect(markdown(tree.root)).toEqual([]);
      expect(boxes(tree)[0]!.props.children).toBe(SENT);
      await toggle(tree, true);
      expectReply(tree);
      if (element.type === BotMessageCardView) expect(markdown(boxes(tree)[1]!)).toHaveLength(1);
      await toggle(tree, false);
      expect(markdown(tree.root)).toEqual([]);
    });

  it("#4887: in the full exchange both bots' messages are drawn as replies", async () => {
    const request = { taskKey: HERE, me: BOTS[0]!, other: BOTS[1]! } as never;
    const props = { request, bots: BOTS, closeRef: { current: null }, onClose: () => {} };
    const tree = await drawn(createElement(ExchangePage, props));
    expect(boxes(tree, "exchange-words").flatMap(markdown)).toHaveLength(2);
    expectReply(tree);
  });

  it("#4887: the brief a bot starts a task with is drawn as a reply", async () => {
    const starter = { name: "Pip", bot: null, from: null, fromName: null };
    const brief = createElement(BriefTurn, { text: SENT, messageId: "m1", starter });
    expectReply(await drawn(brief));
  });

  it("#4887: a person's message to a bot stays as typed, a routine's too, and the bot's answer waits for the card to open", async () => {
    const answer = { messageId: "a1", at: T0 };
    const item = {
      ...{ id: "m1", handedTo: { botId: "june", taskKey: THEIRS, state: "open", answer } },
      blocks: [{ kind: "text", text: SENT }],
    } as unknown as TranscriptItem;
    const tree = await drawn(createElement(HandedCard, { item, handed: item.handedTo! }));
    expect(markdown(tree.root)).toEqual([]);
    await toggle(tree, true);
    expect(boxes(tree).map((box) => markdown(box).length)).toEqual([0, 1]);

    const routine = await drawn(
      createElement(ReceivedCardView, { message: incoming, run: done, routine: true }),
    );
    expect(boxes(routine)[0]!.props.children).toBe(SENT);
  });
});
