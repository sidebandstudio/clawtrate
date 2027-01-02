// What was typed in forms, on cards and pages, given back by the app's second copy (#6853) as the app
// really starts: all of its modules are loaded before the copy gives anything back. Each is written
// and read here by the code that does it in the app, under the names that code uses.
import type {
  AppOp,
  BridgeCommand,
  ClawtrateBridge,
  ClawtrateState,
  DraftCopyHost,
  DraftCopyState,
} from "@clawtrate/core";
import { readdirSync, readFileSync, statSync } from "node:fs";
import type * as Files from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  allDraftsOf,
  draftChangesOf,
  unsentWords,
} from "../../../apps/desktop/src/main/unsent-words.ts";
import { tempDir } from "../../../test/temp-dir.ts";

const disk = vi.hoisted(() => ({ full: false }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof Files>();
  return {
    ...real,
    writeFileSync(...args: Parameters<typeof real.writeFileSync>) {
      if (disk.full && typeof args[0] === "number")
        throw Object.assign(new Error(), { code: "ENOSPC" });
      real.writeFileSync(...args);
    },
  };
});

afterEach(() => {
  disk.full = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A page's storage. `read`: the names looked at in it, and "every name" where it was gone through. */
function storageOf(items: Iterable<readonly [string, string]> = []) {
  class Storage {
    full = false;
    readonly items = new Map(items);
    readonly read: string[] = [];
    get length() {
      this.read.push("every name");
      return this.items.size;
    }
    key = (at: number) => [...this.items.keys()][at] ?? null;
    getItem(name: string) {
      this.read.push(name);
      return this.items.get(name) ?? null;
    }
    setItem(name: string, value: string) {
      if (this.full && name.startsWith("clawtrate.app-writes.")) throw new Error("Full");
      this.items.set(name, value);
    }
    removeItem(name: string) {
      this.items.delete(name);
    }
  }
  return new Storage();
}
type Store = ReturnType<typeof storageOf>;

/** A start of the app on `dir`: a page of its own, whose modules are there before the copy starts. */
async function launch(dir: string, store: Store = storageOf()) {
  vi.resetModules();
  vi.stubGlobal("Storage", store.constructor);
  vi.stubGlobal("localStorage", store);
  const modules = {
    ...(await import("../src/apps/open-apps.ts")),
    ...(await import("../src/unsent-here.ts")),
    ...(await import("../src/kept-drafts.ts")),
    ...(await import("../src/work/page-edits.ts")),
    ...(await import("../src/routines/kept.ts")),
    ...(await import("../src/bots/bot-forms.ts")),
    ...(await import("../src/cards/kept-answers.ts")),
    ...(await import("../src/quotes.ts")),
    ...(await import("../src/bots/Instructions.tsx")),
  };
  const { draftCopy } = await import("../src/draft-copy.ts");
  const { followStorageWrites } = await import("../src/storage-writes.ts");
  const listeners: ((state: DraftCopyState) => void)[] = [];
  const words = unsentWords(dir, (state) => {
    for (const listener of listeners) listener(state);
  });
  const host: DraftCopyHost = {
    draftCopy: () => words.copy(),
    draftsAre: (all) => words.replace(allDraftsOf(all)!),
    draftsChanged: (all, atOnce) => words.change(draftChangesOf(all)!, atOnce),
    onDraftCopyState(listener) {
      listeners.push(listener);
      return () => {};
    },
  };
  const page = draftCopy(host);
  followStorageWrites(() => {}, page.changed);
  await page.start();
  /** The app quits. */
  const quit = async () => {
    await Promise.resolve();
    words.now();
  };
  return { ...modules, store, quit };
}
type App = Awaited<ReturnType<typeof launch>>;

const HOME = "engine:e1|t1";
const PART = { id: 1, kind: "heading", label: "Title" } as const;
const note = (app: App, text: string) => app.addEdit("v1", PART, text, undefined, HOME);
const notes = (app: App) => app.editsOf("v1").map(({ text }) => text);

it("#6853: notes on a page come back from a lost storage, and a new one stands beside them", async () => {
  const dir = tempDir("kept-words-");
  const first = await launch(dir);
  note(first, "Shorter");
  await first.quit();
  const lost = await launch(dir);
  expect(notes(lost)).toEqual(["Shorter"]);
  note(lost, "Bolder");
  await lost.quit();
  expect(notes(await launch(dir, storageOf(lost.store.items)))).toEqual(["Shorter", "Bolder"]);
  expect(notes(await launch(dir))).toEqual(["Shorter", "Bolder"]);
});

it("#6853: an old storage's notes on a page don't come back over the later ones", async () => {
  const dir = tempDir("kept-words-");
  const first = await launch(dir);
  note(first, "Shorter");
  await first.quit();
  const old = storageOf(first.store.items);
  // Chromium ran on an empty storage in between.
  const between = await launch(dir);
  between.clearEdits("v1");
  note(between, "Bolder");
  await between.quit();
  const again = await launch(dir, old);
  // As each page does once it is drawn: it writes the notes down again.
  again.startVersion("v1");
  expect(notes(again)).toEqual(["Bolder"]);
  await again.quit();
  for (const store of [storageOf(again.store.items), storageOf()])
    expect(notes(await launch(dir, store))).toEqual(["Bolder"]);
});

it("#6698: a restored draft keeps the original file list when a file was added elsewhere", async () => {
  const dir = tempDir("routine-files-");
  const first = await launch(dir);
  const { daily } = await import("./schedule-harness.ts");
  const { draftOf } = await import("../src/routines/draft.ts");
  const { fieldsOf, changedFields } = await import("@clawtrate/core");
  const accepted = daily();
  const opening = draftOf(accepted, 0);
  const key = JSON.stringify(["e1", accepted.botId, "routine", accepted.id]);
  const left = {
    mode: { mode: "edit", routine: accepted } as const,
    opening,
    draft: { ...opening, name: "Edited" },
    original: fieldsOf(accepted),
    accepted,
    mine: null,
    save: { status: "idle" } as const,
  };
  expect(first.storeRoutine("e1", key, left)).toBeTruthy();
  await first.quit();
  const routine = daily({ fileIds: ["added"], lostFiles: 1 });
  const back = (await launch(dir)).readRoutineDraft("e1", key, { mode: "edit", routine });
  expect(changedFields(fieldsOf(back!.accepted!), fieldsOf(routine))).toEqual(["files"]);
  expect(back!.accepted!.lostFiles).toBeUndefined();
});

it("#7036: the second copy restores routine choices without a quit and drops the discarded form", async () => {
  const dir = tempDir("routine-copy-");
  const first = await launch(dir);
  const { newDraft } = await import("../src/routines/draft.ts");
  const mode = { mode: "new", botId: "wren" } as const;
  const key = JSON.stringify(["e1", "wren", "new-routine", "start"]);
  const opening = newDraft("wren", [], 0);
  const draft = { ...opening, name: "Beds", days: [1, 3], tz: "Europe/Rome" };
  const left = {
    ...{ mode, opening, draft, original: null, accepted: undefined, mine: null },
    save: { status: "idle" } as const,
  };
  expect(first.storeRoutine("e1", key, left)).toBeTruthy();
  // A form too large for storage leaves the last copy intact.
  expect(
    first.storeRoutine("e1", key, { ...left, draft: { ...draft, text: "x".repeat(1024 * 1024) } }),
  ).toBeUndefined();
  await Promise.resolve();
  const back = await launch(dir);
  expect(back.readRoutineDraft("e1", key, mode)?.draft).toEqual(draft);
  const name = "clawtrate.draft.engine:e1|routine-form|" + key;
  const damaged = back.store.items.get(name)!.replace("Beds", "Changed");
  back.store.items.set(name, damaged);
  expect(back.readRoutineDraft("e1", key, mode)).toBeNull();
  expect(back.store.items.get(name)).toBe(damaged);
  back.storeRoutine("e1", key, { ...left, draft: { ...draft, tz: "Unknown/Zone" } });
  expect(back.readRoutineDraft("e1", key, mode)).toBeNull();
  back.endRoutineDraft("e1", key);
  await Promise.resolve();
  expect((await launch(dir)).readRoutineDraft("e1", key, mode)).toBeNull();
});

it("#6853: a new bot's form, a question's answers and a quote's comment come back from a lost storage", async () => {
  const dir = tempDir("kept-words-");
  const place = { gatewayId: "e1", taskKey: "t1", sessionId: "s1" };
  const quote = { messageId: "m1", at: 0, text: "Left: tomatoes." };
  const isText = (value: unknown): value is string => typeof value === "string";
  type Answers = Record<string, string>;
  const answersOf = (app: App) =>
    app.keptAnswers<Answers>(
      "answers",
      (words) => Object.keys(words).length > 0,
      (value): value is Answers => app.recordOf(value, isText),
    );
  const form = { id: "f1", name: "Wren", job: "Checks notes.", request: "Say hello" };
  const first = await launch(dir);
  first.saveForm("e1", form);
  answersOf(first).set(`${HOME}|q1`, { day: "Tuesday" });
  answersOf(first).set(`${HOME}|q2`, { code: "A made-up code" }, true);
  first.keepQuoteComment(place, quote, "And the beans?");
  await first.quit();

  const lost = await launch(dir);
  expect(lost.takeForm("e1")).toMatchObject(form);
  expect(answersOf(lost).get(`${HOME}|q1`)).toEqual({ day: "Tuesday" });
  expect(answersOf(lost).get(`${HOME}|q2`)).toBeUndefined();
  expect(lost.quoteComment(place, quote)).toBe("And the beans?");
  // Made, answered and cleared, none is there for the next start.
  lost.endForm("e1", "f1");
  answersOf(lost).delete(`${HOME}|q1`);
  lost.keepQuoteComment(place, quote, "");
  await lost.quit();
  const next = await launch(dir);
  expect([next.takeForm("e1"), answersOf(next).get(`${HOME}|q1`)]).toEqual([null, undefined]);
  expect(next.quoteComment(place, quote)).toBe("");
});

it("#6853: changes to a bot's instructions come back from a lost storage, for its own engine and file", async () => {
  const dir = tempDir("kept-words-");
  const base = { name: "AGENTS.md", text: "Check the notes." };
  const typed = JSON.stringify({ "AGENTS.md": { text: "Check the notes twice.", base } });
  const first = await launch(dir);
  // As the page in Settings writes it (`Instructions.tsx`), which is drawn for that.
  localStorage.setItem("clawtrate.instructions-draft.e1\nwren", typed);
  await first.quit();
  const lost = await launch(dir);
  expect(lost.store.items.get("clawtrate.instructions-draft.e1\nwren")).toBe(typed);
  expect(lost.hasUnsaved("e1", "wren", "AGENTS.md")).toBe(true);
  expect(lost.hasUnsaved("e1", "wren", "SOUL.md")).toBe(false);
  expect(lost.hasUnsaved("e2", "wren")).toBe(false);
  // The bot is deleted, and what was typed for it goes.
  lost.forgetInstructions("e1", "wren");
  await lost.quit();
  expect((await launch(dir)).hasUnsaved("e1", "wren")).toBe(false);
});

it("#6853: no part of the app reads what was typed as it loads, before the copy could give it back", async () => {
  vi.resetModules();
  const { isCopiedDraft } = await import("@clawtrate/core");
  const store = storageOf([["clawtrate.draft.kept/engine:e1|t1|page-edits", "1 []"]]);
  vi.stubGlobal("Storage", store.constructor);
  vi.stubGlobal("localStorage", store);
  await import("../src/index.ts");
  expect(store.read.filter((name) => name === "every name" || isCopiedDraft(name))).toEqual([]);
});

it("#7926: two messages are there again after the app ended as they joined, also from the second copy", async () => {
  const [from, to] = ["engine:e1|agent:wren:main", "engine:e1|t1"];
  const both = (app: App) => [app.keptDraft(from), app.keptDraft(to)];
  for (const isLost of [false, true]) {
    const dir = tempDir("kept-words-");
    const first = await launch(dir);
    first.writeEntry(from, "Water the beds", false, "", null);
    first.writeEntry(to, "Pick the beans", false, "", null);
    expect(first.beginJoin(from, to)).toBe(true);
    first.store.removeItem(`clawtrate.draft-entry.${from}`);
    await first.quit();
    // The storage may be lost then too: the copy has the same, and is right again after this start.
    const next = await launch(dir, isLost ? undefined : first.store);
    expect(both(next)).toEqual(["Water the beds", "Pick the beans"]);
    await next.quit();
    const last = await launch(dir);
    expect(both(last)).toEqual(["Water the beds", "Pick the beans"]);
    expect([...last.store.items.keys()].join()).not.toContain("joining");
    await last.quit();
  }
});

it("#7926: a join that an old storage never finished changes nothing that the second copy brings back", async () => {
  const dir = tempDir("kept-words-");
  const [from, to] = ["engine:e1|agent:wren:main", "engine:e1|t1"];
  const first = await launch(dir);
  first.writeEntry(to, "Pick the beans", false, "", null);
  await first.quit();
  const was = [[`clawtrate.draft-entry.${to}`, "null\nDig the path"]];
  const old = storageOf([
    ["clawtrate.draft-copy-id", "old"],
    [`clawtrate.draft-joining.${to}`, JSON.stringify({ from, was })],
  ]);
  const next = await launch(dir, old);
  expect(next.keptDraft(to)).toBe("Pick the beans");
  expect([...old.items.keys()].join()).not.toContain("joining");
  await next.quit();
});

const gym = (gatewayId: string | null, present = true) =>
  ({
    connection: { gatewayId, status: gatewayId ? "connected" : "reconnecting", target: 1 },
    apps: present ? [{ id: "gym", changed: 0 }] : [],
  }) as unknown as ClawtrateState;

const set = { n: 1, ops: [{ op: "add", collection: "sets", values: { reps: 5 } }] };
const settled = () => new Promise((resolve) => setTimeout(resolve));

function tracker(page = false) {
  const sent: BridgeCommand[] = [];
  const records: AppOp[] = [];
  const bridge = {
    getState: () => gym(null),
    subscribe: () => () => {},
    async invoke(command: BridgeCommand) {
      switch (command.type) {
        case "readApp":
          return page ? { values: [] } : {};
        case "readAppRecords":
        case "readAppChanges":
          return {
            records: records.map((op) => ({ ...op, updatedBy: { kind: "person" } })),
            removed: [],
            next: null,
            changed: records.length,
          };
        case "writeApp":
          sent.push(command);
          if (here.refuse) return { outcome: "refused", why: "Changed elsewhere." };
          records.push(...command.ops);
          return { outcome: "taken" };
        case "setAppValues":
          sent.push(command);
          return { outcome: "taken" };
      }
    },
  } as unknown as ClawtrateBridge;
  const here = {
    sent,
    records,
    refuse: false,
    async open(app: App) {
      return (await app.openApp(bridge, "e1", "gym", 1, false)).session;
    },
  };
  return here;
}

for (const arrived of [false, true])
  it(`#6940: a waiting entry saves once on its own engine and stays gone (already there: ${arrived})`, async () => {
    const dir = tempDir("app-writes-");
    const here = tracker();
    const first = await launch(dir);
    (await here.open(first)).open(() => {}).receive({ appWrite: set });
    await first.quit();
    const [key, raw] = [...first.store.items].find(([name]) =>
      name.startsWith("clawtrate.app-writes."),
    )!;
    const entry = JSON.parse(raw);
    if (arrived) here.records.push(...entry.change.ops);
    const lost = await launch(dir);
    expect(lost.pendingAppWrites("e2", "gym")).toBe(0);
    expect(lost.store.getItem(key)).toBe(raw);
    const session = await here.open(lost);
    expect(session.state).toMatchObject({ connected: false, unsaved: 1, why: null });
    session.follow(gym("e2"));
    await settled();
    expect(here.sent).toEqual([]);
    session.follow(gym("e1"));
    await settled();
    expect(here.sent).toMatchObject(
      arrived ? [] : [{ type: "writeApp", writeId: entry.id, ops: set.ops }],
    );
    expect(here.records).toHaveLength(1);
    expect(session.state.pending).toBe(0);
    expect((await launch(dir)).pendingAppWrites("e1", "gym")).toBe(0);
  });

it("#6940: a refusal replaces the waiting copy at once and stays until discarded", async () => {
  const dir = tempDir("app-writes-");
  const here = tracker();
  here.refuse = true;
  const first = await launch(dir);
  const session = await here.open(first);
  session.open(() => {}).receive({ appWrite: set });
  await settled();
  session.follow(gym("e1"));
  await settled();
  expect(here.sent).toHaveLength(1);
  const again = await here.open(await launch(dir));
  again.follow(gym("e1"));
  await settled();
  expect(again.state).toMatchObject({ unsaved: 1, why: "Changed elsewhere." });
  expect(here.sent).toHaveLength(1);
  again.discard();
  expect((await launch(dir)).pendingAppWrites("e1", "gym")).toBe(0);
});

it("#6940: settings wait while an app is deleted and follow it back after Undo", async () => {
  const dir = tempDir("app-writes-");
  const here = tracker(true);
  const first = await launch(dir);
  const kept = [["units", "kg"]];
  (await here.open(first)).open(() => {}).receive({ kept });
  await first.quit();
  const lost = await launch(dir);
  const session = await here.open(lost);
  session.follow(gym("e1", false));
  expect(session.state.status).toBe("closed");
  expect(here.sent).toEqual([]);
  const again = await here.open(lost);
  expect(again.values()).toEqual(kept);
  again.follow(gym("e1"));
  await settled();
  expect(here.sent).toMatchObject([{ type: "setAppValues", was: [], set: kept }]);
  expect((await launch(dir)).pendingAppWrites("e1", "gym")).toBe(0);
});

it("#7301: the disk alone carries a waiting entry through two starts with the same full storage", async () => {
  const dir = tempDir("app-writes-");
  const here = tracker();
  const first = await launch(dir);
  first.store.full = true;
  const sent: [boolean | number, number][] = [];
  const stop = first.followUnsent((held, _keys, lost) => sent.push([held, lost]));
  (await here.open(first)).open(() => {}).receive({ appWrite: set });
  expect(sent.at(-1)).toEqual([true, 1]);
  await first.quit();
  expect(sent.at(-1)).toEqual([false, 0]);
  stop();
  const full = storageOf(first.store.items);
  full.full = true;
  expect([...full.items.keys()].some((name) => name.startsWith("clawtrate.app-writes."))).toBe(
    false,
  );
  const again = await launch(dir, full);
  expect(again.pendingAppWrites("e1", "gym")).toBe(1);
  expect(again.pendingAppWrites("e2", "gym")).toBe(0);
  await again.quit();
  const last = await launch(dir, storageOf(full.items));
  const session = await here.open(last);
  session.follow(gym("e1"));
  await settled();
  expect(here.sent).toMatchObject([{ type: "writeApp", ops: set.ops }]);
  await last.quit();
  expect((await launch(dir)).pendingAppWrites("e1", "gym")).toBe(0);
});

it("#7301: a start that finds the copy as it should be still knows that the entry only it has is safe", async () => {
  const dir = tempDir("app-writes-");
  const first = await launch(dir);
  first.store.full = true;
  (await tracker().open(first)).open(() => {}).receive({ appWrite: set });
  await first.quit();
  const before = statSync(join(dir, "words"));
  const full = storageOf(first.store.items);
  full.full = true;
  const again = await launch(dir, full);
  const sent: [boolean | number, number][] = [];
  again.followUnsent((held, _keys, lost) => sent.push([held, lost]))();
  expect(again.pendingAppWrites("e1", "gym")).toBe(1);
  expect(sent.at(-1)).toEqual([false, 0]);
  // #7268: nothing was written again for it.
  expect(statSync(join(dir, "words")).ino).toBe(before.ino);
});

for (const since of [null, "dark"])
  it(`#7301 #6863: an entry only the copy has comes back to a lost storage with no room for it, beside the theme (chosen since: ${since})`, async () => {
    const dir = tempDir("app-writes-");
    const first = await launch(dir);
    first.store.full = true;
    localStorage.setItem("clawtrate.theme", "light");
    (await tracker().open(first)).open(() => {}).receive({ appWrite: set });
    await first.quit();
    const lost = storageOf(since ? [["clawtrate.theme", since]] : []);
    lost.full = true;
    const again = await launch(dir, lost);
    expect(again.pendingAppWrites("e1", "gym")).toBe(1);
    expect(lost.items.get("clawtrate.theme")).toBe(since ?? "light");
    await again.quit();
    const copy = await unsentWords(dir, () => {}).copy();
    expect(copy?.only).toHaveLength(1);
    expect(copy?.drafts).toContainEqual(["clawtrate.theme", since ?? "light"]);
  });

for (const how of ["saved", "discarded"])
  it(`#7301 #6863: an entry ${how} while the disk is full isn't sent again, and drafts nobody saw stay`, async () => {
    const dir = tempDir("app-writes-");
    const first = await launch(dir);
    first.store.setItem("clawtrate.draft.engine:e1|t2", "Never seen");
    first.store.full = true;
    (await tracker().open(first)).open(() => {}).receive({ appWrite: set });
    await first.quit();
    // The storage was lost, and words were typed in the new one before the copy could be read.
    disk.full = true;
    const next = await launch(dir, storageOf([["clawtrate.draft.engine:e1|t1", "More"]]));
    const here = tracker();
    here.refuse = how === "discarded";
    const session = await here.open(next);
    session.follow(gym("e1"));
    await settled();
    expect(here.sent).toHaveLength(1);
    if (here.refuse) session.discard();
    await settled();
    const again = await launch(dir, storageOf(next.store.items));
    expect(again.pendingAppWrites("e1", "gym")).toBe(0);
    const files = readdirSync(dir).map((name) => readFileSync(join(dir, name), "utf8"));
    expect(files.some((text) => text.includes("Never seen"))).toBe(true);
    disk.full = false;
    await Promise.all([next.quit(), again.quit()]);
  });

for (const room of ["disk", "browser"])
  it(`#7301: Quit and updates wait until the ${room} has room, then the entry comes back once`, async () => {
    const dir = tempDir("app-writes-");
    const here = tracker();
    const first = await launch(dir);
    vi.useFakeTimers();
    const sent: [boolean | number, number][] = [];
    const stop = first.followUnsent((held, _keys, lost) => sent.push([held, lost]));
    const session = await here.open(first);
    first.store.full = disk.full = true;
    session.open(() => {}).receive({ appWrite: set });
    await Promise.resolve();
    expect(sent.at(-1)).toEqual([true, 1]);
    if (room === "disk") disk.full = false;
    else first.store.full = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent.at(-1)).toEqual([false, 0]);
    expect(here.sent).toEqual([]);
    stop();
    await first.quit();
    vi.useRealTimers();
    disk.full = false;
    const again = await launch(dir, storageOf(first.store.items));
    (await here.open(again)).follow(gym("e1"));
    await settled();
    expect(here.sent).toHaveLength(1);
    expect(again.pendingAppWrites("e1", "gym")).toBe(0);
  });

for (const action of ["discard", "purge", "remove computer"])
  it(`#7301: ${action} clears an entry held only by the disk`, async () => {
    const dir = tempDir("app-writes-");
    const first = await launch(dir);
    first.store.full = true;
    const session = await tracker().open(first);
    session.open(() => {}).receive({ appWrite: set });
    await Promise.resolve();
    expect((await unsentWords(dir, () => {}).copy())?.only).toHaveLength(1);
    if (action === "discard") session.discard();
    else first.forgetAppWrites("e1", action === "purge" ? "gym" : undefined);
    await first.quit();
    expect((await launch(dir)).pendingAppWrites("e1", "gym")).toBe(0);
  });

it("#7301: a retry that reached both stores before a restart still sends one entry", async () => {
  const dir = tempDir("app-writes-");
  const first = await launch(dir);
  const here = tracker();
  first.store.full = true;
  (await here.open(first)).open(() => {}).receive({ appWrite: set });
  await first.quit();
  const copy = await unsentWords(dir, () => {}).copy();
  const [name, value] = copy!.drafts.find(([key]) => key.startsWith("clawtrate.app-writes."))!;
  const browser = storageOf(first.store.items);
  browser.setItem(name, value);
  const again = await launch(dir, browser);
  expect(again.pendingAppWrites("e1", "gym")).toBe(1);
  (await here.open(again)).follow(gym("e1"));
  await settled();
  expect(here.sent).toMatchObject([{ type: "writeApp", writeId: JSON.parse(value).id }]);
  await again.quit();
  expect((await launch(dir)).pendingAppWrites("e1", "gym")).toBe(0);
});

it("#7301: losing the file on a full disk warns again for the entry still waiting", async () => {
  const dir = tempDir("app-writes-");
  const first = await launch(dir);
  vi.useFakeTimers();
  first.store.full = true;
  const session = await tracker().open(first);
  const lost: number[] = [];
  const stop = first.followUnsent((_, _keys, count) => lost.push(count));
  note(first, "Shorter");
  session.open(() => {}).receive({ appWrite: set });
  await Promise.resolve();
  expect(lost.at(-1)).toBe(0);
  disk.full = true;
  first.clearEdits("v1");
  await Promise.resolve();
  expect(lost.at(-1)).toBe(1);
  disk.full = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(lost.at(-1)).toBe(0);
  stop();
});

it("#7301: a full disk at the next start leaves the only readable entry in place", async () => {
  const dir = tempDir("app-writes-");
  const first = await launch(dir);
  first.store.full = true;
  (await tracker().open(first)).open(() => {}).receive({ appWrite: set });
  await first.quit();
  const browser = storageOf([["clawtrate.draft.engine:e1|t1", "More"]]);
  browser.full = true;
  disk.full = true;
  vi.useFakeTimers();
  const second = await launch(dir, browser);
  expect(second.pendingAppWrites("e1", "gym")).toBe(1);
  await second.quit();
  disk.full = false;
  const last = await launch(dir, storageOf(browser.items));
  expect(last.pendingAppWrites("e1", "gym")).toBe(1);
});

for (const discard of [true, false])
  it(`#7301: the disk's refusal replaces only the older queued entry (discarded elsewhere: ${discard})`, async () => {
    const dir = tempDir("app-writes-");
    const first = await launch(dir);
    const here = tracker();
    const session = await here.open(first);
    session.open(() => {}).receive({ appWrite: set });
    await Promise.resolve();
    const [name, raw] = [...first.store.items].find(([key]) =>
      key.startsWith("clawtrate.app-writes."),
    )!;
    first.store.full = here.refuse = true;
    session.follow(gym("e1"));
    await settled();
    expect(session.state.why).toBe("Changed elsewhere.");
    expect(first.store.getItem(name)).toBe(raw);
    await first.quit();
    const browser = storageOf(first.store.items);
    if (discard) browser.removeItem(name);
    browser.full = true;
    const again = await launch(dir, browser);
    here.refuse = false;
    const restored = await here.open(again);
    restored.follow(gym("e1"));
    await settled();
    expect(here.sent).toHaveLength(1);
    expect(restored.state.why).toBe(discard ? null : "Changed elsewhere.");
    expect(restored.state.pending).toBe(discard ? 0 : 1);
  });
