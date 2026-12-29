// What was typed in forms, on cards and pages, given back by the app's second copy (#6853) as the app
// really starts: all of its modules are loaded before the copy gives anything back. Each is written
// and read here by the code that does it in the app, under the names that code uses.
import type { DraftCopyHost, DraftCopyState } from "@clawtrate/core";
import { afterEach, expect, it, vi } from "vitest";
import {
  allDraftsOf,
  draftChangesOf,
  unsentWords,
} from "../../../apps/desktop/src/main/unsent-words.ts";
import { tempDir } from "../../../test/temp-dir.ts";

afterEach(() => vi.unstubAllGlobals());

/** A page's storage. `read`: the names looked at in it, and "every name" where it was gone through. */
function storageOf(items: Iterable<readonly [string, string]> = []) {
  class Storage {
    readonly items = new Map(items);
    readonly read: string[] = [];
    get length() {
      this.read.push("every name");
      return this.items.size;
    }
    key = (at: number) => [...this.items.keys()][at] ?? null;
    getItem(name: string) {
      this.read.push(name);
      return this.items.get(name) ?? null;
    }
    setItem(name: string, value: string) {
      this.items.set(name, value);
    }
    removeItem(name: string) {
      this.items.delete(name);
    }
  }
  return new Storage();
}
type Store = ReturnType<typeof storageOf>;

/** A start of the app on `dir`: a page of its own, whose modules are there before the copy starts. */
async function launch(dir: string, store: Store = storageOf()) {
  vi.resetModules();
  vi.stubGlobal("Storage", store.constructor);
  vi.stubGlobal("localStorage", store);
  const modules = {
    ...(await import("../src/work/page-edits.ts")),
    ...(await import("../src/routines/kept.ts")),
    ...(await import("../src/bots/bot-forms.ts")),
    ...(await import("../src/cards/kept-answers.ts")),
    ...(await import("../src/quotes.ts")),
    ...(await import("../src/bots/Instructions.tsx")),
  };
  const { draftCopy } = await import("../src/draft-copy.ts");
  const { followStorageWrites } = await import("../src/storage-writes.ts");
  const listeners: ((state: DraftCopyState) => void)[] = [];
  const words = unsentWords(dir, (state) => {
    for (const listener of listeners) listener(state);
  });
  const host: DraftCopyHost = {
    draftCopy: () => words.copy(),
    draftsAre: (all) => words.replace(allDraftsOf(all)!),
    draftsChanged: (all, atOnce) => words.change(draftChangesOf(all)!, atOnce),
    onDraftCopyState(listener) {
      listeners.push(listener);
      return () => {};
    },
  };
  const page = draftCopy(host);
  followStorageWrites(() => {}, page.changed);
  await page.start();
  /** The app quits. */
  const quit = async () => {
    await Promise.resolve();
    words.now();
  };
  return { ...modules, store, quit };
}
type App = Awaited<ReturnType<typeof launch>>;

const HOME = "engine:e1|t1";
const PART = { id: 1, kind: "heading", label: "Title" } as const;
const note = (app: App, text: string) => app.addEdit("v1", PART, text, undefined, HOME);
const notes = (app: App) => app.editsOf("v1").map(({ text }) => text);

it("#6853: notes on a page come back from a lost storage, and a new one stands beside them", async () => {
  const dir = tempDir("kept-words-");
  const first = await launch(dir);
  note(first, "Shorter");
  await first.quit();
  const lost = await launch(dir);
  expect(notes(lost)).toEqual(["Shorter"]);
  note(lost, "Bolder");
  await lost.quit();
  expect(notes(await launch(dir, storageOf(lost.store.items)))).toEqual(["Shorter", "Bolder"]);
  expect(notes(await launch(dir))).toEqual(["Shorter", "Bolder"]);
});

it("#6853: an old storage's notes on a page don't come back over the later ones", async () => {
  const dir = tempDir("kept-words-");
  const first = await launch(dir);
  note(first, "Shorter");
  await first.quit();
  const old = storageOf(first.store.items);
  // Chromium ran on an empty storage in between.
  const between = await launch(dir);
  between.clearEdits("v1");
  note(between, "Bolder");
  await between.quit();
  const again = await launch(dir, old);
  // As each page does once it is drawn: it writes the notes down again.
  again.startVersion("v1");
  expect(notes(again)).toEqual(["Bolder"]);
  await again.quit();
  for (const store of [storageOf(again.store.items), storageOf()])
    expect(notes(await launch(dir, store))).toEqual(["Bolder"]);
});

it("#7036: the second copy restores routine choices without a quit and drops the discarded form", async () => {
  const dir = tempDir("routine-copy-");
  const first = await launch(dir);
  const { newDraft } = await import("../src/routines/draft.ts");
  const mode = { mode: "new", botId: "wren" } as const;
  const key = JSON.stringify(["e1", "wren", "new-routine", "start"]);
  const opening = newDraft("wren", [], 0);
  const draft = { ...opening, name: "Beds", days: [1, 3], tz: "Europe/Rome" };
  const left = {
    ...{ mode, opening, draft, original: null, accepted: undefined, mine: null },
    save: { status: "idle" } as const,
  };
  expect(first.storeRoutine("e1", key, left)).toBe(true);
  // A form too large for storage leaves the last copy intact.
  expect(
    first.storeRoutine("e1", key, { ...left, draft: { ...draft, text: "x".repeat(1024 * 1024) } }),
  ).toBe(false);
  await Promise.resolve();
  const back = await launch(dir);
  expect(back.readRoutineDraft("e1", key, mode)?.draft).toEqual(draft);
  const name = "clawtrate.draft.engine:e1|routine-form|" + key;
  const damaged = back.store.items.get(name)!.replace("Beds", "Changed");
  back.store.items.set(name, damaged);
  expect(back.readRoutineDraft("e1", key, mode)).toBeNull();
  expect(back.store.items.get(name)).toBe(damaged);
  back.storeRoutine("e1", key, { ...left, draft: { ...draft, tz: "Unknown/Zone" } });
  expect(back.readRoutineDraft("e1", key, mode)).toBeNull();
  back.endRoutineDraft("e1", key);
  await Promise.resolve();
  expect((await launch(dir)).readRoutineDraft("e1", key, mode)).toBeNull();
});

it("#6853: a new bot's form, a question's answers and a quote's comment come back from a lost storage", async () => {
  const dir = tempDir("kept-words-");
  const place = { gatewayId: "e1", taskKey: "t1", sessionId: "s1" };
  const quote = { messageId: "m1", at: 0, text: "Left: tomatoes." };
  const isWords = (value: unknown): value is string => typeof value === "string";
  const answersOf = (app: App) =>
    app.keptAnswers<string>("answers", (words) => words !== "", isWords);
  const form = { id: "f1", name: "Wren", job: "Checks notes.", request: "Say hello" };
  const first = await launch(dir);
  first.saveForm("e1", form);
  answersOf(first).set(`${HOME}|q1`, "Tuesday");
  answersOf(first).set(`${HOME}|q2`, "A made-up code", true);
  first.keepQuoteComment(place, quote, "And the beans?");
  await first.quit();

  const lost = await launch(dir);
  expect(lost.takeForm("e1")).toMatchObject(form);
  expect(answersOf(lost).get(`${HOME}|q1`)).toBe("Tuesday");
  expect(answersOf(lost).get(`${HOME}|q2`)).toBeUndefined();
  expect(lost.quoteComment(place, quote)).toBe("And the beans?");
  // Made, answered and cleared, none is there for the next start.
  lost.endForm("e1", "f1");
  answersOf(lost).delete(`${HOME}|q1`);
  lost.keepQuoteComment(place, quote, "");
  await lost.quit();
  const next = await launch(dir);
  expect([next.takeForm("e1"), answersOf(next).get(`${HOME}|q1`)]).toEqual([null, undefined]);
  expect(next.quoteComment(place, quote)).toBe("");
});

it("#6853: changes to a bot's instructions come back from a lost storage, for its own engine and file", async () => {
  const dir = tempDir("kept-words-");
  const base = { name: "AGENTS.md", text: "Check the notes." };
  const typed = JSON.stringify({ "AGENTS.md": { text: "Check the notes twice.", base } });
  const first = await launch(dir);
  // As the page in Settings writes it (`Instructions.tsx`), which is drawn for that.
  localStorage.setItem("clawtrate.instructions-draft.e1\nwren", typed);
  await first.quit();
  const lost = await launch(dir);
  expect(lost.store.items.get("clawtrate.instructions-draft.e1\nwren")).toBe(typed);
  expect(lost.hasUnsaved("e1", "wren", "AGENTS.md")).toBe(true);
  expect(lost.hasUnsaved("e1", "wren", "SOUL.md")).toBe(false);
  expect(lost.hasUnsaved("e2", "wren")).toBe(false);
  // The bot is deleted, and what was typed for it goes.
  lost.forgetInstructions("e1", "wren");
  await lost.quit();
  expect((await launch(dir)).hasUnsaved("e1", "wren")).toBe(false);
});

it("#6853: no part of the app reads what was typed as it loads, before the copy could give it back", async () => {
  vi.resetModules();
  const { isCopiedDraft } = await import("@clawtrate/core");
  const store = storageOf([["clawtrate.draft.kept/engine:e1|t1|page-edits", "1 []"]]);
  vi.stubGlobal("Storage", store.constructor);
  vi.stubGlobal("localStorage", store);
  await import("../src/index.ts");
  expect(store.read.filter((name) => name === "every name" || isCopiedDraft(name))).toEqual([]);
});
