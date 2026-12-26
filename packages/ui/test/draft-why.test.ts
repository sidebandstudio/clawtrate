// Why a message is back in its box stays with its draft (#5864): while nothing draws the chat, and
// across a restart, until its words are sent or changed or it is dismissed. No page, no browser.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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
