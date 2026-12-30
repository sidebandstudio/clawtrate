// One window, opened again on the browser's storage after each individual change.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const scope = "engine:garden";
const bot = "agent:sorrel:main";
const chat = "9b0c4f8e-2d61-4a57-9a31-5c0f3e7d2b10";
const from = scope + "|" + bot;
const to = scope + "|" + chat;
const words = "Water the beds";
const tag = "clawtrate.draft-arrived." + from;
const name = (part: string, key: string) => "clawtrate.draft-" + part + "." + key;
type Saved = Map<string, string>;
let saved: Saved;
let record: ((name: string) => void) | undefined;
let refuse: string | true | undefined;
let ignore = false;

beforeEach(() => {
  saved = new Map();
  refuse = undefined;
  record = undefined;
  ignore = false;
  vi.stubGlobal("localStorage", {
    get length() {
      return saved.size;
    },
    key: (i: number) => [...saved.keys()][i] ?? null,
    getItem: (key: string) => saved.get(key) ?? null,
    setItem(key: string, value: string) {
      if (refuse === true || key === refuse) {
        if (ignore) return;
        throw new Error("QuotaExceededError");
      }
      if (saved.get(key) === value) return;
      saved.set(key, value);
      record?.(key);
    },
    removeItem(key: string) {
      if (saved.delete(key)) record?.(key);
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

async function page() {
  vi.resetModules();
  const composer = await import("../src/Composer.tsx");
  const drafts = await import("../src/kept-drafts.ts");
  const quotes = await import("../src/quotes.ts");
  const files = await import("../src/kept-files.ts");
  const arrive = () => composer.followDraft(scope, "garden", bot, chat);
  return { ...drafts, ...composer, ...quotes, ...files, arrive };
}

function seed() {
  const file = (id: string) => [
    { id, fileName: id + ".txt", mimeType: "text/plain", sizeBytes: 3 },
  ];
  const quote = { id: "plan", title: "Notes", text: "Beds first", where: null, cut: false };
  saved.set(name("entry", from), '"question"\n' + words);
  for (const [part, value] of Object.entries({
    "hand-to": { botId: "yan", name: "Yan", insert: "@Yan" },
    chips: [{ kind: "skill", name: "plan", insert: "/plan" }],
    tasks: ["garden-chat"],
    files: ["a.txt", "b.txt", "c.txt"],
    "file-order": ["b", "a", "c"],
    "engine-files": file("a"),
    "held-files": file("b"),
    "unread-files": file("c"),
    quotes: { quotes: [quote] },
    why: { words, lines: [{ id: "why", title: "Check this", reason: null }] },
  }))
    saved.set(name(part, from), JSON.stringify(value));
  saved.set(name("app", from), "garden");
  saved.set(
    name("private-files", from) + "|message",
    JSON.stringify({ at: Date.now(), files: [1], ids: [] }),
  );
  return new Map(saved);
}

function destination(start: Saved) {
  return new Map([...start].map(([key, value]) => [key.replace(from, to), value]));
}

it("#6928: every break in a new bot's draft copy leaves one complete draft on reopening twice", async () => {
  const start = seed();
  const target = destination(start);
  const cuts = [start];
  const first = await page();
  record = () => cuts.push(new Map(saved));
  first.arrive();
  record = undefined;
  expect(cuts.length).toBeGreaterThan(start.size);
  const whole = (cut: Saved, draft: Saved) =>
    [...draft].every(([key, value]) => cut.get(key) === value);
  for (const [i, cut] of cuts.entries()) {
    expect(whole(cut, start) || whole(cut, target), "change " + i).toBe(true);
    saved = new Map(cut);
    const next = await page();
    next.arrive();
    next.arrive();
    expect(saved, "change " + i).toEqual(new Map(target).set(tag, "1"));
    expect(next.keptFilesOf(scope, chat).map((file) => file.key)).toEqual(["b", "a", "c"]);
    expect(next.quotesAt({ gatewayId: "garden", taskKey: chat })).toHaveLength(1);
  }
});

it("#6928: refusing any write leaves the stand-in whole and in use until the next opening", async () => {
  const start = seed();
  const target = destination(start);
  for (const key of [...target.keys(), tag]) {
    saved = new Map(start);
    refuse = key;
    const here = await page();
    here.arrive();
    expect(saved, key).toEqual(start);
    expect(here.draftHome(to)).toBe(from);
    expect(here.quotesAt({ gatewayId: "garden", taskKey: chat })).toHaveLength(1);
    refuse = undefined;
    const next = await page();
    next.arrive();
    expect(saved).toEqual(new Map(target).set(tag, "1"));
  }
});

it("#6928: an unreadable copy rolls back only the new writes of this try", async () => {
  const start = seed();
  for (const part of ["app", "hand-to", "entry", "quotes"]) {
    saved.set(name(part, to), start.get(name(part, from))!);
  }
  const before = new Map(saved);
  refuse = name("tasks", to);
  ignore = true;
  const here = await page();
  here.arrive();
  expect(saved).toEqual(before);
  expect(here.draftHome(to)).toBe(from);
  refuse = undefined;
  here.arrive();
  expect(saved).toEqual(destination(start).set(tag, "1"));
});

it("#6928: a 0.2.256 message stays readable at an original key through every change", async () => {
  const entry = "null\n" + words;
  saved.set(name("entry", from), entry);
  saved.set(name("app", from), "garden");
  const recipient = JSON.stringify({ botId: "yan", name: "Yan", insert: "@Yan" });
  saved.set(name("hand-to", from), recipient);
  const here = await page();
  const cuts: Saved[] = [];
  record = () => cuts.push(new Map(saved));
  here.arrive();
  record = undefined;
  expect(cuts.length).toBeGreaterThan(1);
  for (const cut of cuts) {
    expect(
      [from, to].some(
        (key) => cut.get(name("entry", key)) === entry && cut.get(name("app", key)) === "garden",
      ),
    ).toBe(true);
    if (cut.has(name("entry", to))) {
      // 0.2.256 joins duplicate words as soon as it sees them. It needs both choices then.
      expect(cut.get(name("hand-to", to))).toBe(recipient);
      expect(cut.get(name("app", to))).toBe("garden");
    }
    expect(
      [...cut.keys()].every(
        (key) => key === tag || /^clawtrate\.draft-(entry|app|hand-to)\./.test(key),
      ),
    ).toBe(true);
  }
});

it("#6928: the message set aside for a secret survives every close and the secret stays out", async () => {
  const here = await page();
  const { writeWords } = await import("../src/secret-draft.ts");
  here.writeEntry(from, words, false, "", null);
  const cuts: Saved[] = [];
  record = () => cuts.push(new Map(saved));
  writeWords(from, "invented-secret", { answers: "turn:secret" });
  here.arrive();
  record = undefined;
  expect(cuts.length).toBeGreaterThan(0);
  for (const cut of cuts) {
    expect([...cut.values()].join()).not.toContain("invented-secret");
    saved = new Map(cut);
    const next = await page();
    next.arrive();
    expect(next.keptEntry(to)).toEqual({ words, answers: null });
  }
});

it("#8376: words storage didn't take stay when the stand-in's same draft arrives", async () => {
  const here = await page();
  here.writeEntry(from, words, false, "", null);
  here.writeEntry(to, words, false, "", null);
  refuse = name("entry", to);
  here.writeEntry(to, `${words} tonight`, false, "", null);
  refuse = undefined;
  here.arrive();
  expect(here.readDraft(to)).toContain(`${words} tonight`);
});

it("#8400: a join keeps both saved drafts until the joined words fit, once across every restart", async () => {
  const [here, other] = [await page(), await page()];
  const pick = "Pick the beans";
  const joined = pick + "\n\n" + words;
  here.writeEntry(from, words, false, "", null);
  other.writeEntry(to, pick, false, "", null);
  const start = new Map(saved);
  for (const full of [true, tag, name("entry", to), undefined] as const) {
    saved = new Map(start);
    const window = await page();
    const cuts = [start];
    refuse = full;
    record = () => cuts.push(new Map(saved));
    window.arrive();
    record = undefined;
    expect(window.readDraft(to)).toBe(joined);
    if (full === true || full === name("entry", to)) {
      expect(window.unkeptDrafts().get(to)).toBe(Infinity);
      expect(window.keptDraft(from)).toBe(words);
      expect(window.keptDraft(to)).toBe(pick);
    }
    refuse = undefined;
    for (const cut of cuts) {
      saved = new Map(cut);
      const next = await page();
      next.arrive();
      expect(next.keptDraft(to)).toBe(joined);
      expect(next.keptDraft(from)).toBe("");
    }
  }
});

it("#8400: editing a refused join and returning to the chat never adds the stand-in twice", async () => {
  const [here, other] = [await page(), await page()];
  here.writeEntry(from, words, false, "", null);
  other.writeEntry(to, "Pick the beans", false, "", null);
  refuse = name("entry", to);
  here.writeEntry(to, "Pick the peas", false, "", null);
  here.arrive();
  expect(here.keptDraft(from)).toBe(words);
  expect(here.keptDraft(to)).toBe("Pick the beans");
  const shorter = here.readDraft(to).replace("the beds", "them");
  here.writeEntry(to, shorter, false, "", null);
  here.arrive();
  expect(here.readDraft(to)).toBe(shorter);
  refuse = undefined;
  here.storeAgain(to, { gatewayId: "garden", taskKey: chat });
  expect(here.keptDraft(from)).toBe("");
  const next = await page();
  next.arrive();
  expect(next.keptDraft(to)).toBe("Pick the peas\n\nWater them");
});
