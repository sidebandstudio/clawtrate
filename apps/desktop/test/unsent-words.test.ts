// The app's second copy of unsent messages (#6853), from the page's storage to the file and back.
// Each start here is a page and a main process of its own, over the storage and folder it is given.
import { writeDraft, forgetWords } from "../../../packages/ui/src/kept-drafts.ts";
import { draftCopy } from "../../../packages/ui/src/draft-copy.ts";
import { followStorageWrites } from "../../../packages/ui/src/storage-writes.ts";
import type { DraftCopyHost } from "@clawtrate/core";
import { readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import type * as Files from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { draftChangeOf, draftCopyOf, unsentWords } from "../src/main/unsent-words.ts";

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

/** A page's storage, holding `items` as it is opened. */
function storageOf(items: Iterable<readonly [string, string]> = []) {
  class Storage {
    readonly items = new Map(items);
    get length() {
      return this.items.size;
    }
    key = (at: number) => [...this.items.keys()][at] ?? null;
    getItem(name: string) {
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

/** The app's start on the folder `dir` with what its browser storage holds by then. */
async function start(dir: string, store: Store = storageOf()) {
  const told: boolean[] = [];
  const listeners = new Set<(full: boolean) => void>();
  const words = unsentWords(dir, (full) => {
    told.push(full);
    for (const listener of listeners) listener(full);
  });
  // As the preload and the main process pass it on.
  const host: DraftCopyHost = {
    draftCopy: async () => structuredClone({ copy: await words.copy(), full: words.full() }),
    draftsAre: (all) => words.replace(draftCopyOf(structuredClone(all))!),
    draftChanged: (change, atOnce) => words.change(draftChangeOf(change)!, atOnce),
    onDraftsFull(listener) {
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
const quiet = () => vi.advanceTimersByTime(1_000);

it("#6853: words and their files are there again after the browser's storage was thrown away", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(FILES, '[{"id":"a"}]');
  store.setItem(WORDS, "Water the beds");
  quiet();
  const next = await start(dir);
  expect(next.store.getItem(WORDS)).toBe("Water the beds");
  expect(next.store.getItem(FILES)).toBe('[{"id":"a"}]');
  // And once more, from the storage made anew.
  next.store.setItem(WORDS, "Water the beds today");
  next.words.now();
  expect((await start(dir)).store.getItem(WORDS)).toBe("Water the beds today");
});

it("#6853: what was typed in the last second is kept as the app quits", async () => {
  const dir = tempDir("unsent-words-");
  const { store, words } = await start(dir);
  store.setItem(WORDS, "Water the beds");
  words.now();
  expect((await start(dir)).store.getItem(WORDS)).toBe("Water the beds");
});

it("#6853: a sent message doesn't come back, from an empty storage or an old one", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "Water the beds");
  quiet();
  const old = [...store.items];
  store.setItem(SENDING, '{"text":"Water the beds"}');
  // On its way, it is on the disk before the box is emptied, with no time passing.
  expect(fileOf(dir)).toHaveProperty([SENDING]);
  store.removeItem(WORDS);
  store.removeItem(SENDING);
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
  expect((await start(dir)).store.getItem(SENDING)).toBe('{"id":"s1"}');
});

it("#6853: an older storage takes the later words, and a newer one keeps its own", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "First");
  quiet();
  const old = [...store.items];
  store.setItem(WORDS, "Second");
  quiet();
  expect((await start(dir, storageOf(old))).store.getItem(WORDS)).toBe("Second");

  // Typed in the last second before a crash, and only the storage was written by then.
  store.setItem(WORDS, "Third");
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

it("#6853: words typed in a version without the copy are never replaced by it", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "In the copy");
  store.setItem(`${WORDS}b`, "Another chat's");
  quiet();
  const next = await start(dir, storageOf([[WORDS, "Typed since"]]));
  expect(next.store.getItem(WORDS)).toBe("Typed since");
  expect(next.store.getItem(`${WORDS}b`)).toBe("Another chat's");
  expect(fileOf(dir)).toMatchObject({ [WORDS]: "Typed since" });
});

it("#6853: two windows share one copy, and neither takes the other's words away", async () => {
  const dir = tempDir("unsent-words-");
  const { store, open } = await start(dir);
  store.setItem(WORDS, "In the first");
  await open();
  expect(store.getItem(WORDS)).toBe("In the first");
  store.setItem(`${WORDS}b`, "In the second");
  store.setItem(WORDS, "In the first, more");
  quiet();
  const both = { [WORDS]: "In the first, more", [`${WORDS}b`]: "In the second" };
  expect(fileOf(dir)).toEqual(both);
  expect(Object.fromEntries((await start(dir)).store.items)).toMatchObject(both);
});

it("#6853: a damaged or half written copy is put by, never written over, and the app starts", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  store.setItem(WORDS, "Water the beds");
  quiet();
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
  quiet();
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
  quiet();
  disk.held = ["read", "rename"];
  const next = await start(dir, storageOf([[WORDS, "Still here"]]));
  next.store.setItem(WORDS, "Still here, more");
  quiet();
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
  quiet();
  disk.full = true;
  store.setItem(WORDS, "Second");
  quiet();
  expect(told).toEqual([true]);
  expect(fileOf(dir)).toEqual({ [WORDS]: "First" });
  expect(readdirSync(dir)).toEqual(["words"]);
  disk.full = false;
  vi.advanceTimersByTime(5_000);
  expect(told).toEqual([true, false]);
  expect(fileOf(dir)).toEqual({ [WORDS]: "Second" });
});

it("#6853: a secret answer, a form and a setting are never in it, and a deleted chat's words go", async () => {
  const dir = tempDir("unsent-words-");
  const { store } = await start(dir);
  writeDraft(CHAT, "hunter2", true);
  writeDraft("engine:e1|t2", "Water the beds");
  store.setItem("clawtrate.draft.kept/form", "A form");
  store.setItem("clawtrate.theme", "dark");
  quiet();
  expect(fileOf(dir)).toEqual({ "clawtrate.draft.engine:e1|t2": "Water the beds" });
  expect(readFileSync(join(dir, "words"), "utf8")).not.toContain("hunter2");
  forgetWords("e1", "t2");
  expect(fileOf(dir)).toEqual({});
});

it("#6853: a page can put nothing else in it", () => {
  const change = { name: WORDS, value: "a", count: 1 };
  expect(draftChangeOf(change)).toEqual(change);
  for (const wrong of [{ name: "clawtrate.theme" }, { value: 1 }, { count: -1 }, { count: "1" }])
    expect(draftChangeOf({ ...change, ...wrong })).toBeNull();
  expect(draftCopyOf({ drafts: [[WORDS, "a"]], count: 1 })).not.toBeNull();
  for (const drafts of [[["clawtrate.theme", "a"]], [[WORDS]], [WORDS], "a"])
    expect(draftCopyOf({ drafts, count: 1 })).toBeNull();
});

it.skipIf(process.platform === "win32")(
  "#6853: only the person's own account can read it",
  async () => {
    const dir = join(tempDir("unsent-words-"), "own");
    (await start(dir)).store.setItem(WORDS, "Water the beds");
    quiet();
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "words")).mode & 0o777).toBe(0o600);
  },
);
