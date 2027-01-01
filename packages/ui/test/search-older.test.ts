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
  const archives: {
    botId: string;
    stamp: unknown;
    after: unknown;
    answer: (tasks: unknown[], more?: boolean) => void;
    fail: () => void;
  }[] = [];
  const asked: {
    query: string;
    readsOn?: true;
    after?: SearchedTo;
    settledAfter?: SearchedTo;
    answer(reply: MessageSearch | Error): void;
  }[] = [];
  bridge = {
    info: { engine: true },
    subscribe: () => () => {},
    send: async (command: unknown) => void sent.push(command),
    invoke: (command: {
      botId: string;
      stamp?: unknown;
      type: string;
      key: string;
      query: string;
      readsOn?: true;
      after?: SearchedTo;
      settledAfter?: SearchedTo;
    }) =>
      command.type === "listArchived"
        ? new Promise((resolve, reject) =>
            archives.push({
              botId: command.botId,
              stamp: command.stamp,
              after: command.after,
              answer: (tasks, more = false) => resolve({ tasks, more }),
              fail: () => reject(new Error("Read interrupted")),
            }),
          )
        : command.type === "restoreTask"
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
                  ...(command.settledAfter && { settledAfter: command.settledAfter }),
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
    routines: { status: "ready", routines: [], omitted: 0 },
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
    archives,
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

const news = (
  at: Awaited<ReturnType<typeof open>>,
  items: object[],
  text = "",
  tasksByBot: object = {},
) =>
  at.news({
    tasksByBot,
    transcripts: {
      chat: {
        ...emptyActivity,
        sessionKey: "chat",
        status: "ready",
        items,
        live: { runId: "r", text },
      },
    },
  });
const wait = (ms = 300) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const person = { id: "one", messageId: "one", role: "user", blocks: [], timestamp: NOVEMBER };

it("#8459: loading old history is quiet but a first page with a new message refreshes Search", async () => {
  const at = await open();
  await at.type("plum");
  await at.answer(part([]));
  await news(at, [{ ...person, timestamp: Date.now() - 1000 }]);
  await wait();
  expect(at.asked).toHaveLength(1);
  await at.news({ transcripts: {} });
  await wait();
  await news(at, [{ ...person, id: "new", timestamp: Date.now() }]);
  await wait();
  expect(at.asked).toHaveLength(2);
});

it("#8459: continuous arrivals cannot put off a refresh indefinitely", async () => {
  const at = await open();
  await news(at, []);
  await at.type("plum");
  await at.answer(part([]));
  for (let i = 0; i < 6; i++) {
    await news(at, [{ ...person, id: String(i) }]);
    await wait(200);
  }
  expect(at.asked).toHaveLength(2);
});

it("#8459: a refresh reads through a burst to the first overlap and replaces only the span it read", async () => {
  const at = await open();
  await news(at, []);
  await at.type("plum");
  const old = part(["gone", "edited", "kept"]);
  old.hits.forEach((hit, i) => {
    hit.timestamp = NOVEMBER - i;
  });
  await at.answer(old);
  await news(at, [person]);
  await wait();
  await at.answer(
    part(
      Array.from({ length: 25 }, (_, n) => "new " + n),
      NOVEMBER,
    ),
  );
  expect(at.asked.at(-1)?.after?.at).toBe(NOVEMBER);
  const next = part(["another"], NOVEMBER - 1);
  next.hits.push({ ...old.hits[1]!, snippet: "corrected" });
  await at.answer(next);
  await at.press("Show all 28 messages");
  expect(
    at
      .rows()
      .map((row) => row.replace(/^> /, ""))
      .slice(-3),
  ).toEqual(["another", "corrected", "kept"]);
  expect(at.shown()).not.toContain("gone-0");
});

/** Both out at once: the page that reads on after `kept`, and a refresh for a new message. */
async function refreshWhileReading(kept: MessageSearch) {
  const at = await open();
  await news(at, []);
  await at.type("plum");
  await at.answer(kept);
  await news(at, [person]);
  await wait();
  await at.answer(part([], NOVEMBER - 1));
  const [first, second] = at.asked.slice(2);
  const [page, refresh] = first!.after ? [first!, second!] : [second!, first!];
  expect([page.after?.at, refresh.after]).toEqual([NOVEMBER - 1, undefined]);
  return { at, page, refresh };
}

it("#8459: a refresh leaves a message past the list's end to the page on its way there", async () => {
  const hits = part(["New", "Kept", "Next"]).hits.map((hit, i) => ({
    ...hit,
    timestamp: NOVEMBER + 1 - i,
  }));
  hits[2]!.timestamp -= 1;
  const kept = { ...part([], NOVEMBER), hits: hits.slice(1, 2) };
  const { at, page, refresh } = await refreshWhileReading(kept);
  await act(async () => refresh.answer({ ...part([], NOVEMBER - 2), hits }));
  expect(at.rows()).toEqual(["New", "> Kept"]);
  await act(async () => page.answer({ ...part([]), hits: hits.slice(2) }));
  expect(at.rows()).toEqual(["New", "> Kept", "Next"]);
});

it("#8459: a page asked for before the list started over stays out of it", async () => {
  const { at, page, refresh } = await refreshWhileReading(part(["Old"], NOVEMBER));
  await act(async () => refresh.answer(part(["New"])));
  await act(async () => page.answer(part(["Older"])));
  expect(at.rows()).toEqual(["New"]);
});

it("#8459: open Search adds complete messages in batches, keeping the chosen row and older pages through live pieces", async () => {
  const at = await open();
  await news(at, []);
  const bot = { ...person, id: "two", messageId: "two", role: "assistant" };
  await at.type("plum");
  await at.answer(part([]));
  expect(at.shown()).toContain("No results");
  await news(at, [person]);
  await wait();
  expect(at.asked).toHaveLength(2);
  const first = ["A plum", "Ripe plum", "Big plum", "Red plum"];
  await at.answer(part([...first, "Other plum"], NOVEMBER));
  await at.answer(part(["Older plum"]));
  for (const _ of first) await at.key("ArrowDown");
  expect(at.rows()).toEqual([...first, "> Other plum", "Older plum"]);
  for (const text of ["A", "A new", "A new plum"]) {
    await news(at, [{ ...person }], text);
    await wait();
  }
  expect(at.asked).toHaveLength(3);
  await news(at, [person, { ...person, id: "three", messageId: "three" }]);
  await news(at, [person, bot]);
  await wait();
  expect(at.asked).toHaveLength(4);
  expect(at.shown()).not.toMatch(/Searching…|No results/);
  const fresh = part(["A new plum"]);
  await at.answer({
    ...fresh,
    hits: [...fresh.hits, ...part([...first, "Other plum"]).hits, ...part(["Older plum"]).hits],
  });
  expect(at.rows()).toEqual(["A new plum", ...first, "> Other plum", "Older plum"]);
});

it("#8485: a reply that lands above a waiting message refreshes Search; older history and a deletion don't", async () => {
  const at = await open();
  const [old, first, reply, waiting] = ["old", "first", "reply", "waiting"].map((id) => ({
    ...person,
    id,
  }));
  await news(at, [first!, waiting!]);
  await at.type("plum");
  await at.answer(part([]));
  await news(at, [old!, first!, waiting!]);
  await wait();
  await news(at, [old!, waiting!]);
  await wait();
  expect(at.asked).toHaveLength(1);
  await news(at, [old!, reply!, waiting!]);
  await wait();
  expect(at.asked).toHaveLength(2);
});

it("#8485: a refresh from before Try again leaves what it found in place", async () => {
  const at = await open();
  await news(at, []);
  await at.type("plum");
  await at.answer(new Error("busy"));
  await news(at, [person]);
  await wait();
  await at.press("Try again");
  const [added, kept] = part(["New", "Kept"]).hits;
  await act(async () => at.asked[1]!.answer({ ...part([], NOVEMBER), hits: [kept!] }));
  const rest = at.asked.slice(2);
  await act(async () =>
    rest.find(({ after }) => !after)!.answer({ ...part([]), hits: [added!, kept!] }),
  );
  await act(async () => rest.find(({ after }) => after)?.answer(part([])));
  expect(at.rows()).toEqual(["> New", "Kept"]);
});

it("#8485: once a refresh takes the chosen message away, Return opens nothing until another is chosen", async () => {
  const at = await open();
  const tasksByBot = { ada: [{ key: "chat", botId: "ada", title: "Garden", sessionId: "chat" }] };
  const say = async (...ids: string[]) => {
    const items = ids.map((id) => ({ ...person, id }));
    const chat = { ...emptyActivity, sessionKey: "chat", status: "ready", items };
    await at.news({ tasksByBot, transcripts: { chat } });
    await wait();
  };
  await say();
  await at.type("plum");
  const { hits } = part(["First", "Second", "Third"]);
  await at.answer({ ...part([]), hits });
  await say("one");
  await at.answer({ ...part([]), hits: hits.slice(1) });
  // Nobody chose the first row, so the next takes its place.
  expect(at.rows()).toEqual(["> Second", "Third"]);
  await at.key("ArrowDown");
  await say("one", "two");
  await at.answer({ ...part([]), hits: hits.slice(1, 2) });
  expect(at.rows()).toEqual(["Second"]);
  const before = at.sent.length;
  await at.key("Enter");
  expect(at.sent).toHaveLength(before);
  await at.key("ArrowDown");
  expect(at.rows()).toEqual(["> Second"]);
});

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

it("#8909: a link is found by either kind of apostrophe in its address", async () => {
  const at = await open();
  const listed = { key: "chat", botId: "ada", sessionId: "chat", title: "Garden" };
  const blocks = [{ kind: "text", text: "See https://notes.example/ada's-day" }];
  await news(at, [{ ...person, blocks }], "", { ada: [listed] });
  await at.type("ada’s");
  await at.answer(part([]));
  expect(at.shown()).toContain("https://notes.example/ada's-day");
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
  expect(at.shown()).not.toContain("Settled");
  expect(at.archives).toHaveLength(1);
  await act(async () =>
    at.archives[0]!.answer([{ ...listed, archivedAt: 1, updatedAt: null, preview: null }]),
  );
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

it("#6505: losing a different chat keeps the results and a deleted match never offers Reopen", async () => {
  const at = await open();
  const listed = { key: "chat", botId: "ada", sessionId: "chat", title: "Garden" };
  const other = { ...listed, key: "other", sessionId: "other" };
  await at.news({ tasksByBot: { ada: [listed, other] } });
  await at.type("plum");
  await at.answer(part(["A plum"]));
  await at.news({ tasksByBot: { ada: [listed] } });
  expect(at.asked).toHaveLength(1);
  expect(at.shown()).toContain("A plum");
  await at.news({ tasksByBot: { ada: [] } });
  expect(at.archives).toHaveLength(1);
  expect(at.shown()).not.toContain("Settled");
  expect(at.shown()).not.toContain("Reopen");
  await at.key("Enter");
  expect(at.reopened).toEqual([]);
  await act(async () => at.archives[0]!.answer([]));
  expect(at.shown()).not.toContain("A plum");
  await at.news({ tasksByBot: { ada: [] } });
  expect(at.archives).toHaveLength(1);
  expect(at.sent).toEqual([]);
});

it("#6505: a delayed search answer from before deletion cannot restore the old match", async () => {
  const at = await open();
  const listed = { key: "chat", botId: "ada", sessionId: "chat", title: "Garden" };
  await at.news({ tasksByBot: { ada: [listed] } });
  await at.type("plum");
  await at.news({ tasksByBot: { ada: [] } });
  await at.answer(part(["Old plum"]));
  expect(at.archives).toHaveLength(1);
  expect(at.shown()).not.toContain("Old plum");
  await act(async () => at.archives[0]!.answer([]));
  expect(at.shown()).not.toContain("Old plum");
  expect(at.reopened).toEqual([]);
});

const garden = { key: "chat", botId: "ada", sessionId: "chat", title: "Garden" };
const shed = { ...garden, key: "shed", sessionId: "shed", title: "Shed" };
const both = { tasksByBot: { ada: [garden, shed] } };
const remaining = { tasksByBot: { ada: [shed] } };
const twoRows = (settled = false) => {
  const r = part(["First"]);
  return {
    ...r,
    titles: { ...r.titles, shed: "Shed" },
    hits: [
      ...r.hits,
      {
        ...r.hits[0]!,
        sessionKey: "shed",
        sessionId: "shed",
        messageId: "second",
        snippet: "Second",
        ...(settled && { settled: true as const }),
      },
    ],
  };
};
it("#6505: removing one result keeps a different result selected while checking Settled", async () => {
  const at = await open();
  await at.news(both);
  await at.type("plum");
  await at.answer(twoRows());
  await at.key("ArrowDown");
  expect(at.rows()).toContain("> Second");
  await at.news(remaining);
  expect(at.rows()).toEqual(["> Second"]);
  await act(async () => at.archives[0]!.answer([]));
  expect(at.rows()).toEqual(["> Second"]);
  await at.key("Enter");
  expect(at.sent).toContainEqual({ type: "openSession", key: "shed", preview: true });
});
it("#6505: closing another chat leaves the message preview in progress", async () => {
  const opened: unknown[] = [];
  const at = await open((target) => opened.push(target));
  await at.news(both);
  await at.type("plum");
  await at.answer(twoRows());
  await at.key("ArrowDown");
  await at.key("Enter");
  expect(at.shown()).toContain("Opening…");
  await at.news(remaining);
  expect(at.shown()).toContain("Opening…");
  const item = {
    id: "row",
    messageId: "second",
    role: "user",
    timestamp: NOVEMBER,
    blocks: [],
    text: "Second",
  };
  await at.news({
    ...remaining,
    transcripts: {
      shed: {
        ...emptyActivity,
        sessionKey: "shed",
        sessionId: "shed",
        status: "ready",
        hasMore: false,
        items: [item],
      },
    },
  });
  expect(opened).toMatchObject([{ kind: "message", key: "shed", messageId: "second" }]);
});
it("#6505: losing an active match keeps a different chat's Reopen in progress", async () => {
  const at = await open();
  await at.news({ tasksByBot: { ada: [garden] } });
  await at.type("plum");
  await at.answer(twoRows(true));
  await at.key("ArrowDown");
  await at.key("Enter");
  expect(at.reopened.map((r) => r.key)).toEqual(["shed"]);
  await at.news({ tasksByBot: { ada: [] } });
  await act(async () => at.reopened[0]!.answer());
  expect(at.sent).toContainEqual({ type: "openSession", key: "shed", preview: true });
});
it("#6505: a lost title alone can return as a confirmed settled task", async () => {
  const at = await open();
  await at.news(both);
  await at.type("garden");
  await at.answer(part([]));
  expect(at.shown()).toContain("Task Garden");
  await at.news(remaining);
  expect(at.archives).toHaveLength(1);
  expect(at.archives[0]).toMatchObject({ botId: "ada", stamp: { gatewayId: "e", hello: 1 } });
  await act(async () =>
    at.archives[0]!.answer([{ ...garden, archivedAt: 1, updatedAt: null, preview: null }]),
  );
  expect(at.shown()).toContain("Task Garden, settled");
});
it("#6505: other tasks can leave while reading older messages without losing pages", async () => {
  const at = await open();
  const third = { ...garden, key: "third", sessionId: "third" };
  await at.news({ tasksByBot: { ada: [garden, shed, third] } });
  await at.type("plum");
  await at.answer(part(["First"], NOVEMBER));
  await at.news(both);
  expect(at.shown()).toContain("First");
  expect(at.archives).toHaveLength(0);
  for (let n = 1; n < SEARCH_PARTS; n += 1) await at.answer(part([], NOVEMBER - n));
  await at.press("Search older messages");
  const last = twoRows();
  await at.answer({ ...last, hits: last.hits.slice(1) });
  expect(at.rows()).toContain("Second");
  await at.news(remaining);
  expect(at.rows()).toContain("Second");
  expect(at.asked).toHaveLength(SEARCH_PARTS + 1);
});
it("#6505: a decrease in Settled rechecks a previously settled result before another Reopen", async () => {
  const at = await open();
  await at.news({ bots: [{ id: "ada", name: "Ada", archivedTasks: 1 }] });
  await at.type("plum");
  const r = part(["First"]);
  await at.answer({ ...r, hits: r.hits.map((hit) => ({ ...hit, settled: true as const })) });
  expect(at.shown()).toContain("Settled");
  await at.news({ bots: [{ id: "ada", name: "Ada" }] });
  expect(at.shown()).not.toContain("Reopen");
  await at.key("Enter");
  expect(at.reopened).toEqual([]);
});

const archivedGarden = { ...garden, archivedAt: 1, updatedAt: null, preview: null };
const oneSettled = { bots: [{ id: "ada", name: "Ada", archivedTasks: 1 }] };
it("#6505: a chat found only by name disappears after it is settled and then deleted", async () => {
  const at = await open();
  await at.news(both);
  await at.type("garden");
  await at.answer(part([]));
  await at.news({ ...remaining, ...oneSettled });
  await act(async () => at.archives[0]!.answer([archivedGarden]));
  expect(at.shown()).toContain("Task Garden, settled");
  await at.news(remaining);
  expect(at.shown()).not.toContain("Reopen");
  await act(async () => at.archives[1]!.answer([]));
  expect(at.shown()).not.toContain("Task Garden");
});
it("#6505: a deleted settled chat cannot slip in with a delayed first search reply", async () => {
  const at = await open();
  await at.news(oneSettled);
  await at.type("garden");
  await at.news(remaining);
  await at.answer({ ...part([]), settled: [archivedGarden] });
  expect(at.shown()).not.toContain("Reopen");
  await act(async () => at.archives[0]!.answer([]));
  expect(at.shown()).not.toContain("Task Garden");
});
it("#6505: an older Settled answer cannot relabel a result after a new search", async () => {
  const at = await open();
  await at.news(both);
  await at.type("garden");
  await at.answer(part([]));
  await at.news(remaining);
  await at.type("shed");
  await at.answer(part([]));
  await act(async () => at.archives[0]!.answer([archivedGarden]));
  expect(at.shown()).not.toContain("Reopen");
  expect(at.shown()).toContain("Task Shed");
});

const withArchivedShed = async () => {
  const at = await open();
  const live = { tasksByBot: { ada: [garden] } };
  await at.news({ ...live, bots: [{ id: "ada", name: "Ada", archivedTasks: 2 }] });
  await at.type("plum");
  await at.answer(twoRows(true));
  await at.key("ArrowDown");
  expect(at.rows()).toContain("> Second");
  await at.news({ ...live, ...oneSettled });
  return at;
};
const archivedShed = { ...shed, archivedAt: 1, updatedAt: null, preview: null };
it("#6505: Enter cannot switch to the first row while checking the selected settled message", async () => {
  const at = await withArchivedShed();
  await at.key("Enter");
  expect(at.sent).toEqual([]);
  expect(at.reopened).toEqual([]);
  await act(async () => at.archives[0]!.answer([archivedShed]));
  expect(at.rows()).toContain("> Second");
  await at.key("Enter");
  expect(at.reopened.map((row) => row.key)).toEqual(["shed"]);
});
it("#6505: a failed Settled check leaves the selected row available for a retry", async () => {
  const at = await withArchivedShed();
  await act(async () => at.archives[0]!.fail());
  expect(at.shown()).toContain("Try again");
  await at.key("Enter");
  expect(at.sent).toEqual([]);
  expect(at.reopened).toEqual([]);
  await act(async () => at.archives[1]!.answer([archivedShed]));
  expect(at.rows()).toContain("> Second");
});
it("#6505: checking a settled message can continue past the automatic page limit", async () => {
  const at = await withArchivedShed();
  for (let i = 0; i < SEARCH_PARTS; i++)
    await act(async () =>
      at.archives[i]!.answer([{ ...archivedGarden, key: "other" + i, archivedAt: 100 - i }], true),
    );
  expect(at.shown()).toContain("Keep checking");
  await at.key("Enter");
  expect(at.sent).toEqual([]);
  expect(at.reopened).toEqual([]);
  expect(at.archives[SEARCH_PARTS]!.after).toEqual({
    key: "other" + (SEARCH_PARTS - 1),
    archivedAt: 101 - SEARCH_PARTS,
  });
  await act(async () => at.archives[SEARCH_PARTS]!.answer([archivedShed]));
  expect(at.rows()).toContain("> Second");
});
it("#6505: deleting one settled chat and settling another together leaves no stale Reopen", async () => {
  const at = await open();
  await at.news({ ...oneSettled, tasksByBot: { ada: [garden] } });
  await at.type("plum");
  await at.answer(twoRows(true));
  await at.news({ ...oneSettled, tasksByBot: { ada: [] } });
  expect(at.shown()).not.toContain("Reopen");
  await act(async () => at.archives[0]!.answer([archivedGarden]));
  expect(at.rows()).toEqual(["> First"]);
});

/** A settled chat's message first, then the selected one, whose chat was just settled elsewhere. */
const withChosenShedSettled = async (onOpen?: (target: unknown) => void) => {
  const at = await open(onOpen);
  await at.news({ ...oneSettled, tasksByBot: { ada: [shed] } });
  await at.type("plum");
  const found = twoRows();
  const [first, second] = found.hits;
  await at.answer({ ...found, hits: [{ ...first!, settled: true }, second!] });
  await at.key("ArrowDown");
  expect(at.rows()).toEqual(["First", "> Second"]);
  await at.news({ bots: [{ id: "ada", name: "Ada", archivedTasks: 2 }] });
  expect(at.archives).toHaveLength(1);
  return at;
};
it("#6599: Enter reopens no other chat while the selected message's chat is checked", async () => {
  const opened: unknown[] = [];
  const at = await withChosenShedSettled((target) => opened.push(target));
  await at.key("Enter");
  expect(at.reopened).toEqual([]);
  expect(at.sent).toEqual([]);
  expect(at.rows()).toEqual(["First"]);
  await act(async () => at.archives[0]!.answer([archivedShed, archivedGarden]));
  expect(at.rows()).toEqual(["First", "> Second"]);
  await at.key("Enter");
  expect(at.reopened.map(({ key }) => key)).toEqual(["shed"]);
  expect(opened).toEqual([]);
});
it("#6599: another result chosen during the check stays selected and opens", async () => {
  const at = await withChosenShedSettled();
  await at.key("ArrowDown");
  expect(at.rows()).toEqual(["> First"]);
  await act(async () => at.archives[0]!.answer([archivedShed, archivedGarden]));
  expect(at.rows()).toEqual(["> First", "Second"]);
  await at.key("Enter");
  expect(at.reopened.map(({ key }) => key)).toEqual(["chat"]);
});
it("#6599: Enter waits for a new choice when the selected message's chat turns out deleted", async () => {
  const at = await withChosenShedSettled();
  await act(async () => at.archives[0]!.answer([archivedGarden]));
  expect(at.rows()).toEqual(["First"]);
  await at.key("Enter");
  expect(at.reopened).toEqual([]);
  await at.key("ArrowDown");
  await at.key("Enter");
  expect(at.reopened.map(({ key }) => key)).toEqual(["chat"]);
});
it("#6599: Enter reopens no other chat after a failed check or while it is tried again", async () => {
  const at = await withChosenShedSettled();
  await act(async () => at.archives[0]!.fail());
  await at.key("Enter");
  expect(at.reopened).toEqual([]);
  await at.press("Try again in Settled");
  expect(at.archives).toHaveLength(2);
  await at.key("Enter");
  expect(at.reopened).toEqual([]);
  await act(async () => at.archives[1]!.answer([archivedShed, archivedGarden]));
  expect(at.rows()).toEqual(["First", "Second"]);
});
it("#6599: a selected task found by its name stays selected after its chat is checked", async () => {
  const opened: unknown[] = [];
  const at = await open((target) => opened.push(target));
  const selected = () =>
    tree!.root
      .findAllByProps({ role: "option", "aria-selected": true })
      .map(({ props }) => String(props["aria-label"]));
  await at.news(both);
  await at.type("e");
  await at.answer(part([]));
  await at.key("ArrowDown");
  expect(selected()).toEqual([expect.stringMatching(/^Task Shed, Ada/)]);
  await at.news({ ...oneSettled, tasksByBot: { ada: [garden] } });
  expect(selected()).toEqual([]);
  await at.key("Enter");
  expect(opened).toEqual([]);
  await act(async () => at.archives[0]!.answer([archivedShed]));
  expect(selected()).toEqual([expect.stringMatching(/^Task Shed, settled/)]);
});
it("#6599: a first result nobody moved to gives Enter to no other exact match while it is checked", async () => {
  const at = await open();
  await at.news({ ...oneSettled, tasksByBot: { ada: [garden] } });
  await at.type("plum");
  const found = twoRows(true);
  const [first, second] = found.hits;
  await at.answer({
    ...found,
    hits: [
      { ...first!, snippet: "First plum" },
      { ...second!, snippet: "Second plum" },
    ],
  });
  expect(at.rows()).toEqual(["> First plum", "Second plum"]);
  await at.news({ bots: [{ id: "ada", name: "Ada", archivedTasks: 2 }] });
  expect(at.rows()).toEqual(["Second plum"]);
  await at.key("Enter");
  expect(at.reopened).toEqual([]);
});
it("#6599: a task first by its name is selected again after its check, above no other exact match", async () => {
  const opened: unknown[] = [];
  const at = await open((target) => opened.push(target));
  const selected = () =>
    tree!.root
      .findAllByProps({ role: "option", "aria-selected": true })
      .map(({ props }) => String(props["aria-label"]));
  const twin = { ...shed, key: "twin", sessionId: "twin" };
  await at.news({ tasksByBot: { ada: [shed, twin] } });
  await at.type("shed");
  await at.answer(part([]));
  expect(selected()).toEqual([expect.stringMatching(/^Task Shed, Ada/)]);
  await at.news({ ...oneSettled, tasksByBot: { ada: [twin] } });
  expect(selected()).toEqual([]);
  await at.key("Enter");
  expect(opened).toEqual([]);
  await act(async () => at.archives[0]!.answer([archivedShed]));
  expect(selected()).toEqual([expect.stringMatching(/^Task Shed, settled/)]);
  await at.key("Enter");
  expect(at.reopened.map(({ key }) => key)).toEqual(["shed"]);
  expect(opened).toEqual([]);
});

it("#7162: Show more settled chats keeps earlier titles and reads past a filtered page", async () => {
  const at = await open();
  await at.type("Garden");
  const first = { at: 3, id: "one" };
  const second = { at: 2, id: "two" };
  const more = "Show more settled chats";
  await at.answer({ ...part([]), settled: [archivedGarden], settledNext: first });
  expect(at.shown()).toContain(more);
  await at.press(more);
  expect(at.asked.at(-1)?.settledAfter).toEqual(first);
  await at.answer({ ...part([]), settled: [], settledNext: second });
  expect(at.asked.at(-1)?.settledAfter).toEqual(second);
  await at.answer(new Error("Interrupted"));
  expect(at.shown()).toContain("Garden, settled");
  expect(at.shown()).toContain("Couldn't load more settled chats");
  await at.press(more);
  expect(at.asked.at(-1)?.settledAfter).toEqual(second);
  await at.answer({ ...part([]), settled: [{ ...archivedShed, title: "Garden shed" }] });
  expect(at.shown()).toContain("Garden, settled");
  expect(at.shown()).toContain("Garden shed, settled");
  expect(at.shown()).not.toContain(more);
});

it("#7162: Search reads past an inaccessible first page and drops the answer when the words change", async () => {
  const at = await open();
  await at.type("Garden");
  const next = { at: 4, id: "first" };
  await at.answer({
    ...part([]),
    settled: [{ ...archivedGarden, cantChange: true }],
    settledNext: next,
  });
  expect(at.asked.at(-1)?.settledAfter).toEqual(next);
  expect(at.shown()).not.toContain("No results");
  await at.type("Pear");
  await act(async () =>
    at.asked[1]!.answer({
      ...part([]),
      settled: [archivedGarden],
      settledNext: { at: 2, id: "last" },
    }),
  );
  await at.answer(part([]));
  expect(at.shown()).not.toContain("Garden, settled");
  expect(at.shown()).not.toContain("Show more settled chats");
});

it("#7162: after three empty pages Search waits for a press before reading up to three more", async () => {
  const at = await open();
  await at.type("Garden");
  for (let n = 1; n <= 6; n++) {
    const next = { at: 10 - n, id: String(n) };
    await at.answer({ ...part([]), settled: [], settledNext: next });
    if (n % 3 === 0) {
      expect(at.asked).toHaveLength(n);
      expect(at.shown()).not.toContain("No results");
      await at.press("Show more settled chats");
    }
    expect(at.asked.at(-1)?.settledAfter).toEqual(next);
  }
  await at.answer({ ...part([]), settled: [archivedGarden] });
  expect(at.shown()).toContain("Garden, settled");
});
