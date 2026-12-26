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

it("#5864: a message about to leave its box is told to go to the disk at once, and nothing else is", () => {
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
