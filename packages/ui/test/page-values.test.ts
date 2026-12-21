// What a person sets on an interactive page, kept per result (page-values.ts): each result's values
// are its own, only text within the limit is kept, the result used longest ago goes first, and a
// reload of the window starts every page over.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A window's session storage, which the values must never reach. */
function sessionStore() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

let session = sessionStore();
/** The module as a window that has just loaded the app finds it. */
const load = async () => {
  vi.resetModules();
  return import("../src/work/page-values.ts");
};

beforeEach(() => {
  vi.useFakeTimers();
  session = sessionStore();
  vi.stubGlobal("sessionStorage", session);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("page values", () => {
  it("#3865 keeps each result's own values, and one result's never reach another", async () => {
    const store = await load();
    const budget = store.pageResult("task-1", "file-1");
    const again = store.pageResult("task-1", "file-2");
    const elsewhere = store.pageResult("task-2", "file-1");
    store.keepPageValues(budget, [["deposit", "on"]]);
    expect(store.pageValues(budget)).toEqual([["deposit", "on"]]);
    expect(store.pageValues(again)).toEqual([]);
    expect(store.pageValues(elsewhere)).toEqual([]);
    store.keepPageValues(again, [["deposit", "off"]]);
    expect(store.pageValues(budget)).toEqual([["deposit", "on"]]);
    // A page's whole set each time: a key it removed is gone.
    store.keepPageValues(budget, [["note", "seedlings"]]);
    expect(store.pageValues(budget)).toEqual([["note", "seedlings"]]);
    store.forgetPageValues(budget);
    expect(store.pageValues(budget)).toEqual([]);
    expect(store.pageValues(again)).toEqual([["deposit", "off"]]);
  });

  it("#3865 keeps only pairs of text within the limit", async () => {
    const store = await load();
    const result = store.pageResult("task", "file");
    store.keepPageValues(result, [["deposit", "on"]]);
    for (const wrong of [
      "deposit=on",
      [["deposit", 1]],
      [["deposit"]],
      [{ deposit: "on" }],
      [["deposit", "x".repeat(store.MAX_PAGE_VALUE_CHARS)]],
      Array.from({ length: store.MAX_PAGE_VALUE_KEYS + 1 }, (_, n) => ["k" + n, ""]),
    ]) {
      store.keepPageValues(result, wrong);
      expect(store.pageValues(result)).toEqual([["deposit", "on"]]);
    }
    const full = "x".repeat(store.MAX_PAGE_VALUE_CHARS - "deposit".length);
    store.keepPageValues(result, [["deposit", full]]);
    expect(store.pageValues(result)).toEqual([["deposit", full]]);
  });

  it("#3865 keeps the latest results, the one used longest ago going first", async () => {
    const store = await load();
    const results = Array.from({ length: store.MAX_PAGE_RESULTS + 1 }, (_, n) =>
      store.pageResult("task", "file-" + n),
    );
    for (const result of results) store.keepPageValues(result, [["n", result]]);
    expect(store.pageValues(results[0]!)).toEqual([]);
    expect(store.pageValues(results[1]!)).toEqual([["n", results[1]]]);
    // Setting one again makes it the latest.
    store.keepPageValues(results[1]!, [["n", "again"]]);
    store.keepPageValues(store.pageResult("task", "one more"), [["n", "x"]]);
    expect(store.pageValues(results[1]!)).toEqual([["n", "again"]]);
    expect(store.pageValues(results[2]!)).toEqual([]);
  });

  it("#3918 the 65th result takes the place of the one used longest ago, a page starting counting as use", async () => {
    const store = await load();
    const results = Array.from({ length: store.MAX_PAGE_RESULTS + 1 }, (_, n) =>
      store.pageResult("task", "file-" + n),
    );
    for (const result of results.slice(0, -1)) store.keepPageValues(result, [["n", result]]);
    // The first page starts again, and is given its values: it is used.
    expect(store.pageValues(results[0]!)).toEqual([["n", results[0]]]);
    store.keepPageValues(results.at(-1)!, [["n", "last"]]);
    expect(store.pageValues(results[0]!)).toEqual([["n", results[0]]]);
    expect(store.pageValues(results[1]!)).toEqual([]);
    expect(store.pageValues(results.at(-1)!)).toEqual([["n", "last"]]);
  });

  it("#3918 a reload of the window starts every page over: nothing is kept outside its memory", async () => {
    const first = await load();
    const result = first.pageResult("task", "file");
    first.keepPageValues(result, [["deposit", "on"]]);
    await vi.runAllTimersAsync();
    expect(session.items.size).toBe(0);
    const reloaded = await load();
    expect(reloaded.pageValues(result)).toEqual([]);
  });
});
