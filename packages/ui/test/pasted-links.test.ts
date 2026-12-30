// A chat's link in the message box: pasted alone it becomes the chat's chip, and anywhere else in the
// words it stays text, with the chip offered. Only a chip lets the bot read the chat. The real composer
// on a stand-in for the host. Every name is made up.
import {
  initialState,
  threadLinkMarkdown,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import { writeDraftHandTo } from "../src/hand-to.ts";
import { linksIn, onlyLink } from "../src/pasted-links.ts";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { linkBox } from "../src/thread-links.ts";
import { act, create, drawnText, setUpRailWorld, textOf, type Instance } from "./rail-harness.ts";

setUpRailWorld();
const kept = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => void kept.set(name, value),
    removeItem: (name: string) => void kept.delete(name),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  kept.clear();
});

const HERE = "11111111-1111-4111-8111-111111111111";
const ELSEWHERE = "22222222-2222-4222-8222-222222222222";
const linkTo = (key: string, title: string, gateway = HERE) =>
  threadLinkMarkdown({ gateway, key }, title)!;
const POND = linkTo("pond", "Pond notes");
const SEEDS = linkTo("seeds", "Seed list");
const TASKS = [
  { key: "t1", botId: "ada", title: "This chat" },
  { key: "pond", botId: "wren", title: "Pond notes" },
  { key: "seeds", botId: "ada", title: "Seed list" },
  ...Array.from({ length: 9 }, (_, at) => ({ key: `n${at}`, botId: "ada", title: `No. ${at}` })),
];

const noneListed = () => false;
describe("a chat's link in a text", () => {
  it("#7261: is the whole text only when nothing else is in it", () => {
    const link = { gateway: HERE, key: "pond" };
    for (const text of [POND, `  ${POND}\n`, `clawtrate://thread/${HERE}/pond`])
      expect(onlyLink(text), text).toEqual(link);
    for (const text of ["", "Pond notes", `See ${POND}`, `${POND} ${SEEDS}`, `${POND}.`])
      expect(onlyLink(text), text).toBeNull();
  });

  it("#7261: is found among other words, each chat once, and nothing that isn't exactly one", () => {
    const text = `See ${POND}, then ${SEEDS} and ${POND}. Or clawtrate://thread/${HERE}/beds.`;
    const keys = (listed: string[]) =>
      linksIn(text, ({ key }) => listed.includes(key)).map(({ key }) => key);
    expect(keys([])).toEqual(["pond", "seeds", "beds"]);
    // A chat whose own key ends in the full stop comes first.
    expect(keys(["beds", "beds."])).toEqual(["pond", "seeds", "beds."]);
    for (const other of [
      "https://example.com/pond",
      `clawtrate://thread/nope/pond`,
      `clawtrate://file/${HERE}/pond`,
      `[Pond](https://example.com)`,
    ])
      expect(linksIn(other, noneListed), other).toEqual([]);
  });
});

const event = (sequence: number, kind: string, payload: object) =>
  ({
    ...{ sequence, eventId: `e${sequence}`, commandId: `c${sequence}`, taskId: "t1" },
    ...{ kind, payload, occurredAt: sequence },
  }) as never;
const QUIET = fromSnapshot({
  ...{ t: "task.snapshot", taskId: "t1", sequence: 0, earlier: false },
  task: { id: "t1", botId: "ada", title: "This chat", status: "idle", waitingFor: null },
  ...{ messages: [], turns: [], items: [], requests: [] },
} as never);
/** The bot waits for an answer, to a secret question or not. */
const asking = (secret: boolean) =>
  applyEvents(QUIET, [
    event(1, "message.sent", {
      ...{ messageId: "m1", role: "person", text: "Hi", ordinal: 1, startsTurn: "u1" },
    }),
    event(2, "turn.began", { turnId: "u1", canSteer: false }),
    event(3, "request.changed", {
      ...{ turnId: "u1", requestId: "q1", kind: "question", prompt: "Which one?" },
      ...{ options: [], status: "open", ...(secret && { secret }) },
    }),
  ]);

/** The "@" menu's row of a chat. */
const ROW = { kind: "thread", name: "Pond notes", description: "Wren", insert: POND };

let boxes = 0;
/** The chat `t1` with Ada, its draft holding `draft` and `links`; `refuses`: the host links no chat. */
async function box({
  draft = "",
  links = [] as string[],
  record = QUIET,
  refuses = false,
  connected = true,
} = {}) {
  const gateway = `engine:pasted-links-${++boxes}`;
  if (links.length > 0) kept.set(`clawtrate.draft-tasks.${gateway}|t1`, JSON.stringify(links));
  if (draft) kept.set(`clawtrate.draft.${gateway}|t1`, draft);
  const now = { gatewayId: HERE, target: 0, connectedAt: 1 };
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
  const state = {
    ...initialState,
    connection: { ...initialState.connection, ...may, ...now },
    tasksByBot: { ada: TASKS },
  } as unknown as ClawtrateState;
  const sent: Extract<BridgeCommand, { type: "sendMessage" }>[] = [];
  const said: string[] = [];
  let held: { type: string; until: Promise<void>; end: () => void } | null = null;
  const invoke = async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === held?.type) await held.until;
    if (command.type === "listArchived") return { tasks: [], more: false };
    if (command.type === "readComposerMenu") return command.trigger === "@" ? [ROW] : [];
    if (command.type === "linkTasks")
      return refuses
        ? []
        : TASKS.filter(({ key }) => command.keys.includes(key)).map(({ key, title }) => ({
            ...{ link: { gateway: HERE, key }, title },
          }));
    if (command.type !== "sendMessage") return {};
    sent.push(command);
    return { messageId: "m2" };
  };
  const bridge = {
    ...{ getState: () => state, subscribe: () => () => {}, info: { kind: "desktop" } },
    ...{ invoke, send: invoke },
  } as unknown as ClawtrateBridge;
  const none = () => {};
  const page = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(ThreadLinksContext, {
        value: { engine: true, gatewayId: HERE, tasks: TASKS, bot: none } as never,
        children: createElement(Composer, {
          ...{ bot: { id: "ada", name: "Ada" }, gateway, gatewayId: HERE, taskKey: "t1" },
          ...{ transcript: transcriptOf("t1", record, 50), connected, canAnswer: true },
          ...{ notesHost: {}, notices: [], limits: null, needsYou: null },
          ...{ focusRef: { current: null }, onReview: none, onNotice: none, onDismissNotice: none },
          ...{ onClearNotices: none, onAnnounce: (words: string) => void said.push(words) },
        } as unknown as ComponentProps<typeof Composer>),
      }),
    });
  let tree!: ReturnType<typeof create>;
  const settled = () => act(() => new Promise<void>((done) => setTimeout(done, 5)));
  const draw = async () => {
    await act(() => void (tree = create(page())));
    await settled();
  };
  await draw();
  const field = () =>
    tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as {
      value: string;
      onChange(event: object): void;
      onPaste(event: object): void;
      onKeyDown(event: object): void;
    };
  const found = (id: string) =>
    tree.root.findAll(({ type, props }) => typeof type === "string" && props["data-testid"] === id);
  const buttonsIn = (row: Instance) => row.findAll(({ type }) => type === "button").length;
  const change = (value: string, inputType: string) =>
    act(() =>
      field().onChange({
        target: { value, selectionStart: value.length },
        nativeEvent: { inputType },
      }),
    );
  return {
    ...{ sent, said, change },
    show(next: typeof record) {
      record = next;
      return act(() => tree.update(page()));
    },
    words: () => field().value,
    draftKey: `${gateway}|t1`,
    refuse: () => void (refuses = true),
    /** What the host answers to `type` waits for `answer`. */
    hold(type: BridgeCommand["type"]) {
      let end!: () => void;
      held = { type, until: new Promise<void>((done) => (end = done)), end };
    },
    async answer() {
      held!.end();
      held = null;
      await settled();
    },
    /** What the line under the chips asks for. */
    note: () => tree.root.findAllByProps({ className: "attachments-note" }).map(textOf),
    async takeOff(name: string) {
      const [button] = tree.root.findAllByProps({ "aria-label": `Remove ${name}` });
      await act(() => (button!.props.onClick as () => void)());
      await settled();
    },
    chips: () => found("thread-chip").map((chip) => drawnText(chip).trim()),
    offer: () => {
      const [row] = found("link-offer");
      return row ? textOf(row.findAllByProps({ className: "shelf-text" })[0]!) : null;
    },
    /** The line for a chat on another computer, and how many buttons stand in it. */
    away: () => found("link-away").map((row) => [textOf(row).trim(), buttonsIn(row)]),
    /** Pasted at `at`, as the browser does: the event first, then its own edit. */
    async paste(text: string, at = field().value.length) {
      const was = field().value;
      const clipboardData = { files: [], getData: () => text };
      const currentTarget = { selectionStart: at, selectionEnd: at };
      await act(() => {
        field().onPaste({ clipboardData, currentTarget, preventDefault: none });
        field().onChange({
          target: { value: was.slice(0, at) + text + was.slice(at), selectionStart: at },
          nativeEvent: { inputType: "insertFromPaste" },
        });
      });
      await settled();
    },
    async press(name: string) {
      const [button] = found("link-offer")[0]!.findAll(
        (node) =>
          node.type === "button" &&
          (node.props["aria-label"] === name || textOf(node).trim() === name),
      );
      await act(() => (button!.props.onClick as () => void)());
      await settled();
    },
    async enter() {
      const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
      const at = { preventDefault: none, stopPropagation: none, currentTarget, nativeEvent: {} };
      await act(() => field().onKeyDown({ ...at, key: "Enter" }));
      await settled();
    },
    async reopen() {
      await act(() => tree.unmount());
      await draw();
    },
    settle: settled,
    end: () => act(() => tree.unmount()),
  };
}

describe("one chat's link, pasted alone", () => {
  it("#7261: becomes the chat's chip where it was pasted, is said, and goes with the message", async () => {
    const at = await box({ draft: "What did it say? " });
    await at.paste(`${POND}\n`);
    expect([at.words(), at.chips(), at.offer()]).toEqual([
      "What did it say? ",
      ["Pond notes"],
      null,
    ]);
    expect(at.said).toEqual(["Pond notes added"]);
    await at.enter();
    expect(at.sent).toMatchObject([{ linkKeys: ["pond"] }]);
    expect(at.sent[0]!.text).toBe(`What did it say?\n\n${POND}`);
    await at.end();
  });

  it("#4124: a pasted link becoming a chip during Stop leaves the new words ready to send once the private question closes", async () => {
    const at = await box();
    at.hold("linkTasks");
    await at.paste(POND);
    const stopping = applyEvents(asking(true), [event(4, "turn.stopping", { turnId: "u1" })]);
    await at.show(stopping);
    await at.change(`${POND}Compare the beds`, "insertText");
    await at.answer();
    expect([at.words(), at.chips()]).toEqual(["Compare the beds", ["Pond notes"]]);
    await at.enter();
    expect(at.sent).toEqual([]);
    await at.show(
      applyEvents(stopping, [
        event(5, "request.skipped", { turnId: "u1", requestId: "q1" }),
        event(6, "turn.ended", { turnId: "u1", status: "stopped" }),
      ]),
    );
    expect(JSON.stringify([...kept])).not.toContain("Compare the beds");
    await at.enter();
    expect(at.sent).toMatchObject([{ text: `Compare the beds\n\n${POND}`, linkKeys: ["pond"] }]);
    await at.end();
  });

  it("#7261: comes back as text with Undo, the chip gone, and is the chip again with Redo", async () => {
    const at = await box({ draft: "See " });
    await at.paste(POND);
    await at.change(`See ${POND}`, "historyUndo");
    expect([at.words(), at.chips()]).toEqual([`See ${POND}`, []]);
    expect(at.offer()).toBe("Link “Pond notes” for Ada to read?");
    await at.change("See ", "historyRedo");
    expect([at.words(), at.chips(), at.offer()]).toEqual(["See ", ["Pond notes"], null]);
    // An Undo of anything else leaves the chip.
    await at.change("Se", "historyUndo");
    expect(at.chips()).toEqual(["Pond notes"]);
    await at.end();
  });

  it("#7261: stays off with a Redo of another edit that took the same words", async () => {
    const at = await box({ draft: "See " });
    await at.paste(POND);
    await at.change(`See ${POND}`, "historyUndo");
    await at.change("See ", "deleteContentBackward");
    await at.change(`See ${POND}`, "historyUndo");
    await at.change("See ", "historyRedo");
    expect([at.words(), at.chips()]).toEqual(["See ", []]);
    await at.end();
  });

  it("#7261: stays text where the chat can't be linked, or isn't this computer's", async () => {
    const at = await box({ refuses: true });
    await at.paste(POND);
    expect([at.words(), at.chips()]).toEqual([POND, []]);
    await at.end();
    const away = linkTo("pond", "Pond notes", ELSEWHERE);
    for (const text of [away, linkTo("t1", "This chat"), linkTo("old", "Gone")]) {
      const other = await box();
      await other.paste(text);
      expect([other.words(), other.chips(), other.offer()]).toEqual([text, [], null]);
      await other.end();
    }
  });
});

describe("a link to a chat on another computer", () => {
  const AWAY = linkTo("pond", "Pond notes", ELSEWHERE);
  const LINE = "That chat is on another computer, so Ada can't read it.";

  it("#7261: stays text with one quiet line, pasted alone or in other words, until the link is gone", async () => {
    for (const draft of ["", "Compare it with "]) {
      const at = await box({ draft });
      await at.paste(AWAY);
      expect([at.words(), at.chips(), at.offer()]).toEqual([`${draft}${AWAY}`, [], null]);
      expect(at.away()).toEqual([[LINE, 0]]);
      // Said of the draft as it stands, so also once it is opened again.
      await at.reopen();
      expect(at.away()).toEqual([[LINE, 0]]);
      await at.change("Compare", "deleteContentBackward");
      expect(at.away()).toEqual([]);
      await at.end();
    }
  });

  it("#7261: says so of several in one line, beside the offer for one that is here", async () => {
    const seeds = linkTo("seeds", "Seed list", ELSEWHERE);
    const third = linkTo("beds", "Beds", "33333333-3333-4333-8333-333333333333");
    const at = await box({ draft: `${AWAY} ${seeds} ${POND}` });
    expect(at.away()).toEqual([
      ["Those chats are on another computer, so Ada can't read them.", 0],
    ]);
    expect(at.offer()).toBe("Link “Pond notes” for Ada to read?");
    await at.change(`${AWAY} ${third}`, "insertText");
    expect(at.away()).toEqual([["Those chats are on other computers, so Ada can't read them.", 0]]);
    await at.end();
  });

  it("#7261: isn't said of a chat gone from this computer, of an old gateway's link, or while a question is open", async () => {
    for (const text of [linkTo("old", "Gone"), linkTo("pond", "Pond notes", "ab".repeat(32))]) {
      const at = await box({ draft: text });
      expect(at.away()).toEqual([]);
      await at.end();
    }
    for (const secret of [false, true]) {
      const at = await box({ record: asking(secret) });
      await at.paste(AWAY);
      expect(at.away()).toEqual([]);
      await at.end();
    }
  });
});

describe("a chat's link in other words", () => {
  it("#7261: stays as it is, with the chip offered, and the offer goes once it is used", async () => {
    const at = await box();
    const text = `Compare ${POND} with the list`;
    await at.paste(text);
    expect([at.words(), at.chips()]).toEqual([text, []]);
    expect(at.offer()).toBe("Link “Pond notes” for Ada to read?");
    await at.press("Link chat");
    expect([at.words(), at.chips(), at.offer()]).toEqual([text, ["Pond notes"], null]);
    await at.enter();
    expect(at.sent).toMatchObject([{ linkKeys: ["pond"] }]);
    await at.end();
  });

  it("#7261: offers several at once, and only those not linked yet", async () => {
    const at = await box();
    await at.paste(`${POND} ${SEEDS}`);
    expect(at.offer()).toBe("Link these 2 chats for Ada to read?");
    await at.press("Link chats");
    expect([at.chips(), at.offer()]).toEqual([["Pond notes", "Seed list"], null]);
    expect(at.words()).toBe(`${POND} ${SEEDS}`);
    await at.end();
  });

  it("#7261: is offered no more once dismissed, also in the chat opened again, until it was out of the words", async () => {
    const at = await box();
    await at.paste(`See ${POND}`);
    await at.press("Dismiss");
    expect([at.words(), at.offer()]).toEqual([`See ${POND}`, null]);
    await at.reopen();
    expect(at.offer()).toBeNull();
    await at.change("See", "deleteContentBackward");
    await at.change(`See ${POND}`, "insertText");
    expect(at.offer()).toBe("Link “Pond notes” for Ada to read?");
    await at.change("See", "deleteContentBackward");
    expect(at.offer()).toBeNull();
    await at.end();
  });

  it("#7261: is offered for an address alone at a sentence's end", async () => {
    const at = await box();
    await at.paste(`See clawtrate://thread/${HERE}/pond.`);
    expect(at.offer()).toBe("Link “Pond notes” for Ada to read?");
    await at.end();
  });

  it("#7261: is still text in a draft that is opened again, and offered", async () => {
    const at = await box({ draft: `See ${POND}` });
    expect([at.words(), at.chips()]).toEqual([`See ${POND}`, []]);
    expect(at.offer()).toBe("Link “Pond notes” for Ada to read?");
    await at.end();
  });
});

it("#7261: while the box answers a question a link stays its text, with no offer", async () => {
  for (const secret of [false, true]) {
    const at = await box({ record: asking(secret) });
    await at.paste(POND);
    expect([at.words(), at.chips(), at.offer()]).toEqual([POND, [], null]);
    await at.end();
  }
});

describe("the chats a message links", () => {
  it("#7262: are at most eight: a ninth is said before Send, and taking one off lets the message go", async () => {
    const nine = Array.from({ length: 9 }, (_, at) => `n${at}`);
    const at = await box({ draft: "Compare these", links: nine });
    expect(at.note()).toEqual(["One message can link 8 chats. Remove 1 to send it."]);
    await at.enter();
    expect([at.sent, at.words(), at.chips().length]).toEqual([[], "Compare these", 9]);
    await at.takeOff("No. 3");
    expect(at.note()).toEqual([]);
    await at.enter();
    expect(at.sent).toMatchObject([{ linkKeys: nine.filter((key) => key !== "n3") }]);
    await at.end();
  });

  for (const gone of [false, true])
    it(`#7262: ${gone ? "say nothing was added for a chat gone since the @ menu listed it" : "are said as one is added from the @ menu"}`, async () => {
      const at = await box();
      await at.change("@Pond", "insertText");
      await at.settle();
      if (gone) at.refuse();
      await at.enter();
      expect([at.words(), at.chips()]).toEqual(["", gone ? [] : ["Pond notes"]]);
      expect(at.said).toEqual(gone ? [] : ["Pond notes added"]);
      await at.end();
    });
});

describe("a chat still being looked up", () => {
  const ways = [
    [
      "#7261: accepted from the offer",
      (at: Awaited<ReturnType<typeof box>>) => at.press("Link chat"),
    ],
    ["#7263: linked from the menu or Search", () => act(() => linkBox()!.link(POND))],
  ] as const;
  for (const [name, link] of ways) {
    it(`${name}, never goes to the message after the one just sent`, async () => {
      const at = await box({ draft: `See ${POND}` });
      at.hold("linkTasks");
      await link(at);
      await at.enter();
      expect(at.sent).toHaveLength(1);
      expect(at.sent[0]!.linkKeys ?? []).toEqual([]);
      await at.answer();
      expect([at.words(), at.chips(), at.said.includes("Pond notes added")]).toEqual([
        "",
        [],
        false,
      ]);
      await at.end();
    });

    it(`${name}, is not linked for another bot the message goes to by then`, async () => {
      const at = await box({ draft: `See ${POND}` });
      at.hold("linkTasks");
      await link(at);
      await act(() =>
        writeDraftHandTo(at.draftKey, { botId: "wren", name: "Wren", insert: "@Wren" }),
      );
      await at.answer();
      expect(at.chips()).toEqual([]);
      await at.end();
    });
  }

  it("#7262: one added after Send was pressed stays for the next message", async () => {
    const eight = Array.from({ length: 8 }, (_, at) => `n${at}`);
    const at = await box({ draft: "/compare these", links: eight });
    at.hold("readComposerMenu");
    await at.enter();
    expect(at.sent).toEqual([]);
    await act(() => linkBox()!.link(POND));
    await at.settle();
    expect(at.chips()).toHaveLength(9);
    await at.answer();
    expect(at.sent).toMatchObject([{ linkKeys: eight }]);
    expect(at.chips()).toEqual(["Pond notes"]);
    await at.end();
  });
});

it("#7263: the box takes no chat while its computer isn't connected", async () => {
  for (const connected of [true, false]) {
    const at = await box({ connected });
    expect([linkBox()!.takes("pond"), linkBox()!.takes(null)]).toEqual([connected, connected]);
    await at.end();
  }
});
