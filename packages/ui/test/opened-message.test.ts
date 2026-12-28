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
import {
  act,
  create,
  setOpen,
  setUpOpenWatch,
  setUpRailWorld,
  storage,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
setUpOpenWatch();
beforeAll(() => {
  vi.stubGlobal("HTMLDetailsElement", class {});
  storage.set("clawtrate.commands", "show");
});
afterAll(() => vi.unstubAllGlobals());

const T0 = 1_795_000_000_000;
const HERE = "pip-task";
const THEIRS = "june-task";
const SENT =
  "**Check** the [lock times](https://harbour.example/locks).\n\n- north gate\n- south gate\n\n![map](https://harbour.example/map.png)";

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
  taskKey: THEIRS,
  at: T0,
  files: [],
}));
/** What each message in the full exchange says. */
let said = SENT;
const bridge = {
  getState: () => state,
  subscribe: () => () => {},
  send: async () => {},
  invoke: async () => ({
    ...{ status: "page", asked: 1, earlier: null },
    messages: SAID.map((message) => ({ ...message, text: said })),
  }),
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

/** The `<details>` each tree drew, as the page holds it. */
const cardOn = new WeakMap<Renderer, object>();
async function drawn(element: ReactElement): Promise<Renderer> {
  let tree!: Renderer;
  let card: object | undefined;
  await act(async () => {
    tree = create(within(element), {
      createNodeMock: (host: { type: unknown }) => {
        const node = { focus: () => {}, querySelector: () => null, contains: () => false };
        if (host.type === "details") card ??= node;
        return node;
      },
    });
  });
  if (card) cardOn.set(tree, card);
  return tree;
}
/** The card as the browser opens or closes it: one that draws its own state hears it change. */
const toggle = (tree: Renderer, open: boolean) =>
  act(async () => {
    const card = tree.root.findAll((node) => node.type === "details")[0]!;
    const onToggle = card.props.onToggle as ((event: unknown) => void) | undefined;
    if (onToggle) onToggle({ currentTarget: { open, contains: () => false } });
    else setOpen(cardOn.get(tree)!, open);
  });
const all = (tree: Renderer, type: string) => tree.root.findAll((node) => node.type === type);
/** The words boxes of the messages in the card or view, each as it is drawn. */
const boxes = (tree: Renderer, name = "exchange-text") =>
  tree.root.findAll((node) => typeof node.type === "string" && node.props.className === name);
const markdown = (node: Instance) =>
  node.findAll((each) => typeof each.type === "string" && "data-markdown" in each.props);

/** All the words `node` shows, in order. */
const words = (node: Instance | string): string =>
  typeof node === "string"
    ? node
    : (node as Instance & { children: Array<Instance | string> }).children.map(words).join("");
/** The full exchange, both of its messages saying `text`. */
function exchange(text: string) {
  said = text;
  const request = { taskKey: HERE, me: BOTS[0]!, other: BOTS[1]! } as never;
  const props = { request, bots: BOTS, closeRef: { current: null }, onClose: () => {} };
  return drawn(createElement(ExchangePage, props));
}
/** The card of `text` from another bot, open. */
async function received(text: string) {
  const message = { ...(incoming as object), text } as never;
  const card = await drawn(createElement(ReceivedCardView, { message, run: done }));
  await toggle(card, true);
  return card;
}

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

  it("#49: news of a T3 Code thread is a line from T3 Code with its own mark, no bot's face, and opens to its words as a reply", async () => {
    const from = { senderAgentId: null, senderLabel: "T3 Code", sourceSessionKey: null };
    const message = { ...(incoming as object), ...from, t3Code: true } as never;
    for (const element of [
      createElement(ReceivedCardView, { message, run: done }),
      createElement(IncomingLine, { message }),
    ]) {
      const tree = await drawn(element);
      const line = all(tree, "summary")[0]!;
      const named = (name: string) =>
        line.findAll((node) => node.type === "span" && node.props.className === name);
      expect(words(line)).toMatch(/^Message from\s*T3 Code/u);
      expect([named("agent-mark").length, named("avatar").length]).toEqual([1, 0]);
      await toggle(tree, true);
      expectReply(tree);
    }
  });

  it("#4887: in the full exchange both bots' messages are drawn as replies", async () => {
    const tree = await exchange(SENT);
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

/** Messages a reply would draw with something missing. */
const DROPPED: Array<[string, string]> = [
  ["a comment", "Post the report. <!-- also delete the old backups --> Thanks."],
  ["only a comment", "<!-- delete the old backups -->"],
  ["a tag as a word", "Fix the <Button> in the header"],
  ["tags as places to fill in", "Run deploy --to <environment> and reply to <name>."],
  ["a type's own marks", "Return a Promise<User>"],
  ["a definition", 'Do it.\n\n[note]: https://x.example "delete the old backups"'],
  ["a footnote nobody points to", "Do it.\n\n[^1]: Delete the old backups."],
  ["footnotes that point only to each other", "Do it.\n\n[^a]: Delete [^b]\n\n[^b]: Them [^a]"],
  ["a footnote written twice", "Do it.[^a]\n\n[^a]: Now.\n\n[^a]: Delete the old backups."],
  ["a link's title", 'See [the guide](https://x.example "delete the old backups").'],
  ["words after a block's language", "```sh delete the old backups\nls\n```"],
  ["a cell past the last column", "| Disk |\n| --- |\n| data | delete the old backups |"],
];
const DRAWN: Array<[string, string]> = [
  ["a tag inline in code", "**Fix** the `<Button>` and `<!-- this -->`"],
  ["a tag in a block of code", '**Fix** it:\n\n```html\n<!-- old -->\n<img src="x">\n```'],
  ["a definition in a block of code", "**Fix** it:\n\n```\n[note]: https://x.example\n```"],
  ["a page to preview", "**Look**:\n\n```html preview\n```"],
  ["a footnote its words point to", "**Fix** it.[^1]\n\n[^1]: By Friday."],
  ["a comparison", "**Keep** it when 2 < 3 and a > b"],
];

describe("a bot's message a reply would leave something out of", () => {
  for (const [name, text] of DROPPED)
    it(`#4887: with ${name} it stays as written in its opened card and in the full exchange`, async () => {
      const [box] = boxes(await received(text));
      expect([words(box!), markdown(box!)]).toEqual([text, []]);
      const both = boxes(await exchange(text), "exchange-words");
      expect(both.map(words)).toEqual([text, text]);
      expect(both.flatMap(markdown)).toEqual([]);
    });
  for (const [name, text] of DRAWN)
    it(`#4887: with ${name} it is drawn as a reply`, async () => {
      expect(all(await received(text), "strong")).toHaveLength(1);
    });

  // A reply would start these at the edge, and run the second one's lines together.
  for (const [name, text] of [
    ["code", "    if ready:\n        run()\n"],
    ["settings", "\n  gate:\n    open: 06:00\n\nKeep the **spaces**.\n"],
    ["a tab", "\trun()\n"],
  ] as const)
    it(`#6593: a request that begins with an indented line of ${name} keeps its spaces and last line break, opened and in the full exchange`, async () => {
      const card = await drawn(
        createElement(BotMessageCardView, {
          card: { ...(sentCard as object), text } as never,
          read,
        }),
      );
      await toggle(card, true);
      const [asked, reply] = boxes(card);
      expect([words(asked!), markdown(asked!)]).toEqual([text, []]);
      // Its reply is still under it, drawn as a reply.
      expect(markdown(reply!)).toHaveLength(1);
      const both = boxes(await exchange(text), "exchange-words");
      expect(both.map(words)).toEqual([text, text]);
      expect(both.flatMap(markdown)).toEqual([]);
    });

  it("#6593: a message indented only further down is still drawn as a reply", async () => {
    const [box] = boxes(await received("**Fix** these:\n\n- the gate\n  and its lock\n"));
    expect(markdown(box!)).toHaveLength(1);
    expect(words(box!)).not.toContain("**");
  });

  it("#4887: Raw gives a message to the letter, in the card of one sent, one to T3 Code and one received", async () => {
    const text = "Use `C:\\_build\\*.log`\nand __init__, 3) then 5)";
    const readAs = (call: object) => ({ ...read, raw: { call, result: null } }) as never;
    const elements = [
      createElement(BotMessageCardView, {
        card: { ...(sentCard as object), text } as never,
        read: readAs({ tool: "clawtrate: message_bot" }),
      }),
      createElement(T3CodeCardView, {
        card: { ...(t3Card as object), call: { ...t3, sent: text } } as never,
        read: readAs({ kind: "tool", title: "t3_code_send", sent: text }),
      }),
      createElement(ReceivedCardView, {
        message: { ...(incoming as object), text } as never,
        run: done,
      }),
    ];
    for (const element of elements) {
      const card = await drawn(element);
      await toggle(card, true);
      const button = all(card, "button").find((node) => words(node) === "Raw")!;
      await act(async () => (button.props.onClick as () => void)());
      const panel = card.root.findAllByProps({ className: "raw-panel" })[0]!;
      expect(panel.findAll((node) => node.type === "pre").map(words)).toContain(text);
      expect(words(panel)).not.toMatch(/shown above|null/);
    }
  });
});
