// An older build's drafts, kept per address and task with no engine named (#2569): moved to the
// engine's own scope only where a machine's kept view proves whose they are, the old entry retired
// only after the new one reads back; otherwise left as they are and not shown.
import { describe, expect, it } from "vitest";
import { adoptLegacyDraft, provenLegacyScope, type DraftStorage } from "../src/legacy-drafts.ts";

const URL = "ws://127.0.0.1:4790/ws";
const TASK = "t-beds";
const OLD = `${URL}|${TASK}`;
const NEW = `engine:engine-1|${TASK}`;

/** Storage made here; `failWrites` drops every write, as a full store does. */
function storage(seed: Record<string, string> = {}, failWrites = false) {
  const items = new Map(Object.entries(seed));
  const store: DraftStorage & { items: Map<string, string> } = {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void (failWrites || items.set(key, value)),
    removeItem: (key) => void items.delete(key),
  };
  return store;
}

const oldDraft = () => ({
  [`clawtrate.draft.${OLD}`]: "Water the beds tonight",
  [`clawtrate.draft-tasks.${OLD}`]: JSON.stringify(["t-compost"]),
});

describe("F-287: an older build's draft on the engine", () => {
  it("is proven only by a kept view of a machine naming its engine and its drafts' address", () => {
    const saved = { url: URL, engineId: "engine-1" };
    expect(provenLegacyScope({ engine: true, gatewayId: null, saved })).toEqual(saved);
    expect(provenLegacyScope({ engine: true, gatewayId: "engine-1", saved })).toEqual(saved);
    // This Mac's own engine keeps no view: nothing proves whose an old draft is.
    expect(provenLegacyScope({ engine: true, gatewayId: "engine-1" })).toBeNull();
    // Another engine at the same address.
    expect(provenLegacyScope({ engine: true, gatewayId: "engine-2", saved })).toBeNull();
    // A view that names no engine, or no address.
    expect(provenLegacyScope({ engine: true, gatewayId: null, saved: { url: URL } })).toBeNull();
    expect(
      provenLegacyScope({ engine: true, gatewayId: null, saved: { url: null, engineId: "e" } }),
    ).toBeNull();
    // A gateway keeps its drafts per address, as before.
    expect(provenLegacyScope({ gatewayId: null, saved })).toBeNull();
  });

  it("moves once to the proven engine, words and linked tasks, the old one gone only after", () => {
    const store = storage(oldDraft());
    expect(adoptLegacyDraft(store, OLD, NEW)).toEqual(["moved", "moved"]);
    expect(store.items.get(`clawtrate.draft.${NEW}`)).toBe("Water the beds tonight");
    expect(store.items.get(`clawtrate.draft-tasks.${NEW}`)).toBe(JSON.stringify(["t-compost"]));
    expect(store.items.has(`clawtrate.draft.${OLD}`)).toBe(false);
    expect(store.items.has(`clawtrate.draft-tasks.${OLD}`)).toBe(false);
  });

  it("does nothing on a second start", () => {
    const store = storage(oldDraft());
    adoptLegacyDraft(store, OLD, NEW);
    const after = new Map(store.items);
    expect(adoptLegacyDraft(store, OLD, NEW)).toEqual(["none", "none"]);
    expect(store.items).toEqual(after);
  });

  it("never overwrites a newer draft of the engine's own, and keeps the old one then", () => {
    const store = storage({ ...oldDraft(), [`clawtrate.draft.${NEW}`]: "Newer words" });
    expect(adoptLegacyDraft(store, OLD, NEW)).toEqual(["kept", "moved"]);
    expect(store.items.get(`clawtrate.draft.${NEW}`)).toBe("Newer words");
    expect(store.items.get(`clawtrate.draft.${OLD}`)).toBe("Water the beds tonight");
  });

  it("keeps the old entry when the write doesn't hold", () => {
    const store = storage(oldDraft(), true);
    expect(adoptLegacyDraft(store, OLD, NEW)).toEqual(["kept", "kept"]);
    expect(store.items.get(`clawtrate.draft.${OLD}`)).toBe("Water the beds tonight");
    expect(store.items.has(`clawtrate.draft.${NEW}`)).toBe(false);
  });

  it("leaves an unproven old draft untouched: nothing is read into the engine's draft", () => {
    const store = storage(oldDraft());
    const before = new Map(store.items);
    // This Mac: no kept view, so nothing is moved and the engine's draft stays empty.
    if (provenLegacyScope({ engine: true, gatewayId: "engine-1" }) !== null)
      adoptLegacyDraft(store, OLD, NEW);
    expect(store.items).toEqual(before);
    expect(store.getItem(`clawtrate.draft.${NEW}`)).toBeNull();
  });

  it("shows another engine at the same address nothing of it", () => {
    const store = storage(oldDraft());
    const other = `engine:engine-2|${TASK}`;
    if (
      provenLegacyScope({
        engine: true,
        gatewayId: "engine-2",
        saved: { url: URL, engineId: "engine-1" },
      }) !== null
    )
      adoptLegacyDraft(store, OLD, other);
    expect(store.getItem(`clawtrate.draft.${other}`)).toBeNull();
    expect(store.getItem(`clawtrate.draft.${OLD}`)).toBe("Water the beds tonight");
  });
});
