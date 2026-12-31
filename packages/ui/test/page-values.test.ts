// What a person sets on an interactive page, kept per result (page-values.ts): each result's values
// are its own, only text within the limit is kept, the result used longest ago goes first, and they
// come through a reload of the window and nothing else.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A window's session storage, with room for `room` characters. */
function sessionStore() {
  const items = new Map<string, string>();
  const store = {
    items,
    room: Infinity,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (value.length > store.room) throw new DOMException("Full", "QuotaExceededError");
      items.set(key, value);
    },
    removeItem: (key: string) => void items.delete(key),
  };
  return store;
}

let session = sessionStore();
let onWindow = new Map<string, (event: object) => void>();
/** What the window does as it unloads. */
const unload = () => onWindow.get("pagehide")!({});
/** The module as this window finds it after a load of `type`. */
const loadAs = async (type: "reload" | "navigate" | "back_forward") => {
  vi.stubGlobal("performance", { getEntriesByType: () => [{ type }] });
  onWindow = new Map();
  return load();
};
/** The module as a window that has just loaded the app finds it. */
const load = async () => {
  vi.resetModules();
  return import("../src/work/page-values.ts");
};

beforeEach(() => {
  vi.useFakeTimers();
  session = sessionStore();
  vi.stubGlobal("sessionStorage", session);
  onWindow = new Map();
  vi.stubGlobal("addEventListener", (type: string, listener: (event: object) => void) =>
    onWindow.set(type, listener),
  );
});
afterEach(() => {
  // First what was put over the fake clock's own, then the clock.
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("page values", () => {
  it("#7834: an update that installs by itself waits for what an app keeps while it isn't open", async () => {
    vi.setSystemTime(Date.UTC(2026, 5, 1, 9, 20));
    const store = await load();
    const { followUnsent } = await import("../src/unsent-here.ts");
    const hour = (at: number) => Date.UTC(2026, 5, 1, 9 + at);
    const told: (boolean | number)[] = [];
    const stop = followUnsent((unsent) => told.push(unsent), undefined);
    const app = store.pageResult("app", "app-1");
    const type = (text: string) => store.keepPageValues(app, [["draft:new", text]]);
    // What is set in an app, and what is set on a page in a chat, ends with a quit by design.
    store.keepPageValues(app, [["sort", "newest"]]);
    store.keepPageValues(store.pageResult("task-1", "file-1"), [["draft:new", "Rent"]]);
    expect(told).toEqual([false]);

    type("Re");
    store.leavePageValues(app);
    expect(told).toEqual([false, hour(0)]);
    // The host waits 24 hours from the last edit, and never past 72 from the first.
    vi.advanceTimersByTime(5 * 60 * 60_000);
    store.keepPageValues(app, [
      ["draft:new", "Re"],
      ["sort", "oldest"],
    ]);
    expect(told).toHaveLength(2);
    type("Rent");
    vi.advanceTimersByTime(60 * 60 * 60_000);
    type("Rent, June");
    expect(told).toEqual([false, hour(0), hour(5), hour(48)]);

    store.keepPageValues(app, []);
    expect(told.at(-1)).toBe(false);
    // Started over, stopped, or let go as the one used longest ago, nothing is left to wait for.
    type("Rent");
    store.forgetPageValues(app);
    expect(told.at(-1)).toBe(false);
    type("Rent");
    store.pageStopped(app, true);
    store.leavePageValues(app);
    expect(told.at(-1)).toBe(false);
    type("Rent");
    expect(told.at(-1)).toBe(hour(65));
    for (let at = 0; at < store.MAX_PAGE_RESULTS; at += 1)
      store.keepPageValues(store.pageResult("task-2", `file-${at}`), [["on", "yes"]]);
    expect(told.at(-1)).toBe(false);
    stop();
  });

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
      [["deposit", "x".repeat(store.MAX_PAGE_VALUE_BYTES)]],
      Array.from({ length: store.MAX_PAGE_VALUE_KEYS + 1 }, (_, n) => ["k" + n, ""]),
    ]) {
      store.keepPageValues(result, wrong);
      expect(store.pageValues(result)).toEqual([["deposit", "on"]]);
    }
    const full = "x".repeat(store.MAX_PAGE_VALUE_BYTES - "deposit".length);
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

  it("#3925 a reload of the window keeps each page's last values, and nothing is stored while it runs", async () => {
    const first = await loadAs("navigate");
    const [budget, plan] = [first.pageResult("task", "budget"), first.pageResult("task", "plan")];
    first.keepPageValues(budget, [["deposit", "off"]]);
    first.keepPageValues(plan, [["bed", "north"]]);
    first.keepPageValues(budget, [["deposit", "on"]]);
    await vi.runAllTimersAsync();
    expect(session.items.size).toBe(0);
    unload();
    const reloaded = await loadAs("reload");
    // A tab duplicated now copies nothing.
    expect(session.items.size).toBe(0);
    expect(reloaded.pageValues(budget)).toEqual([["deposit", "on"]]);
    expect(reloaded.pageValues(plan)).toEqual([["bed", "north"]]);
    expect(reloaded.pageValues(reloaded.pageResult("other", "budget"))).toEqual([]);
    // One forgotten since, as Restart page does, stays forgotten.
    reloaded.forgetPageValues(budget);
    unload();
    const again = await loadAs("reload");
    expect(again.pageValues(budget)).toEqual([]);
    expect(again.pageValues(plan)).toEqual([["bed", "north"]]);
  });

  it("#3925 a load that isn't a reload starts every page over, and leaves nothing for a later one", async () => {
    for (const type of ["navigate", "back_forward"] as const) {
      const first = await loadAs("navigate");
      const result = first.pageResult("task", "file");
      first.keepPageValues(result, [["deposit", "on"]]);
      unload();
      expect((await loadAs(type)).pageValues(result)).toEqual([]);
      expect(session.items.size).toBe(0);
      expect((await loadAs("reload")).pageValues(result)).toEqual([]);
    }
  });

  it("#3925 a full store never brings back older values: the pages used last fit, and the others start over", async () => {
    const first = await loadAs("navigate");
    const [old, last] = [first.pageResult("task", "old"), first.pageResult("task", "last")];
    first.keepPageValues(old, [["note", "x".repeat(400)]]);
    first.keepPageValues(last, [["note", "first"]]);
    unload();
    // Shown again without a load, as going back can: what was stored is taken out.
    onWindow.get("pageshow")!({ persisted: true });
    expect(session.items.size).toBe(0);
    first.keepPageValues(last, [["note", "second"]]);
    session.room = 100;
    unload();
    const reloaded = await loadAs("reload");
    expect(reloaded.pageValues(old)).toEqual([]);
    expect(reloaded.pageValues(last)).toEqual([["note", "second"]]);
    session.room = 0;
    unload();
    expect((await loadAs("reload")).pageValues(last)).toEqual([]);
  });

  it("#3925 a page that had stopped starts over after a reload, and one that started again since doesn't", async () => {
    const first = await loadAs("navigate");
    const [broken, mended] = [first.pageResult("task", "one"), first.pageResult("task", "two")];
    for (const result of [broken, mended]) {
      first.keepPageValues(result, [["deposit", "on"]]);
      first.pageStopped(result, true);
    }
    first.pageStopped(mended, false);
    unload();
    const reloaded = await loadAs("reload");
    expect(reloaded.pageValues(broken)).toEqual([]);
    expect(reloaded.pageValues(mended)).toEqual([["deposit", "on"]]);
  });

  it("#3925 what is stored is checked again as it is read", async () => {
    const store = await loadAs("navigate");
    const result = store.pageResult("task", "file");
    for (const wrong of [
      "not JSON",
      "{}",
      JSON.stringify([[result, [["deposit", 1]]]]),
      JSON.stringify([[result, [["deposit", "x".repeat(store.MAX_PAGE_VALUE_BYTES)]]]]),
      JSON.stringify([[7, [["deposit", "on"]]], null]),
    ]) {
      session.items.set("clawtrate.page-values", wrong);
      expect((await loadAs("reload")).pageValues(result)).toEqual([]);
      expect(session.items.size).toBe(0);
    }
  });

  it("#3918 a snapshot over 32 KiB of UTF-8 is refused, and the values kept before it stay", async () => {
    const store = await load();
    const result = store.pageResult("task", "budget");
    store.keepPageValues(result, [["deposit", "on"]]);
    store.keepPageValues(result, [["note", "界".repeat(18_000)]]);
    expect(store.pageValues(result)).toEqual([["deposit", "on"]]);
  });

  it("#3918 a pair with more than its key and value is refused, and the values kept before it stay", async () => {
    const store = await load();
    const result = store.pageResult("task", "budget");
    store.keepPageValues(result, [["deposit", "on"]]);
    store.keepPageValues(result, [["deposit", "off", "unexpected field"]]);
    expect(store.pageValues(result)).toEqual([["deposit", "on"]]);
  });
});

/** The check of a page's values as `file` writes it: its `pageValuesOf`, run as written. */
function checkIn(file: string): { text: string; run: (pairs: unknown) => unknown } {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const start = source.indexOf("const pageValuesOf = (pairs) => {");
  if (start < 0) throw new Error(`No pageValuesOf in ${file}`);
  let depth = 0;
  let end = source.indexOf("{", start);
  for (; end < source.length; end++) {
    if (source[end] === "{") depth++;
    if (source[end] === "}" && --depth === 0) break;
  }
  const text = source.slice(source.indexOf("(pairs)", start), end + 1);
  return { text, run: new Function(`return ${text}`)() as (pairs: unknown) => unknown };
}

const near = (bytes: number) => [
  ["a", "界".repeat(Math.floor((bytes - 1) / 3)) + "x".repeat((bytes - 1) % 3)],
];
const keys = (count: number) => Array.from({ length: count }, (_, n) => ["k" + n, "1"]);
/** Each case: the snapshot, and whether a page's values may be it. */
const CASES: [string, unknown, boolean][] = [
  ["nothing set", [], true],
  [
    "two values",
    [
      ["deposit", "on"],
      ["plot", "North bed"],
    ],
    true,
  ],
  ["exactly 32 KiB of UTF-8", near(32 * 1024), true],
  ["one byte past 32 KiB", near(32 * 1024 + 1), false],
  ["18,000 CJK characters, 54,000 bytes", [["note", "界".repeat(18_000)]], false],
  [
    "10,922 CJK characters and a letter under a one-letter key, 32,768 bytes",
    [["a", "界".repeat(10_922) + "a"]],
    true,
  ],
  ["1,000 keys", keys(1000), true],
  ["1,001 keys", keys(1001), false],
  ["a pair with a third entry", [["deposit", "off", "unexpected field"]], false],
  ["a pair with only a key", [["deposit"]], false],
  ["a number for a value", [["deposit", 1]], false],
  ["a number for a key", [[1, "on"]], false],
  ["an object for a pair", [{ deposit: "on" }], false],
  ["text, not pairs", "deposit=on", false],
  ["nothing at all", undefined, false],
];

describe("#3918 the check of a page's values, the same in the worker, the display and the host", () => {
  const worker = () => checkIn("../../engine/pages/worker.js");
  const display = () => checkIn("../../engine/pages/display.js");

  it("is written the same in the worker and the display", () => {
    const plain = (text: string) => text.replace(/\s+/g, " ");
    expect(plain(display().text)).toBe(plain(worker().text));
  });

  it.each(CASES)("%s", async (_, pairs, kept) => {
    const host = await load();
    const expected = kept ? pairs : null;
    expect(worker().run(pairs)).toEqual(expected);
    expect(display().run(pairs)).toEqual(expected);
    expect(host.pageValuesOf(pairs)).toEqual(expected);
  });
});

it("#7139: Delete carries the draft’s original revision through the frame and still accepts an id", () => {
  const worker = readFileSync(new URL("../../engine/pages/worker.js", import.meta.url), "utf8");
  const display = readFileSync(new URL("../../engine/pages/display.js", import.meta.url), "utf8");
  const parse = runInNewContext(
    display.slice(display.indexOf("  const MAX_APP_OPS"), display.indexOf("  const body =")) +
      "\nappWriteOf",
    { TextEncoder },
  ) as (data: object) => unknown;
  const messages: unknown[] = [];
  const { told, items } = runInNewContext(
    worker.slice(worker.indexOf("let told ="), worker.indexOf("const rectOf =")) +
      '\n({ told, items: env.app.records("sets") })',
    {
      asApp: { connected: true },
      env: {},
      invalidate() {},
      send: ({ appWrite }: { appWrite: object }) => messages.push(parse(appWrite)),
    },
  ) as {
    told(message: object): void;
    items: { items: object[]; remove(entry: object | string): Promise<void> };
  };
  const show = (revision: number) => {
    const row = { id: "row", collection: "sets", values: { revision: "user field" }, revision };
    told({ appRecords: { changed: [row], removed: [] } });
  };
  show(3);
  const react = readFileSync(new URL("../../engine/pages/react.js", import.meta.url), "utf8");
  let kept = "";
  const useDraft = runInNewContext(
    "({" + react.slice(react.indexOf("  useDraft("), react.lastIndexOf("};")) + "}).useDraft",
    {
      React: {
        useState: (get: () => unknown) => [kept ? get() : { original }],
        useEffect: (f: () => void) => f(),
      },
      localStorage: { getItem: () => kept, setItem: (_: string, text: string) => (kept = text) },
    },
  ) as (key: string, initial: object) => [{ original: { revision: string } }];
  const original = items.items[0]!;
  expect(Object.keys(original)).not.toContain("$revision");
  useDraft("edit", {});
  const [restored] = useDraft("edit", {});
  const draft = restored.original;
  expect(Object.keys(draft)).not.toContain("$revision");
  expect(draft.revision).toBe("user field");
  show(4);
  void items.remove(draft);
  void items.remove("row");
  expect(messages).toEqual([
    { n: 1, ops: [{ op: "remove", id: "row", collection: "sets", revision: 3 }] },
    { n: 2, ops: [{ op: "remove", id: "row", collection: "sets" }] },
  ]);
});
