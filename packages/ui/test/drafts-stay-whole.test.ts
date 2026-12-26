// A new bot's draft with two windows open or the browser's storage full (#3877), and passages over a
// restart (#1564), and one chat open in two windows (#5866). Two windows are two copies of the modules over one storage, which holds only so
// much, as a browser's does. Every text is invented.
import type { Quote } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const kept = new Map<string, string>();
/** Characters the storage holds, names and values; a write past it is refused. */
let room = Infinity;
const used = () => [...kept].reduce((sum, [key, value]) => sum + key.length + value.length, 0);

beforeEach(() => {
  kept.clear();
  room = Infinity;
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
    },
    removeItem: (key: string) => void kept.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

/** A window: the modules as it loads them, its memory its own. Also the same window started again. */
async function openWindow() {
  vi.resetModules();
  const [composer, drafts, quotes, forget] = [
    await import("../src/Composer.tsx"),
    await import("../src/kept-drafts.ts"),
    await import("../src/quotes.ts"),
    await import("../src/bots/forget-typed.ts"),
  ];
  return { ...composer, ...drafts, ...quotes, ...forget };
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

describe("#3877: a new bot's draft with two windows open", () => {
  it("#3877: the words of both windows are one draft, the shown one first, and clearing it brings neither back", async () => {
    const [a, b] = [await openWindow(), await openWindow()];
    a.writeDraft(FROM, "Water the beds");
    b.writeDraft(FROM, "Pick the beans");
    expect(arrive(a)).toBe(false);
    expect(arrive(b)).toBe(false);
    for (const window of [a, b, await openWindow()])
      expect(shown(window)).toBe("Water the beds\n\nPick the beans");
    expect(kept.has(`clawtrate.draft.${FROM}`)).toBe(false);
    b.writeDraft(TO, "");
    for (const window of [b, await openWindow()]) {
      expect(arrive(window)).toBe(false);
      expect(shown(window)).toBe("");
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
    expect(kept.get(`clawtrate.draft.${TO}`)).toBe("Water the beds on the left");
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
    expect([...kept.values()]).toEqual(["Water the beds"]);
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
    expect(kept.get(`clawtrate.draft.${TO}`)).toBe("Water it");
    expect(kept.has(`clawtrate.draft.${FROM}`)).toBe(false);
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

  it("#3877: words storage neither moves nor takes back stay in their window, and count as not kept", async () => {
    const window = await openWindow();
    window.writeDraft(FROM, "Water the beds");
    // Every write is refused from here on, one that puts back what stood there too.
    room = 0;
    expect(arrive(window)).toBe(true);
    expect(shown(window)).toBe("Water the beds");
    expect(window.unkeptDrafts().get(FROM)).toBe(Infinity);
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

  it("#3877: a draft left where it was and then cleared stays cleared", async () => {
    const window = await openWindow();
    window.writeDraft(FROM, "Water the beds");
    room = used();
    arrive(window);
    window.writeDraft(window.draftHome(TO), "");
    expect(arrive(window)).toBe(false);
    expect(shown(window)).toBe("");
    const later = await openWindow();
    expect(arrive(later)).toBe(false);
    expect(shown(later)).toBe("");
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

describe("#5866: one chat open in two windows", () => {
  const DRAFT = `clawtrate.draft.${TO}`;
  /** Every window's listeners for a change to storage, by the window that is running. */
  let heard: Array<{ of: object; tell: (event: { key: string | null }) => void }> = [];
  let shownAgain: Array<(event: { persisted: boolean }) => void> = [];
  let running: object = {};
  beforeEach(() => {
    heard = [];
    shownAgain = [];
    vi.stubGlobal("addEventListener", (type: string, tell: never) => {
      if (type === "storage") heard.push({ of: running, tell });
      else if (type === "pageshow") shownAgain.push(tell);
    });
    vi.stubGlobal("removeEventListener", (_: string, tell: never) => {
      heard = heard.filter((each) => each.tell !== tell);
    });
  });
  /** A window with the box of `key` drawn: `box()` is what it shows. */
  async function openBox(key: string) {
    const window = await openWindow();
    const { followWindows } = await import("../src/other-windows.ts");
    const own = {};
    let shown = window.readDraft(key);
    running = own;
    const open = () => followWindows(key, () => (shown = window.readDraft(key)));
    const close = open();
    /** Does `change` in this window; the browser tells the others of each write as it is made. */
    const act = (change: () => void) => {
      const store = globalThis.localStorage;
      const { setItem, removeItem } = store;
      const told = (name: string) => {
        for (const { of, tell } of [...heard]) if (of !== own) tell({ key: name });
      };
      store.setItem = (name, value) => (setItem(name, value), told(name));
      store.removeItem = (name) => {
        const was = kept.has(name);
        removeItem(name);
        if (was) told(name);
      };
      change();
      Object.assign(store, { setItem, removeItem });
    };
    const type = (words: string) =>
      act(() => {
        window.writeDraft(key, words);
        shown = window.readDraft(key);
      });
    return { ...window, box: () => shown, type, act, open, close };
  }

  it("#5866: words typed in one window are in the other's box, and go from both once sent or cleared", async () => {
    const [a, b] = [await openBox(TO), await openBox(TO)];
    b.type("x");
    b.type("");
    a.type("Water the beds");
    expect([a.box(), b.box()]).toEqual(["Water the beds", "Water the beds"]);
    b.type("Water the beds on the left");
    expect(a.box()).toBe("Water the beds on the left");
    a.type("");
    expect([a.box(), b.box()]).toEqual(["", ""]);
    // A send refused puts them back in both.
    a.type("Water the beds");
    expect([a.box(), b.box()]).toEqual(["Water the beds", "Water the beds"]);
  });

  it("#5866: a box emptied before it showed another window's words shows them and removes nothing", async () => {
    const [a, b] = [await openWindow(), await openWindow()];
    expect(b.readDraft(TO)).toBe("");
    b.writeDraft(TO, "x");
    a.writeDraft(TO, "Water the beds");
    b.writeDraft(TO, "");
    expect(b.readDraft(TO)).toBe("Water the beds");
    expect(kept.get(DRAFT)).toBe("Water the beds");
    // Shown now, so emptying the box removes them.
    b.writeDraft(TO, "");
    expect(kept.has(DRAFT)).toBe(false);
  });

  it("#5866: a chat opened again shows what another window wrote in it meanwhile", async () => {
    const b = await openBox(TO);
    b.type("Pick the beans");
    b.close();
    (await openBox(TO)).type("Water the beds");
    expect(b.box()).toBe("Pick the beans");
    b.open();
    expect(b.box()).toBe("Water the beds");
  });

  it("#5866: a page the browser had put away shows what was written meanwhile as it is back", async () => {
    const [a, b] = [await openBox(TO), await openBox(TO)];
    b.type("Pick the beans");
    heard = [];
    a.type("Water the beds");
    expect(b.box()).toBe("Pick the beans");
    for (const show of shownAgain) show({ persisted: true });
    expect(b.box()).toBe("Water the beds");
  });

  it("#5866: words the browser's storage didn't take, and a secret answer, stay in their own box", async () => {
    const [a, b] = [await openBox(TO), await openBox(TO)];
    room = 0;
    b.type("Pick the beans");
    room = Infinity;
    a.type("Water the beds");
    expect(b.box()).toBe("Pick the beans");
    b.type("Pick the beans today");
    expect(a.box()).toBe("Pick the beans today");
    a.type("");
    b.act(() => b.writeDraft(TO, "a secret", true));
    a.type("Water the beds");
    expect(b.readDraft(TO)).toBe("a secret");
    b.act(() => b.writeDraft(TO, "a secret!", true));
    // Neither shown nor removed by the window that holds the secret, until that is gone.
    expect(kept.get(DRAFT)).toBe("Water the beds");
    b.type("");
    expect(b.box()).toBe("Water the beds");
  });

  it("#5866: emptying the browser's storage leaves the words on the screen", async () => {
    const a = await openBox(TO);
    a.type("Water the beds");
    kept.clear();
    for (const { tell } of heard) tell({ key: null });
    expect(a.box()).toBe("Water the beds");
  });

  it("#5866: a new bot's words stay in the box of one window while another takes them to the conversation", async () => {
    const [a, b] = [await openBox(FROM), await openBox(FROM)];
    b.type("Water the beds");
    expect(a.box()).toBe("Water the beds");
    a.act(() => arrive(a));
    expect(b.box()).toBe("Water the beds");
    expect(arrive(b)).toBe(true);
    expect(shown(b)).toBe("Water the beds");
  });

  it("#5866: the bot a message goes to follows with its words", async () => {
    vi.resetModules();
    const a = await import("../src/hand-to.ts");
    vi.resetModules();
    const b = await import("../src/hand-to.ts");
    const juniper = { botId: "juniper", name: "Juniper", insert: "@juniper" };
    b.writeDraftHandTo(TO, null);
    a.writeDraftHandTo(TO, juniper);
    expect(b.readDraftHandTo(TO)).toEqual(juniper);
    b.writeDraftHandTo(TO, null);
    expect(a.readDraftHandTo(TO)).toBeNull();
    // One the storage didn't take holds in its own window.
    room = 0;
    a.writeDraftHandTo(TO, juniper);
    expect(a.readDraftHandTo(TO)).toEqual(juniper);
  });

  it("#5866: words put back while no box shows the draft are read beside another window's, and a secret stays its own", async () => {
    const [a, b] = [await openWindow(), await openWindow()];
    a.writeDraft(TO, "Water the beds");
    a.writeDraft(TO, "");
    b.writeDraft(TO, "Pick the beans");
    expect(a.latestDraft(TO)).toBe("Pick the beans");
    a.writeDraft(TO, `Water the beds\n${a.latestDraft(TO)}`);
    expect(kept.get(DRAFT)).toBe("Water the beds\nPick the beans");
    expect(b.latestDraft(TO)).toBe("Water the beds\nPick the beans");
    b.writeDraft(TO, "");
    b.writeDraft(TO, "a secret", true);
    a.writeDraft(TO, "Mulch the path");
    expect(b.latestDraft(TO)).toBe("a secret");
  });

  it("#5866: a message taken back in one window goes above the words and tasks another keeps there", async () => {
    const [a, b] = [await openWindow(), await openWindow()];
    const back = (window: Window, text: string, link: string) =>
      window.keepTakenBack(
        SCOPE,
        { gatewayId: ENGINE, taskKey: LISTED },
        { id: "m1", text } as never,
        { text, attachments: [], links: [link] },
      );
    back(b, "Pick the beans", "t1");
    a.writeDraft(TO, "");
    expect(a.readDraft(TO)).toBe("");
    a.writeDraft(TO, "Water the beds");
    back(b, "Mulch the path", "t2");
    expect(shown(b)).toBe("Mulch the path\n\nWater the beds");
    back(a, "Sow the peas", "t3");
    expect(kept.get(DRAFT)).toBe("Sow the peas\n\nMulch the path\n\nWater the beds");
    expect(JSON.parse(kept.get(`clawtrate.draft-tasks.${TO}`)!)).toEqual(["t1", "t2", "t3"]);
    back(b, "Prune the vine", "t4");
    expect(JSON.parse(kept.get(`clawtrate.draft-tasks.${TO}`)!)).toEqual(["t1", "t2", "t3", "t4"]);
  });
});
