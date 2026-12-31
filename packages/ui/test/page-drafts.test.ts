// What is typed on a page of a bot's Settings and not saved (#4228), kept as a message's draft is:
// in the browser's storage beside the message drafts, for its engine and bot, until it is saved or
// the bot is deleted. Drawn through the real hook, mounted again from a fresh copy of its modules
// as a reload starts over. Every name is made up.
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as PageDrafts from "../src/bots/page-drafts.ts";

// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { unmount(): void };
  act(work: () => Promise<void> | void): Promise<void>;
};

const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
  key: (at: number) => [...storage.keys()][at] ?? null,
  get length() {
    return storage.size;
  },
});
afterAll(() => vi.unstubAllGlobals());

type Words = { text: string; file: string | null };
const KIND: PageDrafts.DraftKind<Words> = {
  page: "knowledge",
  blank: { text: "", file: null },
  typed: ({ text }) => text !== "",
  stored: (draft) => (draft.file === null ? draft : null),
  parse: ({ text }) => (typeof text === "string" ? { text, file: null } : null),
};

let modules: typeof PageDrafts;
let tree: { unmount(): void } | null = null;
let draft: Words;
let unkept: boolean;
let change: (next: (was: Words) => Words) => void;

const reload = async () => {
  await close();
  vi.resetModules();
  modules = await import("../src/bots/page-drafts.ts");
};
const close = async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
};
async function open(engineId = "engine-a", botId = "pip", kind = KIND) {
  await close();
  const connection = { engine: true, gatewayId: engineId, gatewayUrl: null } as never;
  function Page() {
    [draft, change, unkept] = modules.usePageDraft(kind, connection, botId);
    return null;
  }
  await act(async () => void (tree = create(createElement(Page))));
}
const type = (next: Partial<Words>) => act(async () => change((was) => ({ ...was, ...next })));

beforeEach(async () => {
  storage.clear();
  await reload();
});
afterEach(close);

it("#4228: a page's draft is kept beside the message drafts, for its engine and bot, across a reload", async () => {
  await open();
  await type({ text: "Ferry at 8." });
  expect([...storage.keys()]).toEqual(["clawtrate.draft.engine:engine-a|knowledge:pip"]);
  await reload();
  await open();
  expect(draft.text).toBe("Ferry at 8.");
  await open("engine-b");
  expect(draft.text).toBe("");
  await open("engine-a", "wren");
  expect(draft.text).toBe("");
  // Emptied, nothing of it stays.
  await open();
  await type({ text: "" });
  expect(storage.size).toBe(0);
});

it("#4228: what a picked file holds stays in memory only, and takes the kept text's place", async () => {
  await open();
  await type({ text: "Pasted." });
  await type({ text: "From the file.", file: "ferry.txt" });
  expect(storage.size).toBe(0);
  await open();
  expect(draft).toEqual({ text: "From the file.", file: "ferry.txt" });
  await reload();
  await open();
  expect(draft.text).toBe("");
});

it("#4228: a draft given after its page closed is gone when the page is back, and one typed since stays", async () => {
  await open();
  await type({ text: "Ferry at 8." });
  const given = change;
  await close();
  given((was) => (was.text === "Ferry at 8." ? KIND.blank : was));
  await open();
  expect(draft.text).toBe("");
  expect(storage.size).toBe(0);
  await type({ text: "Ferry at 9." });
  await act(async () => given((was) => (was.text === "Ferry at 8." ? KIND.blank : was)));
  expect(draft.text).toBe("Ferry at 9.");
});

it("#4228: a deleted bot's drafts are dropped, and what this page didn't write is no draft", async () => {
  await open();
  await type({ text: "Ferry at 8." });
  await close();
  modules.forgetPageDrafts("engine-a", "pip");
  expect(storage.size).toBe(0);
  await open();
  expect(draft.text).toBe("");
  for (const value of ["not JSON", "[]", "null", '{"text":1}']) {
    storage.set("clawtrate.draft.engine:engine-a|knowledge:wren", value);
    await reload();
    await open("engine-a", "wren");
    expect(draft).toEqual(KIND.blank);
  }
});

it("#4321: a deleted bot's skills lose what was typed over them too, also from before a reload, and no other bot's do", async () => {
  for (const id of ["pip/tide", "pip/moon", "pippa/tide"]) {
    await open("engine-a", id);
    await type({ text: "Ferry at 8." });
  }
  await reload();
  await open("engine-a", "pip/tide");
  await close();
  modules.forgetPageDrafts("engine-a", "pip");
  expect([...storage.keys()]).toEqual(["clawtrate.draft.engine:engine-a|knowledge:pippa/tide"]);
  await open("engine-a", "pip/tide");
  expect(draft.text).toBe("");
});

it("#4228: another window with nothing typed never lets go of the text this one keeps", async () => {
  await open();
  await type({ text: "Ferry at 8." });
  // The other window: its own copy of the page over the same storage, opened before the text.
  const kept = new Map(storage);
  storage.clear();
  await reload();
  await open();
  for (const [key, value] of kept) storage.set(key, value);
  // Another choice pressed there, still with nothing typed.
  await type({ file: null });
  expect(new Map(storage)).toEqual(kept);
  // Only what it typed itself goes.
  await type({ text: "Ferry at 9." });
  await type({ text: "" });
  expect(new Map(storage)).toEqual(kept);
});

it("#7952: saving or cancelling in Memory, About you, Knowledge, new bot or shared skills and skill edits leaves another window's draft after reload", async () => {
  const connection = { engine: true, gatewayId: "engine-a", gatewayUrl: null } as never;
  for (const page of [
    "memory",
    "about-you",
    "knowledge",
    "skill",
    "shared-skill",
    "skill-edit",
  ] as const) {
    const kind = { ...KIND, page };
    const botId = page === "skill-edit" ? "pip/tide" : "pip";
    for (const action of ["save", "cancel"]) {
      // Separate module caches over the same storage. Both fields open before either is typed in.
      await reload();
      const first = modules;
      vi.resetModules();
      const second = await import("../src/bots/page-drafts.ts");
      let other: Words;
      let edit: typeof change;
      function Both() {
        [draft, change] = first.usePageDraft(kind, connection, botId);
        [other, edit] = second.usePageDraft(kind, connection, botId);
        return null;
      }
      await act(async () => void (tree = create(createElement(Both))));
      expect([draft.text, other!.text]).toEqual(["", ""]);
      await type({ text: "Friday timetable" });
      const saving = draft;
      await act(async () => edit(() => ({ ...kind.blank, text: "Saturday address" })));
      await act(async () =>
        change((was) => (action === "cancel" || was === saving ? kind.blank : was)),
      );
      expect([draft.text, other!.text]).toEqual(["", "Saturday address"]);
      await reload();
      await open("engine-a", botId, kind);
      expect(draft.text, `${page} ${action}`).toBe("Saturday address");
      await type({ text: "" });
      expect(storage.size).toBe(0);
    }
  }
});

const skill = { ...KIND, page: "skill-edit" as const };
const engine = { engine: true, gatewayId: "engine-a", gatewayUrl: null } as never;
const own = "clawtrate.draft.engine:engine-a|skill-edit:pip/tide";
const shared = "clawtrate.draft.engine:engine-a|skill-edit:/shared";

async function twoEdits() {
  await open("engine-a", "pip/tide", skill);
  await type({ text: "High water" });
  storage.set(own, JSON.stringify({ text: "Low water" }));
  await type({ text: "High water first" });
  await close();
}

it.each([0, 1, 2])(
  "#8353: both edits follow a shared skill across restart and Cancel (refused write %i)",
  async (fail) => {
    await twoEdits();
    let writes = 0;
    const full = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (++writes === fail) throw new Error("Full");
      storage.set(key, value);
    });
    try {
      modules.movePageDraft(skill, engine, "pip/tide", "/shared");
    } finally {
      full.mockRestore();
    }
    await reload();
    expect(modules.hasPageDraft(skill, engine, "pip/tide")).toBe(false);
    await open("engine-a", "/shared", skill);
    expect(draft.text).toBe("High water first");
    await type({ text: "" });
    await reload();
    expect(modules.hasPageDraft(skill, engine, "/shared")).toBe(true);
    await open("engine-a", "/shared", skill);
    expect(draft.text).toBe("Low water");
    await type({ text: "" });
    expect(storage.size).toBe(0);
  },
);

it("#8353: sharing leaves every source intact while storage refuses the destination", async () => {
  await twoEdits();
  const before = new Map(storage);
  const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  try {
    modules.movePageDraft(skill, engine, "pip/tide", "/shared");
  } finally {
    full.mockRestore();
  }
  await reload();
  expect(storage).toEqual(before);
});

it.each(["open", "type"])(
  "#8353: a refused move shows the skill edit and keeps the source until the next write (%s)",
  async (retry) => {
    await open("engine-a", "pip/tide", skill);
    await type({ text: "High water" });
    await close();
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    try {
      modules.movePageDraft(skill, engine, "pip/tide", "/shared");
      await open("engine-a", "/shared", skill);
      expect(draft.text).toBe("High water");
      expect(unkept).toBe(true);
      expect(storage.has(own)).toBe(true);
    } finally {
      full.mockRestore();
    }
    if (retry === "open") await open("engine-a", "/shared", skill);
    else await type({ text: "High water first" });
    expect(unkept).toBe(false);
    expect(storage.has(own)).toBe(false);
    await reload();
    await open("engine-a", "/shared", skill);
    expect(draft.text).toBe(retry === "open" ? "High water" : "High water first");
  },
);

it("#8353: sharing a skill moves the edit left after Cancel", async () => {
  await twoEdits();
  await open("engine-a", "pip/tide", skill);
  await type({ text: "" });
  modules.movePageDraft(skill, engine, "pip/tide", "/shared");
  await reload();
  await open("engine-a", "/shared", skill);
  expect(draft.text).toBe("Low water");
});

it("#8353: sharing keeps both edits alongside an existing shared draft", async () => {
  await twoEdits();
  storage.set(shared, JSON.stringify({ text: "Other tides" }));
  modules.movePageDraft(skill, engine, "pip/tide", "/shared");
  const texts = [];
  for (let i = 0; i < 3; i++) {
    await reload();
    await open("engine-a", "/shared", skill);
    texts.push(draft.text);
    await type({ text: "" });
  }
  expect(texts.sort()).toEqual(["High water first", "Low water", "Other tides"]);
});

it("#8353: a large skill edit counts once while the skill becomes shared", async () => {
  const { EDIT_DRAFT } = await import("../src/bots/skill-edit.ts");
  const words = JSON.stringify({
    text: "x".repeat(270 * 1024),
    description: "Tide",
    base: { text: "Old", description: "Tide", revision: "1" },
  });
  storage.set(own, words);
  modules.movePageDraft(EDIT_DRAFT, engine, "pip/tide", "/shared");
  await reload();
  expect(modules.hasPageDraft(EDIT_DRAFT, engine, "/shared")).toBe(true);
  expect(storage.has(own)).toBe(false);
});

it("#7952: clearing a reopened draft compares the original copy even when parsing reordered its fields", async () => {
  const key = "clawtrate.draft.engine:engine-a|knowledge:pip";
  storage.set(key, JSON.stringify({ file: null, text: "Friday timetable" }));
  await open();
  expect(draft.text).toBe("Friday timetable");
  await type({ text: "" });
  expect(storage.has(key)).toBe(false);
});

it("#7952: after a refused edit, Cancel removes the last copy this window managed to keep", async () => {
  await open();
  await type({ text: "Friday timetable" });
  const refused = vi.spyOn(storage, "set").mockImplementationOnce(() => {
    throw new Error("Storage full");
  });
  try {
    await type({ text: "Friday timetable and fares" });
  } finally {
    refused.mockRestore();
  }
  expect(draft.text).toBe("Friday timetable and fares");
  expect(storage.size).toBe(1);
  await type({ text: "" });
  expect(storage.size).toBe(0);
});

it("#7952: a Knowledge draft too long to keep and its cancellation both leave another window's copy", async () => {
  await open();
  await type({ text: "Friday timetable" });
  const key = "clawtrate.draft.engine:engine-a|knowledge:pip";
  const newer = JSON.stringify({ ...KIND.blank, text: "Saturday address" });
  storage.set(key, newer);
  await type({ text: "x".repeat(600_000) });
  expect(storage.get(key)).toBe(newer);
  await type({ text: "" });
  expect(storage.get(key)).toBe(newer);
  await reload();
  await open();
  expect(draft.text).toBe("Saturday address");
});

it("#4228: a page opened again waits for its give still out, and learns once it is answered", async () => {
  let gives: ReturnType<typeof modules.usePageGives>[0];
  let begin: () => () => void;
  const show = async (botId: string) => {
    await close();
    const connection = { engine: true, gatewayId: "engine-a", gatewayUrl: null } as never;
    function Page() {
      [gives, begin] = modules.usePageGives("knowledge", connection, botId);
      return null;
    }
    await act(async () => void (tree = create(createElement(Page))));
  };
  await show("pip");
  expect(gives!).toEqual({ out: false, answered: 0 });
  let answered: () => void;
  await act(async () => void (answered = begin()));
  expect(gives!.out).toBe(true);
  await show("wren");
  expect(gives!.out).toBe(false);
  await show("pip");
  expect(gives!).toEqual({ out: true, answered: 0 });
  await act(async () => answered());
  expect(gives!).toEqual({ out: false, answered: 1 });
});

it("#4321: a page that keeps a draft is drawn to text as in the window, with what was typed", async () => {
  await open();
  await type({ text: "Ferry at 8." });
  await reload();
  const connection = { engine: true, gatewayId: "engine-a", gatewayUrl: null } as never;
  const Page = ({ botId }: { botId: string }) =>
    createElement("p", null, modules.usePageDraft(KIND, connection, botId)[0].text);
  expect(renderToStaticMarkup(createElement(Page, { botId: "pip" }))).toBe("<p>Ferry at 8.</p>");
  expect(renderToStaticMarkup(createElement(Page, { botId: "wren" }))).toBe("<p></p>");
});
