// The app's second copy of unsent messages (#6853), from the page's storage to the file and back.
// Each start here is a page and a main process of its own, over the storage and folder it is given.
import { writeDraft, forgetWords } from "../src/kept-drafts.ts";
import { draftCopy, OLDER_COPY } from "../src/draft-copy.ts";
import { endWhy, whyBack } from "../src/draft-why.ts";
import {
  adoptLegacyDraft,
  perEngineSince,
  provenLegacyScope,
  SINCE,
} from "../src/legacy-drafts.ts";
import { followStorageWrites } from "../src/storage-writes.ts";
import { isCopiedDraft, type DraftCopyHost, type DraftCopyState } from "@clawtrate/core";
import { readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import type * as Files from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  draftChangesOf,
  draftCopyOf,
  unsentWords,
} from "../../../apps/desktop/src/main/unsent-words.ts";

/** `full`: the disk takes no more bytes. `held`: how another program keeps the copy from being used. */
const disk = vi.hoisted(() => ({ full: false, held: [] as string[] }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof Files>();
  const fail = (code: string) => {
    throw Object.assign(new Error(code), { code });
  };
  const isCopy = (path: unknown) => String(path).endsWith("words");
  return {
    ...real,
    writeFileSync: (...given: Parameters<typeof real.writeFileSync>) => {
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
  Object.assign(disk, { full: false, held: [] });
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
    draftCopy: async () => structuredClone({ copy: await words.copy(), state: words.state() }),
    draftsAre: (all) => words.replace(draftCopyOf(structuredClone(all))!),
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
  return Object.fromEntries((JSON.parse(body!) as { drafts: [string, string][] }).drafts);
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

it("#6853: a sent message doesn't come back, from an empty storage or an old one", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "Water the beds");
  await quiet();
  const old = [...store.items];
  store.setItem(SENDING, '{"text":"Water the beds"}');
  await step();
  // On its way, it is on the disk before the box is emptied, with no time passing.
  expect(fileOf(dir)).toHaveProperty([SENDING]);
  store.removeItem(WORDS);
  store.removeItem(SENDING);
  await step();
  expect(fileOf(dir)).toEqual({});
  for (const storage of [storageOf(), storageOf(old)]) {
    const next = await start(dir, storage);
    expect(next.store.getItem(WORDS)).toBeNull();
    expect(next.store.getItem(SENDING)).toBeNull();
  }
});

it("#6853: a message still on its way comes back from the copy, to be asked about by its id", async () => {
  const dir = tempDir("unsent-words-");
  (await start(dir)).store.setItem(SENDING, '{"id":"s1"}');
  await step();
  expect((await start(dir)).store.getItem(SENDING)).toBe('{"id":"s1"}');
});

it("#6853: an older storage takes the later words, and a newer one keeps its own", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "First");
  await quiet();
  const old = [...store.items];
  store.setItem(WORDS, "Second");
  await quiet();
  expect((await start(dir, storageOf(old))).store.getItem(WORDS)).toBe("Second");

  // Typed in the last second before a crash, and only the storage was written by then.
  store.setItem(WORDS, "Third");
  await step();
  const newer = [...store.items];
  expect(fileOf(dir)).toEqual({ [WORDS]: "Second" });
  expect((await start(dir, storageOf(newer))).store.getItem(WORDS)).toBe("Third");
  expect(fileOf(dir)).toEqual({ [WORDS]: "Third" });
});

it("#6853: after an update from a version without the copy, its drafts stay and are in it", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir, storageOf([[WORDS, "From before"]]));
  expect(store.getItem(WORDS)).toBe("From before");
  expect(fileOf(dir)).toEqual({ [WORDS]: "From before" });
  expect((await start(dir)).store.getItem(WORDS)).toBe("From before");
});

it("#6853: the drafts of a version without the copy stand alone, and an old copy adds nothing", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "In the copy");
  store.setItem(`${WORDS}b`, "Sent since, in that version");
  await quiet();
  const next = await start(dir, storageOf([[WORDS, "Typed since"]]));
  expect(next.store.getItem(WORDS)).toBe("Typed since");
  expect(next.store.getItem(`${WORDS}b`)).toBeNull();
  expect(fileOf(dir)).toEqual({ [WORDS]: "Typed since" });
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

it("#6853: every kind of entry a draft is kept under is in the copy, or named here as left out", () => {
  const LEFT_OUT = [
    // Which drafts of an old version were looked at, and no words.
    "clawtrate.draft-decided.",
  ];
  const src = new URL("../src/", import.meta.url);
  const kinds = new Set(
    readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((name) => /\.tsx?$/.test(name))
      .flatMap(
        (name) =>
          readFileSync(new URL(name, src), "utf8").match(/clawtrate\.draft-[a-z-]+\./g) ?? [],
      ),
  );
  expect(kinds.size).toBeGreaterThan(8);
  expect([...kinds].filter((kind) => !isCopiedDraft(`${kind}engine:e1|t1`))).toEqual(LEFT_OUT);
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
  expect(told).toEqual([{ full: true, stale: false }]);
  expect(fileOf(dir)).toEqual({ [WORDS]: "First" });
  expect(readdirSync(dir)).toEqual(["words"]);
  disk.full = false;
  vi.advanceTimersByTime(5_000);
  expect(told.at(-1)).toEqual({ full: false, stale: false });
  expect(fileOf(dir)).toEqual({ [WORDS]: "Second" });
});

it("#6853: a secret answer, a form and a setting are never in it, and a deleted chat's words go", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  writeDraft(CHAT, "hunter2", true);
  writeDraft("engine:e1|t2", "Water the beds");
  store.setItem("clawtrate.draft.kept/form", "A form");
  store.setItem("clawtrate.theme", "dark");
  await quiet();
  expect(fileOf(dir)).toEqual({ "clawtrate.draft.engine:e1|t2": "Water the beds" });
  expect(readFileSync(join(dir, "words"), "utf8")).not.toContain("hunter2");
  forgetWords("e1", "t2");
  await step();
  expect(fileOf(dir)).toEqual({});
});

/** The words' entry by both names they may have: as words alone, or with what they are for. */
const KEYS = [WORDS, `clawtrate.draft-entry.${CHAT}`];
/**
 * A copy with words and a file list, and a start on an old storage that has room for all of it but
 * for `short` characters. `again` is the next start, with the same room or another.
 */
async function shortOfRoom(words: string, short: number) {
  const dir = tempDir("unsent-words-");
  const first = await start(dir);
  first.store.setItem(words, "First");
  first.store.setItem(FILES, '[{"id":"a"}]');
  await quiet();
  const store = storageOf([["clawtrate.draft-count", "0"]]);
  const copied = [...first.store.items].filter(([name]) => isCopiedDraft(name));
  store.room = sizeOf(store.items) + sizeOf(copied) - short;
  const loaded = await start(dir, store);
  // All of it, or nothing.
  expect(store.getItem(words)).toBe(short > 0 ? null : "First");
  expect(store.getItem(FILES)).toBe(short > 0 ? null : '[{"id":"a"}]');
  expect(fileOf(dir)).toEqual({ [words]: "First", [FILES]: '[{"id":"a"}]' });
  const again = async (room = store.room) => {
    await quiet();
    loaded.words.now();
    const next = storageOf(store.items);
    next.room = room;
    return (await start(dir, next)).store;
  };
  return { dir, store, again };
}
for (const words of KEYS)
  for (const short of [0, 1]) {
    const how = `${words.split(".")[1]}, ${short} characters short`;
    it(`#6853: words typed after a start with too little room for all stay (${how})`, async () => {
      const { store, again } = await shortOfRoom(words, short);
      store.setItem(words, "Later");
      expect((await again()).getItem(words)).toBe("Later");
      expect((await again(Infinity)).getItem(words)).toBe("Later");
    });

    it(`#6853: a draft deleted after a start with too little room for all stays deleted (${how})`, async () => {
      const { store, again } = await shortOfRoom(words, short);
      store.setItem(words, "Later");
      await step();
      store.removeItem(words);
      if (short === 0) store.removeItem(FILES);
      for (const room of [store.room, Infinity]) {
        const next = await again(room);
        expect(next.getItem(words)).toBeNull();
        expect(next.getItem(FILES)).toBeNull();
      }
    });
  }

for (const count of ["1", null])
  it(`#6853: with too little room at a start, other chats' words wait in the copy, but not a deleted chat's (count: ${count})`, async () => {
    const at = (task: string) => `clawtrate.draft.engine:e1|${task}`;
    const dir = tempDir("unsent-words-");
    const first = await start(dir);
    for (const task of ["wait1", "wait2", "wait3"]) first.store.setItem(at(task), task);
    await quiet();
    const store = storageOf(count === null ? [] : [["clawtrate.draft-count", count]]);
    store.room = 80;
    await start(dir, store);
    store.setItem(at("wait1"), "x");
    forgetWords("e1", "wait2");
    await quiet();
    const next = storageOf(store.items);
    await start(dir, next);
    expect(["wait1", "wait2", "wait3"].map((task) => next.getItem(at(task)))).toEqual([
      "x",
      null,
      "wait3",
    ]);
    // Only what comes back from a lost storage may be older, not what was typed since.
    const says = (task: string) => whyBack(`engine:e1|${task}`).length;
    expect([says("wait1"), says("wait3")]).toEqual([0, count === null ? 1 : 0]);
    for (const task of ["wait1", "wait3"]) endWhy(`engine:e1|${task}`);
  });

it("#6853: an old storage without room for the later words shows none that were sent since", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "Sent");
  await quiet();
  const old = storageOf(store.items);
  old.room = sizeOf(store.items);
  store.setItem(WORDS, "Longer words, typed after that one was sent");
  await quiet();
  expect((await start(dir, old)).store.getItem(WORDS)).toBeNull();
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

it("#6853: a copy that can be neither written nor removed isn't taken by the next start", async () => {
  const dir = tempDir("unsent-words-");
  const { store, told } = await start(dir);
  store.setItem(WORDS, "Sent");
  await quiet();
  disk.held = ["rename", "remove"];
  store.removeItem(WORDS);
  await step();
  expect(told.at(-1)).toMatchObject({ stale: true });
  expect(fileOf(dir)).toEqual({ [WORDS]: "Sent" });
  expect((await start(dir, storageOf(store.items))).store.getItem(WORDS)).toBeNull();
});

it("#6853: nor is one that a start had too little room for", async () => {
  const { dir, store } = await shortOfRoom(WORDS, 1);
  store.setItem(WORDS, "Later");
  await quiet();
  disk.held = ["rename", "remove"];
  store.removeItem(WORDS);
  await step();
  expect(fileOf(dir)).toEqual({ [WORDS]: "Later" });
  expect((await start(dir, storageOf(store.items))).store.getItem(WORDS)).toBeNull();
});

it("#6853: words brought back with nothing to show that they are the latest say so in their box", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem("clawtrate.draft.engine:e1|lost", "Water the beds");
  store.setItem("clawtrate.draft.engine:e1|knowledge:wren", '"Beds face south"');
  await quiet();
  await start(dir, storageOf([["clawtrate.draft-count", "1"]]));
  expect(whyBack("engine:e1|lost")).toEqual([]);
  endWhy("engine:e1|lost");
  const { store: lost } = await start(dir);
  expect(whyBack("engine:e1|lost")).toEqual([expect.objectContaining(OLDER_COPY)]);
  expect(lost.getItem("clawtrate.draft-why.engine:e1|knowledge:wren")).toBeNull();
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
  // Nor is one taken away for it, as an old storage takes the later words.
  store.setItem(WORDS, "Mine, later");
  await quiet();
  const old = storageOf([...store.items, ["clawtrate.draft-count", "0"], [WORDS, "Mine"]]);
  await start(dir, old);
  expect(old.getItem(WORDS)).toBe("Mine, later");
  expect(old.getItem(`clawtrate.draft.${address}`)).toBe("Whose?");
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

it("#6853: a host that doesn't answer at a start still hears of each change", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "First");
  await quiet();
  const words = unsentWords(dir, () => {});
  const page = draftCopy({
    draftCopy: () => Promise.reject(new Error()),
    draftsAre: () => {},
    draftsChanged: (all, atOnce) => words.change(draftChangesOf(all)!, atOnce),
    onDraftCopyState: () => () => {},
  });
  const old = storageOf([["clawtrate.draft-count", "0"]]);
  vi.stubGlobal("Storage", old.constructor);
  vi.stubGlobal("localStorage", old);
  followStorageWrites(() => {}, page.changed);
  await page.start();
  old.setItem(WORDS, "Later");
  await step();
  words.now();
  expect((await start(dir, storageOf(old.items))).store.getItem(WORDS)).toBe("Later");
});

it("#6853: a change told late doesn't bring back what another window deleted since", async () => {
  const dir = tempDir("unsent-words-");
  const { words } = await start(dir);
  words.change([{ name: WORDS, value: null, count: 3 }], true);
  words.change([{ name: WORDS, value: "First", count: 2 }], false);
  words.change([{ name: `${WORDS}b`, value: "Another", count: 1 }], false);
  words.now();
  expect(fileOf(dir)).toEqual({ [`${WORDS}b`]: "Another" });
});

it("#6853: a page can put nothing else in it", () => {
  const change = { name: WORDS, value: "a", count: 1 };
  expect(draftChangesOf([change])).toEqual([change]);
  for (const wrong of [{ name: "clawtrate.theme" }, { value: 1 }, { count: -1 }, { count: "1" }])
    expect(draftChangesOf([change, { ...change, ...wrong }])).toBeNull();
  expect(draftChangesOf(change)).toBeNull();
  const all = { drafts: [[WORDS, "a"]], count: 1 };
  expect(draftCopyOf(all)).toEqual(all);
  for (const drafts of [[["clawtrate.theme", "a"]], [[WORDS]], [WORDS], "a"])
    expect(draftCopyOf({ ...all, drafts })).toBeNull();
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
