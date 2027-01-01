// A new bot's draft with two windows open or the browser's storage full (#3877), passages over a
// restart (#1564), and a waiting message put back in its draft as the app ends (#6623). Two windows
// are two copies of the modules over one storage, which holds only so much, as a browser's does.
// Every text is invented.
import {
  initialState,
  quotedMessage,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Quote,
  type Task,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENTRY, entryOf, entryValue } from "../src/kept-drafts.ts";
import type { Composer } from "../src/Composer.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

const kept = new Map<string, string>();
/** Characters the storage holds, names and values; a write past it is refused. */
let room = Infinity;
/** Told after each change to the storage: the app can end there. */
let wrote = () => {};
const used = () => [...kept].reduce((sum, [key, value]) => sum + key.length + value.length, 0);

beforeEach(() => {
  kept.clear();
  room = Infinity;
  wrote = () => {};
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => {
      const before = kept.get(key);
      const more = value.length - (before === undefined ? -key.length : before.length);
      if (more > 0 && used() + more > room) throw new Error("QuotaExceededError");
      kept.set(key, value);
      wrote();
    },
    removeItem: (key: string) => {
      if (kept.delete(key)) wrote();
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

/** A window: the modules as it loads them, its memory its own. Also the same window started again. */
async function openWindow() {
  vi.resetModules();
  const [composer, drafts, quotes, forget, unsent] = [
    await import("../src/Composer.tsx"),
    await import("../src/kept-drafts.ts"),
    await import("../src/quotes.ts"),
    await import("../src/bots/forget-typed.ts"),
    await import("../src/unsent-message.ts"),
  ];
  // As a start of the app does.
  drafts.undoJoins();
  // As its message box writes what is typed.
  const writeDraft = (key: string, words: string) => drafts.writeEntry(key, words, false, "", null);
  return { ...composer, ...drafts, ...quotes, ...forget, ...unsent, writeDraft };
}

const ENGINE = "e1";
const SCOPE = `engine:${ENGINE}`;
const STAND_IN = "agent:sorrel:main";
const LISTED = "9b0c4f8e-2d61-4a57-9a31-5c0f3e7d2b10";
const FROM = `${SCOPE}|${STAND_IN}`;
const TO = `${SCOPE}|${LISTED}`;
type Window = Awaited<ReturnType<typeof openWindow>>;
const arrive = (window: Window) => window.followDraft(SCOPE, ENGINE, STAND_IN, LISTED);
/** What the arrived chat's box shows as it is drawn. */
const shown = (window: Window) => window.readDraft(window.draftHome(TO));

it("#6634: settling two messages for different apps keeps the words without either tag", async () => {
  const window = await openWindow();
  const place = { gatewayId: ENGINE, taskKey: LISTED };
  for (const app of ["garden", "workouts"])
    window.keepTakenBack(SCOPE, place, { id: app }, { text: app, app, attachments: [] });
  expect(shown(window)).toBe("workouts\n\ngarden");
  expect(window.readDraftApp(TO)).toBe("");
});

it("#6634: an app tag kept only in memory follows the words to the listed chat", async () => {
  const window = await openWindow();
  window.writeDraft(FROM, "Add a chart");
  room = used();
  window.writeDraftApp(FROM, "garden");
  room = Infinity;
  arrive(window);
  expect(shown(window)).toBe("Add a chart");
  expect(window.readDraftApp(TO)).toBe("garden");
});

describe("#3877: a new bot's draft with two windows open", () => {
  it("#3877: the words of both windows are one draft, the shown one first, and clearing it brings neither back", async () => {
    const [a, b] = [await openWindow(), await openWindow()];
    a.writeDraft(FROM, "Water the beds");
    b.writeDraft(FROM, "Pick the beans");
    expect(arrive(a)).toBe(false);
    expect(arrive(b)).toBe(false);
    for (const window of [a, b, await openWindow()])
      expect(shown(window)).toBe("Water the beds\n\nPick the beans");
    expect(kept.has(`clawtrate.draft-entry.${FROM}`)).toBe(false);
    b.writeDraft(TO, "");
    for (const window of [b, await openWindow()]) {
      // Empty at both, so the box stays as it is.
      expect(arrive(window)).toBe(true);
      expect(shown(window)).toBe("");
    }
  });

  it("#6928: the words of both windows are there once each, wherever the app ends in the move", async () => {
    const [a, b] = [await openWindow(), await openWindow()];
    for (const window of [a, b]) window.drawnWith(FROM, "");
    a.writeDraft(FROM, "Water the beds");
    b.writeDraft(FROM, "Pick the beans");
    const ends = [new Map(kept)];
    const { setItem, removeItem } = globalThis.localStorage;
    globalThis.localStorage.setItem = (key, value) => {
      setItem(key, value);
      ends.push(new Map(kept));
    };
    globalThis.localStorage.removeItem = (key) => {
      removeItem(key);
      ends.push(new Map(kept));
    };
    arrive(a);
    Object.assign(globalThis.localStorage, { setItem, removeItem });
    expect(ends.length).toBeGreaterThan(2);
    for (const [at, end] of ends.entries()) {
      kept.clear();
      for (const [key, value] of end) kept.set(key, value);
      const again = await openWindow();
      arrive(again);
      const lines = shown(again).split("\n").filter(Boolean);
      expect(lines, `change ${at}`).toEqual(["Water the beds", "Pick the beans"]);
    }
  });

  it("#3877: typing goes on in the window it was typed in when another window moved the draft first", async () => {
    const [a, b] = [await openWindow(), await openWindow()];
    b.writeDraft(FROM, "Water the beds");
    expect(arrive(a)).toBe(true);
    b.draftAnew(FROM);
    b.writeDraft(FROM, "Water the beds on the left");
    expect(arrive(b)).toBe(true);
    expect(shown(b)).toBe("Water the beds on the left");
    expect(b.keptDraft(TO)).toBe("Water the beds on the left");
    // Shortened there later, the longer words don't come back.
    b.writeDraft(TO, "Water");
    expect(arrive(b)).toBe(false);
    expect(shown(b)).toBe("Water");
  });

  it("#3877: a window that goes on typing at its stand-in adds nothing twice and loses nothing", async () => {
    const [a, b] = [await openWindow(), await openWindow()];
    b.writeDraft(FROM, "Pick the beans");
    a.writeDraft(TO, "Water the beds");
    arrive(a);
    expect(shown(a)).toBe("Water the beds\n\nPick the beans");
    // Its box still shows its own words, typed on and with a second part.
    b.draftAnew(FROM);
    b.writeDraft(FROM, "Pick the beans today\n\nand the peas");
    expect(arrive(b)).toBe(false);
    expect(shown(b)).toBe("Water the beds\n\nPick the beans today\n\nand the peas");
    // The very words that are in it already go in once.
    for (const again of ["Pick the beans today", "and the peas", "Water the beds"]) {
      b.draftAnew(FROM);
      b.writeDraft(FROM, again);
      arrive(b);
      expect(shown(b)).toBe("Water the beds\n\nPick the beans today\n\nand the peas");
    }
  });

  it("#3877: words typed in another window since this one's box was cleared stay beside those that arrive", async () => {
    const [a, b] = [await openWindow(), await openWindow()];
    a.writeDraft(TO, "");
    b.writeDraft(TO, "Water the beds");
    a.writeDraft(FROM, "Pick the beans");
    arrive(a);
    for (const window of [a, await openWindow()])
      expect(shown(window)).toBe("Water the beds\n\nPick the beans");
  });

  it("#3877: a draft typed in a stand-in drawn again follows as a new one does", async () => {
    const window = await openWindow();
    window.writeDraft(FROM, "Water the beds");
    arrive(window);
    window.writeDraft(TO, "");
    const later = await openWindow();
    later.draftAnew(FROM);
    later.writeDraft(FROM, "Pick the beans");
    expect(arrive(later)).toBe(true);
    expect(shown(later)).toBe("Pick the beans");
  });

  it("#3877: a message taken back into a stand-in drawn again follows as typed words do", async () => {
    const window = await openWindow();
    window.writeDraft(FROM, "Water the beds");
    arrive(window);
    window.writeDraft(TO, "");
    const later = await openWindow();
    later.keepTakenBack(
      SCOPE,
      { gatewayId: ENGINE, taskKey: STAND_IN },
      { id: "m1", text: "Pick the beans" } as never,
      { text: "Pick the beans", attachments: [] },
    );
    expect(arrive(later)).toBe(true);
    expect(shown(later)).toBe("Pick the beans");
  });

  it("#3877: what a deleted bot's stand-in kept goes with the bot", async () => {
    const window = await openWindow();
    window.writeDraft(TO, "Pick the beans");
    window.writeDraft(FROM, "Water the beds");
    arrive(window);
    window.forgetBot(ENGINE, "sorrel", [LISTED]);
    expect([...kept.keys()]).toEqual([]);
  });
});

describe("#3877: a new bot's draft with storage full", () => {
  it("#3877: a move storage refuses leaves the draft where it was, shown and typed on in the arrived chat", async () => {
    const window = await openWindow();
    window.writeDraft(FROM, "Water the beds");
    room = used();
    expect(arrive(window)).toBe(true);
    expect(shown(window)).toBe("Water the beds");
    expect([...kept.values()]).toEqual([window.entryValue("Water the beds", null)]);
    // Shorter now, so storage takes it.
    window.writeDraft(window.draftHome(TO), "Water it");
    const later = await openWindow();
    room = used();
    expect(arrive(later)).toBe(true);
    expect(shown(later)).toBe("Water it");
    // With room again it moves, once.
    room = Infinity;
    const last = await openWindow();
    expect(arrive(last)).toBe(true);
    expect(last.keptDraft(TO)).toBe("Water it");
    expect(kept.has(`clawtrate.draft-entry.${FROM}`)).toBe(false);
  });

  it("#3877: a draft left where it was stays shown over a restart with a passage quoted in the arrived chat", async () => {
    const window = await openWindow();
    window.writeDraft(FROM, "Water the beds");
    room = used();
    arrive(window);
    room = Infinity;
    const place = { gatewayId: ENGINE, taskKey: LISTED, sessionId: LISTED };
    const passage = { title: "plan.md", text: "Beds first", where: null, cut: false };
    window.addQuote(place, passage);
    for (const space of [used(), Infinity]) {
      room = space;
      const later = await openWindow();
      expect(arrive(later)).toBe(true);
      expect(shown(later)).toBe("Water the beds");
      expect(later.quotesAt(place).map(({ text }) => text)).toEqual(["Beds first"]);
    }
  });

  it("#3877: words stay saved at the stand-in when storage refuses every new write", async () => {
    const window = await openWindow();
    window.writeDraft(FROM, "Water the beds");
    // There is no room even to put the original back if the move deletes it.
    room = 0;
    expect(arrive(window)).toBe(true);
    expect(shown(window)).toBe("Water the beds");
    expect(window.unkeptDrafts().has(FROM)).toBe(false);
    expect((await openWindow()).keptDraft(FROM)).toBe("Water the beds");
  });

  it("#3877: a draft kept in the arrived chat after storage refused a move has the other joined to it", async () => {
    const a = await openWindow();
    a.writeDraft(FROM, "Water the beds");
    room = used();
    arrive(a);
    room = Infinity;
    const b = await openWindow();
    b.writeDraft(TO, "Pick the beans");
    arrive(a);
    for (const window of [a, await openWindow()])
      expect(shown(window)).toBe("Pick the beans\n\nWater the beds");
  });

  it("#7926: however little room there is, words that join a linked chat still go to the bot chosen for them", async () => {
    const bot = { botId: "yan", name: "Yan", insert: "@Yan" };
    for (const more of [0, 20, 50, 100, 200, 400, 800, 1600, 3200]) {
      kept.clear();
      room = Infinity;
      const window = await openWindow();
      window.writeDraft(FROM, "Water the beds");
      kept.set(`clawtrate.draft-hand-to.${FROM}`, JSON.stringify(bot));
      kept.set(`clawtrate.draft-tasks.${TO}`, JSON.stringify(["beans"]));
      const here = await openWindow();
      room = used() + more;
      arrive(here);
      room = Infinity;
      const later = await openWindow();
      arrive(later);
      expect(shown(later), `${more} more`).toBe("Water the beds");
      const to = kept.get(`clawtrate.draft-hand-to.${TO}`);
      expect(JSON.parse(to ?? "null"), `${more} more`).toEqual(bot);
      expect(kept.get(`clawtrate.draft-tasks.${TO}`), `${more} more`).toBe('["beans"]');
      expect([...kept.keys()].join()).not.toContain("draft-joining");
    }
  });

  it("#3877: a draft left where it was and then cleared stays cleared", async () => {
    const window = await openWindow();
    window.writeDraft(FROM, "Water the beds");
    room = used();
    arrive(window);
    window.writeDraft(window.draftHome(TO), "");
    expect(arrive(window)).toBe(true);
    expect(shown(window)).toBe("");
    const later = await openWindow();
    expect(arrive(later)).toBe(true);
    expect(shown(later)).toBe("");
  });
});

describe("#7819: a passage whose comment was changed in another window", () => {
  const place = { gatewayId: ENGINE, taskKey: LISTED };
  const chat = { gatewayId: ENGINE, task: { key: LISTED } as Task };
  const comments = (window: Window) => window.quotesAt(place).map(({ reply }) => reply?.comment);
  /** Two windows that show the same two passages, the comments on both changed in the other one. */
  async function changedThere() {
    const a = await openWindow();
    for (const comment of ["one", "two"]) {
      const reply = { at: 0, messageId: comment, comment };
      a.addQuote(place, { title: "Sorrel", text: comment, where: null, cut: false, reply });
    }
    const b = await openWindow();
    for (const { id, reply } of b.quotesAt(place)) b.editQuote(place, id, `${reply!.comment} more`);
    expect(comments(a)).toEqual(["one", "two"]);
    return a;
  }
  const NEWER = ["one more", "two more"];

  it("Remove leaves it and shows the newer comment, and the next Remove takes it", async () => {
    const a = await changedThere();
    const [first] = a.quotesAt(place);
    a.removeQuote(place, first!.id);
    expect(comments(a)).toEqual(NEWER);
    expect(comments(await openWindow())).toEqual(NEWER);
    a.removeQuote(place, first!.id);
    expect(comments(await openWindow())).toEqual(["two more"]);
  });

  it("Send takes it as it was shown, and the newer comment stays to be sent next", async () => {
    const a = await changedThere();
    const send = a.takeQuotes(place)!;
    expect(send.quotes.map(({ reply }) => reply?.comment)).toEqual(["one", "two"]);
    expect(comments(a)).toEqual(NEWER);
    expect(comments(await openWindow())).toEqual(NEWER);
    // It didn't go: each comes back as a passage of its own.
    send.settle(false);
    expect(comments(a)).toEqual(["one", "two", ...NEWER]);
    expect(new Set(a.quotesAt(place).map(({ id }) => id)).size).toBe(4);
  });

  it("Discard leaves every one that was changed", async () => {
    const a = await changedThere();
    a.discard(chat, a.unsentOf(chat));
    expect(comments(a)).toEqual(NEWER);
    expect(comments(await openWindow())).toEqual(NEWER);
    a.discard(chat, a.unsentOf(chat));
    expect(comments(await openWindow())).toEqual([]);
  });
});

describe("#1564: passages over a restart", () => {
  const place = { gatewayId: ENGINE, taskKey: LISTED, sessionId: LISTED };
  const passage = (text: string): Quote => ({
    title: "plan.md",
    text,
    where: "line 3",
    cut: false,
  });
  const texts = (window: Window, at = place) => window.quotesAt(at).map((each) => each.text);

  it("#1564: a send that didn't go brings its passages back, there after a restart as its words are", async () => {
    const window = await openWindow();
    window.addQuote(place, passage("one"));
    const reply = { at: 0, messageId: "m1", comment: "Go slower" };
    window.addQuote(place, { ...passage("two"), reply });
    const send = window.takeQuotes(place)!;
    expect(texts(await openWindow())).toEqual([]);
    send.settle(false);
    const later = await openWindow();
    // Not under another session with the task's key, nor before its own is known.
    expect(texts(later, { ...place, sessionId: "another" })).toEqual([]);
    expect(texts(later)).toEqual(["one", "two"]);
    expect(later.quotesAt(place)[1]!.reply).toEqual(reply);
    expect(later.heldQuoteCount()).toBe(0);
    // Sent, they are gone from there too.
    later.takeQuotes(place)!.settle(true);
    expect(texts(await openWindow())).toEqual([]);
    expect([...kept.keys()]).toEqual([]);
  });

  it("#1564: passages storage doesn't take count as lost with a restart, and those kept wrongly are left out", async () => {
    const window = await openWindow();
    room = 0;
    window.addQuote(place, passage("one"));
    expect(window.heldQuoteCount()).toBe(1);
    expect(window.quotePlaces()).toEqual([{ gatewayId: ENGINE, taskKey: LISTED }]);
    room = Infinity;
    window.addQuote(place, passage("two"));
    expect(window.heldQuoteCount()).toBe(0);
    for (const odd of ['{"quotes":[{"id":"x"},null]}', "{", "7"]) {
      kept.set(`clawtrate.draft-quotes.${TO}`, odd);
      expect(texts(await openWindow())).toEqual([]);
    }
  });

  it("#1564: two windows' passages for one task are both there after a restart", async () => {
    const [a, b] = [await openWindow(), await openWindow()];
    expect(texts(b)).toEqual([]);
    a.addQuote(place, passage("one"));
    b.addQuote(place, passage("two"));
    // Neither window shows the other's meanwhile.
    expect([texts(a), texts(b)]).toEqual([["one"], ["two"]]);
    expect(texts(await openWindow())).toEqual(["one", "two"]);
  });

  it("#1564: a passage sent or removed in one window goes from the other before that sends or adds one", async () => {
    const window = await openWindow();
    for (const text of ["one", "two"]) window.addQuote(place, passage(text));
    const [a, b, c] = [await openWindow(), await openWindow(), await openWindow()];
    for (const each of [a, b, c]) expect(texts(each)).toEqual(["one", "two"]);
    let told = 0;
    b.onQuotes(() => (told += 1));
    a.removeQuote(place, a.quotesAt(place)[0]!.id);
    b.addQuote(place, passage("three"));
    expect(texts(b)).toEqual(["two", "three"]);
    expect(told).toBeGreaterThan(0);
    b.takeQuotes(place)!.settle(true);
    // Both were sent there: nothing is left for this one to send again.
    expect(c.takeQuotes(place)!.quotes).toEqual([]);
    expect(texts(c)).toEqual([]);
    expect(texts(await openWindow())).toEqual([]);
  });

  it("#1564: passages storage has no room to move stay kept where they were, and go once sent", async () => {
    const standIn = { gatewayId: ENGINE, taskKey: STAND_IN };
    const window = await openWindow();
    window.addQuote(standIn, passage("one"));
    const before = [...kept];
    room = used();
    arrive(window);
    expect(texts(window)).toEqual(["one"]);
    expect(window.heldQuoteCount()).toBe(0);
    expect([...kept].filter(([key]) => key.includes("quotes"))).toEqual(before);
    // Another start shows them too, and moves them once there is room.
    const later = await openWindow();
    room = Infinity;
    arrive(later);
    expect(texts(later)).toEqual(["one"]);
    expect(kept.has(`clawtrate.draft-quotes.${FROM}`)).toBe(false);
    // The first window finds them where they went, and what it sends is gone everywhere.
    window.takeQuotes(place)!.settle(true);
    expect([...kept.keys()].filter((key) => key.includes("quotes"))).toEqual([]);
  });

  it("#1564: the last passage gone from one window leaves the other's bound to its session", async () => {
    const [a, b] = [await openWindow(), await openWindow()];
    expect(texts(b)).toEqual([]);
    a.addQuote(place, passage("one"));
    b.addQuote(place, passage("two"));
    a.takeQuotes(place)!.settle(true);
    const later = await openWindow();
    expect(texts(later, { ...place, sessionId: "another" })).toEqual([]);
    expect(texts(later)).toEqual(["two"]);
  });

  it("#1564: whoever counts what a restart would end is told when storage takes a passage after all", async () => {
    const window = await openWindow();
    const standIn = { gatewayId: ENGINE, taskKey: STAND_IN };
    room = 0;
    window.addQuote(standIn, passage("one"));
    expect(window.heldQuoteCount()).toBe(1);
    room = Infinity;
    const counts: number[] = [];
    window.onQuotes(() => counts.push(window.heldQuoteCount()));
    arrive(window);
    await Promise.resolve();
    expect(counts.at(-1)).toBe(0);
  });

  it("#1564: every passage of three messages taken back is there, and they go with their task", async () => {
    const window = await openWindow();
    for (const message of ["a", "b", "c"])
      window.bringBack(
        place,
        [1, 2, 3, 4, 5].map((at) => passage(`${message}${at}`)),
      );
    expect(texts(window)).toHaveLength(15);
    const later = await openWindow();
    expect(texts(later)).toEqual(texts(window));
    later.forgetWords(ENGINE, LISTED);
    expect(texts(later)).toEqual([]);
    expect([...kept.keys()]).toEqual([]);
  });

  it("#1564: past the places a window holds, the oldest is read again from storage", async () => {
    const window = await openWindow();
    const at = (n: number) => ({ gatewayId: ENGINE, taskKey: `task-${n}` });
    for (let n = 0; n < 40; n += 1) window.addQuote(at(n), passage(`p${n}`));
    expect(texts(window, { ...at(0), sessionId: "s" })).toEqual(["p0"]);
  });
});

describe("#6623: a waiting message put back in its draft as the app ends", () => {
  setUpRailWorld();
  const HOME = ENTRY + `${SCOPE}|t1`;
  const boxWords = (entries: Map<string, string>) => entryOf(entries.get(HOME) ?? "").words;
  const file = (id: string) => ({
    ...{ id, fileName: "count.txt", mimeType: "text/plain", sizeBytes: 3 },
  });
  const QUOTED = quotedMessage(
    [{ title: "plan.md", text: "Beds first.", where: "line 3", cut: false }],
    "And west",
  );
  const items = [{ id: "m1", messageId: "m1", role: "user", timestamp: 1, blocks: [] }];
  const QUIET = { items, runs: [], outbox: [], questions: [], pendingCards: [] };
  const WAITS = {
    ...QUIET,
    outbox: [
      {
        ...{ id: "m2", text: QUOTED, mode: "queue", status: "queued", runId: "r2" },
        ...{ messageSeq: null, leftAt: 1, createdAt: 1, error: null, attachments: [] },
      },
    ],
  };
  const none = () => {};
  const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve)));

  /**
   * The app as it starts on what the storage has. `engine.took`: the message is out of its chat.
   * While `engine.away`, it says nothing of it.
   */
  async function startApp(engine: {
    took: boolean;
    went?: boolean;
    away?: boolean;
    text?: string;
  }) {
    const window = await openWindow();
    const { BridgeProvider } = await import("../src/bridge.tsx");
    const { ThreadLinksContext } = await import("../src/ThreadLink.tsx");
    const { takeBackBeforeSettling } = await import("../src/settle-waiting.ts");
    const { keptFilesOf } = await import("../src/kept-files.ts");
    const { ClosedChat } = await import("../src/ClosedChat.tsx");
    const { useWaitingSends, WaitingSends } = await import("../src/WaitingSends.tsx");
    const { waitingSends } = await import("../src/kept-sends.ts");
    const sent: BridgeCommand[] = [];
    const connection = {
      ...{ ...initialState.connection, gatewayId: ENGINE, status: "connected", engine: true },
      ...{ canAnswer: true, canOperate: true },
    };
    const state = { ...initialState, connection } as unknown as ClawtrateState;
    const invoke = async (command: BridgeCommand): Promise<unknown> => {
      switch (command.type) {
        case "listArchived":
          return { tasks: [], more: false };
        case "readComposerMenu":
          return [];
        case "waitingToSettle":
          return engine.took ? { count: 0, last: null } : { count: 1, last: "m2" };
        case "takeBackMessage":
          if (!command.look) engine.took = true;
          return {
            text: engine.text ?? QUOTED,
            ...{ attachments: [file("north"), file("south")], at: 1_000 },
          };
        case "findSent":
          if (engine.away) throw new Error("Not connected to the engine.");
          if (command.edit === undefined) return { found: engine.went ? "sent" : "not-sent" };
          return engine.took ? { found: "taken-back", reason: "" } : { found: "sent" };
        case "sendMessage":
          engine.went = true;
          sent.push(command);
          return { messageId: "m3" };
        default:
          return {};
      }
    };
    const bridge = {
      ...{ getState: () => state, subscribe: () => none, info: { kind: "desktop" } },
      ...{ invoke, send: invoke },
    } as unknown as ClawtrateBridge;
    let tree: ReturnType<typeof create> | undefined;
    const keys = [`${SCOPE}|t1`];
    /** The chat while its bot takes no messages: no box, and what waits there with Edit beside it. */
    const NoBox = ({ messages }: { messages: object[] }) => [
      createElement(WaitingSends, {
        key: "kept",
        waiting: useWaitingSends(keys),
        ...{ bot: { id: "ada" }, taskKey: "t1", keys, box: false },
        ...{ connected: true, onAnnounce: none },
      }),
      createElement(ClosedChat, {
        key: "bar",
        ...{ bot: "Ada", stop: null, onAnnounce: none },
        waiting: {
          ...{ messages: messages as never, scope: SCOPE, offline: false, takesBack: true },
          place: { gatewayId: ENGINE, taskKey: "t1", sessionId: undefined },
        },
      }),
    ];
    const drawn = (transcript: object, connected: boolean) =>
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ThreadLinksContext, {
          value: { engine: true, gatewayId: ENGINE, tasks: [], bot: none } as never,
          children: createElement(window.Composer, {
            ...{ bot: { id: "ada", name: "Ada" }, gateway: SCOPE, gatewayId: ENGINE },
            ...{ taskKey: "t1", transcript, connected, canAnswer: true, newTasks: true },
            ...{ notesHost: {}, quoteWrap: {}, notices: [], limits: null },
            ...{ focusRef: { current: null }, onAnnounce: none, onReview: none, onNotice: none },
            ...{ onDismissNotice: none, onClearNotices: none },
          } as unknown as ComponentProps<typeof Composer>),
        }),
      });
    type Field = { onChange(event: unknown): void; onKeyDown(event: unknown): void };
    const field = () =>
      tree!.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as Field;
    return {
      sent,
      async open(transcript: object = QUIET, connected = true) {
        await act(() => void (tree = create(drawn(transcript, connected))));
        await settled();
      },
      async openWithNoBox(messages: object[] = []) {
        const children = createElement(NoBox, { messages });
        await act(() => void (tree = create(createElement(BridgeProvider, { bridge, children }))));
        await settled();
      },
      async online() {
        engine.away = false;
        await act(() => tree!.update(drawn(QUIET, true)));
        await settled();
      },
      /** Edit on the message that waits, or what Stop and settle does with the chat closed. */
      async takeBack(how: "Edit with no message box" | "Stop and settle") {
        if (how === "Stop and settle")
          return takeBackBeforeSettling(
            bridge,
            "t1",
            { gatewayId: ENGINE, target: 1 },
            { count: 1, last: "m2" },
          );
        await this.openWithNoBox(WAITS.outbox);
        const [edit] = tree!.root.findAll(
          (each) => each.type === "button" && textOf(each) === "Edit",
        );
        await act(async () => (edit!.props as unknown as { onClick(): void }).onClick());
        await settled();
      },
      async type(text: string) {
        const target = { value: text, selectionStart: text.length };
        await act(() => field().onChange({ target }));
        await settled();
      },
      async press() {
        const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
        const at = { preventDefault: none, stopPropagation: none, currentTarget };
        await act(async () => field().onKeyDown({ ...at, key: "Enter", nativeEvent: {} }));
        await settled();
      },
      /** Whether the line above the box says that a waiting message is edited there. */
      edits: () => tree!.root.findAllByProps({ "data-testid": "editing-waiting" }).length > 0,
      /** Edit on the message that waits, or Cancel on that line. */
      async click(name: "Edit" | "Cancel") {
        const [line] = tree!.root.findAllByProps({ "data-testid": "editing-waiting" });
        const [button] = (name === "Edit" ? tree!.root : line!).findAll(
          (each) => each.type === "button" && textOf(each) === name,
        );
        await act(async () => (button!.props as unknown as { onClick(): void }).onClick());
        await settled();
      },
      words: () => window.readDraft(`${SCOPE}|t1`),
      /** Its words, in the draft and in what the chat shows as kept apart. */
      copies: () =>
        [window.readDraft(`${SCOPE}|t1`), ...waitingSends(keys).map(({ send }) => send.text)]
          .join("\n")
          .split("And west").length - 1,
      holds: () => ({
        words: window
          .readDraft(`${SCOPE}|t1`)
          .split("\n")
          .filter((line) => line !== ""),
        files: keptFilesOf(SCOPE, "t1").map(({ info }) => info?.id),
        quotes: window.quotesAt({ gatewayId: ENGINE, taskKey: "t1" }).map(({ text }) => text),
      }),
      async close() {
        if (tree) await act(() => tree!.unmount());
        await settled();
      },
    };
  }

  type End = { storage: [string, string][]; took: boolean; went?: boolean };
  /** What the storage held after each write of `work`, and whether the engine had let go of the message. */
  async function endsOf(
    engine: { took: boolean; went?: boolean },
    work: () => Promise<unknown>,
  ): Promise<End[]> {
    const ends = new Map<string, End>();
    wrote = () => {
      const { took, went } = engine;
      const end: End = { storage: [...kept], took, ...(went && { went }) };
      ends.set(JSON.stringify(end), end);
    };
    await work();
    wrote();
    wrote = () => {};
    return [...ends.values()];
  }
  const restore = (end: End) => {
    kept.clear();
    for (const [name, value] of end.storage) kept.set(name, value);
  };

  // Edit beside a message box keeps the message apart from the draft (#6500, below).
  it.each([
    ["Edit with no message box", ""],
    ["Stop and settle", ""],
    ["Stop and settle", "Check the gate"],
  ] as const)(
    "#6623: wherever the app ends in %s, over the draft %j, “And west” is in it once, also after a second start",
    async (how, draft) => {
      if (draft) kept.set(HOME, entryValue(draft, null));
      const engine = { took: false };
      const app = await startApp(engine);
      const first = await endsOf(engine, () => app.takeBack(how));
      const WHOLE = {
        ...{ words: ["And west", ...(draft ? [draft] : [])], files: ["north", "south"] },
        quotes: ["Beds first."],
      };
      expect(app.holds()).toEqual(WHOLE);
      await app.close();
      // Both sides of the write of its words are among them.
      const written = first.map(({ storage }) => boxWords(new Map(storage)));
      expect(written.some((words) => words === draft)).toBe(true);
      expect(written.some((words) => words.includes("And west"))).toBe(true);

      const wrong: string[] = [];
      const check = (at: string, holds: object, end: End, sent: number) => {
        // Still in its chat: the draft is as it was.
        const right = end.took ? WHOLE : { words: draft ? [draft] : [], files: [], quotes: [] };
        if (JSON.stringify(holds) !== JSON.stringify(right) || sent > 0)
          wrong.push(`${at}: ${JSON.stringify(holds)}, sent ${sent}`);
      };
      // The bot may take messages again at the next start, or only at the one after it.
      const boxes = how === "Edit with no message box" ? [true, false] : [true];
      for (const [n, end] of first.entries())
        for (const box of boxes) {
          const at = `end ${n + 1}${box ? "" : " with no box"}`;
          restore(end);
          const now = await startApp({ took: end.took });
          const second = await endsOf({ took: end.took }, () =>
            box ? now.open() : now.openWithNoBox(),
          );
          if (box) check(`${at}, start 1`, now.holds(), end, now.sent.length);
          else if (now.copies() !== (end.took ? 1 : 0)) wrong.push(`${at}: ${now.copies()} there`);
          await now.close();
          // The recovery can be cut short as well: from each of its writes, and from its end.
          for (const [m, cut] of second.entries()) {
            restore(cut);
            const again = await startApp({ took: cut.took });
            await again.open();
            check(`${at}, then ${m + 1}, start 2`, again.holds(), cut, again.sent.length);
            await again.close();
          }
        }
      expect(wrong).toEqual([]);
    },
    60_000,
  );

  it.each([
    ["Cancel", ""],
    ["Cancel", "Check the gate"],
    ["Cancel with nothing before it", ""],
    ["Cancel with nothing before it", "Check the gate"],
    ["Send", ""],
    ["Send", "Check the gate"],
  ] as const)(
    "#6500: wherever the app ends in Edit and %s beside the draft %j, that and “And west” are each there once, and never together",
    async (how, draft) => {
      if (draft) kept.set(HOME, entryValue(draft, null));
      // With nothing before it Cancel sends nothing: the message is beside the draft, or in the box.
      const quiet = how === "Cancel with nothing before it";
      const [count, over] = [quiet ? 0 : 1, quiet && !draft ? "And west" : draft];
      const another = { ...WAITS.outbox[0]!, id: "m9", text: "Rake them" };
      const OUT = quiet ? QUIET : { ...QUIET, outbox: [another] };
      const engine: { took: boolean; went?: boolean } = { took: false };
      const app = await startApp(engine);
      await app.open(WAITS);
      const ends = await endsOf(engine, async () => {
        await app.click("Edit");
        expect([app.words(), app.edits()]).toEqual(["And west", true]);
        if (quiet) await app.online();
        if (how === "Send") await app.press();
        else await app.click("Cancel");
      });
      expect([app.words(), app.edits(), app.sent.length]).toEqual([over, false, count]);
      await app.close();
      expect(ends.some(({ took, went }) => took && !went)).toBe(true);

      const wrong: string[] = [];
      for (const [n, end] of ends.entries()) {
        restore(end);
        const { took, went } = end;
        const next = await startApp({ took, ...(went && { went }) });
        await next.open(took ? OUT : WAITS);
        const [words, copies, edits] = [next.words(), next.copies(), next.edits()];
        const state = `end ${n + 1} (${took}, ${went}): ${JSON.stringify([words, copies, edits])}`;
        if (words !== draft && words !== "And west") wrong.push(`${state}: both in the box`);
        // Out of its chat and not sent, this device alone has it.
        if (copies !== (took && !went ? 1 : 0)) wrong.push(`${state}: ${copies} there`);
        // Nothing goes by itself.
        if (next.sent.length > 0) wrong.push(`${state}: sent`);
        if (edits) await (how === "Send" ? next.press() : next.click("Cancel"));
        if (edits && next.words() !== over) wrong.push(`${state}: then ${next.words()}`);
        if (next.sent.length !== (edits ? count : 0)) wrong.push(`${state}: not sent ${count}`);
        if (quiet && took && next.copies() !== 1) wrong.push(`${state}: then ${next.copies()}`);
        await next.close();
      }
      expect(wrong).toEqual([]);
    },
    60_000,
  );

  it.each([
    ["And west gate", false],
    ["And west", false],
    ["And west", true],
  ] as const)(
    "#6623: recovering “%s” cannot stand in for a separate Edit of “And west” (both interrupted: %s)",
    async (earlier, both) => {
      const common = { handTo: null, chips: [], tasks: [], files: [], quotes: [] };
      const said = { title: "Back in the box", reason: null };
      const state = both ? { edit: "m1", into: 0 } : { emptied: true, said };
      const first = { ...common, id: "s1", at: 1, ...state, text: earlier };
      const edit = { ...common, id: "s2", at: 2, edit: "m2", into: 0, text: "And west" };
      for (const send of [first, edit])
        kept.set(`clawtrate.draft-sending.${SCOPE}|t1|${send.id}`, JSON.stringify(send));
      const engine = { took: true };
      const app = await startApp(engine);
      const ends = await endsOf(engine, () => app.open());
      expect(app.holds().words).toEqual([earlier, "And west"]);
      expect(app.sent).toEqual([]);
      await app.close();
      for (const end of ends) {
        restore(end);
        const again = await startApp(engine);
        await again.open();
        expect(again.holds().words).toEqual([earlier, "And west"]);
        expect(again.sent).toEqual([]);
        await again.close();
      }
    },
  );

  const box = `${SCOPE}|t1`;
  const bot = { botId: "fern", name: "Fern", insert: "@Fern" };
  const recipient = `clawtrate.draft-hand-to.${box}`;
  async function interruptEdit(draft: string, written: boolean) {
    if (draft) kept.set(HOME, entryValue(draft, null));
    const engine = { took: false };
    const app = await startApp(engine);
    const how = draft ? "Stop and settle" : "Edit with no message box";
    const ends = await endsOf(engine, () => app.takeBack(how));
    await app.close();
    const cut = ends.find(({ storage, took }) => {
      const words = boxWords(new Map(storage));
      return (
        took &&
        (words !== draft) === written &&
        storage.some(
          ([key, value]) => key.startsWith("clawtrate.draft-sending.") && value.includes('"into"'),
        )
      );
    });
    expect(cut).toBeDefined();
    restore(cut!);
    return engine;
  }

  it("#6623: after Edit wrote the words, another window chose a recipient", async () => {
    const engine = await interruptEdit("", true);
    await openWindow();
    const other = await import("../src/hand-to.ts");
    other.writeDraftHandTo(box, bot);
    for (let start = 0; start < 2; start++) {
      const next = await startApp(engine);
      await next.open();
      expect(kept.get(recipient)).toBe(JSON.stringify(bot));
      expect(next.holds()).toEqual({
        words: ["And west"],
        files: ["north", "south"],
        quotes: ["Beds first."],
      });
      expect(next.sent).toEqual([]);
      await next.close();
    }
  });

  it.each([
    ["And west gate", false, "And west gate!"],
    ["And west", false, "And west!"],
    ["", false, "And west"],
    ["And west", true, "And west\n\nAnd west!"],
  ] as const)(
    "#6623: another window types over %j after an interrupted Edit (words written: %s)",
    async (draft, written, typed) => {
      const other = await openWindow();
      const engine = await interruptEdit(draft, written);
      const ends = await endsOf(engine, async () => other.writeDraft(box, typed));
      expect(boxWords(kept)).toBe(typed);
      for (const end of ends) {
        restore(end);
        const old = boxWords(new Map(end.storage));
        const words = written ? old.split("\n\n") : ["And west", ...(old ? [old] : [])];
        for (let start = 0; start < 2; start++) {
          const next = await startApp(engine);
          await next.open();
          expect(next.holds()).toEqual({
            words,
            files: ["north", "south"],
            quotes: ["Beds first."],
          });
          expect(next.sent).toEqual([]);
          await next.close();
        }
      }
    },
  );

  it("#6623: an older marker and a longer overlapping draft still need the edit", async () => {
    const common = { handTo: null, chips: [], tasks: [], files: [], quotes: [] };
    const edit = { ...common, id: "s2", at: 2, edit: "m2", into: 13, text: "And west" };
    kept.set(HOME, entryValue("And west gate!", null));
    kept.set(`clawtrate.draft-sending.${box}|s2`, JSON.stringify(edit));
    const app = await startApp({ took: true });
    await app.open();
    expect(app.words()).toBe("And west\nAnd west gate!");
    expect(app.sent).toEqual([]);
    await app.close();
  });

  it("#6623: a missing return keeps its place while the box is closed", async () => {
    const common = { handTo: null, chips: [], tasks: [], files: [], quotes: [] };
    const edit = { ...common, id: "s2", at: 2, edit: "m2", into: -1, text: "y" };
    kept.set(HOME, entryValue("A\n ", null));
    kept.set(`clawtrate.draft-sending.${box}|s2`, JSON.stringify(edit));
    const engine = { took: true };
    const closed = await startApp(engine);
    await closed.openWithNoBox();
    await closed.close();
    const again = await startApp(engine);
    await again.open();
    expect(again.words()).toBe("A\ny");
    expect(again.sent).toEqual([]);
    await again.close();
  });

  it.each([
    ["A", " ", "A\ny"],
    ["y", " ", "y\ny"],
    ["A", "later", "A\ny\nlater"],
    ["A", "y", "A\ny"],
  ])(
    "#6623: two interrupted writes keep the insertion after %j with %j following it",
    async (earlier, tail, expected) => {
      const common = { handTo: null, chips: [], tasks: [], files: [], quotes: [] };
      const first = { ...common, id: "s1", at: 1, edit: "m1", into: 0, text: earlier };
      const edit = { ...common, id: "s2", at: 2, edit: "m2", into: -1, text: "y" };
      kept.set(HOME, entryValue(`${earlier}\n${tail}`, null));
      for (const send of [first, edit])
        kept.set(`clawtrate.draft-sending.${box}|${send.id}`, JSON.stringify(send));
      const engine = { took: true };
      const app = await startApp(engine);
      const ends = await endsOf(engine, () => app.open());
      expect(app.words()).toBe(expected);
      expect(app.sent).toEqual([]);
      await app.close();
      for (const end of ends) {
        restore(end);
        const again = await startApp(engine);
        await again.open();
        expect(again.words()).toBe(expected);
        expect(again.sent).toEqual([]);
        await again.close();
      }
    },
  );

  it("#6623: a space left in the box before a restart goes as other words take its place", async () => {
    kept.set(HOME, entryValue(" ", null));
    const app = await startApp({ took: false });
    await app.open();
    await app.type("Water the ferns");
    expect(boxWords(kept)).toBe("Water the ferns");
    await app.type("");
    expect(kept.has(HOME)).toBe(false);
    await app.close();
  });

  it("#6623: replacing a blank of the same length with Edit survives a quit on either side of the write", async () => {
    kept.set(HOME, entryValue(" ", null));
    const engine = { took: false, text: "y" };
    const app = await startApp(engine);
    const ends = await endsOf(engine, () => app.takeBack("Edit with no message box"));
    await app.close();
    const cuts = ends.filter(({ storage }) =>
      storage.some(
        ([key, value]) => key.startsWith("clawtrate.draft-sending.") && value.includes('"into"'),
      ),
    );
    expect(new Set(cuts.map(({ storage }) => boxWords(new Map(storage))))).toEqual(
      new Set([" ", "y"]),
    );
    for (const end of cuts) {
      restore(end);
      const again = await startApp(engine);
      await again.open();
      expect(again.words()).toBe("y");
      expect(again.sent).toEqual([]);
      await again.close();
    }
  });

  it.each(["A", "y"])(
    "#6623: replacing a space after the earlier return “%s” with “y” survives two quits in order",
    async (firstText) => {
      const common = { emptied: true, handTo: null, chips: [], tasks: [], files: [], quotes: [] };
      const said = { title: "Back in the box", reason: null };
      const first = { ...common, id: "s1", at: 1, said, text: firstText };
      const edit = { ...common, id: "s2", at: 2, edit: "m2", text: "y" };
      const key = `clawtrate.draft-sending.${SCOPE}|t1|`;
      for (const send of [first, edit]) kept.set(key + send.id, JSON.stringify(send));

      const engine = { took: true, away: true };
      const app = await startApp(engine);
      await app.open(QUIET, false);
      expect(app.words()).toBe(firstText);
      const before = `${firstText}\n `;
      const after = `${firstText}\ny`;
      await app.type(before);
      const ends = await endsOf(engine, () => app.online());
      expect(app.words()).toBe(after);
      expect(app.sent).toEqual([]);
      await app.close();

      const cuts = new Map<string, End>();
      for (const end of ends) {
        const saved = new Map(end.storage);
        if (saved.get(key + edit.id)?.includes('"into"')) cuts.set(boxWords(saved), end);
      }
      expect([...cuts.keys()]).toEqual([before, after]);
      for (const end of cuts.values()) {
        restore(end);
        const next = await startApp(engine);
        const second = await endsOf(engine, () => next.open());
        expect(next.words()).toBe(after);
        expect(next.sent).toEqual([]);
        await next.close();
        for (const cut of second) {
          restore(cut);
          const again = await startApp(engine);
          await again.open();
          expect(again.words()).toBe(after);
          expect(again.sent).toEqual([]);
          await again.close();
        }
      }
    },
  );

  it("#6623: the same words typed before the engine answers are the person's own, and stay beside those that came back", async () => {
    const engine = { took: false };
    const app = await startApp(engine);
    const ends = await endsOf(engine, () => app.takeBack("Edit with no message box"));
    await app.close();
    const wrong: string[] = [];
    for (const [n, end] of ends.entries()) {
      if (!end.took) continue;
      restore(end);
      const now = await startApp({ took: true, away: true });
      await now.open(QUIET, false);
      const shown = now.words();
      await now.type(shown ? `${shown}\nAnd west` : "And west");
      await now.online();
      const holds = [now.holds()];
      await now.close();
      const again = await startApp({ took: true });
      await again.open();
      holds.push(again.holds());
      const right = { words: ["And west", "And west"], files: ["north", "south"] };
      for (const each of holds)
        if (JSON.stringify(each) !== JSON.stringify({ ...right, quotes: ["Beds first."] }))
          wrong.push(`end ${n + 1}: ${JSON.stringify(each)}`);
      expect([...now.sent, ...again.sent]).toEqual([]);
      // Only now, as the person sends it, and once.
      if (n === ends.length - 1) {
        await again.press();
        expect(again.sent).toMatchObject([{ attachmentIds: ["north", "south"] }]);
        expect(again.holds()).toEqual({ words: [], files: [], quotes: [] });
      }
      await again.close();
    }
    expect(wrong).toEqual([]);
  }, 60_000);
});
