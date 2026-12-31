// Why a message is back in its box stays with its draft (#5864): while nothing draws the chat, and
// across a restart, until its words are sent or changed or it is dismissed. No page, no browser.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BACK } from "../../engine-client/src/client.ts";
import { CAME_BACK } from "../src/Composer.tsx";

const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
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
afterEach(() => vi.unstubAllGlobals());

/** The app as it starts, over what the browser keeps. */
async function start() {
  vi.resetModules();
  const [why, drafts] = [
    await import("../src/draft-why.ts"),
    await import("../src/kept-drafts.ts"),
  ];
  return { ...why, ...drafts };
}
const CHAT = "engine:e1|t1";
const LOST = { title: "Couldn't send this message.", reason: "The connection was lost." };
const UNSURE = { title: "Couldn't confirm this message.", reason: "It may have arrived." };

it("#5864: the sentence is there after a restart, for as long as the words it is said of", async () => {
  const app = await start();
  app.writeDraft(CHAT, "Water the beds");
  app.sayWhy(CHAT, LOST);
  const later = await start();
  expect(later.whyBack(CHAT)).toMatchObject([LOST]);
  later.writeDraft(CHAT, "Water the ferns");
  expect(later.whyBack(CHAT)).toEqual([]);
  const last = await start();
  expect(last.whyBack(CHAT)).toEqual([]);
});

it("#5864: a second message that comes back leaves the first one's sentence, and each is dismissed by itself", async () => {
  const app = await start();
  app.writeDraft(CHAT, "Second");
  app.sayWhy(CHAT, UNSURE);
  app.writeDraft(CHAT, "First\nSecond");
  app.sayWhy(CHAT, LOST);
  app.sayWhy(CHAT, LOST);
  expect(app.whyBack(CHAT)).toMatchObject([UNSURE, LOST]);
  app.endWhy(CHAT, app.whyBack(CHAT)[1]!.id);
  expect(app.whyBack(CHAT)).toMatchObject([UNSURE]);
  app.endWhy(CHAT);
  expect(app.whyBack(CHAT)).toEqual([]);
  expect([...kept.keys()].filter((name) => name.includes("why"))).toEqual([]);
});

it("#5864: a secret's words are never written with the sentence", async () => {
  const app = await start();
  app.writeDraft(CHAT, "hunter2", true);
  app.sayWhy(CHAT, LOST);
  expect(app.whyBack(CHAT)).toMatchObject([LOST]);
  expect([...kept]).toEqual([]);
  // Nor as it comes back a second time.
  app.endWhy(CHAT);
  app.writeDraft(CHAT, "");
  app.writeDraft(CHAT, "hunter2", true);
  app.sayWhy(CHAT, LOST);
  app.sayWhy(CHAT, UNSURE);
  expect(app.whyBack(CHAT)).toMatchObject([LOST, UNSURE]);
  expect([...kept]).toEqual([]);
});

it("#5864: of a passage alone it is still said after a restart", async () => {
  const app = await start();
  kept.set(`clawtrate.draft-quotes.${CHAT}`, "{}");
  app.sayWhy(CHAT, LOST);
  expect((await start()).whyBack(CHAT)).toMatchObject([LOST]);
});

it("#5864: of a message with no words it is said while its files are there, and it goes with its chat", async () => {
  const app = await start();
  app.sayWhy(CHAT, LOST);
  expect((await start()).whyBack(CHAT)).toEqual([]);
  kept.set(`clawtrate.draft-engine-files.${CHAT}`, "[{}]");
  const later = await start();
  expect(later.whyBack(CHAT)).toMatchObject([LOST]);
  later.forgetWords("e1", "t1");
  expect(later.whyBack(CHAT)).toEqual([]);
  expect(kept.size).toBe(0);
});

const COULDNT = "Couldn't send this message.";
it.each([
  [
    CAME_BACK["not-sent"],
    "These messages weren't sent.",
    "Clawtrate closed before they went out. They're back here.",
  ],
  [
    { title: COULDNT, reason: BACK.lost },
    "Couldn't send these messages.",
    "The connection was lost. They're back here.",
  ],
  [
    CAME_BACK.unsure,
    "Couldn't confirm these messages.",
    "They may have arrived. Look in the chat before you send them again.",
  ],
])(
  "#5864: of several messages back for the same reason one line speaks: %j",
  async (one, title, reason) => {
    const app = await start();
    const all = { title, reason };
    app.writeDraft(CHAT, "First");
    app.sayWhy(CHAT, one);
    expect(app.whyBack(CHAT)).toMatchObject([one]);
    for (const words of ["First\nSecond", "First\nSecond\nThird"]) {
      app.writeDraft(CHAT, words);
      app.sayWhy(CHAT, one);
      expect(app.whyBack(CHAT)).toHaveLength(1);
      expect(app.whyBack(CHAT)).toMatchObject([all]);
    }
    // Also with one that comes back after a restart, and where a draft joins another.
    const later = await start();
    later.sayWhy(CHAT, one);
    later.writeDraft("engine:e1|t2", "Fourth");
    later.sayWhy("engine:e1|t2", one);
    later.moveWhy("engine:e1|t2", CHAT);
    expect(later.whyBack(CHAT)).toHaveLength(1);
    expect(later.whyBack(CHAT)).toMatchObject([all]);
  },
);

it("#5864: messages back for different reasons have a line each, and the one that may have arrived always stands", async () => {
  const app = await start();
  app.writeDraft(CHAT, "All of them");
  const [closed, unsure] = [CAME_BACK["not-sent"], CAME_BACK.unsure];
  const lost = { title: COULDNT, reason: BACK.lost };
  const old = { title: COULDNT, reason: BACK.old };
  for (const each of [unsure, closed, lost, old]) app.sayWhy(CHAT, each);
  expect(app.whyBack(CHAT)).toMatchObject([unsure, closed, lost, old]);
  for (const each of [closed, lost, unsure]) app.sayWhy(CHAT, each);
  const lines = app.whyBack(CHAT).map(({ title }) => title);
  expect(lines).toEqual([
    ...[COULDNT, "These messages weren't sent."],
    ...["Couldn't send these messages.", "Couldn't confirm these messages."],
  ]);
});

it("#6738: the original words are kept with their line, and are offered no more once another message joins them", async () => {
  const app = await start();
  app.writeDraft(CHAT, "Put thirty jars out");
  app.sayWhy(CHAT, app.checkDictated("Put seven jars out"));
  const later = await start();
  expect(later.whyBack(CHAT)).toMatchObject([{ original: "Put seven jars out", tone: "warn" }]);
  // To the conversation of its stand-in, whole.
  later.writeDraft("engine:e1|t2", "Put thirty jars out");
  later.moveWhy(CHAT, "engine:e1|t2");
  expect(later.whyBack("engine:e1|t2")).toMatchObject([{ original: "Put seven jars out" }]);
  later.writeDraft("engine:e1|t2", "Water the beds\nPut thirty jars out");
  later.sayWhy("engine:e1|t2", LOST);
  const lines = later.whyBack("engine:e1|t2");
  expect(lines).toMatchObject([{ title: "Check the dictated words." }, LOST]);
  expect(lines.some((line) => "original" in line)).toBe(false);
});

it("#6738: a secret's words are kept with no line about them", async () => {
  const app = await start();
  app.writeDraft(CHAT, "hunter2", true);
  app.sayWhy(CHAT, app.checkDictated(null));
  expect(app.whyBack(CHAT)).toHaveLength(1);
  expect([...kept]).toEqual([]);
});
