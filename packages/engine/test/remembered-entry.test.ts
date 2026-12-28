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
  editItem,
  forget,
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
      const { id: item_, revision } = item(from, scope);
      return editItem(place(), id, item_, to, ++at, revision);
    },
    remove: (text: string) => {
      const { id: item_, revision } = item(text);
      return removeItem(place(), id, item_, revision!, ++at);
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
});
