// A deleted chat's unsent words with the app open in two windows (#7283): each is a page of its own,
// two instances of the real modules, over the one storage they share. Every name and text is invented.
import type { Task } from "@clawtrate/core";
import { beforeEach, expect, it, vi } from "vitest";
import { setUpRailWorld, storage } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => {
  storage.clear();
  Object.defineProperty(globalThis.localStorage, "length", {
    configurable: true,
    get: () => storage.size,
  });
  globalThis.localStorage.key = (at) => [...storage.keys()][at] ?? null;
});

const chat = { gatewayId: "shed", task: { key: "beds", title: "Beds" } as Task };
const BOX = "engine:shed|beds";
/** Another window of the app, with a memory of its own. */
async function open() {
  vi.resetModules();
  const [unsent, drafts] = await Promise.all([
    import("../src/unsent-message.ts"),
    import("../src/kept-drafts.ts"),
  ]);
  const { writeEntry } = drafts;
  return { ...unsent, ...drafts, type: (words: string) => writeEntry(BOX, words, false, "", null) };
}

it("#7283: Discard leaves the newer words of another window there, and they are shown", async () => {
  const [here, there] = [await open(), await open()];
  here.type("Water the beans");
  const shown = here.unsentOf(chat);
  expect(shown.text).toBe("Water the beans");
  there.type("Water the beans, then the peas");
  here.discard(chat, shown);
  expect(there.keptDraft(BOX)).toBe("Water the beans, then the peas");
  const now = here.unsentOf(chat);
  expect(now.text).toBe("Water the beans, then the peas");
  // Seen now, they go with the next press.
  here.discard(chat, now);
  expect(there.keptDraft(BOX)).toBe("");
  expect(here.unsentOf(chat).text).toBe("");
});

it("#7283: a draft only read here is still shown once another window deleted the chat and its words", async () => {
  const before = await open();
  before.type("Water the beans");
  const [here, there] = [await open(), await open()];
  // As the message box here has it on screen, with nothing typed since.
  here.showsWords(BOX, here.readDraft(BOX));
  there.forgetWords("shed", "beds");
  expect(here.keptDraft(BOX)).toBe("");
  const shown = here.unsentOf(chat);
  expect(shown.text).toBe("Water the beans");
  here.discard(chat, shown);
  expect(here.unsentOf(chat).text).toBe("");
});

it("#5866: Discard takes the words of both windows that the page shows, in one press", async () => {
  const [here, there] = [await open(), await open()];
  for (const window of [here, there]) window.drawnWith(BOX, "");
  here.type("Water the beans");
  there.type("Pick the peas");
  const shown = here.unsentOf(chat);
  expect(shown.text).toBe("Water the beans\nPick the peas");
  here.discard(chat, shown);
  expect(here.unsentOf(chat).text).toBe("");
  expect((await open()).unsentOf(chat).text).toBe("");
});

it("#5866: with no room for this window's words, Discard leaves the other window's, and they are shown", async () => {
  const [here, there] = [await open(), await open()];
  for (const window of [here, there]) window.drawnWith(BOX, "");
  there.type("Water the beans");
  const { setItem } = globalThis.localStorage;
  globalThis.localStorage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  try {
    here.type("Pick the peas");
    const shown = here.unsentOf(chat);
    expect(shown.text).toBe("Pick the peas");
    here.discard(chat, shown);
    expect(there.keptDraft(BOX)).toBe("Water the beans");
    const now = here.unsentOf(chat);
    expect(now.text).toBe("Water the beans");
    // Seen now, they go with the next press.
    here.discard(chat, now);
    expect([there.keptDraft(BOX), here.unsentOf(chat).text]).toEqual(["", ""]);
  } finally {
    globalThis.localStorage.setItem = setItem;
  }
});
