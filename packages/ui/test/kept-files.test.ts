// A draft's files outlive its composer only on a known engine (#2569): a gateway's draft, one keyed
// by an address alone and one with no scope keep nothing, so their files add nothing to what a
// restart would discard once the composer has left.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { dropDrafts } from "../src/kept-drafts.ts";
import {
  attachedAs,
  isUnsure,
  keepFiles,
  keepsFilesAway,
  keptFilesOf,
  mayHaveLeft,
  refusedFilesOf,
  stuckFilesOf,
  sureOfFiles,
  takesOff,
  unsureFilesOf,
} from "../src/kept-files.ts";

const TASK = "agent:otto:disk";
const FILE = attachedAs({
  id: "host-1",
  fileName: "photo.png",
  mimeType: "image/png",
  sizeBytes: 1,
});

describe("F-287: which drafts keep their files while the composer is away", () => {
  it("keeps an engine draft's files until they are gone", () => {
    expect(keepsFilesAway("engine:abc")).toBe(true);
    keepFiles("engine:abc", TASK, [FILE]);
    expect(keptFilesOf("engine:abc", TASK)).toEqual([FILE]);
    // Another engine, or another task, has none of them.
    expect(keptFilesOf("engine:other", TASK)).toEqual([]);
    expect(keptFilesOf("engine:abc", "agent:otto:other")).toEqual([]);
    keepFiles("engine:abc", TASK, []);
    expect(keptFilesOf("engine:abc", TASK)).toEqual([]);
  });

  it.each([
    ["a gateway's address", "ws://127.0.0.1:18789"],
    ["an engine's address alone", "ws://127.0.0.1:62055/ws"],
    ["an engine with no id", "engine:"],
    ["an empty scope", ""],
    ["no scope", null],
  ])("keeps nothing for %s, so the composer's leaving counts none", (_, scope) => {
    expect(keepsFilesAway(scope)).toBe(false);
    keepFiles(scope, TASK, [FILE, FILE]);
    // The count the composer holds for a restart once it has left.
    expect(keptFilesOf(scope, TASK)).toHaveLength(0);
  });
});

it("#1394: drafts share a preview budget without losing any attachments", () => {
  const scope = "engine:photos";
  // Stand in for large pictures without allocating their bytes.
  // Leave 14 bytes, enough for either data address below, but not both.
  const waiting = Array.from({ length: 4 }, (_, i) => ({
    ...FILE,
    key: `waiting-${i}`,
    drawing: { size: 32 * 1024 * 1024 - (i === 0 ? 14 : 0) } as File,
  }));
  const shown = { ...FILE, preview: "tile", picture: { size: 10 } as File };
  const reduced = { ...FILE, preview: "tile", opened: "copy" };
  try {
    keepFiles(scope, TASK, waiting);
    keepFiles(scope, "other", [shown, reduced]);
    expect(keptFilesOf(scope, TASK)).toEqual(waiting);
    const other = keptFilesOf(scope, "other");
    expect(other).toHaveLength(2);
    for (const file of other) {
      expect(file.info).toEqual(FILE.info);
      expect(file.preview).toBeNull();
      expect(file.picture).toBeNull();
      expect(file.opened).toBeNull();
    }
    keepFiles(scope, TASK, waiting.slice(1));
    keepFiles(scope, "other", [shown, reduced]);
    expect(keptFilesOf(scope, "other")).toEqual([shown, reduced]);
  } finally {
    keepFiles(scope, TASK, []);
    keepFiles(scope, "other", []);
  }
});

describe("#8608: a draft's list the storage has no room to make longer", () => {
  const SCOPE = "engine:full";
  const LIST = `clawtrate.draft-engine-files.${SCOPE}|${TASK}`;
  const info = (id: string, fileName: string) => ({ ...FILE.info!, id, fileName });
  const [PLAN, BEDS, POND] = [info("e-1", "a.txt"), info("e-2", "b.txt"), info("e-3", "c.txt")];
  const LONG = info("e-4", `${"beds-".repeat(20)}.txt`);
  const onEngine = (...files: (typeof PLAN)[]) =>
    files.map((file) => ({ ...attachedAs(file), onEngine: true as const }));
  /** A storage with `list` in it. `written` is each value it took of that list. */
  function storageWith(list: string) {
    const kept = new Map([[LIST, list]]);
    const store = { full: false, written: [] as string[], list: () => kept.get(LIST) };
    vi.stubGlobal("localStorage", {
      getItem: (name: string) => kept.get(name) ?? null,
      setItem: (name: string, value: string) => {
        if (store.full && value.length > (kept.get(name)?.length ?? 0))
          throw new Error("QuotaExceededError");
        kept.set(name, value);
        if (name === LIST) store.written.push(value);
      },
      removeItem: (name: string) => void kept.delete(name),
    });
    onTestFinished(() => {
      keepFiles(SCOPE, TASK, []);
      vi.unstubAllGlobals();
    });
    return store;
  }

  it("loses only the file taken off, not one this window never had", () => {
    const store = storageWith("[]");
    keepFiles(SCOPE, TASK, onEngine(PLAN, BEDS));
    // Another window's, which no box here has read.
    localStorage.setItem(LIST, JSON.stringify([POND, PLAN, BEDS]));
    store.full = true;
    keepFiles(SCOPE, TASK, onEngine(PLAN, BEDS, LONG));
    expect(JSON.parse(store.list()!)).toEqual([POND, PLAN, BEDS]);
    keepFiles(SCOPE, TASK, onEngine(BEDS, LONG));
    expect(JSON.parse(store.list()!)).toEqual([POND, BEDS]);
    store.full = false;
    keepFiles(SCOPE, TASK, onEngine(BEDS, LONG));
    expect(JSON.parse(store.list()!)).toEqual([POND, BEDS, LONG]);
  });

  it("stays as it is where it names no file taken off, also when it can't be read", () => {
    for (const list of [JSON.stringify([POND]), "[{"]) {
      const store = storageWith(list);
      store.full = true;
      keepFiles(SCOPE, TASK, onEngine(PLAN, LONG));
      keepFiles(SCOPE, TASK, onEngine(LONG));
      expect(store.list()).toBe(list);
      expect(store.written).toEqual([]);
      keepFiles(SCOPE, TASK, []);
    }
  });

  it("is written once where there is room, so an app that ends then finds each file", () => {
    const store = storageWith("[]");
    keepFiles(SCOPE, TASK, onEngine(PLAN, BEDS));
    store.written.length = 0;
    keepFiles(SCOPE, TASK, onEngine(BEDS, LONG));
    expect(store.written).toEqual([JSON.stringify([BEDS, LONG])]);
  });

  it("says which file is still on it when no shorter list is taken, and leaves another chat's alone", () => {
    storageWith("[]");
    const [here, other] = [`${SCOPE}|${TASK}`, `${SCOPE}|other`];
    keepFiles(SCOPE, TASK, onEngine(PLAN, BEDS, POND));
    keepFiles(SCOPE, "other", onEngine(LONG, PLAN));
    const { setItem } = localStorage;
    const others = () =>
      ["engine-files", "file-order"].map((part) =>
        localStorage.getItem(`clawtrate.draft-${part}.${other}`),
      );
    const were = others();
    localStorage.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    keepFiles(SCOPE, TASK, onEngine(BEDS, POND));
    expect(stuckFilesOf(here)).toEqual([PLAN]);
    expect(keptFilesOf(SCOPE, TASK).map(({ info: each }) => each)).toEqual([BEDS, POND]);
    expect(localStorage.getItem(`clawtrate.draft-file-order.${here}`)).toBeNull();
    expect(others()).toEqual(were);
    expect([stuckFilesOf(other), isUnsure(here), isUnsure(other)]).toEqual([[], false, false]);

    localStorage.setItem = setItem;
    keepFiles(SCOPE, TASK, onEngine(BEDS, POND));
    expect(stuckFilesOf(here)).toEqual([]);
    expect(JSON.parse(localStorage.getItem(LIST)!)).toEqual([BEDS, POND]);
    // The place of one just taken off stays until the next write.
    const order = localStorage.getItem(`clawtrate.draft-file-order.${here}`);
    expect(JSON.parse(order!)).toEqual([PLAN.id, BEDS.id, POND.id]);
    keepFiles(SCOPE, "other", []);
  });

  it("is one to look at with no order kept, until the person has or the draft is gone", () => {
    storageWith(JSON.stringify([PLAN, BEDS]));
    const here = `${SCOPE}|${TASK}`;
    const order = `clawtrate.draft-file-order.${here}`;
    expect(keptFilesOf(SCOPE, TASK)).toHaveLength(2);
    expect(isUnsure(here)).toBe(true);
    keepFiles(SCOPE, TASK, onEngine(PLAN, BEDS, POND));
    expect(localStorage.getItem(order)).toBe("[]");
    sureOfFiles(here);
    expect(isUnsure(here)).toBe(false);
    expect(JSON.parse(localStorage.getItem(order)!)).toEqual([PLAN.id, BEDS.id, POND.id]);

    const other = `${SCOPE}|other`;
    localStorage.setItem(`clawtrate.draft-engine-files.${other}`, JSON.stringify([LONG, POND]));
    expect(keptFilesOf(SCOPE, "other")).toHaveLength(2);
    expect(isUnsure(other)).toBe(true);
    dropDrafts((key) => key === other);
    expect(isUnsure(other)).toBe(false);
  });

  it("is one to look at too when it got a file before a box has read it", () => {
    storageWith(JSON.stringify([PLAN, BEDS]));
    const here = `${SCOPE}|${TASK}`;
    keepFiles(SCOPE, TASK, onEngine(POND));
    expect(JSON.parse(localStorage.getItem(LIST)!)).toEqual([PLAN, BEDS, POND]);
    // Not before the files show: there is nothing yet to look at.
    expect(isUnsure(here)).toBe(false);
    expect(localStorage.getItem(`clawtrate.draft-file-order.${here}`)).toBe("[]");
    expect(keptFilesOf(SCOPE, TASK)).toHaveLength(3);
    expect(isUnsure(here)).toBe(true);
  });

  it("lets go of a file it never had, and of none it may have and can't be read for", async () => {
    const [plan] = onEngine(PLAN);
    const fail = () => {
      throw new Error("SecurityError");
    };
    storageWith("[]");
    // A page whose storage never worked kept nothing there.
    vi.resetModules();
    const fresh = await import("../src/kept-files.ts");
    const { getItem } = localStorage;
    localStorage.getItem = localStorage.setItem = localStorage.removeItem = fail;
    fresh.keepFiles(SCOPE, TASK, [plan!]);
    expect(fresh.takesOff(`${SCOPE}|${TASK}`, plan!)).toBe(true);
    localStorage.getItem = getItem;
    expect(fresh.keptFilesOf(SCOPE, TASK)).toEqual([plan]);
    // It isn't in there: nothing has to be written.
    expect(fresh.takesOff(`${SCOPE}|${TASK}`, plan!)).toBe(true);
    localStorage.getItem = fail;
    expect(fresh.takesOff(`${SCOPE}|${TASK}`, plan!)).toBe(false);
    expect(fresh.refusedFilesOf(`${SCOPE}|${TASK}`)).toEqual([PLAN]);
    // A gateway's draft keeps no file, so nothing can bring one back.
    expect(fresh.takesOff(`ws://127.0.0.1:1|${TASK}`, plan!)).toBe(true);
  });

  it("keeps a second file on it where, without it, the next start couldn't tell that the first had left", () => {
    storageWith("[]");
    const here = `${SCOPE}|${TASK}`;
    const [plan] = onEngine(PLAN);
    const beds = { ...attachedAs(BEDS), onDisk: true as const };
    const held = `clawtrate.draft-held-files.${here}`;
    keepFiles(SCOPE, TASK, [plan!, beds]);
    const { removeItem, setItem } = localStorage;
    // The engine's list is refused, and an order that asks: with both named and none, a start asks.
    localStorage.setItem = (name, value) => {
      if (name.includes("file-order")) throw new Error("QuotaExceededError");
      setItem(name, value);
    };
    localStorage.removeItem = (name) => {
      if (name === LIST) throw new Error("NoModificationAllowedError");
      removeItem(name);
    };
    expect(takesOff(here, plan!)).toBe(true);
    keepFiles(SCOPE, TASK, [beds]);
    expect(stuckFilesOf(here)).toEqual([PLAN]);
    expect(takesOff(here, beds)).toBe(false);
    expect(refusedFilesOf(here)).toEqual([BEDS]);
    expect(JSON.parse(localStorage.getItem(held)!)).toEqual([BEDS]);

    Object.assign(localStorage, { removeItem, setItem });
    expect(takesOff(here, beds)).toBe(true);
    keepFiles(SCOPE, TASK, []);
    expect([localStorage.getItem(LIST), localStorage.getItem(held)]).toEqual([null, null]);
    expect([stuckFilesOf(here), refusedFilesOf(here)]).toEqual([[], []]);
  });

  it("asks of another window's file in the same draft once it shows, whatever was answered before", () => {
    storageWith(JSON.stringify([PLAN, BEDS]));
    const here = `${SCOPE}|${TASK}`;
    keptFilesOf(SCOPE, TASK);
    keepFiles(SCOPE, TASK, onEngine(PLAN));
    expect(localStorage.getItem(`clawtrate.draft-file-order.${here}`)).toBe("[]");
    // No box here has read this one.
    localStorage.setItem(LIST, JSON.stringify([PLAN, POND]));
    sureOfFiles(here);
    keepFiles(SCOPE, TASK, onEngine(PLAN));
    expect(isUnsure(here)).toBe(false);
    const order = `clawtrate.draft-file-order.${here}`;
    expect(localStorage.getItem(order)).toBe("[]");
    // This window's own file goes, and its removal is no answer for the other either.
    expect(takesOff(here, onEngine(PLAN)[0]!)).toBe(true);
    keepFiles(SCOPE, TASK, []);
    expect([localStorage.getItem(LIST), localStorage.getItem(order)]).toEqual([
      JSON.stringify([POND]),
      "[]",
    ]);
    expect(keptFilesOf(SCOPE, TASK)).toHaveLength(1);
    expect(isUnsure(here)).toBe(true);
    sureOfFiles(here);
    expect([isUnsure(here), localStorage.getItem(order)]).toEqual([false, null]);
  });

  it("is one to look at where its order names fewer files than it has, and is not where it names each", () => {
    const here = `${SCOPE}|${TASK}`;
    for (const [ordered, isAsked] of [
      [[PLAN, BEDS], true],
      [[PLAN, BEDS, POND, LONG], false],
    ] as const) {
      storageWith(JSON.stringify([PLAN, BEDS, POND]));
      const order = JSON.stringify(ordered.map(({ id }) => id));
      localStorage.setItem(`clawtrate.draft-file-order.${here}`, order);
      expect(keptFilesOf(SCOPE, TASK)).toHaveLength(3);
      expect(isUnsure(here)).toBe(isAsked);
      keepFiles(SCOPE, TASK, []);
    }
    // One file alone has no order, so an old one says nothing of it.
    storageWith(JSON.stringify([POND]));
    localStorage.setItem(`clawtrate.draft-file-order.${here}`, JSON.stringify([PLAN.id, BEDS.id]));
    expect(keptFilesOf(SCOPE, TASK)).toHaveLength(1);
    expect(isUnsure(here)).toBe(false);
  });

  it("is caught up on ahead of a send with what another window did to it since", async () => {
    storageWith("[]");
    const here = `${SCOPE}|${TASK}`;
    const order = `clawtrate.draft-file-order.${here}`;
    keepFiles(SCOPE, TASK, onEngine(PLAN, BEDS));
    expect(mayHaveLeft(here)).toBe(false);
    // One added there is nothing to ask of here, and isn't this window's to show or to drop.
    localStorage.setItem(order, JSON.stringify([PLAN.id, BEDS.id, POND.id]));
    localStorage.setItem(LIST, JSON.stringify([PLAN, BEDS, POND]));
    expect(mayHaveLeft(here)).toBe(false);
    // One taken off there where only the question could be written.
    localStorage.setItem(order, "[]");
    expect(mayHaveLeft(here)).toBe(true);
    expect([...unsureFilesOf(here)]).toEqual([
      [PLAN.id, true],
      [BEDS.id, true],
    ]);
    sureOfFiles(here);
    expect(mayHaveLeft(here)).toBe(false);
    // And one whose removal was written.
    localStorage.setItem(LIST, JSON.stringify([BEDS, POND]));
    expect(mayHaveLeft(here)).toBe(true);
    expect([...unsureFilesOf(here)]).toEqual([[PLAN.id, false]]);
    keepFiles(SCOPE, TASK, onEngine(PLAN, BEDS));
    expect(JSON.parse(localStorage.getItem(LIST)!)).toEqual([POND, BEDS]);
    // Back there, as with a message that didn't go: nothing is left to ask of it.
    localStorage.setItem(LIST, JSON.stringify([POND, BEDS, PLAN]));
    expect(mayHaveLeft(here)).toBe(false);
  });

  it("still asks of a file that is gone for now while the storage names it", () => {
    storageWith("[]");
    const here = `${SCOPE}|other`;
    const [held, order] = [
      `clawtrate.draft-held-files.${here}`,
      `clawtrate.draft-file-order.${here}`,
    ];
    localStorage.setItem(held, JSON.stringify([PLAN]));
    localStorage.setItem(order, "[]");
    const [plan] = keptFilesOf(SCOPE, "other");
    expect(isUnsure(here)).toBe(true);
    const { removeItem } = localStorage;
    localStorage.removeItem = (name) => {
      if (name === held) throw new Error("NoModificationAllowedError");
      removeItem(name);
    };
    keepFiles(SCOPE, "other", [{ ...plan!, missing: "gone" }]);
    expect([isUnsure(here), localStorage.getItem(order)]).toEqual([true, "[]"]);
    localStorage.removeItem = removeItem;
    keepFiles(SCOPE, "other", [{ ...plan!, missing: "gone" }]);
    // The next start has nothing to ask. Here the file still shows, so its question does too.
    expect([isUnsure(here), localStorage.getItem(order)]).toEqual([true, null]);
    expect(localStorage.getItem(held)).toBeNull();
    keepFiles(SCOPE, "other", []);
    expect(isUnsure(here)).toBe(false);
  });
});
