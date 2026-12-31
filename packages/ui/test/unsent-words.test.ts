// The app's second copy of unsent messages (#6853) and themes (#6863), from the page's storage to
// the file and back.
// Each start here is a page and a main process of its own, over the storage and folder it is given.
import { createAppearanceStore, type AppearanceHost } from "../src/appearance/store.ts";
import { savedRecord } from "../src/appearance/theme-file.ts";
import { THEMES } from "../src/appearance/themes.ts";
import {
  entryValue,
  forgetWords,
  keepWords,
  readDraftApp,
  writeDraft,
  writeDraftApp,
} from "../src/kept-drafts.ts";
import { draftCopy, OLDER_COPY } from "../src/draft-copy.ts";
import { endWhy, whyBack } from "../src/draft-why.ts";
import {
  adoptLegacyDraft,
  perEngineSince,
  provenLegacyScope,
  SINCE,
} from "../src/legacy-drafts.ts";
import { writeWords } from "../src/secret-draft.ts";
import { followStorageWrites } from "../src/storage-writes.ts";
import {
  isCopiedDraft,
  MAX_APP_WRITES,
  type DraftCopyHost,
  type DraftCopyState,
} from "@clawtrate/core";
import { pendingAppWrites } from "../src/apps/open-apps.ts";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import type * as Files from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  allDraftsOf,
  draftChangesOf,
  unsentWords,
} from "../../../apps/desktop/src/main/unsent-words.ts";

/**
 * `full`: the disk takes no more bytes. `held`: how another program keeps the copy from being used.
 * `writes`: how often the copy was written, or tried to be.
 */
const disk = vi.hoisted(() => ({ full: false, held: [] as string[], writes: 0 }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof Files>();
  const fail = (code: string) => {
    throw Object.assign(new Error(code), { code });
  };
  const isCopy = (path: unknown) => String(path).endsWith("words");
  return {
    ...real,
    writeFileSync: (...given: Parameters<typeof real.writeFileSync>) => {
      if (typeof given[0] === "number") disk.writes += 1;
      if (disk.full && typeof given[0] === "number") fail("ENOSPC");
      real.writeFileSync(...given);
    },
    readFileSync: (...given: Parameters<typeof real.readFileSync>) =>
      disk.held.includes("read") && isCopy(given[0]) ? fail("EBUSY") : real.readFileSync(...given),
    rmSync: (...given: Parameters<typeof real.rmSync>) =>
      disk.held.includes("remove") && isCopy(given[0]) ? fail("EPERM") : real.rmSync(...given),
    renameSync: (from: string, to: string) =>
      disk.held.includes("rename") && (isCopy(from) || isCopy(to))
        ? fail("EPERM")
        : real.renameSync(from, to),
  };
});

const CHAT = "engine:e1|t1";
const WORDS = `clawtrate.draft.${CHAT}`;
const SENDING = `clawtrate.draft-sending.${CHAT}|s1`;
const FILES = `clawtrate.draft-held-files.${CHAT}`;

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.assign(disk, { full: false, held: [], writes: 0 });
});

const sizeOf = (items: Iterable<readonly [string, string]>) =>
  [...items].reduce((sum, [name, value]) => sum + name.length + value.length, 0);
/** A page's storage, holding `items` as it is opened. */
function storageOf(items: Iterable<readonly [string, string]> = []) {
  class Storage {
    readonly items = new Map(items);
    /** As many characters as it takes, names and values together. */
    room = Infinity;
    get length() {
      return this.items.size;
    }
    key = (at: number) => [...this.items.keys()][at] ?? null;
    getItem(name: string) {
      return this.items.get(name) ?? null;
    }
    setItem(name: string, value: string) {
      const next = new Map(this.items).set(name, value);
      if (sizeOf(next) > this.room) throw new Error("QuotaExceededError");
      this.items.set(name, value);
    }
    removeItem(name: string) {
      this.items.delete(name);
    }
  }
  return new Storage();
}
type Store = ReturnType<typeof storageOf>;

/** The app's start on the folder `dir` with what its browser storage holds by then. */
async function start(dir: string, store: Store = storageOf()) {
  const told: DraftCopyState[] = [];
  const listeners = new Set<(state: DraftCopyState) => void>();
  const words = unsentWords(dir, (state) => {
    told.push(state);
    for (const listener of listeners) listener(state);
  });
  // As the preload and the main process pass it on.
  const host: DraftCopyHost = {
    draftCopy: async () => structuredClone(await words.copy()),
    draftsAre: (all) => words.replace(allDraftsOf(structuredClone(all))!),
    draftsChanged: (all, atOnce) => words.change(draftChangesOf(structuredClone(all))!, atOnce),
    onDraftCopyState(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  /** One more window over the same storage. */
  const open = async () => {
    const page = draftCopy(host);
    vi.stubGlobal("Storage", store.constructor);
    vi.stubGlobal("localStorage", store);
    followStorageWrites(() => {}, page.changed);
    const started = page.start();
    // As long as a start waits for a copy that another program holds.
    await vi.advanceTimersByTimeAsync(disk.held.length > 0 ? 1_000 : 0);
    await started;
  };
  await open();
  return { store, words, told, open };
}
/** What the file says, by name. */
const fileOf = (dir: string) => {
  const [, body] = readFileSync(join(dir, "words"), "utf8").split("\n");
  type Rows = [string, string][];
  const { drafts, ...apart } = JSON.parse(body!) as { drafts: Rows } & Partial<
    Record<"themes" | "unreadFiles", Rows>
  >;
  return Object.fromEntries([...drafts, ...(apart.themes ?? []), ...(apart.unreadFiles ?? [])]);
};
/** What the page does now is through, and told. */
const step = () => vi.advanceTimersByTimeAsync(0);
const quiet = () => vi.advanceTimersByTimeAsync(1_000);

it("#6853: words and their files are there again after the browser's storage was thrown away", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(FILES, '[{"id":"a"}]');
  store.setItem(WORDS, "Water the beds");
  await quiet();
  const next = await start(dir);
  expect(next.store.getItem(WORDS)).toBe("Water the beds");
  expect(next.store.getItem(FILES)).toBe('[{"id":"a"}]');
  // And once more, from the storage made anew.
  next.store.setItem(WORDS, "Water the beds today");
  await step();
  next.words.now();
  expect((await start(dir)).store.getItem(WORDS)).toBe("Water the beds today");
});

it("#6853: what was typed in the last second is kept as the app quits", async () => {
  const dir = tempDir("unsent-words-");
  const { store, words } = await start(dir);
  store.setItem(WORDS, "Water the beds");
  await step();
  words.now();
  expect((await start(dir)).store.getItem(WORDS)).toBe("Water the beds");
});

/**
 * An old storage comes back: Chromium couldn't open it at a start, ran on an empty one, and opens it
 * again now. `meanwhile` is what was done in between, with the words there from the copy.
 */
async function backAgain(dir: string, old: Store, meanwhile: (store: Store) => void) {
  const { store } = await start(dir);
  meanwhile(store);
  await quiet();
  return (await start(dir, old)).store;
}

it("#6853: a sent message doesn't come back, from a lost storage or an old one", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "Water the beds");
  await quiet();
  const old = storageOf(store.items);
  store.setItem(SENDING, '{"text":"Water the beds"}');
  await step();
  // On its way, it is on the disk before the box is emptied, with no time passing.
  expect(fileOf(dir)).toHaveProperty([SENDING]);
  store.removeItem(WORDS);
  store.removeItem(SENDING);
  await step();
  expect(fileOf(dir)).toEqual({});
  const lost = await start(dir);
  expect(lost.store.getItem(WORDS)).toBeNull();
  const again = await backAgain(dir, old, () => {});
  expect([again.getItem(WORDS), again.getItem(SENDING)]).toEqual([null, null]);
});

it("#6853: a message still on its way comes back from the copy, to be asked about by its id", async () => {
  const dir = tempDir("unsent-words-");
  (await start(dir)).store.setItem(SENDING, '{"id":"s1"}');
  await step();
  expect((await start(dir)).store.getItem(SENDING)).toBe('{"id":"s1"}');
});

it("#6853: an old storage that comes back has all of the later drafts, whole, and none of its own", async () => {
  const dir = tempDir("unsent-words-");
  const [handTo, gone] = [`clawtrate.draft-hand-to.${CHAT}`, `${WORDS}b`];
  const { store } = await start(dir);
  store.setItem(WORDS, "Ask about rent");
  store.setItem(gone, "Sent later");
  await quiet();
  const old = storageOf(store.items);
  const again = await backAgain(dir, old, (meanwhile) => {
    // The same words, for another bot now.
    meanwhile.setItem(handTo, '{"botId":"wren"}');
    meanwhile.removeItem(gone);
  });
  expect(again.getItem(WORDS)).toBe("Ask about rent");
  expect(again.getItem(handTo)).toBe('{"botId":"wren"}');
  expect(again.getItem(gone)).toBeNull();
});

for (const [app, what] of [
  ["gym", "the app chosen for them"],
  ["", "the app taken out on purpose"],
  [null, "no app said"],
] as const)
  it(`#6853: words come back with ${what}, from a lost storage and to an old one`, async () => {
    const [chat, dir] = [`engine:e1|app-${app}`, tempDir("unsent-words-")];
    const APP = `clawtrate.draft-app.${chat}`;
    const { store } = await start(dir);
    store.setItem(`clawtrate.draft.${chat}`, "Add a timer");
    writeDraftApp(chat, "older");
    await quiet();
    const old = storageOf(store.items);
    writeDraftApp(chat, app);
    await quiet();
    const lost = await start(dir);
    expect(lost.store.getItem(`clawtrate.draft.${chat}`)).toBe("Add a timer");
    expect(lost.store.getItem(APP)).toBe(app);
    expect(readDraftApp(chat)).toBe(app);
    // The one the old storage had for them doesn't stay beside them.
    const again = await backAgain(dir, old, () => {});
    expect(again.getItem(`clawtrate.draft.${chat}`)).toBe("Add a timer");
    expect(again.getItem(APP)).toBe(app);
    expect(readDraftApp(chat)).toBe(app);
  });

for (const full of [false, true])
  it(`#6853: an app taken out of a draft is out of the copy at once, and costs no other draft (disk full: ${full})`, async () => {
    const [chat, dir] = [`engine:e1|taken-out-${full}`, tempDir("unsent-words-")];
    const [words, app] = [`clawtrate.draft.${chat}`, `clawtrate.draft-app.${chat}`];
    const { store } = await start(dir);
    store.setItem(words, "Add a timer");
    writeDraftApp(chat, "gym");
    store.setItem(`${WORDS}b`, "Another chat's");
    await quiet();
    const before = { [words]: "Add a timer", [app]: "gym", [`${WORDS}b`]: "Another chat's" };
    expect(fileOf(dir)).toEqual(before);
    disk.full = full;
    // With no time passing.
    writeDraftApp(chat, "");
    await step();
    // On a full disk the copy from before stays: it is only older, and holds the other drafts too.
    expect(fileOf(dir)).toEqual(full ? before : { ...before, [app]: "" });
    if (!full) expect((await start(dir)).store.getItem(app)).toBe("");
  });

it("#6853: the same storage is right, whatever the copy says", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "In both");
  store.setItem(`${WORDS}b`, "Sent in a version without the copy");
  await quiet();
  // As that version leaves it, and as a crash in the last second does.
  const next = storageOf(store.items);
  next.setItem(WORDS, "Typed since");
  next.removeItem(`${WORDS}b`);
  await start(dir, next);
  expect(next.getItem(WORDS)).toBe("Typed since");
  expect(next.getItem(`${WORDS}b`)).toBeNull();
  expect(fileOf(dir)).toEqual({ [WORDS]: "Typed since" });
});

it("#6853: what was typed after the storage was lost stands, also where the copy couldn't be read then", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "First");
  await quiet();
  // For all of a session.
  disk.held = ["read", "rename"];
  const lost = await start(dir);
  lost.store.setItem(WORDS, "New");
  await quiet();
  lost.words.now();
  disk.held = [];
  expect((await start(dir, storageOf(lost.store.items))).store.getItem(WORDS)).toBe("New");
  expect(readdirSync(dir).some((name) => name.startsWith("words.aside-"))).toBe(true);
});

it("#6853: a copy held for a whole session never replaces what was typed in it", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "First");
  await quiet();
  for (const held of [["rename"], ["read", "rename"]]) {
    disk.held = held;
    const during = await start(dir, storageOf(store.items));
    during.store.setItem(WORDS, "New");
    await quiet();
    during.words.now();
    disk.held = [];
    const next = await start(dir, storageOf(during.store.items));
    expect(next.store.getItem(WORDS)).toBe("New");
  }
});

it("#6853: after an update from a version without the copy, its drafts stay and are in it", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir, storageOf([[WORDS, "From before"]]));
  expect(store.getItem(WORDS)).toBe("From before");
  expect(fileOf(dir)).toEqual({ [WORDS]: "From before" });
  expect((await start(dir)).store.getItem(WORDS)).toBe("From before");
});

it("#6853: a draft that moves to another chat is never gone from the copy in between", async () => {
  const dir = tempDir("unsent-words-");
  const { store, words } = await start(dir);
  store.setItem(WORDS, "Water the beds");
  await quiet();
  const seen: object[] = [];
  const change = words.change;
  words.change = (...given) => {
    change(...given);
    seen.push(fileOf(dir));
  };
  // As `moveKept` does it: taken away first.
  store.removeItem(WORDS);
  store.setItem(`${WORDS}b`, "Water the beds");
  await step();
  expect(seen).toEqual([{ [`${WORDS}b`]: "Water the beds" }]);
});

it("#6853: two windows share one copy, and neither takes the other's words away", async () => {
  const dir = tempDir("unsent-words-");
  const { store, open } = await start(dir);
  store.setItem(WORDS, "In the first");
  await open();
  expect(store.getItem(WORDS)).toBe("In the first");
  store.setItem(`${WORDS}b`, "In the second");
  store.setItem(WORDS, "In the first, more");
  await quiet();
  const both = { [WORDS]: "In the first, more", [`${WORDS}b`]: "In the second" };
  expect(fileOf(dir)).toEqual(both);
  expect(Object.fromEntries((await start(dir)).store.items)).toMatchObject(both);
});

it("#6853: a damaged or half written copy is put by, never written over, and the app starts", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "Water the beds");
  await quiet();
  const half = readFileSync(join(dir, "words"), "utf8").slice(0, -9);
  writeFileSync(join(dir, "words"), half);
  const next = await start(dir, storageOf([[WORDS, "Still here"]]));
  expect(next.store.getItem(WORDS)).toBe("Still here");
  expect(fileOf(dir)).toEqual({ [WORDS]: "Still here" });
  const [aside] = readdirSync(dir).filter((name) => name.startsWith("words.aside-"));
  expect(readFileSync(join(dir, aside!), "utf8")).toBe(half);
  // It goes when a file kept for a message would.
  const month = Date.now() / 1000 - 31 * 24 * 60 * 60;
  utimesSync(join(dir, aside!), month, month);
  await start(dir, next.store);
  expect(readdirSync(dir)).toEqual(["words"]);
});

it("#6853: a copy another program holds for a moment is waited for, as the browser's storage is gone", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "Water the beds");
  await quiet();
  disk.held = ["read"];
  setTimeout(() => (disk.held = []), 500);
  const next = await start(dir);
  expect(next.store.getItem(WORDS)).toBe("Water the beds");
  expect(readdirSync(dir)).toEqual(["words"]);
});

it("#6853: a copy another program holds is left as it is until it can be put by", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "Water the beds");
  await quiet();
  disk.held = ["read", "rename"];
  const next = await start(dir, storageOf([[WORDS, "Still here"]]));
  next.store.setItem(WORDS, "Still here, more");
  await quiet();
  disk.held = [];
  expect(fileOf(dir)).toEqual({ [WORDS]: "Water the beds" });
  vi.advanceTimersByTime(5_000);
  expect(fileOf(dir)).toEqual({ [WORDS]: "Still here, more" });
  expect(readdirSync(dir).filter((name) => name.startsWith("words.aside-"))).toHaveLength(1);
});

it("#6853: a full disk leaves the copy from before whole, is told, and is tried again", async () => {
  const dir = tempDir("unsent-words-");
  const { store, told } = await start(dir);
  store.setItem(WORDS, "First");
  await quiet();
  disk.full = true;
  store.setItem(WORDS, "Second");
  await quiet();
  expect(told.at(-1)).toMatchObject({ full: true });
  expect(fileOf(dir)).toEqual({ [WORDS]: "First" });
  expect(readdirSync(dir)).toEqual(["words"]);
  disk.full = false;
  vi.advanceTimersByTime(5_000);
  expect(told.at(-1)).toMatchObject({ full: false });
  expect(fileOf(dir)).toEqual({ [WORDS]: "Second" });
});

for (const [how, held, full] of [
  ["the disk is full", [], true],
  ["another program holds it", ["rename"], false],
] as const)
  it(`#6853: what was sent or deleted while ${how} never comes back, as the copy is removed`, async () => {
    const dir = tempDir("unsent-words-");
    const { store } = await start(dir);
    store.setItem(WORDS, "Sent");
    store.setItem(`${WORDS}b`, "Another chat's");
    await quiet();
    Object.assign(disk, { held, full });
    // Only typed on, and not written: the copy from before is better than none.
    store.setItem(`${WORDS}b`, "Another chat's, more");
    await quiet();
    expect(fileOf(dir)).toEqual({ [WORDS]: "Sent", [`${WORDS}b`]: "Another chat's" });
    store.removeItem(WORDS);
    await step();
    expect(readdirSync(dir)).toEqual([]);
    expect((await start(dir)).store.getItem(WORDS)).toBeNull();
  });

it("#6853: a copy that could be neither written nor removed is tried again, also at a quit", async () => {
  const dir = tempDir("unsent-words-");
  const { store, words } = await start(dir);
  store.setItem(WORDS, "Sent");
  store.setItem(`${WORDS}b`, "Another chat's");
  await quiet();
  disk.held = ["rename", "remove"];
  store.removeItem(WORDS);
  await step();
  expect(fileOf(dir)).toHaveProperty([WORDS]);
  // The same storage doesn't mind.
  expect((await start(dir, storageOf(store.items))).store.getItem(WORDS)).toBeNull();
  disk.held = [];
  words.now();
  expect(fileOf(dir)).toEqual({ [`${WORDS}b`]: "Another chat's" });
});

/** The words' entry by both names they may have: as words alone, or with what they are for. */
const KEYS = [WORDS, `clawtrate.draft-entry.${CHAT}`];
for (const words of KEYS)
  for (const short of [0, 1])
    it(`#6853: a copy the storage has no room for is put aside whole, and what is done next stands (${words.split(".")[1]}, ${short} characters short)`, async () => {
      const dir = tempDir("unsent-words-");
      const first = await start(dir);
      first.store.setItem(words, "First");
      first.store.setItem(FILES, '[{"id":"a"}]');
      await quiet();
      const lost = storageOf([["clawtrate.sidebarPictures", "small"]]);
      const own = [...first.store.items].filter(([name]) => name.startsWith("clawtrate.draft"));
      lost.room = sizeOf(lost.items) + sizeOf(own) - short;
      const loaded = await start(dir, lost);
      // All of it, or nothing.
      const there = [lost.getItem(words), lost.getItem(FILES)];
      expect(there).toEqual(short > 0 ? [null, null] : ["First", '[{"id":"a"}]']);
      const aside = readdirSync(dir).filter((name) => name.startsWith("words.aside-"));
      expect(aside).toHaveLength(short);
      if (short > 0) expect(readFileSync(join(dir, aside[0]!), "utf8")).toContain("First");
      const again = async () => {
        await quiet();
        loaded.words.now();
        return (await start(dir, storageOf(lost.items))).store.getItem(words);
      };
      lost.setItem(words, "Later");
      expect(await again()).toBe("Later");
      lost.removeItem(words);
      expect(await again()).toBeNull();
    });

it("#6853: another chat's words outlive a deletion that couldn't be written after a start with too little room", async () => {
  const dir = tempDir("unsent-words-");
  const first = await start(dir);
  first.store.setItem(WORDS, "Longer than there is room for ".repeat(9));
  await quiet();
  const lost = storageOf();
  lost.room = 250;
  const { words } = await start(dir, lost);
  lost.setItem(WORDS, "x");
  lost.setItem(`${WORDS}b`, "Another chat's");
  await quiet();
  disk.held = ["rename", "remove"];
  lost.removeItem(WORDS);
  await step();
  disk.held = [];
  await vi.advanceTimersByTimeAsync(5_000);
  words.now();
  for (const store of [storageOf(lost.items), storageOf()]) {
    await start(dir, store);
    expect([store.getItem(WORDS), store.getItem(`${WORDS}b`)]).toEqual([null, "Another chat's"]);
  }
});

for (const lost of [false, true])
  it(`#6853: words of one address that were set aside reach no other engine (storage lost: ${lost})`, async () => {
    const url = "ws://sample.invalid/ws";
    const [from, to] = [`${url}|t1`, "engine:second|t1"];
    const dir = tempDir("unsent-words-");
    const { store } = await start(
      dir,
      storageOf([
        [SINCE, "100"],
        [`clawtrate.draft.${from}`, "Words on the first engine"],
        [`clawtrate.draft-decided.${from}`, "engine:first|t1"],
      ]),
    );
    await quiet();
    const next = await start(dir, storageOf(lost ? [] : store.items));
    // As a chat of the second engine, now at that address, looks for a draft of its own there.
    const saved = { at: 200, url, engineId: "second", covers: ["t1"] };
    const since = perEngineSince(next.store, 300);
    if (provenLegacyScope({ engine: true, gatewayId: "second", saved }, "t1", since))
      adoptLegacyDraft(next.store, from, to);
    expect(next.store.getItem(`clawtrate.draft.${to}`)).toBeNull();
  });

for (const full of [false, true])
  it(`#6853: words deleted before a quit stay gone with the storage lost too (disk full: ${full})`, async () => {
    const dir = tempDir("unsent-words-");
    const { store, words } = await start(dir);
    store.setItem(WORDS, "Deleted");
    await quiet();
    disk.full = full;
    store.removeItem(WORDS);
    await step();
    words.now();
    disk.full = false;
    expect((await start(dir)).store.getItem(WORDS)).toBeNull();
  });

it("#6853: words brought back say in their box that they may be older, and others don't", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem("clawtrate.draft.engine:e1|lost", "Water the beds");
  store.setItem("clawtrate.draft.engine:e1|knowledge:wren", '"Beds face south"');
  store.setItem("clawtrate.draft-sending.engine:e1|lost|s1", '{"id":"s1"}');
  store.setItem('clawtrate.draft.["engine:e1","wren","lost","m1"]', "A reply");
  await quiet();
  await start(dir, storageOf(store.items));
  expect(whyBack("engine:e1|lost")).toEqual([]);
  endWhy("engine:e1|lost");
  const { store: lost } = await start(dir);
  expect(whyBack("engine:e1|lost")).toEqual([expect.objectContaining(OLDER_COPY)]);
  // A Settings page, a message on its way and a reply in a thread have no box that says it.
  expect([...lost.items.keys()].filter((name) => name.startsWith("clawtrate.draft-why."))).toEqual([
    "clawtrate.draft-why.engine:e1|lost",
  ]);
});

it("#6853: a draft that an old version kept under an address is never in the copy", async () => {
  const address = "ws://sample.invalid/ws|main";
  const dir = tempDir("unsent-words-");
  const { store } = await start(
    dir,
    storageOf([
      [`clawtrate.draft.${address}`, "Whose?"],
      [`clawtrate.draft-tasks.${address}`, '["a"]'],
      [`clawtrate.draft-decided.${address}`, "engine:e1|main"],
      ["clawtrate.drafts-per-engine-since", "1"],
      [WORDS, "Mine"],
    ]),
  );
  store.setItem("clawtrate.draft.|main", "No engine yet");
  await quiet();
  expect(fileOf(dir)).toEqual({ [WORDS]: "Mine" });
  // Nor is one taken away, as an old storage takes the later drafts.
  const old = await backAgain(dir, storageOf(store.items), (meanwhile) =>
    meanwhile.setItem(WORDS, "Mine, later"),
  );
  expect(old.getItem(WORDS)).toBe("Mine, later");
  expect(old.getItem(`clawtrate.draft.${address}`)).toBe("Whose?");
});

it("#6853: a secret answer and a setting are never in it, and a deleted chat's words go", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  writeDraft(CHAT, "hunter2", true);
  writeDraft("engine:e1|t2", "Water the beds");
  keepWords("engine:e1|t2|q1", "hunter3", true);
  // Words of no engine's.
  keepWords("theme-question", "Something calm");
  store.setItem("clawtrate.sidebarPictures", "small");
  await quiet();
  expect(fileOf(dir)).toEqual({ "clawtrate.draft.engine:e1|t2": "Water the beds" });
  expect(readFileSync(join(dir, "words"), "utf8")).not.toMatch(/hunter/);
  forgetWords("e1", "t2");
  await step();
  expect(fileOf(dir)).toEqual({});
});

it("#6853: a page can put nothing else in it", () => {
  const change = { name: WORDS, value: "a" };
  expect(draftChangesOf([change])).toEqual([change]);
  for (const wrong of [{ name: "clawtrate.sidebarPictures" }, { value: 1 }, { name: 1 }])
    expect(draftChangesOf([change, { ...change, ...wrong }])).toBeNull();
  expect(draftChangesOf(change)).toBeNull();
  const all = { id: "a", drafts: [[WORDS, "a"]], aside: false };
  expect(allDraftsOf(all)).toEqual(all);
  expect(allDraftsOf({ ...all, id: 1 })).toBeNull();
  for (const drafts of [[["clawtrate.sidebarPictures", "a"]], [[WORDS]], [WORDS], "a"])
    expect(allDraftsOf({ ...all, drafts })).toBeNull();
});

it.skipIf(process.platform === "win32")(
  "#6853: only the person's own account can read it",
  async () => {
    const dir = join(tempDir("unsent-words-"), "own");
    (await start(dir)).store.setItem(WORDS, "Water the beds");
    await quiet();
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "words")).mode & 0o777).toBe(0o600);
  },
);

it("#6940: two windows keep separate entries and a discard leaves only the other one", async () => {
  const dir = tempDir("app-writes-");
  const { store, open } = await start(dir);
  const prefix = "clawtrate.app-writes.e1.gym:";
  const entry = (id: string) => JSON.stringify({ id, change: { values: [["units", id]] } });
  store.setItem(prefix + "kg", entry("kg"));
  await step();
  expect(fileOf(dir)).toEqual({ [prefix + "kg"]: entry("kg") });
  await open();
  store.setItem(prefix + "lb", entry("lb"));
  store.removeItem(prefix + "kg");
  await step();
  expect(fileOf(dir)).toEqual({ [prefix + "lb"]: entry("lb") });
  const lost = await start(dir);
  expect(lost.store.getItem(prefix + "kg")).toBeNull();
  expect(lost.store.getItem(prefix + "lb")).toBe(entry("lb"));
});

it("#6940: a full queue of large escaped entries fits the copy beside a chat draft", async () => {
  const dir = tempDir("app-writes-");
  const store = storageOf();
  store.room = 5 * 1024 * 1024;
  const text = "\\".repeat(4_000);
  const values = { a: text, b: text };
  const prefix = "clawtrate.app-writes.e1.gym:";
  for (let n = 0; n < MAX_APP_WRITES; n++) {
    const id = String(n);
    // `app.records` sends an entry a write.
    const ops = [{ op: "add", id: `${n}-1`, collection: "sets", values }];
    store.setItem(prefix + id, JSON.stringify({ id, change: { ops } }));
  }
  store.setItem(WORDS, "Water the beds");
  await start(dir, store);
  const lost = storageOf();
  lost.room = store.room;
  await start(dir, lost);
  expect(pendingAppWrites("e1", "gym")).toBe(MAX_APP_WRITES);
  expect(lost.getItem(prefix + "0")).toBe(store.getItem(prefix + "0"));
  expect(lost.getItem(WORDS)).toBe("Water the beds");
});

it("#6940: a disk too full for a refusal cannot leave a waiting copy to send", async () => {
  const dir = tempDir("app-writes-");
  const { store } = await start(dir);
  const name = "clawtrate.app-writes.e1.gym:w1";
  const entry = { id: "w1", change: { values: [["units", "kg"]] } };
  store.setItem(name, JSON.stringify(entry));
  await step();
  expect(fileOf(dir)).toHaveProperty([name]);
  disk.full = true;
  store.setItem(name, JSON.stringify({ ...entry, refused: "Changed elsewhere." }));
  await step();
  expect((await start(dir)).store.getItem(name)).toBeNull();
});

const LIGHT = {
  background: "#f4f7fb",
  sidebar: "#e8eef5",
  accent: "#2f6f8f",
  messages: "#dfe9f2",
  text: "#1b1d22",
  secondary: "#4c5663",
};
const DARK = {
  background: "#0e1a26",
  sidebar: "#0a141d",
  accent: "#6fb3d2",
  messages: "#1a2a38",
  text: "#eaf1f6",
  secondary: "#a5b4c0",
};

/** A window's themes over the page's storage `store`, and the colors they paint. */
function themesOn(store: Store) {
  const painted: Record<string, string> = {};
  const heard = new Set<(key: string | null) => void>();
  const dataset: Record<string, string | undefined> = {};
  const host: AppearanceHost = {
    read: (key) => store.getItem(`clawtrate.${key}`),
    write(key, value) {
      if (value === null) store.removeItem(`clawtrate.${key}`);
      else store.setItem(`clawtrate.${key}`, value);
    },
    onStored(listener) {
      heard.add(listener);
      return () => void heard.delete(listener);
    },
    search: () => "",
    systemLight: () => false,
    onSystemChange: () => () => {},
    root: () => ({
      dataset,
      style: {
        setProperty: (name, value) => void (painted[name] = value),
        removeProperty: (name) => void delete painted[name],
      },
    }),
  };
  const themes = createAppearanceStore(host);
  themes.start();
  const make = (name: string) => {
    const made = themes.keepDraft({ name, light: LIGHT, dark: DARK });
    if (!made.ok) throw new Error(made.line);
    return made.theme.id;
  };
  /** Another window's change is heard here. */
  const hear = () => heard.forEach((listener) => listener("appearance-stamp"));
  return {
    themes,
    make,
    painted,
    dataset,
    hear,
    names: () => themes.get().saved.map((t) => t.name),
  };
}
const SAVED = "clawtrate.saved-themes";
const asides = (dir: string) => readdirSync(dir).filter((name) => name.startsWith("words.aside-"));

it("#6863: your themes, your changed built-in one, and the theme and mode in use are there after the browser's storage was thrown away", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  const { themes, make } = themesOn(store);
  const harbour = make("Harbour");
  const iris = THEMES.find(({ id }) => id === "iris")!;
  const mine = { ...iris, dark: { ...iris.dark, accent: "#d08a3c" }, name: "Iris, warmer" };
  themes.saveTheme(mine);
  themes.chooseTheme(harbour, "light");
  themes.chooseMode("system");
  themes.chooseBubbles("neutral");
  store.setItem("clawtrate.sidebarPictures", "small");
  await quiet();
  const was = themes.get();
  expect(was.saved).toHaveLength(2);
  expect(was.light).toBe(harbour);
  expect(was.dark).not.toBe(harbour);
  const lost = await start(dir);
  // A small setting stays with the storage it was in.
  expect(themesOn(lost.store).themes.get()).toEqual({ ...was, sidebarPictures: "medium" });
  // And once more, from the storage made anew.
  themesOn(lost.store).themes.chooseMode("light");
  await quiet();
  expect(themesOn((await start(dir)).store).themes.get()).toMatchObject({
    mode: "light",
    saved: was.saved,
  });
});

it("#6863: an old storage that comes back has the later themes and none that was deleted since", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  const { make } = themesOn(store);
  const gone = make("Deleted later");
  make("Kept");
  await quiet();
  const old = await backAgain(dir, storageOf(store.items), (meanwhile) => {
    const page = themesOn(meanwhile);
    page.themes.deleteTheme(gone);
    page.make("Made later");
  });
  expect(themesOn(old).names()).toEqual(["Made later", "Kept"]);
});

for (const [how, held, full] of [
  ["it could be written", [], false],
  ["the disk was full", [], true],
  ["another program held the copy", ["rename"], false],
] as const)
  for (const others of [0, 1])
    it(`#6863: a theme you deleted doesn't come back with the storage lost right after (${how}, ${others} other)`, async () => {
      const dir = tempDir("unsent-words-");
      const { store } = await start(dir);
      const { themes, make } = themesOn(store);
      const gone = make("Deleted");
      // The one made last is in use: with another there, only the list changes.
      if (others > 0) make("Kept");
      await quiet();
      expect(fileOf(dir)[SAVED]).toContain(gone);
      Object.assign(disk, { held, full });
      themes.deleteTheme(gone);
      // No pause: the app may end now, and the storage with it.
      await step();
      Object.assign(disk, { held: [], full: false });
      const next = themesOn((await start(dir)).store);
      expect(next.names()).not.toContain("Deleted");
      if (held.length === 0 && !full) expect(next.names()).toEqual(others > 0 ? ["Kept"] : []);
      if (others === 0) expect(next.themes.get().dark).toBe("clawtrate");
    });

it("#6863: with the same storage nothing comes back, whatever the copy says", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  const { make, themes } = themesOn(store);
  const gone = make("Deleted");
  await quiet();
  // Neither written nor removed.
  disk.held = ["rename", "remove"];
  themes.deleteTheme(gone);
  await step();
  expect(fileOf(dir)[SAVED]).toContain(gone);
  disk.held = [];
  const next = await start(dir, storageOf(store.items));
  expect(themesOn(next.store).names()).toEqual([]);
  expect(fileOf(dir)[SAVED]).toBe("[]");
});

it("#6863: two open windows don't undo each other's changes, in the copy either", async () => {
  const dir = tempDir("unsent-words-");
  const { store, open } = await start(dir);
  const one = themesOn(store);
  const gone = one.make("Deleted in the second");
  one.make("Kept");
  await open();
  const two = themesOn(store);
  // Each before it has heard of the other's.
  two.themes.deleteTheme(gone);
  one.make("Made in the first");
  two.themes.chooseMode("light");
  one.hear();
  two.hear();
  one.hear();
  await quiet();
  const names = ["Made in the first", "Kept"];
  expect(one.names()).toEqual(names);
  expect(two.names()).toEqual(names);
  for (const { themes } of [one, two]) expect(themes.get().mode).toBe("light");
  const kept = Object.entries(fileOf(dir));
  expect(kept.length).toBeGreaterThan(0);
  for (const [name, value] of kept) expect(store.getItem(name)).toBe(value);
  const lost = themesOn((await start(dir)).store);
  expect(lost.names()).toEqual(names);
  expect(lost.themes.get().mode).toBe("light");
});

it("#6863: a copy from a version that kept only unsent messages leaves the themes that are there", async () => {
  const dir = tempDir("unsent-words-");
  const first = await start(dir);
  first.store.setItem(WORDS, "Water the beds");
  await quiet();
  const old = storageOf([
    ["clawtrate.draft-copy-id", "another"],
    [WORDS, "Older"],
  ]);
  themesOn(old).make("Harbour");
  const { store } = await start(dir, old);
  expect(store.getItem(WORDS)).toBe("Water the beds");
  expect(themesOn(store).names()).toEqual(["Harbour"]);
  // From now on they are in it.
  expect(themesOn((await start(dir)).store).names()).toEqual(["Harbour"]);
});

it("#6863: a version from before themes were in the copy still finds every draft in it", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  themesOn(store).make("Harbour");
  store.setItem(WORDS, "Water the beds");
  await quiet();
  const [, body] = readFileSync(join(dir, "words"), "utf8").split("\n");
  const { drafts } = JSON.parse(body!) as { drafts: [string, string][] };
  // It takes all of them or none, and only names it knows: a theme isn't one.
  expect(drafts).toEqual([[WORDS, "Water the beds"]]);
  expect(fileOf(dir)[SAVED]).toContain("Harbour");
  // This version has both back, and the same storage finds the file as it should be.
  const lost = await start(dir);
  expect(lost.store.getItem(WORDS)).toBe("Water the beds");
  expect(themesOn(lost.store).names()).toEqual(["Harbour"]);
  await quiet();
  disk.writes = 0;
  await start(dir, storageOf(lost.store.items));
  expect(disk.writes).toBe(0);
});

/** The names 0.2.256 knows in a copy, as it has them. It takes no draft at all beside another. */
const KNOWN_TO_0_2_256 =
  /^clawtrate\.(?:draft(?:-(?:entry|app|hand-to|chips|tasks|files|file-order|engine-files|held-files|private-files|arrived|sending|writing|why|quotes))?\.(?:(?:kept\/)?engine:[^|]+\||\["engine:)|instructions-draft\.[^\n]+\n|app-writes\.[\w-]+\.[\w-]+:[\w-]+$)/;
const UNREAD = `clawtrate.draft-unread-files.${CHAT}`;
const MOVED = '[{"id":"a","name":"map.txt"}]';
const draftsIn = (dir: string) => {
  const [, body] = readFileSync(join(dir, "words"), "utf8").split("\n");
  return (JSON.parse(body!) as { drafts: [string, string][] }).drafts;
};

it("#8086: 0.2.256 finds every draft in the copy, also with a file that couldn't be read in one", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(UNREAD, MOVED);
  store.setItem(WORDS, "Water the beds");
  store.setItem(`${WORDS}b`, "Ask about rent");
  await quiet();
  expect(draftsIn(dir).filter(([name]) => !KNOWN_TO_0_2_256.test(name))).toEqual([]);
  expect(Object.fromEntries(draftsIn(dir))).toEqual({
    [WORDS]: "Water the beds",
    [`${WORDS}b`]: "Ask about rent",
  });
  // This version still has the file in its place, so its message can't go without it.
  const lost = await start(dir);
  expect(lost.store.getItem(UNREAD)).toBe(MOVED);
  expect(lost.store.getItem(WORDS)).toBe("Water the beds");
});

for (const lost of [false, true])
  it(`#8086: a copy that 0.2.257 wrote is read whole, and written so that 0.2.256 can read it (storage lost: ${lost})`, async () => {
    const dir = tempDir("unsent-words-");
    const rows: [string, string][] = [
      [UNREAD, MOVED],
      [WORDS, "Water the beds"],
    ];
    const body = JSON.stringify({ id: "a", drafts: rows });
    const sha256 = createHash("sha256").update(body).digest("hex");
    writeFileSync(join(dir, "words"), `${JSON.stringify({ sha256 })}\n${body}`);
    const page = storageOf(lost ? [] : [["clawtrate.draft-copy-id", "a"], ...rows]);
    const { store } = await start(dir, page);
    expect([store.getItem(UNREAD), store.getItem(WORDS)]).toEqual([MOVED, "Water the beds"]);
    await quiet();
    expect(draftsIn(dir).filter(([name]) => !KNOWN_TO_0_2_256.test(name))).toEqual([]);
    expect(fileOf(dir)).toMatchObject(Object.fromEntries(rows));
    expect(asides(dir)).toEqual([]);
    // Once is enough.
    disk.writes = 0;
    await start(dir, storageOf(store.items));
    expect(disk.writes).toBe(0);
  });

for (const stood of ["words", "themes"])
  it(`#6863: ${stood} made since the storage was lost stand, and the others come back from the copy`, async () => {
    const dir = tempDir("unsent-words-");
    const { store } = await start(dir);
    store.setItem(WORDS, "Water the beds");
    themesOn(store).make("Harbour");
    await quiet();
    const whole = readFileSync(join(dir, "words"), "utf8");
    // Held for the whole session, so what is made in it has no id.
    disk.held = ["read", "rename"];
    const { store: since } = await start(dir);
    if (stood === "words") since.setItem(WORDS, "Typed since");
    else themesOn(since).themes.chooseMode("light");
    await quiet();
    disk.held = [];
    const next = await start(dir, storageOf(since.items));
    const page = themesOn(next.store);
    expect(next.store.getItem(WORDS)).toBe(stood === "words" ? "Typed since" : "Water the beds");
    expect(page.names()).toEqual(stood === "words" ? ["Harbour"] : []);
    expect(page.themes.get().mode).toBe(stood === "words" ? "dark" : "light");
    expect(readFileSync(join(dir, asides(dir)[0]!), "utf8")).toBe(whole);
    // The copy is of this storage now.
    expect((await start(dir)).store.getItem(WORDS)).toBe(next.store.getItem(WORDS));
  });

it("#6863: a theme that no longer fits leaves the unsent words available", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "Water the beds");
  themesOn(store).make("Harbour");
  await quiet();
  const whole = readFileSync(join(dir, "words"), "utf8");

  const target = storageOf([["unrelated-setting", "kept"]]);
  target.room = sizeOf([...target.items, [WORDS, "Water the beds"]]) + 100;
  const { store: reopened } = await start(dir, target);

  expect(reopened.getItem(WORDS)).toBe("Water the beds");
  expect(themesOn(reopened).names()).toEqual([]);
  expect(readFileSync(join(dir, asides(dir)[0]!), "utf8")).toBe(whole);
  expect((await start(dir)).store.getItem(WORDS)).toBe("Water the beds");
});

it("#6863: another theme chosen while the disk is full leaves the copy from before whole", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "Water the beds");
  const { themes, make } = themesOn(store);
  make("Harbour");
  await quiet();
  const whole = readFileSync(join(dir, "words"), "utf8");
  disk.full = true;
  // The standard one has no colors of its own to keep.
  themes.chooseTheme("clawtrate");
  await quiet();
  expect(store.getItem("clawtrate.paint")).toBeNull();
  expect(readFileSync(join(dir, "words"), "utf8")).toBe(whole);
});

it("#6863: a copy that can't be read is put by whole, the app starts, and no theme is written over it", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  themesOn(store).make("Harbour");
  await quiet();
  const half = readFileSync(join(dir, "words"), "utf8").slice(0, -9);
  writeFileSync(join(dir, "words"), half);
  const next = await start(dir);
  const page = themesOn(next.store);
  expect(page.themes.get()).toMatchObject({ mode: "dark", dark: "clawtrate", saved: [] });
  expect(next.words.theme()).toBeNull();
  page.make("Made since");
  await quiet();
  expect(asides(dir)).toHaveLength(1);
  expect(readFileSync(join(dir, asides(dir)[0]!), "utf8")).toBe(half);
  expect(themesOn((await start(dir)).store).names()).toEqual(["Made since"]);
});

it("#6863: a copy another program holds outlives a theme deleted meanwhile, and is put by whole", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  themesOn(store).make("Harbour");
  await quiet();
  const whole = readFileSync(join(dir, "words"), "utf8");
  disk.held = ["read", "rename"];
  const next = await start(dir);
  const page = themesOn(next.store);
  page.themes.deleteTheme(page.make("Made and deleted"));
  await quiet();
  expect(readdirSync(dir)).toEqual(["words"]);
  disk.held = [];
  await vi.advanceTimersByTimeAsync(5_000);
  expect(readFileSync(join(dir, asides(dir)[0]!), "utf8")).toBe(whole);
  expect(fileOf(dir)[SAVED]).toBe("[]");
});

/** The browser's store of pictures, as `collectPictures` uses it. */
function picturesOf(ids: readonly string[]) {
  const stores = Object.fromEntries(
    ["pictures", "unused", "clips", "checks"].map((name) => [name, new Map<string, unknown>()]),
  );
  for (const id of ids) stores.pictures!.set(id, "a picture");
  const later = (run: () => void) => void Promise.resolve().then(run);
  const asked = (result: unknown) => {
    const request: { result: unknown; onsuccess?: () => void } = { result };
    later(() => request.onsuccess?.());
    return request;
  };
  const db = {
    close() {},
    transaction: () => ({
      objectStore: (name: string) => ({
        getAllKeys: () => asked([...stores[name]!.keys()]),
        get: (key: string) => asked(stores[name]!.get(key)),
        put: (value: unknown, key: string) => asked(stores[name]!.set(key, value)),
        delete: (key: string) => asked(stores[name]!.delete(key)),
      }),
      set oncomplete(done: () => void) {
        setTimeout(done, 0);
      },
    }),
  };
  vi.stubGlobal("indexedDB", { open: () => asked(db) });
  return () => [...stores.pictures!.keys()];
}
const PICTURE = "a".repeat(64);
const DAY = 24 * 60 * 60 * 1000;
/** Two starts more than a day apart: the first finds what no theme uses, the second removes it. */
async function daysOn(
  store: Store,
  change: (page: ReturnType<typeof themesOn>) => void = () => {},
) {
  for (let day = 0; day < 3; day += 1) {
    const page = themesOn(store);
    if (day === 0) change(page);
    await step();
    await vi.advanceTimersByTimeAsync(2 * DAY);
  }
}
const withPicture = JSON.stringify([
  {
    ...savedRecord(THEMES.find(({ id }) => id === "iris")!),
    id: "custom-1234567890abcdef",
    wallpaper: PICTURE,
  },
]);

const UNKNOWN: [what: string, entries: [string, string][]][] = [
  ["is missing", []],
  ["can't be read", [[SAVED, withPicture.slice(0, -9)]]],
  ["is no list", [[SAVED, "{}"]]],
  [
    "has settings that can't be read",
    [
      [SAVED, withPicture.replace(PICTURE, "")],
      ["clawtrate.theme-settings", "[{"],
    ],
  ],
];
for (const [what, entries] of UNKNOWN)
  it(`#6863: a theme's picture stays while the list of themes ${what}, also once the mode was changed`, async () => {
    const pictures = picturesOf([PICTURE]);
    const store = storageOf(entries);
    await daysOn(store);
    expect(pictures()).toEqual([PICTURE]);
    if (what === "has settings that can't be read") return;
    await daysOn(store, ({ themes }) => void themes.chooseMode("light"));
    expect(store.getItem("clawtrate.theme")).toBe("light");
    expect(store.getItem(SAVED)).toBe(entries[0]?.[1] ?? null);
    expect(pictures()).toEqual([PICTURE]);
  });

it("#6863: the picture of a deleted theme still goes after a day, also when it was the last theme", async () => {
  const pictures = picturesOf([PICTURE]);
  const store = storageOf([[SAVED, withPicture]]);
  await daysOn(store);
  expect(pictures()).toEqual([PICTURE]);
  await daysOn(store, ({ themes }) => void themes.deleteTheme("custom-1234567890abcdef"));
  expect(store.getItem(SAVED)).toBe("[]");
  expect(pictures()).toEqual([]);
});

/** What the script in the page's head paints, before anything else of the page is there. */
function firstPicture(store: Store, copiedTheme: () => unknown) {
  const page = join(import.meta.dirname, "../../../apps/desktop/src/renderer/index.html");
  const script = /<script>([^]*?)<\/script>/.exec(readFileSync(page, "utf8"))![1]!;
  const painted: Record<string, string> = {};
  const root = {
    dataset: {} as Record<string, string>,
    style: { setProperty: (name: string, value: string) => void (painted[name] = value) },
  };
  runInNewContext(script, {
    URLSearchParams,
    location: { search: "" },
    localStorage: store,
    clawtrateHost: { copiedTheme },
    matchMedia: () => ({ matches: false }),
    document: { documentElement: root, querySelector: () => ({}) },
  });
  return { mode: root.dataset.theme, painted };
}

it("#6863: the first picture of the window has the theme's colors, with the storage lost, an old one back, or the same", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  const { themes, make } = themesOn(store);
  themes.chooseMode("light");
  await quiet();
  const old = storageOf(store.items);
  make("Harbour");
  await quiet();
  const lost = await start(dir);
  await quiet();
  for (const [there, what] of [
    [storageOf(), "lost"],
    [old, "an old one"],
    [lost.store, "the same"],
  ] as const) {
    // The app reads the copy, then the page's head is read, then the page.
    const before = firstPicture(there, unsentWords(dir, () => {}).theme);
    const after = themesOn((await start(dir, storageOf(there.items))).store);
    expect(before.painted["--bg"], what).toBe("#f4f7fb");
    expect(before.mode, what).toBe("light");
    expect(after.dataset.theme, what).toBe("light");
    // Shadows come with the app.
    expect(after.painted, what).toMatchObject(before.painted);
  }
});

it("#6863: the first picture is the storage's own theme when that one stands", async () => {
  const dir = tempDir("unsent-words-");
  const { store, words } = await start(dir);
  themesOn(store).themes.chooseMode("light");
  await step();
  // Chosen since the storage was lost, or a host without the copy.
  const since = storageOf([["clawtrate.theme", "dark"]]);
  expect(words.theme()).toMatchObject({ theme: "light" });
  expect(firstPicture(since, words.theme).mode).toBe("dark");
  expect(firstPicture(storageOf(), () => null).mode).toBe("dark");
  expect(themesOn((await start(dir, since)).store).themes.get().mode).toBe("dark");
});

it("#6864: a draft and what it answers are in the copy as one entry, line for line, and back as that", async () => {
  const dir = tempDir("unsent-words-");
  const entry = `clawtrate.draft-entry.${CHAT}d`;
  const { store } = await start(dir);
  const text = 'North \n\n"u1:q2"\nsecond\r\nthird\n';
  writeWords(`${CHAT}d`, text, { answers: null, meant: "u1:q1" });
  await quiet();
  const value = entryValue(text, "u1:q1");
  expect([...store.items].filter(([name]) => isCopiedDraft(name))).toEqual([[entry, value]]);
  expect(fileOf(dir)).toEqual({ [entry]: value });
  expect((await start(dir)).store.getItem(entry)).toBe(value);
  // Words an earlier version typed on a storage of its own stand alone.
  const other = await start(dir, storageOf([[`${WORDS}d`, "Water the beds"]]));
  expect([...other.store.items].filter(([name]) => isCopiedDraft(name))).toEqual([
    [`${WORDS}d`, "Water the beds"],
  ]);
  expect(fileOf(dir)).toEqual({ [`${WORDS}d`]: "Water the beds" });
});

it("#6864: words of an earlier version become an entry without the copy holding a part of either", async () => {
  const dir = tempDir("unsent-words-");
  const entry = `clawtrate.draft-entry.${CHAT}e`;
  const { words } = await start(dir, storageOf([[`${WORDS}e`, "Water the beds"]]));
  const seen: object[] = [];
  const change = words.change;
  words.change = (...given) => {
    change(...given);
    words.now();
    seen.push(fileOf(dir));
  };
  writeWords(`${CHAT}e`, "Water the beds today", { answers: null, meant: null });
  await step();
  expect(seen).toEqual([{ [entry]: entryValue("Water the beds today", null) }]);
});

it("#6864: a secret typed over an answer is in neither place, and the answer is in both with its question", async () => {
  const dir = tempDir("unsent-words-");
  const entry = `clawtrate.draft-entry.${CHAT}f`;
  const { store, words } = await start(dir);
  writeWords(`${CHAT}f`, "The north one", { answers: null, meant: "u1:q1" });
  await quiet();
  for (const secret of ["made-up", "made-up-gate-key"])
    writeWords(`${CHAT}f`, secret, { answers: "u1:q2" });
  await quiet();
  words.now();
  const value = entryValue("The north one", "u1:q1");
  expect([store.getItem(entry), fileOf(dir)]).toEqual([value, { [entry]: value }]);
  const all = readdirSync(dir).map((name) => readFileSync(join(dir, name), "utf8"));
  expect([...all, ...store.items.values()].join()).not.toContain("made-up");
  expect((await start(dir)).store.getItem(entry)).toBe(value);
});

it("#6864: a copy that still has questions kept apart gives back all its words, and those questions to nobody", async () => {
  const dir = tempDir("unsent-words-");
  const name = `clawtrate.draft-answers.${CHAT}`;
  // As the version before wrote it.
  const drafts = [
    [WORDS, "Water the beds"],
    [name, "u1:q1"],
    [FILES, '[{"id":"a"}]'],
  ];
  const body = JSON.stringify({ id: "a", drafts });
  const sha256 = createHash("sha256").update(body).digest("hex");
  writeFileSync(join(dir, "words"), `${JSON.stringify({ sha256 })}\n${body}`);
  const { store } = await start(dir);
  expect(store.getItem(WORDS)).toBe("Water the beds");
  expect(store.getItem(FILES)).toBe('[{"id":"a"}]');
  expect(store.getItem(name)).toBeNull();
  expect(readdirSync(dir)).toEqual(["words"]);
  expect(fileOf(dir)).not.toHaveProperty([name]);
});

it("#6864: a copy with a kind of entry this version doesn't know is put by whole, and none of it is lost", async () => {
  const dir = tempDir("unsent-words-");
  const drafts = [
    [WORDS, "Water the beds"],
    [`clawtrate.draft-later.${CHAT}`, "Of a later version"],
  ];
  const body = JSON.stringify({ id: "a", drafts });
  const sha256 = createHash("sha256").update(body).digest("hex");
  const file = `${JSON.stringify({ sha256 })}\n${body}`;
  writeFileSync(join(dir, "words"), file);
  await start(dir, storageOf([[WORDS, "Still here"]]));
  const by = readdirSync(dir).filter((name) => name.startsWith("words.aside-"));
  expect(by.map((name) => readFileSync(join(dir, name), "utf8"))).toEqual([file]);
});

/** A session that left two drafts in its storage and in the copy, with nothing owed to the disk. */
async function twoDrafts() {
  const dir = tempDir("unsent-words-");
  const session = await start(dir);
  session.store.setItem(WORDS, "Water the beds");
  session.store.setItem(`${WORDS}b`, "Ask about rent");
  await quiet();
  disk.writes = 0;
  return { dir, ...session, file: () => readFileSync(join(dir, "words"), "utf8") };
}

it("#7268: a start whose copy already holds its drafts writes nothing, and what is typed next is kept", async () => {
  const { dir, store, file } = await twoDrafts();
  const before = file();
  const next = await start(dir, storageOf(store.items));
  next.words.now();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(disk.writes).toBe(0);
  expect(file()).toBe(before);
  // The page still hears which copy it is of, and that the disk has room.
  expect(next.told).toEqual([{ id: next.store.getItem("clawtrate.draft-copy-id"), full: false }]);
  next.store.setItem(WORDS, "Water the beds today");
  await quiet();
  expect(disk.writes).toBe(1);
  expect((await start(dir)).store.getItem(WORDS)).toBe("Water the beds today");
});

it.each<[string, (store: Store) => void]>([
  ["a draft was changed", (store) => store.setItem(WORDS, "Typed since")],
  ["a draft was added", (store) => store.setItem(`${WORDS}c`, "New")],
  ["a draft was sent", (store) => store.removeItem(WORDS)],
  ["the storage was thrown away", (store) => store.items.clear()],
])("#7268: a start writes the copy once where %s", async (_what, change) => {
  const { dir, store } = await twoDrafts();
  const page = storageOf(store.items);
  change(page);
  await start(dir, page);
  expect(disk.writes).toBe(1);
  // That words came back is said after the start, and is written with what is typed next.
  const drafts = [...page.items].filter(
    ([name]) => isCopiedDraft(name) && !name.startsWith("clawtrate.draft-why."),
  );
  expect(drafts.length).toBeGreaterThan(0);
  expect(fileOf(dir)).toEqual(Object.fromEntries(drafts));
});

it("#7268: after a write that failed, a page that starts again writes what the file doesn't have", async () => {
  const { dir, store, words, open } = await twoDrafts();
  disk.full = true;
  store.setItem(WORDS, "Second");
  await step();
  words.now();
  expect(fileOf(dir)).toHaveProperty([WORDS], "Water the beds");
  disk.full = false;
  disk.writes = 0;
  await open();
  expect(disk.writes).toBe(1);
  expect(fileOf(dir)).toHaveProperty([WORDS], "Second");
});

it.each<[string, (path: string) => void]>([
  ["gone", (path) => rmSync(path)],
  ["cut short", (path) => writeFileSync(path, readFileSync(path, "utf8").slice(0, -9))],
  ["an older one", (path) => writeFileSync(path, "older")],
])(
  "#7268: a copy that is %s since it was written is written again as a page starts",
  async (_what, change) => {
    const { dir, open, file } = await twoDrafts();
    const before = file();
    change(join(dir, "words"));
    await open();
    expect(disk.writes).toBe(1);
    expect(file()).toBe(before);
  },
);

it("#7268: a copy that can't be read as a page starts is written, never taken to be right", async () => {
  const { open, file } = await twoDrafts();
  const before = file();
  disk.held = ["read"];
  await open();
  disk.held = [];
  expect(disk.writes).toBe(1);
  expect(file()).toBe(before);
});

it("#7268: what a write cut short left beside the copy is gone after a start that writes nothing", async () => {
  const { dir, store } = await twoDrafts();
  writeFileSync(join(dir, "words.next"), "Sent since");
  await start(dir, storageOf(store.items));
  expect(disk.writes).toBe(0);
  expect(readdirSync(dir)).toEqual(["words"]);
});

it("#7268: a copy with what this version keeps no more is written without it, also for the same storage", async () => {
  const dir = tempDir("unsent-words-");
  const old = [`clawtrate.draft-answers.${CHAT}`, "u1:q1"];
  const body = JSON.stringify({ id: "a", drafts: [[WORDS, "Water the beds"], old] });
  const sha256 = createHash("sha256").update(body).digest("hex");
  writeFileSync(join(dir, "words"), `${JSON.stringify({ sha256 })}\n${body}`);
  disk.writes = 0;
  const page = [
    ["clawtrate.draft-copy-id", "a"],
    [WORDS, "Water the beds"],
  ] as const;
  await start(dir, storageOf(page));
  expect(disk.writes).toBe(1);
  expect(fileOf(dir)).toEqual({ [WORDS]: "Water the beds" });
});
