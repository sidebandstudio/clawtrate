// An older build's drafts, kept per address and task with no engine named (#2569): moved to the
// engine's own scope only where a machine's kept view from before proves whose they are, words and
// linked tasks as one draft, the old entry retired only after the new one reads back, and decided
// once; otherwise left as they are and not shown.
import { describe, expect, it } from "vitest";
import {
  adoptLegacyDraft,
  discardStale,
  draftScopeOf,
  perEngineSince,
  provenLegacyScope,
  retireStale,
  staleDrafts,
  type DraftStorage,
} from "../src/legacy-drafts.ts";

const URL = "ws://127.0.0.1:4790/ws";
const TASK = "t-beds";
const OLD = `${URL}|${TASK}`;
const NEW = `engine:engine-1|${TASK}`;
const SINCE = 1_000;
const WORDS = (scope: string) => `clawtrate.draft.${scope}`;
const LINKED = (scope: string) => `clawtrate.draft-tasks.${scope}`;

/** Storage made here; `fail` says which writes or removals throw, as a full or locked store does. */
function storage(
  seed: Record<string, string> = {},
  fail: { set?: (key: string) => boolean; remove?: (key: string) => boolean } = {},
) {
  const items = new Map(Object.entries(seed));
  const store: DraftStorage & {
    items: Map<string, string>;
    length: number;
    key(index: number): string | null;
  } = {
    items,
    get length() {
      return items.size;
    },
    key: (index) => [...items.keys()][index] ?? null,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      if (fail.set?.(key)) throw new Error("full");
      items.set(key, value);
    },
    removeItem: (key) => {
      if (fail.remove?.(key)) throw new Error("locked");
      items.delete(key);
    },
  };
  return store;
}

const oldDraft = () => ({
  [WORDS(OLD)]: "Water the beds tonight",
  [LINKED(OLD)]: JSON.stringify(["t-compost"]),
});

/** What the composer would show for `scope`: its words and its linked tasks. */
const shown = (store: DraftStorage, scope: string) => ({
  words: store.getItem(WORDS(scope)),
  linked: store.getItem(LINKED(scope)),
});

const kept = { at: 500, url: URL, engineId: "engine-1", covers: [TASK] };

describe("F-287: whose an older build's draft is", () => {
  it("is proven only by a kept view from before, naming the engine and its drafts' address, listing the task", () => {
    expect(provenLegacyScope({ engine: true, gatewayId: null, saved: kept }, TASK, SINCE)).toEqual({
      url: URL,
      engineId: "engine-1",
    });
    expect(
      provenLegacyScope({ engine: true, gatewayId: "engine-1", saved: kept }, TASK, SINCE),
    ).not.toBeNull();
  });

  it("isn't proven on This Mac's own engine, which keeps no view", () => {
    expect(provenLegacyScope({ engine: true, gatewayId: "engine-1" }, TASK, SINCE)).toBeNull();
  });

  it("isn't proven by a kept view that didn't list the task", () => {
    expect(
      provenLegacyScope(
        { engine: true, gatewayId: null, saved: { ...kept, covers: ["t-other"] } },
        TASK,
        SINCE,
      ),
    ).toBeNull();
  });

  it("isn't proven by a view kept after drafts were kept per engine here", () => {
    expect(
      provenLegacyScope(
        { engine: true, gatewayId: null, saved: { ...kept, at: 1_500 } },
        TASK,
        SINCE,
      ),
    ).toBeNull();
  });

  it("isn't proven for another engine at the same address, nor on a gateway", () => {
    expect(
      provenLegacyScope({ engine: true, gatewayId: "engine-2", saved: kept }, TASK, SINCE),
    ).toBeNull();
    expect(provenLegacyScope({ gatewayId: null, saved: kept }, TASK, SINCE)).toBeNull();
  });

  it("remembers when drafts were first kept per engine", () => {
    const store = storage();
    expect(perEngineSince(store, 1_000)).toBe(1_000);
    expect(perEngineSince(store, 9_000)).toBe(1_000);
  });
});

describe("F-287: an older build's draft moved to its proven engine", () => {
  it("moves once, words and linked tasks, the old entries gone only after they read back", () => {
    const store = storage(oldDraft());
    expect(adoptLegacyDraft(store, OLD, NEW)).toBe("moved");
    expect(shown(store, NEW)).toEqual({
      words: "Water the beds tonight",
      linked: JSON.stringify(["t-compost"]),
    });
    expect(shown(store, OLD)).toEqual({ words: null, linked: null });
  });

  it("changes nothing on a second start", () => {
    const store = storage(oldDraft());
    adoptLegacyDraft(store, OLD, NEW);
    const after = new Map(store.items);
    expect(adoptLegacyDraft(store, OLD, NEW)).toBe("none");
    expect(store.items).toEqual(after);
  });

  it("keeps a newer draft whole, and the old words don't come back after it is cleared", () => {
    const store = storage({ ...oldDraft(), [WORDS(NEW)]: "Newer words" });
    expect(adoptLegacyDraft(store, OLD, NEW)).toBe("kept");
    // Not mixed: the newer draft has its own words and none of the old linked tasks.
    expect(shown(store, NEW)).toEqual({ words: "Newer words", linked: null });
    expect(shown(store, OLD)).toEqual({
      words: "Water the beds tonight",
      linked: JSON.stringify(["t-compost"]),
    });
    // The person clears that draft (or sends it); the app starts again.
    store.removeItem(WORDS(NEW));
    expect(adoptLegacyDraft(store, OLD, NEW)).toBe("none");
    expect(shown(store, NEW)).toEqual({ words: null, linked: null });
  });

  it("keeps a newer draft that is only linked tasks whole, the old words not added to it", () => {
    const store = storage({ ...oldDraft(), [LINKED(NEW)]: JSON.stringify(["t-shed"]) });
    expect(adoptLegacyDraft(store, OLD, NEW)).toBe("kept");
    expect(shown(store, NEW)).toEqual({ words: null, linked: JSON.stringify(["t-shed"]) });
    expect(shown(store, OLD).words).toBe("Water the beds tonight");
  });

  it("offers no partial draft when a write fails, and keeps the old one as it was", () => {
    const store = storage(oldDraft(), { set: (key) => key === LINKED(NEW) });
    expect(adoptLegacyDraft(store, OLD, NEW)).toBe("kept");
    expect(shown(store, NEW)).toEqual({ words: null, linked: null });
    expect(shown(store, OLD)).toEqual({
      words: "Water the beds tonight",
      linked: JSON.stringify(["t-compost"]),
    });
  });

  it("is moved whole even when the old entries can't be removed, and never moved again", () => {
    const store = storage(oldDraft(), { remove: (key) => key === WORDS(OLD) });
    expect(adoptLegacyDraft(store, OLD, NEW)).toBe("moved");
    expect(shown(store, NEW).words).toBe("Water the beds tonight");
    // The engine's draft is sent and cleared; the old entry left behind is never read again.
    store.removeItem(WORDS(NEW));
    store.removeItem(LINKED(NEW));
    expect(adoptLegacyDraft(store, OLD, NEW)).toBe("none");
    expect(shown(store, NEW)).toEqual({ words: null, linked: null });
  });

  it("shows no copy when its record can't be kept, and moves no old draft on this device again", () => {
    const store = storage(
      { ...oldDraft(), "clawtrate.drafts-per-engine-since": "1000" },
      { set: (key) => key.startsWith("clawtrate.draft-decided.") },
    );
    expect(adoptLegacyDraft(store, OLD, NEW)).toBe("kept");
    // Nothing of it shown, the old draft as it was, and no kept view proves anything any more.
    expect(shown(store, NEW)).toEqual({ words: null, linked: null });
    expect(shown(store, OLD)).toEqual({
      words: "Water the beds tonight",
      linked: JSON.stringify(["t-compost"]),
    });
    const since = perEngineSince(store, 5_000);
    expect(
      provenLegacyScope({ engine: true, gatewayId: null, saved: kept }, TASK, since),
    ).toBeNull();
  });

  it("brings no old draft back after a newer one is cleared, when its record couldn't be kept", () => {
    const store = storage(
      {
        ...oldDraft(),
        [WORDS(NEW)]: "Newer words",
        "clawtrate.drafts-per-engine-since": "1000",
      },
      { set: (key) => key.startsWith("clawtrate.draft-decided.") },
    );
    expect(adoptLegacyDraft(store, OLD, NEW)).toBe("kept");
    expect(shown(store, NEW)).toEqual({ words: "Newer words", linked: null });
    // The person clears it; the app starts again: no kept view proves the old draft any more, and
    // a move asked anyway moves nothing.
    store.removeItem(WORDS(NEW));
    expect(adoptLegacyDraft(store, OLD, NEW)).toBe("none");
    const since = perEngineSince(store, 5_000);
    expect(
      provenLegacyScope({ engine: true, gatewayId: null, saved: kept }, TASK, since),
    ).toBeNull();
    expect(shown(store, NEW)).toEqual({ words: null, linked: null });
    expect(shown(store, OLD).words).toBe("Water the beds tonight");
  });

  it("leaves an unproven old draft untouched: nothing is read into the engine's draft", () => {
    const store = storage(oldDraft());
    const before = new Map(store.items);
    if (provenLegacyScope({ engine: true, gatewayId: "engine-1" }, TASK, SINCE) !== null)
      adoptLegacyDraft(store, OLD, NEW);
    expect(store.items).toEqual(before);
    expect(shown(store, NEW)).toEqual({ words: null, linked: null });
  });

  it("shows another engine at the same address nothing of it", () => {
    const store = storage(oldDraft());
    const other = `engine:engine-2|${TASK}`;
    if (provenLegacyScope({ engine: true, gatewayId: "engine-2", saved: kept }, TASK, SINCE))
      adoptLegacyDraft(store, OLD, other);
    expect(shown(store, other)).toEqual({ words: null, linked: null });
    expect(shown(store, OLD).words).toBe("Water the beds tonight");
  });
});

describe("F-073: a draft follows its engine, not its address (#2559)", () => {
  // A computer paired by a typed address, before and after the network gives it a new one.
  const AT = "wss://192.0.2.10:4790/ws";
  const MOVED = "wss://192.0.2.20:4790/ws";
  const ONE = "engine:engine-1";

  it("keeps the same engine's drafts at its new address, before and after its welcome", () => {
    expect(draftScopeOf({ engine: true, gatewayId: "engine-1", gatewayUrl: AT })).toBe(ONE);
    expect(draftScopeOf({ engine: true, gatewayId: "engine-1", gatewayUrl: MOVED })).toBe(ONE);
    expect(
      draftScopeOf({
        engine: true,
        gatewayId: null,
        gatewayUrl: MOVED,
        saved: { ...kept, url: AT },
      }),
    ).toBe(ONE);
  });

  it("never gives one engine's drafts to another, at the same address or a new one", () => {
    expect(draftScopeOf({ engine: true, gatewayId: "engine-2", gatewayUrl: AT })).toBe(
      "engine:engine-2",
    );
    expect(
      draftScopeOf({ engine: true, gatewayId: "engine-2", gatewayUrl: MOVED, saved: kept }),
    ).toBe("engine:engine-2");
  });

  it("keeps none while no engine is known, and a gateway's by its address as before", () => {
    expect(draftScopeOf({ engine: true, gatewayId: null, gatewayUrl: MOVED })).toBeNull();
    expect(draftScopeOf({ gatewayId: "gateway-1", gatewayUrl: AT })).toBe(AT);
  });

  it("shows an older build's draft, kept under the old address, once at the new one", () => {
    const from = `${AT}|${TASK}`;
    const store = storage({ [WORDS(from)]: "Water the beds tonight" });
    const connection = {
      engine: true as const,
      gatewayId: "engine-1",
      gatewayUrl: MOVED,
      saved: { ...kept, url: AT },
    };
    expect(provenLegacyScope(connection, TASK, SINCE)?.url).toBe(AT);
    const to = `${draftScopeOf(connection)}|${TASK}`;
    expect(adoptLegacyDraft(store, from, to)).toBe("moved");
    expect(shown(store, to).words).toBe("Water the beds tonight");
    // Sent, and the app starts again: the old words don't come back.
    store.removeItem(WORDS(to));
    expect(adoptLegacyDraft(store, from, to)).toBe("none");
    expect(shown(store, to).words).toBeNull();
  });
});

describe("F-722: a draft typed on This Mac before drafts were kept per engine (#2608)", () => {
  const AT = (port: number) => `ws://127.0.0.1:${port}/ws|${TASK}`;
  const twoCopies = () =>
    storage({
      [WORDS(AT(4790))]: "Water the beds tonight",
      [LINKED(AT(4790))]: JSON.stringify(["t-compost"]),
      [WORDS(AT(51234))]: "Order more seed trays",
      [LINKED(AT(51234))]: JSON.stringify(["t-seeds", "t-compost"]),
    });

  it("lists every copy for the chat, words and linked tasks together, and shows none", () => {
    const store = twoCopies();
    expect(staleDrafts(store, TASK)).toEqual([
      { from: AT(4790), words: "Water the beds tonight", linked: ["t-compost"] },
      { from: AT(51234), words: "Order more seed trays", linked: ["t-seeds", "t-compost"] },
    ]);
    // The composer reads the engine's own scope only.
    expect(shown(store, NEW)).toEqual({ words: null, linked: null });
  });

  it("lists nothing but This Mac's engine's copies of this chat, not yet decided", () => {
    const store = storage({
      [WORDS(`ws://127.0.0.1:4790/ws|t-other`)]: "Another chat",
      [WORDS(`engine:engine-1|${TASK}`)]: "The engine's own",
      [WORDS(`ws://127.0.0.1:18789|${TASK}`)]: "A gateway's",
      [WORDS(`wss://box.example.invalid/ws|${TASK}`)]: "Another machine's",
      [WORDS(AT(4791))]: "Moved before",
      [`clawtrate.draft-decided.${AT(4791)}`]: NEW,
      [LINKED(AT(4792))]: "not a list",
    });
    expect(staleDrafts(store, TASK)).toEqual([]);
  });

  it("Use takes one copy into the draft, and the other stays listed", () => {
    const store = twoCopies();
    const [chosen] = staleDrafts(store, TASK);
    // As the composer keeps what Use added to it.
    store.setItem(WORDS(NEW), chosen!.words);
    store.setItem(LINKED(NEW), JSON.stringify(chosen!.linked));
    retireStale(store, chosen!, NEW);
    expect(shown(store, NEW)).toEqual({
      words: "Water the beds tonight",
      linked: JSON.stringify(["t-compost"]),
    });
    expect(staleDrafts(store, TASK).map((copy) => copy.from)).toEqual([AT(51234)]);
  });

  it("a copy the draft didn't keep whole stays listed", () => {
    const store = twoCopies();
    const [, second] = staleDrafts(store, TASK);
    store.setItem(WORDS(NEW), second!.words);
    store.setItem(LINKED(NEW), JSON.stringify(["t-seeds"]));
    retireStale(store, second!, NEW);
    expect(staleDrafts(store, TASK)).toHaveLength(2);
  });

  it("Discard removes only that copy", () => {
    const store = twoCopies();
    discardStale(store, AT(4790));
    expect(staleDrafts(store, TASK).map((copy) => copy.from)).toEqual([AT(51234)]);
    expect(shown(store, NEW)).toEqual({ words: null, linked: null });
  });
});
