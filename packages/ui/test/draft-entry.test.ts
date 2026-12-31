// The one value a message box's draft is kept in (#6864): its words with what they are for. Each
// window is the modules as one loads them, over the one storage.
import { beforeEach, expect, it, vi } from "vitest";
import { entryValue } from "../src/kept-drafts.ts";
import { adoptLegacyDraft, retireStale } from "../src/legacy-drafts.ts";

const HOME = "engine:e1|t1";
const ENTRY = `clawtrate.draft-entry.${HOME}`;
const ALONE = `clawtrate.draft.${HOME}`;
const kept = new Map<string, string>();
/** The storage after each change of it: what is there if the app ends right then. */
let ends: Map<string, string>[] = [];
/** Characters it takes still; a write past that is refused, and leaves what was there. */
let room = Infinity;
const page = {
  get length() {
    return kept.size;
  },
  key: (at: number) => [...kept.keys()][at] ?? null,
  getItem: (name: string) => kept.get(name) ?? null,
  setItem(name: string, value: string) {
    if (value.length > room) throw new Error("QuotaExceededError");
    kept.set(name, value);
    ends.push(new Map(kept));
  },
  removeItem(name: string) {
    if (kept.delete(name)) ends.push(new Map(kept));
  },
};
beforeEach(() => {
  vi.stubGlobal("localStorage", page);
  kept.clear();
  ends = [];
  room = Infinity;
});
async function openWindow() {
  vi.resetModules();
  const drafts = await import("../src/kept-drafts.ts");
  return {
    ...drafts,
    ...(await import("../src/secret-draft.ts")),
    ...(await import("../src/draft-answers.ts")),
    storeAgain: (await import("../src/Composer.tsx")).storeAgain,
  };
}
/** What a window opened now has of the draft. */
async function opened(): Promise<[words: string, answers: string | null]> {
  const page = await openWindow();
  return [page.readDraft(HOME), page.draftAnswers(HOME)];
}
/** The same wherever the app ends in `change`. */
async function wherever(change: () => void) {
  ends = [];
  change();
  const at = ends;
  const seen: (typeof opened extends () => Promise<infer T> ? T : never)[] = [];
  for (const end of at) {
    kept.clear();
    for (const [name, value] of end) kept.set(name, value);
    seen.push(await opened());
  }
  return seen;
}
const message = { answers: null, meant: null };
const answer = (id: string) => ({ answers: null, meant: id });

/** Words that look like a kept answer, as each way of keeping one has written it. */
const LIKE_ONE = [
  '"q1"\nThe north one',
  "null\nThe north one",
  '\u001e"q1"\u001eThe north one',
  "\u001enull\u001eThe north one",
  "\u001e",
  "\nThe north one",
  '"q1"',
];

it("#6864: words that look exactly like a kept answer are a message, and come back as they were typed", async () => {
  for (const words of LIKE_ONE) {
    for (const [answers, room_] of [
      [null, Infinity],
      ["q1", Infinity],
      // Room for the words as a message, and not for what they answer.
      ["the-question-with-a-long-name", words.length + "null\n".length],
    ] as const) {
      kept.clear();
      room = room_;
      const page = await openWindow();
      page.writeWords(HOME, words, { answers: null, meant: answers });
      room = Infinity;
      expect(await opened()).toEqual([words, room_ === Infinity ? answers : null]);
      expect(kept.has(ALONE)).toBe(false);
    }
    // Kept by a build from before, and changed since.
    kept.clear();
    kept.set(ALONE, words);
    expect(await opened()).toEqual([words, null]);
    const page = await openWindow();
    page.boxBegun(HOME, words);
    page.writeWords(HOME, `${words} please`, { answers: null });
    expect(await opened()).toEqual([`${words} please`, null]);
    expect([...kept.keys()]).toEqual([ENTRY]);
  }
});

it("#6864: a build from before reads no draft of this one, and deleting its chat there takes it along", async () => {
  const page = await openWindow();
  page.writeWords(HOME, "The north one", answer("q1"));
  expect([...kept.keys()]).toEqual([ENTRY]);
  // As every build from before names what goes with a chat.
  expect(/^clawtrate\.draft(?:-[a-z-]+)?\.(.*)$/s.exec(ENTRY)?.[1]).toBe(HOME);
  page.dropDrafts((key) => key === HOME);
  expect(kept.size).toBe(0);
});

it("#6864: an answer beside words an older build kept is a message with all of both, however alike they begin", async () => {
  for (const [entry, alone, words] of [
    ["The north one", "The north one", "The north one"],
    ["The north one", "The north", "The north one\nThe north"],
    ["The north", "The north one", "The north\nThe north one"],
    ["The north one", "Water the beds", "The north one\nWater the beds"],
    ["The north one\nWater the beds", "Water the beds", "The north one\nWater the beds"],
  ] as const) {
    const page = await openWindow();
    kept.clear();
    page.writeWords(HOME, entry, answer("q1"));
    kept.set(ALONE, alone);
    expect(await opened()).toEqual([words, null]);
    // Changed, or gone out: at every point the draft is as it was or as it is now, and never in part.
    const before = new Map(kept);
    for (const now of ["The south one", ""]) {
      kept.clear();
      for (const [name, value] of before) kept.set(name, value);
      const next = await openWindow();
      next.boxBegun(HOME, words);
      const seen = await wherever(() => next.writeWords(HOME, now, answer("q2")));
      // When two different drafts go, the words go first and the recipient hold goes last.
      const clearsHold = now === "" && entry !== alone;
      if (clearsHold) {
        const recipient = `clawtrate.draft-hand-to.${HOME}`;
        expect(ends.at(-2)?.get(recipient)).toBe("null");
        expect(ends.at(-1)?.has(recipient)).toBe(false);
        expect(seen.at(-2)).toEqual(["", null]);
      }
      expect(seen.at(-1)).toEqual(now === "" ? ["", null] : [now, "q2"]);
      for (const each of seen.slice(0, clearsHold ? -2 : -1)) expect(each).toEqual([words, null]);
    }
  }
});

it("#6864: with no room to join it to older words, a draft that goes leaves nothing that can be an answer", async () => {
  const page = await openWindow();
  page.writeWords(HOME, "The north one", answer("q1"));
  kept.set(ALONE, "Water the beds");
  const next = await openWindow();
  next.boxBegun(HOME, "The north one\nWater the beds");
  room = 0;
  const seen = await wherever(() => next.writeWords(HOME, "", message));
  expect(seen).toEqual([
    ["Water the beds", null],
    ["", null],
  ]);
});

it("#6864: older words are taken over whole, wherever the app ends meanwhile", async () => {
  for (const [now, how] of [
    ["The north one here", {}],
    ["The north", {}],
    ["The north one", { meant: "q1" }],
    ["", {}],
  ] as const) {
    kept.clear();
    kept.set(ALONE, "The north one");
    const page = await openWindow();
    page.boxBegun(HOME, "The north one");
    const seen = await wherever(() => page.writeWords(HOME, now, { answers: null, ...how }));
    expect(seen.at(-1)).toEqual([now, "meant" in how ? how.meant : null]);
    for (const each of seen.slice(0, -1)) expect(each).toEqual(["The north one", null]);
  }
});

it("#6864: refused by the storage, a draft leaves the one kept before with what it was for", async () => {
  const first = await openWindow();
  first.writeWords(HOME, "The north one", answer("q1"));
  const before = new Map(kept);
  for (const how of [message, answer("q2")]) {
    const page = await openWindow();
    room = 10;
    page.writeWords(HOME, "Water the beds behind the shed", how);
    expect(kept).toEqual(before);
    expect(page.unkeptDrafts().get(HOME)).toBe(Infinity);
    // What it is for says nothing of the words that are kept.
    page.setDraftAnswers(HOME, "q3");
    room = Infinity;
    page.setDraftAnswers(HOME, "q4");
    expect(kept).toEqual(before);
    expect(await opened()).toEqual(["The north one", "q1"]);
  }
});

it("#6864: what a window's words are for changes only with those very words kept", async () => {
  const [here, there] = [await openWindow(), await openWindow()];
  here.writeWords(HOME, "The north one", answer("q1"));
  there.boxBegun(HOME, "The north one");
  expect(there.draftAnswers(HOME)).toBe("q1");
  here.setDraftAnswers(HOME, null);
  expect(await opened()).toEqual(["The north one", null]);
  // Typed on in one window, or never typed in: the other's say changes nothing there.
  here.writeWords(HOME, "The north one please", message);
  there.setDraftAnswers(HOME, "q2");
  expect(await opened()).toEqual(["The north one please", null]);
  there.writeWords(HOME, "Water the beds", answer("q2"));
  here.setDraftAnswers(HOME, "q1");
  // Beside words of another window that it wasn't drawn with (#5866), they are a message.
  expect(await opened()).toEqual(["The north one please\nWater the beds", null]);
  // Drawn with words another window has changed since: nothing says what they are for.
  const late = await openWindow();
  late.boxBegun(HOME, "The north one please");
  expect(late.draftAnswers(HOME)).toBeNull();
});

it("#6864: a secret answer is in no value, and what stood in the box before it keeps what it was for", async () => {
  const page = await openWindow();
  page.writeWords(HOME, "The north one", answer("q1"));
  page.writeWords(HOME, "made-up-gate-key", { answers: "q2" });
  expect([...kept.values()].join()).not.toContain("made-up");
  expect(await opened()).toEqual(["The north one", "q1"]);
});

it("#6864: a draft is moved with what it is for", async () => {
  const page = await openWindow();
  page.writeWords("engine:e1|stand-in", "The north one", answer("q1"));
  expect(page.holdsKept("engine:e1|stand-in")).toBe(true);
  expect(page.moveKept("engine:e1|stand-in", HOME)).toBe(true);
  expect(await opened()).toEqual(["The north one", "q1"]);
  expect(page.draftKeys("engine:e1|")).toContain(HOME);
});

it("#6864: a draft from before engines were named never joins one that is kept now, and goes once that holds it", async () => {
  const old = "ws://an-old-address/ws|t1";
  const page = await openWindow();
  page.writeWords(HOME, "The north one", answer("q1"));
  kept.set(`clawtrate.draft.${old}`, "The north one");
  expect(adoptLegacyDraft(localStorage, old, HOME)).toBe("kept");
  expect(await opened()).toEqual(["The north one", "q1"]);
  retireStale(localStorage, { from: old, words: "The north one", linked: [] }, HOME);
  expect(kept.has(`clawtrate.draft.${old}`)).toBe(false);
});

it.each([
  ["an answer", "q1", "a message", null],
  ["a message", null, "an answer", "q1"],
  ["an answer", "q1", "the answer to another question", "q2"],
])(
  "#6927: %s kept once more never changes the same words another window wrote since as %s",
  async (_, mine, _other, theirs) => {
    const words = "The north one";
    // Kept, kept as a message for want of room, and refused.
    for (const how of ["kept", "no room for its question", "no room"]) {
      kept.clear();
      const [here, there] = [await openWindow(), await openWindow()];
      if (how === "no room for its question") room = entryValue(words, null).length;
      if (how === "no room") room = 0;
      here.writeWords(HOME, words, { answers: null, meant: mine });
      room = Infinity;
      there.writeWords(HOME, words, { answers: null, meant: theirs });
      here.storeAgain(HOME, { gatewayId: "e1", taskKey: "t1" });
      expect([how, await opened()]).toEqual([how, [words, theirs]]);
      expect(here.unkeptDrafts().has(HOME)).toBe(false);
      // What the first one is told of its own words changes nothing there either.
      here.setDraftAnswers(HOME, "q3");
      expect([how, await opened()]).toEqual([how, [words, theirs]]);
      // Typed on, they are its own again.
      here.writeWords(HOME, `${words} please`, { answers: null, meant: mine });
      expect([how, await opened()]).toEqual([how, [`${words} please`, mine]]);
    }
  },
);

it("#6927: a draft refused before is kept once there is room, with what it is for", async () => {
  for (const meant of ["q1", null]) {
    kept.clear();
    const [first, page] = [await openWindow(), await openWindow()];
    first.writeWords(HOME, "Water the beds", { answers: null, meant: null });
    room = 0;
    page.writeWords(HOME, "The north one", { answers: null, meant });
    expect(await opened()).toEqual(["Water the beds", null]);
    room = Infinity;
    page.storeAgain(HOME, { gatewayId: "e1", taskKey: "t1" });
    expect(await opened()).toEqual(["The north one", meant]);
  }
});

it("#8470: what was typed after a message that goes keeps its indent and its last space", async () => {
  const page = await openWindow();
  const left = (words: string) => {
    page.writeWords(HOME, words, message);
    return page.withoutSent(HOME, "  First");
  };
  expect(left("  First\n\n    if ready:\n        run()")).toBe("    if ready:\n        run()");
  expect(left("  First second ")).toBe("second ");
  expect(left("  First \n ")).toBe("");
});
