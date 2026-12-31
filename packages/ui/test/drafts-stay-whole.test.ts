// A new bot's draft with two windows open or the browser's storage full (#3877), and passages over a
// restart (#1564). Two windows are two copies of the modules over one storage, which holds only so
// much, as a browser's does. Every text is invented.
import type { Quote, Task } from "@clawtrate/core";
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
  const [composer, drafts, quotes, forget, unsent] = [
    await import("../src/Composer.tsx"),
    await import("../src/kept-drafts.ts"),
    await import("../src/quotes.ts"),
    await import("../src/bots/forget-typed.ts"),
    await import("../src/unsent-message.ts"),
  ];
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

describe("#8676: a draft that moves to a chat with a draft of its own", () => {
  const toBot = (name: string) =>
    JSON.stringify({ botId: name.toLowerCase(), name, insert: `@${name}` });
  /** Runs `move`, and gives the storage as it was before it and after each of its writes. */
  function endsOf(move: () => void) {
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
    move();
    Object.assign(globalThis.localStorage, { setItem, removeItem });
    return ends;
  }
  const passage = (text: string) => ({ title: "plan.md", text, where: null, cut: false });

  it.each([
    ["the chat's own bot", null, "another", "Bo"],
    ["another", "Bo", "the chat's own bot", null],
    ["one bot", "Bo", "another", "Cy"],
    ["one bot", "Bo", "the same", "Bo"],
  ])(
    "#8676: words for %s (%s) and for %s (%s) are never with the wrong bot, wherever the app closes",
    async (_there, thereTo, _here, hereTo) => {
      const window = await openWindow();
      for (const [key, words, bot, app] of [
        [TO, "Trim the hedge", thereTo, "garden"],
        [FROM, "Water the beds", hereTo, "workouts"],
      ] as const) {
        window.writeDraft(key, words);
        window.changeChoices(key, { to: bot && toBot(bot), app });
      }
      for (const [taskKey, text] of [
        [LISTED, "Hedge first"],
        [STAND_IN, "Beds first"],
      ] as const)
        window.addQuote({ gatewayId: ENGINE, taskKey }, passage(text));
      const ends = endsOf(() => arrive(window));
      expect(ends.length).toBeGreaterThan(5);

      const wrong = (where: Window) => {
        const { to, app } = where.keptChoices(TO);
        const goes = to === "null" ? "asks" : ((JSON.parse(to ?? "null")?.name as string) ?? null);
        const words = where.keptDraft(TO);
        const isWrong = (part: string, bot: string | null, tag: string) =>
          words.includes(part) &&
          ((goes !== "asks" && goes !== bot && !words.includes(`@${bot} ${part}`)) ||
            (!!app && app !== tag));
        return (
          isWrong("Trim the hedge", thereTo, "garden") ||
          isWrong("Water the beds", hereTo, "workouts")
        );
      };
      for (const [at, end] of ends.entries()) {
        kept.clear();
        for (const [key, value] of end) kept.set(key, value);
        // As it was left, and once the move went on.
        const again = await openWindow();
        expect([at, wrong(again)]).toEqual([at, false]);
        arrive(again);
        expect([at, wrong(again)]).toEqual([at, false]);
        const words = shown(again);
        for (const part of ["Trim the hedge", "Water the beds"])
          expect([at, words.split(part).length - 1]).toEqual([at, 1]);
        const quotes = again.quotesAt({ gatewayId: ENGINE, taskKey: LISTED });
        expect([at, quotes.map(({ text }) => text)]).toEqual([at, ["Hedge first", "Beds first"]]);
      }
    },
  );

  it("#8676: words tagged with an app keep it in a chat that has only a linked task", async () => {
    const window = await openWindow();
    window.writeDraftTasks(TO, ["t9"]);
    window.writeDraft(FROM, "Add a chart");
    window.writeDraftApp(FROM, "garden");
    arrive(window);
    for (const each of [window, await openWindow()]) {
      expect([shown(each), each.keptChoices(TO).app]).toEqual(["Add a chart", "garden"]);
      expect(each.allDraftTasks(TO)).toEqual(["t9"]);
    }
  });

  it("#8676: words the storage has only at the stand-in stay kept there until both are kept as one", async () => {
    const window = await openWindow();
    window.writeDraft(FROM, "Water the beds");
    room = used();
    window.writeDraft(TO, "Trim the hedge");
    expect(arrive(window)).toBe(false);
    expect(shown(window)).toBe("Trim the hedge\n\nWater the beds");
    expect((await openWindow()).keptDraft(FROM)).toBe("Water the beds");
    room = Infinity;
    window.writeDraft(TO, "Trim the hedge now\n\nWater the beds");
    const next = await openWindow();
    expect(next.keptDraft(FROM)).toBe("");
    arrive(next);
    for (const each of [window, next])
      expect(shown(each)).toBe("Trim the hedge now\n\nWater the beds");
  });

  it("#8676: a move the storage refuses leaves the command and the passages of both chats whole", async () => {
    const window = await openWindow();
    const command = JSON.stringify([{ kind: "skill", name: "tides", insert: "/tides" }]);
    const other = JSON.stringify([{ kind: "skill", name: "moon", insert: "/moon" }]);
    window.writeDraft(TO, "Trim the hedge");
    const water = "Water the beds. ".repeat(20).trim();
    window.writeDraft(FROM, water);
    kept.set(`clawtrate.draft-chips.${TO}`, command);
    kept.set(`clawtrate.draft-chips.${FROM}`, other);
    for (const [taskKey, text] of [
      [LISTED, "Hedge first"],
      [STAND_IN, "Beds first"],
    ] as const)
      window.addQuote({ gatewayId: ENGINE, taskKey }, passage(text));
    // Both commands would fit, and the words don't.
    room = used() + 100;
    arrive(window);
    expect([kept.get(`clawtrate.draft-chips.${TO}`), window.keptDraft(TO)]).toEqual([
      command,
      "Trim the hedge",
    ]);
    const { readDraftChips } = await import("../src/draft-chips.ts");
    expect(readDraftChips(TO).map(({ insert }) => insert)).toEqual(["/tides", "/moon"]);
    room = Infinity;
    const next = await openWindow();
    arrive(next);
    for (const each of [window, next]) {
      expect(shown(each)).toBe(`Trim the hedge\n\n${water}`);
      const quotes = each.quotesAt({ gatewayId: ENGINE, taskKey: LISTED });
      expect(quotes.map(({ text }) => text)).toEqual(["Hedge first", "Beds first"]);
    }
    expect(JSON.parse(kept.get(`clawtrate.draft-chips.${TO}`)!)).toHaveLength(2);
  });

  it("#8676: once the move is marked, two windows' words and the chat's own are there once each at every start", async () => {
    const [a, b] = [await openWindow(), await openWindow()];
    for (const window of [a, b]) window.drawnWith(FROM, "");
    a.writeDraft(TO, "Trim the hedge");
    a.writeDraft(FROM, "Water the beds");
    b.writeDraft(FROM, "Pick the beans");
    const ends = endsOf(() => arrive(a));
    const isMarked = (end: Map<string, string>) => end.has(`clawtrate.draft-arrived.${FROM}`);
    expect(ends.filter(isMarked).length).toBeGreaterThan(1);
    for (const [at, end] of ends.entries()) {
      kept.clear();
      for (const [key, value] of end) kept.set(key, value);
      for (let start = 0; start < 2; start += 1) {
        const again = await openWindow();
        arrive(again);
        const lines = shown(again).split("\n").filter(Boolean);
        const all = ["Trim the hedge", "Water the beds", "Pick the beans"];
        // Right before the mark they may be there twice, and never less than once.
        expect([at, isMarked(end) ? lines : [...new Set(lines)]]).toEqual([at, all]);
      }
    }
  });

  it("#8676: words written at the stand-in again once the first went are a new draft", async () => {
    const window = await openWindow();
    window.writeDraft(TO, "Trim the hedge");
    window.writeDraft(FROM, "Water the beds");
    arrive(window);
    window.writeDraft(TO, "");
    window.writeDraft(FROM, "Water the beds");
    const next = await openWindow();
    arrive(next);
    expect(shown(next)).toBe("Water the beds");
  });

  it("#8676: a bot chosen before any words is still chosen after the move and a restart", async () => {
    const window = await openWindow();
    window.writeDraftTasks(TO, ["t9"]);
    window.changeChoices(FROM, { to: toBot("Bo") });
    arrive(window);
    const { to } = (await openWindow()).keptChoices(TO);
    expect(JSON.parse(to ?? "null")).toMatchObject({ botId: "bo", name: "Bo" });
  });

  it("#8676: words set aside for a secret answer are kept once in a chat that has only a linked task", async () => {
    const window = await openWindow();
    const { earlierWords, writeWords } = await import("../src/secret-draft.ts");
    const secret = "made-up-gate-key";
    window.writeDraftTasks(TO, ["t9"]);
    writeWords(FROM, "Water the beds", { answers: null });
    writeWords(FROM, secret, { answers: "q1", at: { from: 0, to: secret.length } });
    const ends = endsOf(() => arrive(window));
    expect([shown(window), earlierWords(TO)]).toEqual([secret, "Water the beds"]);
    for (const [at, end] of ends.entries()) {
      kept.clear();
      for (const [key, value] of end) kept.set(key, value);
      expect([at, [...kept.values()].join().includes(secret)]).toEqual([at, false]);
      const again = await openWindow();
      arrive(again);
      expect([at, shown(again), again.allDraftTasks(TO)]).toEqual([at, "Water the beds", ["t9"]]);
    }
  });

  it("#8676: two drafts that the storage has nothing of are one in the window, and another window's words stay kept", async () => {
    const window = await openWindow();
    window.drawnWith(TO, "");
    (await openWindow()).writeDraft(TO, "Mulch the path");
    room = used();
    window.writeDraft(FROM, "Water the beds");
    window.writeDraft(TO, "Trim the hedge");
    expect(arrive(window)).toBe(false);
    expect(shown(window)).toBe("Trim the hedge\n\nWater the beds");
    expect((await openWindow()).keptDraft(TO)).toBe("Mulch the path");
    room = Infinity;
    window.writeDraft(TO, "Trim the hedge\n\nWater the beds now");
    expect((await openWindow()).keptDraft(TO)).toBe(
      "Mulch the path\nTrim the hedge\n\nWater the beds now",
    );
  });

  it("#8676: a window whose draft another one moved draws its box anew where the chat has a file too", async () => {
    const window = await openWindow();
    const { attachedAs, keepFiles, keptFilesOf } = await import("../src/kept-files.ts");
    const info = { id: "host-1", fileName: "hedge.txt", mimeType: "text/plain", sizeBytes: 1 };
    // One the engine keeps: with no desktop host here, any other is this window's alone.
    keepFiles(SCOPE, LISTED, [{ ...attachedAs(info), onEngine: true }]);
    expect(kept.has(`clawtrate.draft-engine-files.${TO}`)).toBe(true);
    const [a, b] = [await openWindow(), await openWindow()];
    a.writeDraft(FROM, "Water the beds");
    b.writeDraft(FROM, "Water the beds");
    for (const each of [a, b]) expect(arrive(each)).toBe(false);
    expect(shown(window)).toBe("Water the beds");
    expect(keptFilesOf(SCOPE, LISTED).map(({ name }) => name)).toEqual(["hedge.txt"]);
  });
});
