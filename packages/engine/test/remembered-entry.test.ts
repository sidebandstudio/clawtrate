// Which item a bot's `remember` saved (#6687): kept by the call's work item under an id of the item's
// own, which every edit, Forget and Undo carries, and never found by the item's words. Each check
// makes its calls with the bot's real tools, on a real record and files. Every text is invented.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot } from "../src/bots/index.ts";
import {
  addItem,
  changeItem,
  editItem,
  forget,
  itemSource,
  keepRemembered,
  listMemory,
  placeChange,
  putItemBack,
  remember,
  rememberedEntry,
  removeItem,
  replace,
  restore,
  revert,
  seeMemory,
  watchMemory,
  type Listed,
  type MemoryPlace,
} from "../src/memory/index.ts";
import type { MemoryScope, MemorySource } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";

const AMBER = "The parcel ribbon is amber.";
const BLUE = "The parcel ribbon is blue.";
const TURN = "turn-1";

/** A bot with one chat whose turn made the calls `remember` tells, each a finished work item. */
function setUp() {
  const home = tempDir("remembered-entry-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  const path = recordPath();
  const { id } = createBot(botsRoot, { name: "Planner", job: "Plans.", agent: "codex" });
  const taskId = "task-1";
  let ids = 0;
  // The first new id is the task's.
  let record = testRecord(path, { newId: () => (ids++ === 0 ? taskId : `id-${ids}`) });
  const sql = (text: string, ...values: (string | number | null)[]) => {
    // The work item alone, with no turn behind it.
    const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
    db.prepare(text).run(...values);
    db.close();
  };
  sql(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES (?, 'Planner', 'null', 'codex', 'full', 0, 'ready')`,
    id,
  );
  record.commit({ id: "create", kind: "task.create", payload: { botId: id }, at: 1 });
  const place = (): MemoryPlace => ({ record, botsRoot, profile: join(home, "profile") });
  const source: MemorySource = { by: "bot", botId: id, taskId, turnId: TURN };
  let at = 1000;
  /** The bot saves `text`, in the call of work item `row`. */
  const saves = (row: string, text: string, scope: MemoryScope = "bot", placed = true) => {
    const entryId = `entry-${row}`;
    const saved = remember(place(), id, taskId, scope, text, source, ++at, entryId);
    expect(saved.existed).toBe(false);
    sql(
      `INSERT INTO items (id, turn_id, task_id, kind, status, title, detail_json, ordinal, engine_tool, engine_title)
       VALUES (?, ?, ?, 'tool_call', 'completed', 'remember', 'null', ?, 'remember', ?)`,
      ...[row, TURN, taskId, at, saved.text],
    );
    if (placed)
      keepRemembered(
        place(),
        { botId: id, taskId, turnId: TURN, itemId: row },
        scope,
        entryId,
        text,
      );
  };
  const file = join(botsRoot, id, "MEMORY.md");
  const item = (text: string, scope?: MemoryScope) =>
    listMemory(place(), id).items.find(
      (each) => each.text === text && (scope === undefined || each.scope === scope),
    )!;
  return {
    id,
    taskId,
    place,
    source,
    saves,
    sql,
    file,
    item,
    read: () => readFileSync(file, "utf8"),
    now: () => ++at,
    of: (row: string, from: MemoryPlace = place()) => rememberedEntry(from, id, TURN, row),
    edit: (from: string, to: string, scope?: MemoryScope) => {
      const { id: item_, ...listed } = item(from, scope);
      return editItem(place(), id, item_, to, ++at, listed as Listed);
    },
    remove: (text: string) => {
      const { id: item_, ...listed } = item(text);
      return removeItem(place(), id, item_, listed as Listed, ++at);
    },
    restart: () => {
      record.close();
      record = testRecord(path);
    },
    metas: () => {
      const db = new DatabaseSync(path);
      const rows = db.prepare("SELECT key FROM meta WHERE key LIKE 'remembered:%'").all();
      db.close();
      return rows.length;
    },
  };
}

describe("#6687: the item one call of remember saved", () => {
  it("#6687: is followed through the person's edits and a restart, not to the same words elsewhere", () => {
    const e = setUp();
    e.saves("amber", AMBER);
    expect(e.of("amber")).toEqual({ state: "here", entry: e.item(AMBER) });
    e.edit(AMBER, BLUE);
    addItem(e.place(), e.id, "personal", AMBER, undefined, e.now());
    addItem(e.place(), e.id, "bot", AMBER, undefined, e.now());
    e.restart();
    expect(e.of("amber")).toEqual({
      state: "here",
      changed: true,
      entry: expect.objectContaining({ text: BLUE, scope: "bot", source: { by: "person" } }),
    });
    // Edited back to its first words, it is still the one.
    e.edit(AMBER, "Something else.", "bot");
    e.edit(BLUE, AMBER);
    expect(e.of("amber")).toEqual({ state: "here", entry: e.item(AMBER, "bot") });
    // Saved again from a reference it is the person's, and still that item.
    const from = { kind: "passage" } as const;
    addItem(e.place(), e.id, "bot", AMBER, undefined, e.now(), from);
    expect(e.of("amber")).toMatchObject({ entry: { source: { by: "person", from } } });
  });

  it("#6687: is followed through the bot's correction and its Undo, its Forget and its Undo, and the person's", () => {
    const e = setUp();
    writeFileSync(e.file, "- First.\n");
    e.saves("amber", AMBER);
    addItem(e.place(), e.id, "bot", "Last.", undefined, e.now());
    const before = e.read();
    const done = replace(e.place(), e.id, e.taskId, "bot", AMBER, BLUE, e.source, e.now());
    placeChange(e.place(), e.id, done!.id!, "fix");
    expect(e.of("amber")).toMatchObject({ state: "here", changed: true, entry: { text: BLUE } });
    revert(e.place(), e.id, { turnId: TURN, itemId: "fix", title: BLUE }, e.now());
    expect(e.of("amber")).toEqual({ state: "here", entry: e.item(AMBER) });
    forget(e.place(), e.id, e.taskId, "bot", AMBER, e.source, e.now());
    expect(e.of("amber")).toEqual({ state: "gone" });
    restore(e.place(), e.id, TURN, AMBER);
    expect(e.of("amber")).toMatchObject({ state: "here", entry: { text: AMBER } });
    const { undo, text } = e.remove(AMBER);
    expect(e.of("amber")).toEqual({ state: "gone" });
    putItemBack(e.place(), e.id, undo, text);
    expect(e.of("amber")).toMatchObject({ state: "here", entry: { source: e.source } });
    expect(e.read()).toBe(before);
  });

  it("#6687: is gone once removed, also when the same words are saved there again, by a call of its own", () => {
    const e = setUp();
    e.saves("first", AMBER);
    e.remove(AMBER);
    e.saves("second", AMBER);
    expect(e.of("first")).toEqual({ state: "gone" });
    expect(e.of("second")).toEqual({ state: "here", entry: e.item(AMBER) });
  });

  it("#6687: a correction into another item leaves the old one gone, and its Undo brings it back", () => {
    const e = setUp();
    e.saves("amber", AMBER);
    e.saves("blue", BLUE);
    const done = replace(e.place(), e.id, e.taskId, "bot", AMBER, BLUE, e.source, e.now());
    placeChange(e.place(), e.id, done!.id!, "fix");
    expect([e.of("amber").state, e.of("blue").state]).toEqual(["gone", "here"]);
    revert(e.place(), e.id, { turnId: TURN, itemId: "fix", title: BLUE }, e.now());
    expect(e.of("amber")).toMatchObject({ state: "here", entry: { text: AMBER } });
  });

  it("#6687: can't be told once two read the same or its line was reworded in the file, nor for a call from before ids", () => {
    const e = setUp();
    e.saves("old", "From before.", "bot", false);
    expect(e.of("old")).toEqual({ state: "unknown" });
    e.saves("twin", "[Hall](https://example.com/a)");
    writeFileSync(e.file, `${e.read()}- [Hall](https://example.com/b)\n`);
    expect(e.of("twin")).toEqual({ state: "unknown" });
    // The other one left alone is never taken for it.
    writeFileSync(e.file, "- [Hall](https://example.com/b)\n");
    expect(e.of("twin")).toEqual({ state: "unknown" });
    e.saves("reworded", AMBER);
    writeFileSync(e.file, `- ${BLUE}\n`);
    expect(e.of("reworded")).toEqual({ state: "unknown" });
    e.saves("deleted", AMBER);
    writeFileSync(e.file, `- ${BLUE}\n`);
    expect(e.of("deleted")).toEqual({ state: "gone" });
    // Nor for no call of remember, or a file that can't be read.
    expect(e.of("never")).toEqual({ state: "unknown" });
    e.saves("shut", AMBER);
    writeFileSync(e.file, "x".repeat(2_000_000));
    expect(e.of("shut")).toEqual({ state: "unknown" });
  });

  it("#6687: one in the profile says nothing to a device the profile is shut from", () => {
    const e = setUp();
    e.saves("yours", AMBER, "personal");
    const { profile, ...rest } = e.place();
    const shut = { ...rest, shutProfile: profile! };
    expect(e.of("yours")).toMatchObject({ state: "here", entry: { scope: "personal" } });
    expect(e.of("yours", shut)).toEqual({ state: "unknown" });
    e.remove(AMBER);
    expect(e.of("yours", shut)).toEqual({ state: "unknown" });
  });

  it("#6687: a deleted chat's calls are forgotten with its notes", () => {
    const e = setUp();
    watchMemory(e.place(), () => 1);
    e.saves("note", AMBER, "task");
    e.saves("own", BLUE);
    expect(e.of("note")).toMatchObject({ state: "here", entry: { taskId: e.taskId } });
    expect(e.metas()).toBe(2);
    e.place().record.commit({
      id: "delete",
      kind: "task.delete",
      payload: { taskId: e.taskId },
      at: 9,
    });
    expect(e.metas()).toBe(0);
    expect(existsSync(e.file)).toBe(true);
    seeMemory(e.place(), e.id);
    expect(e.item(BLUE)).toBeDefined();
  });

  it.each(["bot", "personal"] as const)(
    "#6687: words saved again in an item's place are another item, which no request for the first one changes, in %s",
    (scope) => {
      const e = setUp();
      e.saves("amber", AMBER, scope);
      const first = e.item(AMBER);
      const listed = { revision: first.revision!, entryId: first.entryId };
      e.remove(AMBER);
      addItem(e.place(), e.id, scope, AMBER, undefined, e.now());
      const second = e.item(AMBER);
      expect(second).toMatchObject({ text: AMBER, source: { by: "person" } });
      expect(second.entryId).not.toBe(first.entryId);
      const { id } = first;
      const changed = "that memory changed since it was listed";
      // With its id, with the version alone as an app from before sends, and with neither.
      for (const as of [listed, { revision: listed.revision }]) {
        expect(() => removeItem(e.place(), e.id, id, as, e.now())).toThrow(changed);
        expect(() => editItem(e.place(), e.id, id, BLUE, e.now(), as)).toThrow(changed);
        expect(() => itemSource(e.place(), e.id, id, as)).toThrow(changed);
      }
      for (const text of [null, BLUE])
        expect(() => changeItem(e.place(), e.id, id, text, e.now())).toThrow(changed);
      // Nor by the first one's id beside the second one's version.
      const mixed = { revision: second.revision!, entryId: first.entryId };
      expect(() => removeItem(e.place(), e.id, second.id, mixed, e.now())).toThrow(changed);
      expect(e.item(AMBER)).toEqual(second);
      e.remove(AMBER);
      expect(e.item(AMBER)).toBeUndefined();
    },
  );

  it("#6687: an item from before ids gets one as it is listed, and keeps it", () => {
    const e = setUp();
    writeFileSync(e.file, `- ${AMBER}\n`);
    e.item(AMBER);
    e.sql("UPDATE memory_items SET source_json = NULL");
    const listed = e.item(AMBER);
    expect(listed).toMatchObject({ entryId: expect.any(String), source: { by: "earlier" } });
    expect(e.item(AMBER)).toEqual(listed);
    e.restart();
    expect(e.item(AMBER)).toEqual(listed);
    e.edit(AMBER, BLUE);
    expect(e.item(BLUE).entryId).toBe(listed.entryId);
  });

  it("#6687: the bot's tools leave what somebody else saved since its turn began, and change what it was given or saved itself", () => {
    const e = setUp();
    watchMemory(e.place(), () => 1);
    writeFileSync(e.file, `- ${AMBER}\n- Given.\n`);
    const bot = (text: string, to?: string) =>
      to === undefined
        ? forget(e.place(), e.id, e.taskId, "bot", text, e.source, e.now())
        : replace(e.place(), e.id, e.taskId, "bot", text, to, e.source, e.now());
    // As a turn begins.
    seeMemory(e.place(), e.id, e.taskId);
    e.remove(AMBER);
    addItem(e.place(), e.id, "bot", AMBER, undefined, e.now());
    const file = e.read();
    expect(() => bot(AMBER)).toThrow("saved by someone else after this run began");
    expect(() => bot(AMBER, BLUE)).toThrow("saved by someone else after this run began");
    expect(e.read()).toBe(file);
    expect(existsSync(join(e.file, "..", "archive", "memory.md"))).toBe(false);
    // What it was given, though the person edited it there and back, and what it saved itself.
    e.edit("Given.", "Given, edited.");
    e.edit("Given, edited.", "Given.");
    expect(bot("Given.", "Given, corrected.")).toMatchObject({ text: "Given, corrected." });
    expect(bot("Given, corrected.")).toMatchObject({ text: "Given, corrected." });
    e.saves("own", BLUE);
    expect(bot(BLUE)).toMatchObject({ text: BLUE });
    // Its next turn is given the one there now.
    seeMemory(e.place(), e.id, e.taskId);
    expect(bot(AMBER)).toMatchObject({ text: AMBER });
  });
});
