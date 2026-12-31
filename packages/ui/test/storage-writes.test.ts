// The page tells of each change to its storage, whichever code makes it, and of no other storage's.
import { afterEach, expect, it, vi } from "vitest";
import { writeDraft } from "../src/kept-drafts.ts";
import { followStorageWrites } from "../src/storage-writes.ts";

afterEach(() => vi.unstubAllGlobals());

it("#5865: each change to the page's storage is told once it is made, and another storage's isn't", () => {
  class Storage {
    readonly items = new Map<string, string>();
    getItem(key: string) {
      return this.items.get(key) ?? null;
    }
    setItem(key: string, value: string) {
      if (value === "too much") throw new Error("QuotaExceededError");
      this.items.set(key, value);
    }
    removeItem(key: string) {
      this.items.delete(key);
    }
  }
  const [kept, other] = [new Storage(), new Storage()];
  vi.stubGlobal("Storage", Storage);
  vi.stubGlobal("localStorage", kept);
  const told: (string | null)[] = [];
  followStorageWrites(() => told.push(kept.getItem("clawtrate.draft.a")));

  writeDraft("a", "Water the beds");
  expect(told).toEqual(["Water the beds"]);
  writeDraft("a", "");
  expect(told).toEqual(["Water the beds", null]);
  kept.setItem("clawtrate.anything", "new");
  expect(told).toHaveLength(3);
  other.setItem("a", "b");
  expect(() => kept.setItem("a", "too much")).toThrow("QuotaExceededError");
  expect(told).toHaveLength(3);
  expect(other.getItem("a")).toBe("b");
});

it("#5864: sending asks for an immediate write, while typing and ending the send can wait", () => {
  class Storage {
    setItem() {}
    removeItem() {}
  }
  const page = new Storage() as unknown as globalThis.Storage;
  vi.stubGlobal("Storage", Storage);
  vi.stubGlobal("localStorage", page);
  const told: boolean[] = [];
  followStorageWrites((atOnce) => told.push(atOnce));
  page.setItem("clawtrate.draft-sending.engine:e1|t1|s1", "{}");
  page.setItem("clawtrate.draft.engine:e1|t1", "Water the beds");
  page.removeItem("clawtrate.draft-sending.engine:e1|t1|s1");
  expect(told).toEqual([true, false, false]);
});

it("#6448: a draft's local file list goes to disk at once when files are added or removed", () => {
  class Storage {
    setItem() {}
    removeItem() {}
  }
  const page = new Storage() as unknown as globalThis.Storage;
  vi.stubGlobal("Storage", Storage);
  vi.stubGlobal("localStorage", page);
  const told: boolean[] = [];
  followStorageWrites((atOnce) => told.push(atOnce));
  const files = "clawtrate.draft-held-files.engine:e1|t1";
  page.setItem(files, '[{"id":"a"}]');
  page.setItem(files, '[{"id":"a"},{"id":"b"}]');
  page.setItem(files, '[{"id":"b"}]');
  page.removeItem(files);
  page.setItem("clawtrate.draft.engine:e1|t1", "More words");
  expect(told).toEqual([true, true, true, true, false]);
  // Their order goes with them.
  page.setItem("clawtrate.draft-file-order.engine:e1|t1", '["a","b"]');
  page.removeItem("clawtrate.draft-file-order.engine:e1|t1");
  expect(told.slice(5)).toEqual([true, true]);
  // So does what is kept of a file that could not be read (#6648).
  page.setItem("clawtrate.draft-unread-files.engine:e1|t1", '[{"id":"c"}]');
  page.removeItem("clawtrate.draft-unread-files.engine:e1|t1");
  expect(told.slice(7)).toEqual([true, true]);
});

it("#7036: the desktop copy gets a routine's first change, continued typing, Save and discard promptly", () => {
  class Storage {
    setItem() {}
    removeItem() {}
  }
  const page = new Storage() as unknown as globalThis.Storage;
  vi.stubGlobal("Storage", Storage);
  vi.stubGlobal("localStorage", page);
  const told: boolean[] = [];
  followStorageWrites((now) => told.push(now));
  const key = 'clawtrate.draft.engine:e1|routine-form|["e1","wren","routine","r1"]';
  vi.useFakeTimers();
  try {
    page.setItem(key, "a");
    page.setItem(key, "ab");
    vi.advanceTimersByTime(1000);
    page.setItem(key, "abc");
    page.setItem(key, '{"pending":true}');
    page.removeItem(key);
    page.setItem(key, "d");
    expect(told).toEqual([true, false, true, true, true, true]);
  } finally {
    vi.useRealTimers();
  }
});
