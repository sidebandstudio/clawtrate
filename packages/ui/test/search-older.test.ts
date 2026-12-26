// The search window on an engine whose record is too large for one go: it reads on by itself, says
// that it is searching until it is through, and stops when the words change.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  emptyActivity,
  type ClawtrateBridge,
  type ClawtrateState,
  type MessageSearch,
  type SearchedTo,
} from "@clawtrate/core";
import { olderGroup, SEARCH_PARTS, wholeReply, type MessagesState } from "../src/search/rules.ts";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = {
  root: Instance;
  toJSON(): unknown;
  update(element: unknown): void;
  unmount(): void;
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const { SearchPalette } = await import("../src/search/SearchPalette.tsx");

const hadDocument = "document" in globalThis;
beforeAll(() => {
  if (!hadDocument)
    // As much of a page as the window's pictures and its clock use.
    (globalThis as { document?: unknown }).document = {
      getElementById: () => null,
      createElement: () => ({}),
      head: { append() {}, appendChild() {} },
      addEventListener() {},
      removeEventListener() {},
    };
});
afterAll(() => {
  if (!hadDocument) delete (globalThis as { document?: unknown }).document;
});
let tree: Renderer | null = null;
beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  vi.useRealTimers();
});

const NOVEMBER = new Date(new Date().getFullYear(), 10, 12, 9).getTime();
const day = (at: number, year = false) =>
  new Date(at).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    ...(year && { year: "numeric" }),
  });
/** A part of a search, with a message for each of `texts`, that stopped at `to`. */
const part = (texts: string[], to?: number, excluded: string[] = []): MessageSearch => ({
  hits: texts.map((text, n) => ({
    sessionKey: "chat",
    sessionId: "chat",
    messageId: `${text}-${n}`,
    botId: "ada",
    role: "user",
    timestamp: NOVEMBER,
    snippet: text,
    plain: true,
  })),
  titles: { chat: "Garden" },
  truncated: to !== undefined,
  indexing: false,
  archivedExcluded: excluded.length,
  excluded,
  ...(to !== undefined && { searchedTo: { at: to, id: `at-${to}` } }),
});

/** The window over an engine that answers each part of a search when the test says so. */
async function open(onOpen: (target: unknown) => void = () => {}) {
  const reopened: { key: string; answer(error?: Error): void }[] = [];
  /** What was asked of the app beside those: a chat's history opened or closed. */
  const sent: unknown[] = [];
  const asked: {
    query: string;
    readsOn?: true;
    after?: SearchedTo;
    answer(reply: MessageSearch | Error): void;
  }[] = [];
  bridge = {
    info: { engine: true },
    subscribe: () => () => {},
    send: async (command: unknown) => void sent.push(command),
    invoke: (command: {
      type: string;
      key: string;
      query: string;
      readsOn?: true;
      after?: SearchedTo;
    }) =>
      command.type === "restoreTask"
        ? new Promise<void>((resolve, reject) =>
            reopened.push({
              key: command.key,
              answer: (error) => (error ? reject(error) : resolve()),
            }),
          )
        : command.type === "searchMessages"
          ? new Promise((resolve, reject) =>
              asked.push({
                query: command.query,
                ...(command.readsOn && { readsOn: true }),
                ...(command.after && { after: command.after }),
                answer: (reply) => (reply instanceof Error ? reject(reply) : resolve(reply)),
              }),
            )
          : Promise.resolve({ status: "searched", botId: "ada", paths: [], truncated: false }),
  } as unknown as ClawtrateBridge;
  const state = {
    connection: {
      status: "connected",
      engine: true,
      gatewayId: "e",
      target: 1,
      hello: 1,
      scopes: [],
    },
    discovery: { status: "ready" },
    bots: [{ id: "ada", name: "Ada" }],
    tasksByBot: {},
    transcripts: {},
  } as unknown as ClawtrateState;
  const window = (now: ClawtrateState) =>
    createElement(SearchPalette, { state: now, mac: true, onOpen, onClose() {} });
  await act(async () => {
    tree = create(window(state));
  });
  const options = () =>
    tree!.root
      .findAllByProps({ "data-testid": "search-option" })
      .filter(({ props }) => typeof props.id === "string");
  return {
    asked,
    reopened,
    sent,
    /** The app has news: `change` over what the window was opened with. */
    news: (change: object) => act(() => tree!.update(window({ ...state, ...change }))),
    type: async (text: string) => {
      await act(() => {
        const [field] = tree!.root.findAllByProps({ role: "combobox" });
        (field!.props.onChange as (event: unknown) => void)({ target: { value: text } });
      });
      await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
    },
    answer: (reply: MessageSearch | Error) => act(async () => asked.at(-1)!.answer(reply)),
    press: (name: string) =>
      act(async () => {
        const [row] = tree!.root.findAllByProps({ role: "option", "aria-label": name });
        (row!.props.onClick as () => void)();
      }),
    /** A key of the field, where focus stays. */
    key: (key: string) =>
      act(async () => {
        const [palette] = tree!.root.findAllByProps({ className: "s-palette" });
        const nothing = () => {};
        const event = { key, target: null, nativeEvent: {}, preventDefault: nothing };
        (palette!.props.onKeyDown as (event: unknown) => void)({
          ...event,
          stopPropagation: nothing,
        });
      }),
    /** Each row in order, by its name without whose it is and when, the selected one marked. */
    rows: () =>
      options().map(
        ({ props }) =>
          `${props["aria-selected"] ? "> " : ""}${String(props["aria-label"]).replace(/^.*[,:] /, "")}`,
      ),
    /** All the window shows, as text. */
    shown: () => JSON.stringify(tree!.toJSON()),
  };
}

describe("a search that reads on by itself", () => {
  it("#5362: goes on until every message is read, says so meanwhile, and only then that there is nothing", async () => {
    const at = await open();
    await at.type("plum");
    await at.answer(part([], NOVEMBER));
    expect(at.asked).toMatchObject([
      { query: "plum", readsOn: true },
      { query: "plum", readsOn: true, after: { at: NOVEMBER, id: `at-${NOVEMBER}` } },
    ]);
    expect(at.shown()).toContain("Searching…");
    expect(at.shown()).not.toContain("No results");
    await at.answer(part([]));
    expect(at.asked).toHaveLength(2);
    expect(at.shown()).toContain("No results for “plum”.");
    expect(at.shown()).not.toMatch(/Searching…|Searched back|Search older/);
  });

  it("#5362: stops when the words change or the window closes", async () => {
    const at = await open();
    await at.type("plum");
    await at.answer(part([], NOVEMBER));
    await at.type("pear");
    await act(async () => at.asked[1]!.answer(part(["A plum"], NOVEMBER - 1)));
    expect(at.asked.map(({ query }) => query)).toEqual(["plum", "plum", "pear"]);
    expect(at.shown()).not.toContain("A plum");
    await at.answer(part([], NOVEMBER));
    await act(async () => tree!.unmount());
    tree = null;
    await at.answer(part([], NOVEMBER - 1));
    expect(at.asked).toHaveLength(4);
  });

  it("#5362: after many it stops, says how far back it got, and goes on when asked", async () => {
    const at = await open();
    await at.type("plum");
    for (let n = 0; n < SEARCH_PARTS; n += 1) await at.answer(part([], NOVEMBER - n));
    expect(at.asked).toHaveLength(SEARCH_PARTS);
    expect(at.shown()).toContain(`Nothing found back to ${day(NOVEMBER)}.`);
    expect(at.shown()).not.toMatch(/Searching…|No results|Searched back/);
    await at.press("Search older messages");
    expect(at.asked).toHaveLength(SEARCH_PARTS + 1);
    expect(at.asked.at(-1)!.after!.at).toBe(NOVEMBER - SEARCH_PARTS + 1);
    expect(at.shown()).toContain("Searching…");
    for (let n = 0; n < SEARCH_PARTS; n += 1) await at.answer(part([], NOVEMBER - 20 - n));
    // As many again, and it asks once more.
    expect(at.asked).toHaveLength(2 * SEARCH_PARTS);
    await at.press("Search older messages");
    await at.answer(part([]));
    expect(at.rows()).toEqual(["> Nothing found in any message."]);
    expect(at.shown()).not.toMatch(/No results|Search older|Nothing found back/);
  });

  it("#5362: the selection and every row stay where they are while older messages come in", async () => {
    const opened: unknown[] = [];
    const at = await open((target) => opened.push(target));
    await at.type("plum");
    await at.answer(part(["First"], NOVEMBER));
    await at.answer(part(["Second"], NOVEMBER - 1));
    for (let n = 2; n < SEARCH_PARTS; n += 1) await at.answer(part([], NOVEMBER - n));
    expect(at.rows()).toEqual(["> First", "Second", "Search older messages"]);
    await at.key("ArrowDown");
    await at.key("ArrowDown");
    await at.key("Enter");
    expect(at.rows()).toEqual(["First", "Second", "> Searching…"]);
    expect(at.shown()).toContain(`Searched back to ${day(NOVEMBER)}.`);
    await at.answer(part(["Third"], NOVEMBER - 30));
    // Enter again while it reads: nothing is opened and nothing more is asked.
    await at.key("Enter");
    expect(opened).toEqual([]);
    expect(at.asked).toHaveLength(SEARCH_PARTS + 2);
    expect(at.rows()).toEqual(["First", "Second", "> Searching…", "Third"]);
    await at.answer(part(["Fourth"]));
    expect(at.rows()).toEqual(["First", "Second", "> Searched all messages.", "Third", "Fourth"]);
    expect(at.shown()).not.toContain("Searched back");
    await at.key("Enter");
    expect(opened).toEqual([]);
  });

  it("#5362: a message with the very words, found in a later part, stands below everything found before", async () => {
    const at = await open();
    await at.type("general");
    await at.answer(part([], NOVEMBER));
    const before = at.rows();
    expect(before).toEqual(["> Setting General"]);
    await at.answer(part(["In general"], NOVEMBER - 1));
    expect(at.rows()).toEqual([...before, "In general"]);
    await at.answer(part(["A general"]));
    expect(at.rows()).toEqual([...before, "In general", "A general"]);
    expect(at.shown()).not.toMatch(/Searching…|Searched|Search older|Older messages/);
  });

  it("#5362: a part that fails keeps what was found, with how far it got and the way to go on", async () => {
    const at = await open();
    await at.type("plum");
    await at.answer(part(["A plum"], NOVEMBER));
    await at.answer(new Error("too slow"));
    expect(at.shown()).toContain("A plum");
    expect(at.shown()).toContain(`Searched back to ${day(NOVEMBER)}.`);
    expect(at.shown()).toContain("Search older messages");
  });
});

it("#5362: older messages stand in the order they were read, and another year is named", () => {
  const lastYear = new Date(new Date().getFullYear() - 1, 10, 12, 9).getTime();
  const older = (reading: boolean, asked?: number, found = ["one"]) =>
    olderGroup({
      status: "done",
      reply: part(found, NOVEMBER),
      listed: new Set(),
      each: null,
      older: {
        replies: [part(["two"], NOVEMBER), part(["three"], lastYear)],
        reading,
        ...(asked !== undefined && { asked }),
      },
    } satisfies MessagesState);
  const words = (sections: { hits: { snippet: string }[] }[]) =>
    sections.map(({ hits }) => hits.map(({ snippet }) => snippet));
  // By itself, it says nothing of how far it is.
  expect(older(true)).toMatchObject({ name: "Older messages", below: null, searching: true });
  const stopped = older(false)!;
  expect(words(stopped.sections)).toEqual([["two"], ["three"]]);
  expect(stopped).toMatchObject({
    count: 2,
    searching: false,
    below: { line: `Searched back to ${day(lastYear, true)}.`, sections: [] },
  });
  // Asked for after the first of them: what came since stands under the action.
  const asked = older(true, 1, [])!;
  expect(words(asked.sections)).toEqual([["two"]]);
  expect(words(asked.below!.sections)).toEqual([["three"]]);
  expect(asked).toMatchObject({ name: "Messages", searching: false, reading: true });
});

it("#5362: a chat left out of several parts of a search counts once", () => {
  const replies = [part(["two"], NOVEMBER, ["s2"])];
  const whole = wholeReply(part(["one"], NOVEMBER, ["s1", "s2"]), { replies, reading: false });
  expect(whole.archivedExcluded).toBe(2);
});

it("#5364: a settled chat found by its name says so, and is reopened before it opens; a refusal shows on it", async () => {
  const opened: unknown[] = [];
  const at = await open((target) => opened.push(target));
  await at.type("garden");
  const chat = { key: "g", botId: "ada", sessionId: "g", title: "Garden", preview: null };
  const theirs = { ...chat, key: "h", title: "Garden of Sam", cantChange: true as const };
  const settled = [chat, theirs].map((each) => ({ ...each, archivedAt: 1, updatedAt: null }));
  await at.answer({ ...part([]), settled });
  expect(at.shown()).toContain("Ada · Settled");
  expect(at.shown()).not.toContain("Garden of Sam");
  await at.press("Task Garden, settled, Ada");
  expect(at.reopened.map(({ key }) => key)).toEqual(["g"]);
  expect(opened).toEqual([]);
  await act(async () => at.reopened[0]!.answer(new Error("Only a Manager can.")));
  expect(at.shown()).toContain("reopen Garden");
  expect(at.shown()).toContain("Only a Manager can");
  await at.press("Try again");
  await act(async () => at.reopened[1]!.answer());
  expect(opened).toEqual([{ kind: "task", botId: "ada", key: "g" }]);
});

it("#5364: a message in a settled chat opens at that message, once the chat is reopened and its messages are read", async () => {
  const opened: unknown[] = [];
  const at = await open((target) => opened.push(target));
  await at.type("plum");
  const reply = part(["A plum", "No plum"]);
  const hits = reply.hits.map((hit) => ({ ...hit, settled: true as const }));
  await at.answer({ ...reply, hits });
  expect(at.shown()).toContain(" · Settled");
  const [name, other] = tree!.root
    .findAllByProps({ role: "option" })
    .map(({ props }) => String(props["aria-label"]))
    .filter((label) => label.startsWith("Message in Garden, settled"));
  await at.press(name!);
  expect(at.reopened.map(({ key }) => key)).toEqual(["chat"]);
  // Nothing of it is asked for while it is still settled.
  expect(at.sent).toEqual([]);
  await act(async () => at.reopened[0]!.answer());
  expect(at.sent).toEqual([{ type: "openSession", key: "chat", preview: true }]);
  expect(opened).toEqual([]);
  const messageId = name!.includes("A plum") ? "A plum-0" : "No plum-1";
  const items = [
    { id: "row", messageId, role: "user", timestamp: NOVEMBER, blocks: [], text: "A plum" },
  ];
  const chat = {
    ...emptyActivity,
    ...{ sessionKey: "chat", sessionId: "chat", status: "ready", hasMore: false, items },
  };
  const tasksByBot = { ada: [{ key: "chat", botId: "ada", sessionId: "chat", title: "Garden" }] };
  await at.news({ tasksByBot, transcripts: { chat } });
  expect(opened).toMatchObject([{ kind: "message", botId: "ada", key: "chat", messageId }]);
  // One that is no longer in the chat says so where it was pressed, and opens nothing.
  await at.press(other!.replace(", settled", ""));
  expect(at.shown()).toContain("isn't in the conversation's loaded messages");
  expect(opened).toHaveLength(1);
});

it("#5364: a chat settled on another device while a result in it stands is reopened too", async () => {
  const at = await open();
  await at.type("plum");
  const listed = { key: "chat", botId: "ada", sessionId: "chat", title: "Garden" };
  await at.news({ tasksByBot: { ada: [listed] } });
  await at.answer(part(["A plum"]));
  expect(at.shown()).not.toContain("Settled");
  await at.news({ tasksByBot: { ada: [] } });
  expect(at.shown()).toContain(" · Settled");
  const [name] = tree!.root
    .findAllByProps({ role: "option" })
    .map(({ props }) => String(props["aria-label"]));
  expect(name).toMatch(/^Message in Garden, settled/);
  await at.press(name!);
  expect(at.reopened.map(({ key }) => key)).toEqual(["chat"]);
  // What the app still holds of it isn't searched for the message before it is reopened.
  const chat = { ...emptyActivity, sessionKey: "chat", sessionId: "chat", status: "ready" };
  await at.news({ transcripts: { chat: { ...chat, hasMore: false, items: [] } } });
  expect(at.shown()).toContain("Opening…");
  expect(at.sent).toEqual([]);
});
