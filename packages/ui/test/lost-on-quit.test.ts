// What a quit would lose of what the person typed (#6988): the page says the keys of the words that
// the browser's storage didn't take, and the main process names where those are. Both ends are the
// real ones, with a storage that can be full. Every name is made up.
import { initialState, quoteOf, type ClawtrateState } from "@clawtrate/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lostWords, whereLost } from "../../../apps/desktop/src/main/lost-words.ts";
import {
  adoptInstructions,
  forgetInstructions,
  forgetInstructionsOf,
  hasUnsaved,
} from "../src/bots/Instructions.tsx";
import { saveForm } from "../src/bots/bot-forms.ts";
import { dropDrafts, keepWords, writeDraft } from "../src/kept-drafts.ts";
import { keepSend, type KeptSend } from "../src/kept-sends.ts";
import { addQuote, quotesAt, removeQuote } from "../src/quotes.ts";
import { followUnsent, holdWords } from "../src/unsent-here.ts";

const kept = new Map<string, string>();
let full = true;
beforeEach(() => {
  full = true;
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem(name: string, value: string) {
      if (full) throw new Error("QuotaExceededError");
      kept.set(name, value);
    },
    removeItem: (name: string) => void kept.delete(name),
  });
});
afterEach(() => {
  dropDrafts(() => true);
  kept.clear();
  vi.unstubAllGlobals();
});

const state = {
  connection: { ...initialState.connection, gatewayId: "e1" },
  bots: [{ id: "otto", name: "Otto" }],
  tasksByBot: {
    otto: [
      { key: "t1", title: "Otto", isMain: true },
      { key: "t2", title: "Garden plan" },
    ],
  },
  botHomes: undefined,
} as unknown as ClawtrateState;
const elsewhere = {
  ...state,
  botHomes: [
    { gatewayId: "e1", bots: state.bots, tasksByBot: state.tasksByBot },
    { gatewayId: null, engineId: "e2", bots: [{ id: "ada", name: "Ada" }], tasksByBot: {} },
  ],
} as unknown as ClawtrateState;

/** What the page says a quit loses, and the sentence the main process makes of it. */
function follow() {
  const told: (readonly string[])[] = [];
  const stop = followUnsent((_unsent, lost) => told.push(lost));
  return {
    stop,
    told,
    where: (from = state) => whereLost(lostWords(told.at(-1)!, from)),
  };
}

it.each<[string, () => void, string]>([
  ["a message", () => writeDraft("engine:e1|t2", "Dig"), "Otto's task “Garden plan”"],
  ["the main task's", () => writeDraft("engine:e1|t1", "Dig"), "Otto's main task"],
  [
    "one from before its chat came",
    () => writeDraft("engine:e1|agent:otto:main", "Dig"),
    "Otto's main task",
  ],
  [
    "a reply in a thread",
    () => writeDraft(JSON.stringify(["engine:e1", "otto", "t2", "m1"]), "Dig"),
    "Otto's task “Garden plan”",
  ],
  ["an answer", () => keepWords("engine:e1|t2|q1|choice", "Dig"), "Otto's task “Garden plan”"],
  ["a page of Settings", () => writeDraft("engine:e1|memory:otto", "Dig"), "Otto's settings"],
  [
    "a new bot",
    () => saveForm("e1", { id: "f1", name: "Pip", job: "", request: "" } as never),
    "New bot",
  ],
  [
    "a new app",
    () => keepWords("engine:e1|new-app", JSON.stringify({ chosen: "otto", asked: "Dig" })),
    "New app",
  ],
  ["a theme", () => keepWords("theme-question", "Moss"), "Studio"],
  ["a chat that isn't listed", () => writeDraft("engine:e1|t9", "Dig"), "a chat that isn't listed"],
])("#6988: words with no room to be kept are named by where they are: %s", (_, type, place) => {
  const at = follow();
  expect(at.told).toEqual([[]]);
  type();
  expect(at.where()).toBe(`They're in ${place}.`);
  // What goes to the main process is where they are, never the words.
  expect(at.told.flat().join()).not.toMatch(/Dig|Moss|Pip/);
  at.stop();
});

it("#6988: words the storage takes, at once or later, and a secret answer are none a quit loses", () => {
  const at = follow();
  writeDraft("engine:e1|t1", "Dig");
  expect(at.told.at(-1)).toEqual(["engine:e1|t1"]);
  full = false;
  writeDraft("engine:e1|t1", "Dig the beds");
  expect(at.told.at(-1)).toEqual([]);
  writeDraft("engine:e1|t2", "Dig");
  writeDraft("engine:e1|t1", "made-up-key", true);
  expect(at.told.at(-1)).toEqual([]);
  at.stop();
});

it("#6988: a passage and a message on its way count until they are kept, gone or there", async () => {
  const at = follow();
  const place = { gatewayId: "e1", taskKey: "t2" };
  addQuote(place, quoteOf("Photos: 212 GB", "disk-report.md", "line 3")!);
  await Promise.resolve();
  expect(at.told.at(-1)).toEqual(["engine:e1|t2"]);
  removeQuote(place, quotesAt(place)[0]!.id);
  await Promise.resolve();
  expect(at.told.at(-1)).toEqual([]);

  const send: KeptSend = {
    ...{ id: "s1", at: 1, text: "Dig", handTo: null },
    ...{ chips: [], tasks: [], files: [], quotes: [] },
  };
  const there = keepSend("engine:e1|t1", send);
  expect(at.where()).toBe("They're in Otto's main task.");
  there.settled();
  expect(at.told.at(-1)).toEqual([]);
  // Room again as its box is emptied.
  const later = keepSend("engine:e1|t1", { ...send, id: "s2" });
  full = false;
  later.emptied();
  expect(at.told.at(-1)).toEqual([]);
  later.settled();
  // One that Edit takes out is in its chat still.
  full = true;
  const edit = keepSend("engine:e1|t1", { ...send, id: "s3", edit: "m1" });
  expect(at.told.at(-1)).toEqual([]);
  edit.settled();
  // Its chat was deleted.
  keepSend("engine:e1|t1", { ...send, id: "s4" });
  expect(at.told.at(-1)).toEqual(["engine:e1|t1"]);
  dropDrafts((key) => key === "engine:e1|t1");
  expect(at.told.at(-1)).toEqual([]);
  at.stop();
});

it("#6988: a sheet that only the window keeps counts, and is named by what it is", () => {
  const at = follow();
  const sheets = [
    `sheet ${JSON.stringify(["e1", "otto", "routine", "r1"])}`,
    `sheet ${JSON.stringify(["e1", null, "team", "b1"])}`,
    "suggested-bot",
  ];
  for (const sheet of sheets) holdWords(sheet, true);
  expect(at.where()).toBe("They're in a routine for Otto, a bot team and New bot.");
  for (const sheet of sheets) holdWords(sheet, false);
  // A field with nowhere to name isn't asked about: an update alone waits for it.
  holdWords("knowledge", true);
  expect(at.told.at(-1)).toEqual([]);
  holdWords("knowledge", false);
  at.stop();
});

it("#6988: three places are named at most, each once, on any computer, one that is offline too", () => {
  const keys = [
    "engine:e1|t1",
    "engine:e1|t1|q1",
    "engine:e2|agent:ada:main",
    "kept/engine:e1|new-bot|f",
  ];
  const where = (more: string[] = []) => whereLost(lostWords([...keys, ...more], elsewhere));
  expect(where()).toBe("They're in Otto's main task, Ada's main task and New bot.");
  expect(where(["engine:e1|t2", "kept/theme-question"])).toBe(
    "They're in Otto's main task, Ada's main task, New bot and 2 more.",
  );
  // A key nobody can read, and no state yet, still make a sentence.
  expect(whereLost(lostWords(["[", "engine:e1|t1"], null))).toBe(
    "They're in a chat that isn't listed.",
  );
});

it("#6988: a bot's instructions deleted with it are none a quit loses", () => {
  const at = follow();
  holdWords("engine:e1|instructions:otto", true);
  expect(at.where()).toBe("They're in Otto's settings.");
  forgetInstructions("e1", "otto");
  expect(at.told.at(-1)).toEqual([]);
  at.stop();
});

it("#7757: quitting warns only about instruction drafts on computers and bots that remain", () => {
  const typed = JSON.stringify({ "SOUL.md": { text: "Dig", base: { name: "SOUL.md", text: "" } } });
  // Binding a saved draft to its bot while storage is full leaves the change in this window.
  for (const [engine, id] of [
    ["e1", "otto"],
    ["e1", "pip"],
    ["e2", "ada"],
  ] as const) {
    kept.set(`clawtrate.instructions-draft.${engine}\n${id}`, typed);
    adoptInstructions(engine, [{ id, createdAt: 1 }]);
    expect(hasUnsaved(engine, id, "SOUL.md", 1)).toBe(true);
  }
  const at = follow();
  const other = "engine:e2|instructions:ada";
  expect(at.told.at(-1)).toContain("engine:e1|instructions:pip");
  forgetInstructionsOf("e1", (bot) => bot === "otto");
  expect(at.told.at(-1)).toEqual(["engine:e1|instructions:otto", other]);
  forgetInstructionsOf("e1");
  expect(at.told.at(-1)).toEqual([other]);
  expect(hasUnsaved("e1", "otto", "SOUL.md", 1)).toBe(false);
  expect(hasUnsaved("e2", "ada", "SOUL.md", 1)).toBe(true);
  forgetInstructionsOf("e2");
  expect(at.told.at(-1)).toEqual([]);
  at.stop();
});
