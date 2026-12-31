import type * as nodeFs from "node:fs";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { engineRowTitle } from "../../core/src/runs.ts";
import type * as Bots from "../src/bots/index.ts";
import {
  createBot,
  turnText,
  TURN_MEMORY_MAX_BYTES,
  TURN_MEMORY_SHARE_BYTES,
  writeBotFile,
} from "../src/bots/index.ts";
import { EVENT_RETENTION_MS } from "../src/log.ts";
import {
  addItem,
  changeItem,
  editItem,
  forget,
  landedNotes,
  listMemory,
  memoryChange,
  placeChange,
  remember,
  replace,
  restore,
  revert,
  rowTitle,
  seeMemory,
  watchMemory,
  writtenByPerson,
} from "../src/memory/index.ts";
import { BOT_FILE_MAX_BYTES, type MemorySource } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { checkEditedNotes } from "./memory-home.ts";

/** A program holding a notes file open can keep the system from removing it. */
const held = vi.hoisted(() => ({ path: undefined as string | undefined }));
vi.mock("node:fs", async (actual) => {
  const fs = await actual<typeof nodeFs>();
  return {
    ...fs,
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
      if (args[0] === held.path) throw Object.assign(new Error("File in use"), { code: "EBUSY" });
      return fs.rmSync(...args);
    },
  };
});

/** Runs just before each write of a bot's file, by its name: how a test changes a file meanwhile. */
const writing = vi.hoisted(() => ({ before: undefined as ((name: string) => void) | undefined }));
/** The bot's file that can't be read for now, by its name. */
const unread = vi.hoisted(() => ({ name: undefined as string | undefined }));
vi.mock("../src/bots/index.ts", async (actual) => {
  const real = await actual<typeof Bots>();
  return {
    ...real,
    readBotFile: (...args: Parameters<typeof real.readBotFile>) => {
      if (args[2] === unread.name) throw Object.assign(new Error("File in use"), { code: "EBUSY" });
      return real.readBotFile(...args);
    },
    writeBotFile: (...args: Parameters<typeof real.writeBotFile>) => {
      writing.before?.(args[2]);
      return real.writeBotFile(...args);
    },
  };
});

const TASK = "task-1";
const PLANNER: MemorySource = { by: "bot", botId: "planner", taskId: TASK, turnId: "turn-1" };

/** A record, a bot's folder with its bot and task `TASK` in the record, and a profile folder. */
function setUp() {
  const home = tempDir("memory-home-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  const path = recordPath();
  let ids = 0;
  // The first new id is the task's.
  const record = testRecord(path, { newId: () => (ids++ === 0 ? TASK : `id-${ids}`) });
  const { id } = createBot(botsRoot, {
    name: "Planner",
    job: "Plans the week.",
    agent: "codex",
    at: 0,
  });
  const db = new DatabaseSync(path);
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES (?, 'Planner', 'null', 'codex', 'full', 0, 'ready')`,
  ).run(id);
  db.close();
  record.commit({ id: "create", kind: "task.create", payload: { botId: id }, at: 1 });
  const place = { record, botsRoot, profile: join(home, "profile") };
  return { place, record, botsRoot, id, home, path };
}

const items = (place: ReturnType<typeof setUp>["place"], id: string) =>
  listMemory(place, id).items.map(({ scope, text, source }) => ({ scope, text, source }));

describe("memory provenance", () => {
  it("#3546: keeps who saved each item while it stays, and finds what was there before as earlier", () => {
    const { record } = setUp();
    const rows = record.memoryRows();
    // The first look at a file: whatever it holds was there before anyone recorded it.
    rows.seen("bot/a/MEMORY.md", "- Likes tea.\n", 1000, { source: PLANNER, at: 5000 });
    expect([...rows.kept("bot/a/MEMORY.md")]).toEqual([
      ["Likes tea.", { source: { by: "earlier" }, updatedAt: 1000, entryId: expect.any(String) }],
    ]);
    // A new item is its saver's; the one there keeps its own.
    rows.seen("bot/a/MEMORY.md", "- Likes tea.\n- Runs on Fridays.\n", 2000, {
      source: PLANNER,
      at: 6000,
    });
    // An item changed is a new item, the old one gone; with no saver, it is earlier.
    rows.seen("bot/a/MEMORY.md", "- Likes green tea.\n- Runs on Fridays.\n", 3000);
    expect(Object.fromEntries(rows.kept("bot/a/MEMORY.md"))).toMatchObject({
      "Likes green tea.": { source: { by: "earlier" }, updatedAt: 3000 },
      "Runs on Fridays.": { source: PLANNER, updatedAt: 6000 },
    });
    // Unchanged: nothing moves, whoever looks.
    rows.seen("bot/a/MEMORY.md", "- Likes green tea.\n- Runs on Fridays.\n", 9000, {
      source: { by: "person" },
      at: 9000,
    });
    expect(rows.kept("bot/a/MEMORY.md").get("Runs on Fridays.")?.updatedAt).toBe(6000);
    rows.forget("bot/a/");
    expect(rows.kept("bot/a/MEMORY.md").size).toBe(0);
  });

  it("#8563: a note with a § line of its own in a fenced block stays one, and is no change on each look", () => {
    const { record } = setUp();
    const rows = record.memoryRows();
    const note = "```\nfirst\n§\nsecond\n```\n";
    rows.seen("bot/a/MEMORY.md", note, 1000);
    const kept = [...rows.kept("bot/a/MEMORY.md")];
    expect(kept).toHaveLength(1);
    let changes = 0;
    record.onFilesChanged(() => changes++);
    rows.seen("bot/a/MEMORY.md", note, 1000);
    rows.seen("bot/a/MEMORY.md", note, 1000);
    expect(changes).toBe(0);
    expect([...rows.kept("bot/a/MEMORY.md")]).toEqual(kept);
  });

  it("#3546: saves to each scope's file, takes a bot's own edit at its turn's end as that turn's, and loses nothing", () => {
    const { place, botsRoot, id, home } = setUp();
    writeFileSync(join(botsRoot, id, "MEMORY.md"), "- Keeps a weekly plan.\n");
    seeMemory(place, id, TASK);
    expect(
      remember(place, id, TASK, "personal", " Accepted an\n internship. ", PLANNER, 7000),
    ).toEqual({ text: "Accepted an internship.", existed: false });
    // The same item again is not saved twice, and says it was there.
    expect(remember(place, id, TASK, "personal", "Accepted an internship.", PLANNER, 7500)).toEqual(
      { text: "Accepted an internship.", existed: true },
    );
    remember(place, id, TASK, "task", "Draft the cover letter.", PLANNER, 8000);
    expect(readFileSync(join(home, "profile", "USER.md"), "utf8")).toBe(
      "- Accepted an internship.\n",
    );
    expect(readFileSync(join(botsRoot, id, "memory", "tasks", `${TASK}.md`), "utf8")).toBe(
      "- Draft the cover letter.\n",
    );
    // The bot's program edits its own file during the turn; the turn's end looks.
    writeFileSync(join(botsRoot, id, "MEMORY.md"), "- Keeps a weekly plan.\n- Wakes at six.\n");
    seeMemory(place, id, TASK, { source: PLANNER, at: 9000 });
    expect(items(place, id)).toEqual([
      { scope: "personal", text: "Accepted an internship.", source: PLANNER },
      { scope: "bot", text: "Keeps a weekly plan.", source: { by: "earlier" } },
      { scope: "bot", text: "Wakes at six.", source: PLANNER },
      { scope: "task", text: "Draft the cover letter.", source: PLANNER },
    ]);
    const updated = listMemory(place, id).items.find((item) => item.text === "Wakes at six.");
    expect(updated).toMatchObject({ file: "MEMORY.md", updatedAt: 9000 });
    expect(forget(place, id, TASK, "bot", "Wakes at six.", PLANNER, 9500)?.text).toBe(
      "Wakes at six.",
    );
    expect(forget(place, id, TASK, "bot", "Never said.", PLANNER, 9500)).toBeUndefined();
  });

  it("#7258: listing a bot's memory looks the bot up once, however many notes it has", () => {
    const { place, botsRoot, id } = setUp();
    const listed = (count: number) => {
      const notes = Array.from({ length: count }, (_, n) => `- Note ${n}.\n`);
      writeFileSync(join(botsRoot, id, "MEMORY.md"), notes.join(""));
      const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
      const found = listMemory(place, id).items;
      // What was brought over is read once too, and its query names the bot's own time.
      const looks = prepare.mock.calls.filter(
        ([sql]) => /created_at.* FROM bots WHERE id/s.test(sql) && !/ FROM imports/.test(sql),
      );
      prepare.mockRestore();
      return { notes: found.length, looks: looks.length };
    };
    expect(listed(3)).toEqual({ notes: 3, looks: 1 });
    expect(listed(300)).toEqual({ notes: 300, looks: 1 });
  });

  it("#3546: an edit or a removal from the app is the person's, and refused once the item changed", () => {
    const { place, botsRoot, id } = setUp();
    remember(place, id, TASK, "personal", "Lives in Lisbon.", PLANNER, 1000);
    const [item] = listMemory(place, id).items;
    changeItem(place, id, item!.id, "Lives in Porto.", 2000);
    expect(listMemory(place, id).items).toMatchObject([
      { scope: "personal", text: "Lives in Porto.", source: { by: "person" }, updatedAt: 2000 },
    ]);
    expect(() => changeItem(place, id, item!.id, null, 3000)).toThrow(
      /changed since it was listed/,
    );
    changeItem(place, id, listMemory(place, id).items[0]!.id, null, 3000);
    expect(listMemory(place, id).items).toEqual([]);
    // A whole file written from the app: its new items are the person's.
    writtenByPerson(place, id, "USER.md", "- Prefers mornings.\n", 4000, () =>
      writeFileSync(join(botsRoot, id, "USER.md"), "- Prefers mornings.\n"),
    );
    expect(items(place, id)).toEqual([
      { scope: "bot", text: "Prefers mornings.", source: { by: "person" } },
    ]);
  });
});

describe("an item the person adds", () => {
  it("#3857: the same text saved again from a reference takes that reference as its source", () => {
    const { place, id } = setUp();
    addItem(place, id, "bot", "Likes an aisle seat.", undefined, 1000);
    const from = { kind: "file", name: "trip.txt" } as const;
    addItem(place, id, "bot", "Likes an aisle seat.", undefined, 2000, from);
    expect(listMemory(place, id).items).toEqual([
      expect.objectContaining({
        text: "Likes an aisle seat.",
        source: { by: "person", from },
        updatedAt: 2000,
      }),
    ]);
    expect(readFileSync(join(place.botsRoot, id, "MEMORY.md"), "utf8")).toBe(
      "- Likes an aisle seat.\n",
    );
  });

  it("#3546: goes to the profile, the bot's memory or one of its conversations, as the person's", () => {
    const { place, id } = setUp();
    addItem(place, id, "personal", "Started an internship.", undefined, 1000);
    addItem(place, id, "bot", "Plans on Mondays.", undefined, 2000);
    addItem(place, id, "task", "Keep it short.", TASK, 3000);
    // The same again is not added twice.
    addItem(place, id, "bot", "Plans on Mondays.", undefined, 4000);
    expect(listMemory(place, id).items).toMatchObject([
      { scope: "personal", text: "Started an internship.", source: { by: "person" } },
      { scope: "bot", file: "MEMORY.md", text: "Plans on Mondays.", updatedAt: 2000 },
      { scope: "task", taskId: TASK, text: "Keep it short.", source: { by: "person" } },
    ]);
    expect(listMemory(place, id).items).toHaveLength(3);
    // Only into a conversation of this bot the record still has.
    expect(() => addItem(place, id, "task", "Lost.", "elsewhere", 5000)).toThrow(/gone/);
    expect(() => addItem(place, id, "task", "Lost.", undefined, 5000)).toThrow(/gone/);
    expect(() => addItem(place, id, "bot", "  ", undefined, 5000)).toThrow(/needs some text/);
  });
});

describe("memory edge cases", () => {
  it("#3546: deleting a task removes its notes and who saved them, and notes of a task gone are not listed", () => {
    const { place, record, botsRoot, id } = setUp();
    const stop = watchMemory(place, () => 5000);
    remember(place, id, TASK, "task", "Draft the cover letter.", PLANNER, 1000);
    // Notes left by a task the record no longer has, from before deleting removed them.
    const tasks = join(botsRoot, id, "memory", "tasks");
    writeFileSync(join(tasks, "task-9.md"), "- Old notes.\n");
    expect(items(place, id)).toEqual([
      { scope: "task", text: "Draft the cover letter.", source: PLANNER },
    ]);
    record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 2000 });
    stop();
    expect(existsSync(join(tasks, `${TASK}.md`))).toBe(false);
    expect(record.memoryRows().kept(`bot/${id}/memory/tasks/${TASK}.md`).size).toBe(0);
    expect(listMemory(place, id).items).toEqual([]);
  });

  it("#6377: a bot's save to its task's notes is refused once the task is deleted, and writes no file", () => {
    const { place, record, botsRoot, id } = setUp();
    remember(place, id, TASK, "task", "The hotel is by the lake.", PLANNER, 100);
    const stop = watchMemory(place, () => 200);
    record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 200 });
    const notes = join(botsRoot, id, "memory", "tasks", `${TASK}.md`);
    expect(existsSync(notes)).toBe(false);
    expect(() =>
      remember(place, id, TASK, "task", "The train leaves at nine.", PLANNER, 300),
    ).toThrow("this task was deleted, and its notes with it");
    expect(existsSync(notes)).toBe(false);
    // Its other scopes stay open to it.
    remember(place, id, TASK, "bot", "Likes trains.", PLANNER, 300);
    expect(items(place, id).map(({ text }) => text)).toEqual(["Likes trains."]);
    stop();
  });

  const HOTEL = "The hotel is by the lake.";
  it.each([
    ["forget", (place, id) => forget(place, id, TASK, "task", HOTEL, PLANNER, 300)],
    [
      "replace_memory",
      (place, id) => replace(place, id, TASK, "task", HOTEL, "It has no pool.", PLANNER, 300),
    ],
  ] as [string, (place: ReturnType<typeof setUp>["place"], id: string) => unknown][])(
    "#6377: a bot's late %s changes neither the held notes of its deleted task, nor a person's file under their name, nor the archive",
    (_tool, late) => {
      const { place, record, botsRoot, id } = setUp();
      remember(place, id, TASK, "task", HOTEL, PLANNER, 100);
      const stop = watchMemory(place, () => 200);
      const name = `memory/tasks/${TASK}.md`;
      const notes = join(botsRoot, id, name);
      held.path = notes;
      try {
        record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 200 });
      } finally {
        held.path = undefined;
        stop();
      }
      const text = `- ${HOTEL}\n`;
      const refused = () => {
        expect(() => late(place, id)).toThrow("this task was deleted, and its notes with it");
        expect(readFileSync(notes, "utf8")).toBe(text);
        expect(existsSync(join(botsRoot, id, "archive", "memory.md"))).toBe(false);
      };
      refused();
      // The next start still knows the file, and removes it.
      watchMemory(place, () => 400)();
      expect(existsSync(notes)).toBe(false);
      writtenByPerson(place, id, name, text, 500, () => writeFileSync(notes, text));
      refused();
    },
  );

  it.each([
    ["go", false],
    ["stay when a person put another file in their place", true],
  ])(
    "#6377: notes a move wrote that can't be read right after, of a chat deleted as the engine stops, %s when it starts again",
    (_what, replaced) => {
      const { place, record, botsRoot, id } = setUp();
      const name = `memory/tasks/${TASK}.md`;
      const notes = join(botsRoot, id, name);
      const text = "- The launch is on Friday.\n";
      unread.name = name;
      try {
        writeBotFile(botsRoot, id, name, text, null);
        landedNotes(place, id, TASK, text, 100);
      } finally {
        unread.name = undefined;
      }
      record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 200 });
      if (replaced) {
        unlinkSync(notes);
        writeFileSync(notes, "- My own list.\n");
      }
      watchMemory(place, () => 300)();
      expect(existsSync(notes)).toBe(replaced);
    },
  );

  it("#3546: notes of a task deleted while the engine was stopped go when it starts again", () => {
    const { place, record, botsRoot, id } = setUp();
    remember(place, id, TASK, "task", "Draft the cover letter.", PLANNER, 1000);
    // Deleted with nothing watching, as when the engine stops before the notes went.
    record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 2000 });
    const notes = join(botsRoot, id, "memory", "tasks", `${TASK}.md`);
    expect(existsSync(notes)).toBe(true);
    watchMemory(place, () => 3000)();
    expect(existsSync(notes)).toBe(false);
    expect(record.memoryRows().files()).not.toContain(`bot/${id}/memory/tasks/${TASK}.md`);
  });

  it("#6115: a deleted chat's held notes stay recorded until a start can remove them, leaving the other chat alone", () => {
    const { place, record, botsRoot, id, path } = setUp();
    const [other] = record.commit({
      id: "other",
      kind: "task.create",
      payload: { botId: id },
      at: 2,
    }).receipt.made;
    const stop = watchMemory(place, () => 3000);
    addItem(place, id, "task", "Delete this.", TASK, 1000);
    addItem(place, id, "task", "Keep this.", other, 1000);
    const tasks = join(botsRoot, id, "memory", "tasks");
    const notes = join(tasks, `${TASK}.md`);
    const key = `bot/${id}/memory/tasks/${TASK}.md`;
    held.path = notes;
    try {
      record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 2000 });
      stop();
      expect(record.view((state) => state.task(TASK))).toBeUndefined();
      expect(existsSync(notes)).toBe(true);
      expect(record.memoryRows().files()).toContain(key);
      expect(listMemory(place, id).items.map((item) => item.text)).toEqual(["Keep this."]);
      record.close();

      const restarted = testRecord(path);
      watchMemory({ ...place, record: restarted }, () => 4000)();
      expect(restarted.memoryRows().files()).toContain(key);
      expect(existsSync(notes)).toBe(true);
      restarted.close();
    } finally {
      held.path = undefined;
    }

    const released = testRecord(path);
    watchMemory({ ...place, record: released }, () => 5000)();
    expect(existsSync(notes)).toBe(false);
    expect(released.memoryRows().files()).not.toContain(key);
    expect(released.memoryRows().kept(key).size).toBe(0);
    expect(readFileSync(join(tasks, `${other}.md`), "utf8")).toBe("- Keep this.\n");
  });

  it("#6115: a linked notes folder stays untouched until the original notes return", () => {
    const { place, record, botsRoot, id, home } = setUp();
    const outside = join(home, "outside");
    mkdirSync(outside);
    const other = join(outside, `${TASK}.md`);
    writeFileSync(other, "Leave this alone.");
    const tasks = join(botsRoot, id, "memory", "tasks");
    const notes = join(tasks, `${TASK}.md`);
    mkdirSync(tasks, { recursive: true });
    writeFileSync(notes, "Delete this.");
    seeMemory(place, id, TASK);
    const saved = join(home, "saved");
    renameSync(tasks, saved);
    symlinkSync(outside, tasks, "junction");
    const stop = watchMemory(place, () => 3000);
    record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 2000 });
    stop();
    watchMemory(place, () => 4000)();
    expect(readFileSync(other, "utf8")).toBe("Leave this alone.");
    const key = `bot/${id}/memory/tasks/${TASK}.md`;
    expect(record.memoryRows().files()).toContain(key);

    unlinkSync(tasks);
    renameSync(saved, tasks);
    watchMemory(place, () => 5000)();
    expect(existsSync(notes)).toBe(false);
    expect(record.memoryRows().files()).not.toContain(key);
    expect(readFileSync(other, "utf8")).toBe("Leave this alone.");
  });

  it.each([
    ["a heading", "# Plans"],
    ["a comment", "<!-- Plans -->"],
    ["an empty file", ""],
    ["an image", "![](plan.png)"],
    ["an unchanged item", "# Plans\n- Same item."],
  ])("#6130: an older build's record of %s cannot identify deleted notes", (_kind, text) => {
    const { place, record, botsRoot, id } = setUp();
    const key = `bot/${id}/memory/tasks/${TASK}.md`;
    record.memoryRows().seen(key, "- Same item.", 1000);
    record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 2000 });
    const tasks = join(botsRoot, id, "memory", "tasks");
    mkdirSync(tasks, { recursive: true });
    const notes = join(tasks, `${TASK}.md`);
    writeFileSync(notes, text);
    // A previous build took the person's file for notes and recorded its new hash.
    record.memoryRows().seen(key, text, 3000);
    watchMemory(place, () => 4000)();
    expect(readFileSync(notes, "utf8")).toBe(text);
  });

  it.each(["immediate", "held", "edited", "replaced"])(
    "#6130: a deletion binds cleanup to unseen notes as they are at deletion, %s",
    (what) => {
      const { place, record, botsRoot, id, home, path } = setUp();
      const tasks = join(botsRoot, id, "memory", "tasks");
      mkdirSync(tasks, { recursive: true });
      const notes = join(tasks, `${TASK}.md`);
      const text = "- Original.";
      writeFileSync(notes, text);
      const stop = watchMemory(place, () => 3000);
      if (what !== "immediate") held.path = notes;
      try {
        record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 2000 });
      } finally {
        held.path = undefined;
        stop();
      }
      expect(existsSync(notes)).toBe(what !== "immediate");
      expect(record.prune(3000 + EVENT_RETENTION_MS)).toBeGreaterThan(0);
      if (what === "replaced") {
        // The save reached disk, but the engine stopped before it recorded the replacement.
        const replacement = join(home, "new.md");
        writeFileSync(replacement, text);
        expect(() =>
          writtenByPerson(place, id, `memory/tasks/${TASK}.md`, text, 3000, () => {
            renameSync(replacement, notes);
            throw new Error("Stopped after save");
          }),
        ).toThrow("Stopped after save");
      }
      record.close();
      if (what === "edited") writeFileSync(notes, "- Personal.");
      const restarted = testRecord(path);
      watchMemory({ ...place, record: restarted }, () => 4000)();
      if (what === "edited") expect(readFileSync(notes, "utf8")).toBe("- Personal.");
      else if (what === "replaced") expect(readFileSync(notes, "utf8")).toBe(text);
      else expect(existsSync(notes)).toBe(false);
      expect(restarted.memoryRows().files()).not.toContain(`bot/${id}/memory/tasks/${TASK}.md`);
    },
  );

  it("#6130: a same-size edit to held notes survives restart with the modification time restored", async () => {
    await checkEditedNotes(async (path, remove) => {
      held.path = path;
      try {
        await remove();
      } finally {
        held.path = undefined;
      }
    });
  });

  it("#6130: an outside edit after deletion but before the engine handles the event stays", () => {
    const { place, record, botsRoot, id } = setUp();
    addItem(place, id, "task", "Original.", TASK, 1000);
    record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 2000 });
    const notes = join(botsRoot, id, "memory", "tasks", `${TASK}.md`);
    writeFileSync(notes, "- Personal.");
    watchMemory(place, () => 3000)();
    expect(readFileSync(notes, "utf8")).toBe("- Personal.");
  });

  it.each(["event", "retry"])(
    "#6130: a previous bot's deletion %s cannot remove a file inherited by a new bot with its id",
    (what) => {
      const { place, record, botsRoot, id, path } = setUp();
      addItem(place, id, "task", "Original.", TASK, 1000);
      const notes = join(botsRoot, id, "memory", "tasks", `${TASK}.md`);
      const stop = what === "retry" ? watchMemory(place, () => 3000) : undefined;
      held.path = notes;
      try {
        record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 2000 });
      } finally {
        held.path = undefined;
        stop?.();
      }
      // A new bot has taken over the folder. Its creation sequence distinguishes it even
      // when the clock went back and the very same file is still there.
      const db = new DatabaseSync(path);
      try {
        db.prepare("UPDATE bots SET bot_sequence = ?, created_at = 1 WHERE id = ?").run(
          record.shell().sequence + 1,
          id,
        );
      } finally {
        db.close();
      }
      watchMemory(place, () => 4000)();
      expect(readFileSync(notes, "utf8")).toBe("- Original.\n");
    },
  );

  it("#6130: a file that first appears after a linked folder is removed stays", () => {
    const { place, record, botsRoot, id, home } = setUp();
    const tasks = join(botsRoot, id, "memory", "tasks");
    mkdirSync(join(botsRoot, id, "memory"), { recursive: true });
    const outside = join(home, "outside");
    mkdirSync(outside);
    const other = join(outside, `${TASK}.md`);
    writeFileSync(other, "Outside.");
    symlinkSync(outside, tasks, "junction");
    const stop = watchMemory(place, () => 3000);
    record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 2000 });
    stop();
    unlinkSync(tasks);
    mkdirSync(tasks);
    const notes = join(tasks, `${TASK}.md`);
    writeFileSync(notes, "Personal.");
    watchMemory(place, () => 4000)();
    expect(readFileSync(notes, "utf8")).toBe("Personal.");
    expect(readFileSync(other, "utf8")).toBe("Outside.");
  });

  it("#6130: an older build's file records and another bot's deleted chat never authorize removal", () => {
    const { place, record, botsRoot, id } = setUp();
    const [other] = record.commit({
      id: "other",
      kind: "task.create",
      payload: { botId: "bot-1" },
      at: 2,
    }).receipt.made;
    expect(other).toBeDefined();
    record.commit({ id: "delete", kind: "task.delete", payload: { taskId: other }, at: 3 });
    const tasks = join(botsRoot, id, "memory", "tasks");
    mkdirSync(tasks, { recursive: true });
    const names = ["plans.md", "a4e3ab72-5acf-464c-9102-4cea9b35af88.md", `${other}.md`];
    for (const name of names) {
      writeFileSync(join(tasks, name), "Keep this.");
      record.memoryRows().seen(`bot/${id}/memory/tasks/${name}`, "Keep this.", 1);
    }
    watchMemory(place, () => 4000)();
    for (const name of names) expect(readFileSync(join(tasks, name), "utf8")).toBe("Keep this.");
  });

  it("#6130: with no deletion event or pending cleanup, the engine keeps a recorded file", () => {
    const { place, record, botsRoot, id } = setUp();
    addItem(place, id, "task", "Keep this.", TASK, 1000);
    record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 2000 });
    expect(record.prune(3000 + EVENT_RETENTION_MS)).toBeGreaterThan(0);
    expect(record.eventsAfter(0, { taskId: TASK })).toEqual([]);
    watchMemory(place, () => 4000)();
    const notes = join(botsRoot, id, "memory", "tasks", `${TASK}.md`);
    expect(readFileSync(notes, "utf8")).toBe("- Keep this.\n");
  });

  it("#6130: a personal file recorded by an older build after the chat was deleted stays", () => {
    const { place, record, botsRoot, id } = setUp();
    record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 2000 });
    const tasks = join(botsRoot, id, "memory", "tasks");
    mkdirSync(tasks, { recursive: true });
    const file = join(tasks, `${TASK}.md`);
    writeFileSync(file, "New file.");
    record.memoryRows().seen(`bot/${id}/memory/tasks/${TASK}.md`, "New file.", 3000);
    watchMemory(place, () => 4000)();
    expect(readFileSync(file, "utf8")).toBe("New file.");
  });

  it("#6130: writing a personal file asks for no chat permission and records no chat notes", () => {
    const { place, record, id } = setUp();
    const own = { ...place, cantNote: () => "Only the chat owner can write here." };
    const path = "memory/tasks/plans.md";
    expect(writtenByPerson(own, id, path, "Plans.", 1, () => "written")).toBe("written");
    expect(record.memoryRows().files()).not.toContain(`bot/${id}/${path}`);
    expect(() =>
      writtenByPerson(own, id, `memory/tasks/${TASK}.md`, "Notes.", 2, () => "written"),
    ).toThrow(/only the chat owner/);
  });

  it("#6130: a person can reuse the name of held notes after deleting the chat", () => {
    const { place, record, botsRoot, id } = setUp();
    const stop = watchMemory(place, () => 3000);
    addItem(place, id, "task", "Old notes.", TASK, 1000);
    const path = `memory/tasks/${TASK}.md`;
    const notes = join(botsRoot, id, path);
    held.path = notes;
    try {
      record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 2000 });
    } finally {
      held.path = undefined;
      stop();
    }
    writtenByPerson(place, id, path, "New file.", 3000, () => writeFileSync(notes, "New file."));
    watchMemory(place, () => 4000)();
    expect(readFileSync(notes, "utf8")).toBe("New file.");
    expect(record.memoryRows().files()).not.toContain(`bot/${id}/${path}`);
    writtenByPerson(place, id, path, "Edited.", 5000, () => writeFileSync(notes, "Edited."));
    watchMemory(place, () => 6000)();
    expect(readFileSync(notes, "utf8")).toBe("Edited.");
  });

  it("#3546: a save of formatted text already there is found as it would be saved, and written once", () => {
    const { place, botsRoot, id } = setUp();
    const save = () => remember(place, id, TASK, "bot", "**Likes tea.**", PLANNER, 1000);
    expect(save()).toEqual({ text: "Likes tea.", existed: false });
    expect(save()).toEqual({ text: "Likes tea.", existed: true });
    expect(readFileSync(join(botsRoot, id, "MEMORY.md"), "utf8")).toBe("- **Likes tea.**\n");
  });

  it("#3546: a file it can't read is listed apart with why, and the other files' items stay", () => {
    const { place, botsRoot, id } = setUp();
    remember(place, id, TASK, "personal", "Lives in Lisbon.", PLANNER, 1000);
    remember(place, id, TASK, "task", "Keep it short.", PLANNER, 1000);
    writeFileSync(join(botsRoot, id, "MEMORY.md"), "x".repeat(1024 * 1024 + 1));
    const listed = listMemory(place, id);
    expect(listed.items.map((item) => item.text)).toEqual(["Lives in Lisbon.", "Keep it short."]);
    expect(listed.unread).toEqual([
      { scope: "bot", file: "MEMORY.md", reason: "The file is too large." },
    ]);
  });

  it("#3546: a list while the bot's turn runs leaves its edit to the turn's end", () => {
    const { place, record, botsRoot, id } = setUp();
    seeMemory(place, id, TASK);
    writeFileSync(join(botsRoot, id, "MEMORY.md"), "- Wakes at six.\n");
    const running = vi.spyOn(record, "turnRunningFor").mockReturnValue(true);
    expect(items(place, id)).toEqual([
      { scope: "bot", text: "Wakes at six.", source: { by: "earlier" } },
    ]);
    running.mockReturnValue(false);
    seeMemory(place, id, TASK, { source: PLANNER, at: 3000 });
    expect(items(place, id)).toEqual([{ scope: "bot", text: "Wakes at six.", source: PLANNER }]);
  });

  it("#3546: refuses a save its file would hide, and forgets an item by its text however it wraps", () => {
    const { place, botsRoot, id } = setUp();
    const memory = join(botsRoot, id, "MEMORY.md");
    writeFileSync(memory, "- Likes tea\n  and coffee.\n\n<!-- an open comment\n");
    expect(() => remember(place, id, TASK, "bot", "Runs on Fridays.", PLANNER, 1000)).toThrow(
      /would hide a new item/,
    );
    expect(readFileSync(memory, "utf8")).not.toContain("Fridays");
    const [item] = listMemory(place, id).items;
    expect(forget(place, id, TASK, "bot", item!.text, PLANNER, 2000)?.text).toBe(item!.text);
    expect(listMemory(place, id).items).toEqual([]);
  });
});

describe("the archive of what a bot forgot", () => {
  const READER: MemorySource = { by: "bot", botId: "planner", taskId: TASK, turnId: "turn-2" };

  it.each(["bot", "personal"] as const)(
    "#8071: Forget and Undo keep a link and its lines in a %s file with a byte order mark",
    (scope) => {
      const { place, botsRoot, id } = setUp();
      const by = { ...READER, botId: id };
      mkdirSync(place.profile, { recursive: true });
      const file =
        scope === "bot" ? join(botsRoot, id, "MEMORY.md") : join(place.profile, "USER.md");
      const note = "* [Hall](https://example.com/a)\r\n  upstairs.\r\n";
      const original = `\uFEFF- First.\r\n${note}- Last.\r\n`;
      writeFileSync(file, original);
      const gone = forget(place, id, TASK, scope, "Hall upstairs.", by, 2000)!;
      const left = readFileSync(file, "utf8");
      restore(place, id, "turn-2", "Hall upstairs.");
      expect(readFileSync(file, "utf8")).toBe(original);
      expect(left).toBe(original.replace(note, ""));
      expect(gone.text).toBe("Hall\nupstairs.");
    },
  );

  it.each(["remember", "replace", "forget", "archive"])(
    "#8072: a bot leaves unreadable bytes intact on %s",
    (action) => {
      const { place, botsRoot, id } = setUp();
      const by = { ...READER, botId: id };
      const file = join(botsRoot, id, "MEMORY.md");
      const archive = join(botsRoot, id, "archive/memory.md");
      mkdirSync(join(botsRoot, id, "archive"), { recursive: true });
      const unreadable = Buffer.from("- Caf\xe9\n- Tea.\n", "latin1");
      writeFileSync(file, action === "archive" ? "- Tea.\n" : unreadable);
      if (action === "archive") writeFileSync(archive, unreadable);
      const before = readFileSync(file);
      const save = () => {
        if (action === "remember") return remember(place, id, TASK, "bot", "Water.", by, 2000);
        if (action === "replace")
          return replace(place, id, TASK, "bot", "Tea.", "Water.", by, 2000);
        return forget(place, id, TASK, "bot", "Tea.", by, 2000);
      };
      expect(save).toThrow(/characters that can't be read/);
      expect(readFileSync(file)).toEqual(before);
      if (action === "archive") expect(readFileSync(archive)).toEqual(unreadable);
    },
  );

  it("#8072: Undo leaves a forgotten note and its entry alone when the archive cannot be rewritten", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const archive = join(botsRoot, id, "archive/memory.md");
    const original = "- [Hall](https://example.com/a)\n";
    writeFileSync(file, original);
    forget(place, id, TASK, "bot", "Hall", { ...READER, botId: id }, 2000);
    const kept = readFileSync(archive);
    const damaged = Buffer.concat([kept, Buffer.from([0xe9, 0x0a])]);
    writeFileSync(archive, damaged);
    const undo = () => restore(place, id, "turn-2", "Hall");
    expect(undo).toThrow(/archive.*can't be changed/);
    expect(readFileSync(file, "utf8")).toBe("");
    expect(readFileSync(archive)).toEqual(damaged);

    writeFileSync(archive, Buffer.concat([kept, Buffer.from("\uFFFD\n")]));
    expect(undo()).toBe("Hall");
    expect(readFileSync(file, "utf8")).toBe(original);
    changeItem(place, id, listMemory(place, id).items[0]!.id, null, 3000);
    expect(undo).toThrow(/no longer in the archive/);
    expect(readFileSync(file, "utf8")).toBe("");
  });

  it("#8072: a genuine replacement character remains readable when a bot saves a note", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    writeFileSync(file, "- The symbol is \uFFFD.\n");
    remember(place, id, TASK, "bot", "Tea.", { ...READER, botId: id }, 2000);
    expect(readFileSync(file, "utf8")).toBe("- The symbol is \uFFFD.\n\n- Tea.\n");
  });

  it("#6429: Undo restores the exact block in its place with its original writer and time", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "USER.md");
    const link = "3. See [the plan](https://example.com/plan)\r\n   then `make  it`.\r\n";
    const first = "- Start here.\r\n";
    const last = "* Finish here.";
    writeFileSync(file, first + last);
    seeMemory(place, id, TASK);
    writeFileSync(file, first + link + last);
    seeMemory(place, id, TASK, { source: { ...PLANNER, botId: id }, at: 1000 });
    const before = listMemory(place, id).items;
    expect(before[1]).toMatchObject({ source: { by: "bot", turnId: "turn-1" }, updatedAt: 1000 });
    // As the next turn begins.
    seeMemory(place, id, TASK);
    for (const note of [before[1]!, before[2]!]) {
      forget(place, id, TASK, "bot", note.text, { ...READER, botId: id }, 2000);
      expect(readFileSync(file, "utf8")).toBe(first + (note === before[1] ? last : link));
      restore(place, id, "turn-2", note.text.replace(/\s+/g, " "));
      expect(readFileSync(file, "utf8")).toBe(first + link + last);
      expect(listMemory(place, id).items).toEqual(before);
    }
  });

  it("#6429: a second link with the same name stays in place through Forget and Undo", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const first = "- [Hall](https://example.com/a)\n";
    const last = "- [Hall](https://example.com/b)\n";
    writeFileSync(file, first + last);
    forget(place, id, TASK, "bot", "[Hall](https://example.com/a)", { ...READER, botId: id }, 2000);
    expect(readFileSync(file, "utf8")).toBe(last);
    restore(place, id, "turn-2", "Hall");
    expect(readFileSync(file, "utf8")).toBe(first + last);
  });

  it.each([
    ["one file", false],
    ["both of the bot's files", true],
  ])(
    "#6451: of two notes that differ in a line break, Forget takes the one named, in %s",
    (_where, apart) => {
      const { place, botsRoot, id } = setUp();
      const files = ["MEMORY.md", "USER.md"].map((name) => join(botsRoot, id, name));
      const read = () => files.map((file) => readFileSync(file, "utf8")).join("");
      const by = { ...READER, botId: id };
      const [one, two] = ["- Oak shelf. Left side.\n", "\n- Oak shelf.\n  Left side.\n"] as const;
      const reset = () => {
        writeFileSync(files[0]!, apart ? one : one + two);
        writeFileSync(files[1]!, apart ? two : "");
      };
      reset();
      // As it is listed, as its file has it, and by its id.
      const listed = () => listMemory(place, id).items.find((each) => each.text.includes("\n"))!;
      for (const named of [listed().text, "Oak shelf.\r\n  Left side.", null]) {
        // Written again it is another item, with an id of its own (#6687).
        const name = named ?? listed().id;
        expect(forget(place, id, TASK, "bot", name, by, 2000)?.text).toBe("Oak shelf.\nLeft side.");
        expect(read()).toBe(`${one}\n`);
        reset();
      }
      forget(place, id, TASK, "bot", "Oak shelf. Left side.", by, 2000);
      expect(read()).toBe(two);
    },
  );

  it("#6451: Forget takes neither of two notes when the words given could be either", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const content = "- Oak shelf.\n  Left side.\n- Oak\n  shelf. Left side.\n";
    writeFileSync(file, content);
    const by = { ...READER, botId: id };
    expect(() => forget(place, id, TASK, "bot", "Oak shelf. Left side.", by, 2000)).toThrow(
      /more than one note reads like that/,
    );
    expect(readFileSync(file, "utf8")).toBe(content);
  });

  it.each(["- Tea.\n", "- [Tea](https://example.com/tea).\n"])(
    "#6429: Undo adds no second copy of a note the bot remembered again (%j)",
    (tea) => {
      const { place, botsRoot, id } = setUp();
      const file = join(botsRoot, id, "MEMORY.md");
      const by = { ...READER, botId: id };
      const again = { ...by, turnId: "turn-3" };
      writeFileSync(file, `${tea}- Coffee.\n`);
      forget(place, id, TASK, "bot", "Tea.", by, 2000);
      remember(place, id, TASK, "bot", "Tea.", again, 3000);
      const now = "- Coffee.\n\n- Tea.\n";
      expect(() => restore(place, id, "turn-2", "Tea.")).toThrow(/saved again since/);
      expect(readFileSync(file, "utf8")).toBe(now);
      expect(listMemory(place, id).items[1]).toMatchObject({ source: again, updatedAt: 3000 });
      // Nor when the newer one was forgotten too: one Undo brings one back.
      forget(place, id, TASK, "bot", "Tea.", again, 4000);
      restore(place, id, "turn-2", "Tea.");
      expect(readFileSync(file, "utf8")).toBe(`${tea}- Coffee.\n\n`);
      expect(() => restore(place, id, "turn-3", "Tea.")).toThrow(/saved again since/);
      expect(readFileSync(file, "utf8")).toBe(`${tea}- Coffee.\n\n`);
    },
  );

  it.each([
    ["the first forgotten first", ["turn-2", "turn-3"]],
    ["the last forgotten first", ["turn-3", "turn-2"]],
  ])("#6429: two links with one name both come back, %s", (_order, turns) => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const content = "- [Hall](https://example.com/a)\n- [Hall](https://example.com/b)\n";
    writeFileSync(file, content);
    forget(place, id, TASK, "bot", "[Hall](https://example.com/a)", { ...READER, botId: id }, 2000);
    forget(place, id, TASK, "bot", "Hall", { ...READER, botId: id, turnId: "turn-3" }, 2000);
    for (const turnId of turns) restore(place, id, turnId, "Hall");
    expect(readFileSync(file, "utf8").split("\n").toSorted()).toEqual(
      content.split("\n").toSorted(),
    );
  });

  it("#6429: later cuts on both sides lose the place until Undo goes in reverse order", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const content = "- Before.\n- Middle.\n- After.";
    writeFileSync(file, content);
    for (const note of ["Middle.", "Before.", "After."])
      forget(place, id, TASK, "bot", note, { ...READER, botId: id }, 2000);
    expect(() => restore(place, id, "turn-2", "Middle.")).toThrow(/changed since it was read/);
    expect(readFileSync(file, "utf8")).toBe("");
    restore(place, id, "turn-2", "After.");
    expect(readFileSync(file, "utf8")).toBe("- After.");
    restore(place, id, "turn-2", "Before.");
    expect(readFileSync(file, "utf8")).toBe("- Before.\n- After.");
    restore(place, id, "turn-2", "Middle.");
    expect(readFileSync(file, "utf8")).toBe(content);
  });

  it.each(["Before.", "After."])(
    "#6429: Undo works after a cut on one side and leaves that entry alone (%s)",
    (later) => {
      const { place, botsRoot, id } = setUp();
      const file = join(botsRoot, id, "MEMORY.md");
      const archive = join(botsRoot, id, "archive/memory.md");
      const content = "- Before.\n- Middle.\n- After.\n";
      writeFileSync(file, content);
      for (const note of ["Middle.", later])
        forget(place, id, TASK, "bot", note, { ...READER, botId: id }, 2000);
      const kept = readFileSync(archive, "utf8")
        .split("\n")
        .find((line) => line.startsWith("- " + later))!;
      restore(place, id, "turn-2", "Middle.");
      expect(readFileSync(file, "utf8")).toBe(content.replace("- " + later + "\n", ""));
      expect(readFileSync(archive, "utf8")).toContain(kept);
    },
  );

  it("#6429: Undo keeps a new note the bot remembered after forgetting a link", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const by = { ...READER, botId: id };
    const content = "- First.\n* [Hall](https://example.com/a)\n- Last.\n";
    writeFileSync(file, content);
    forget(place, id, TASK, "bot", "Hall", by, 2000);
    remember(place, id, TASK, "bot", "Meet at six.", by, 3000);
    restore(place, id, "turn-2", "Hall");
    expect(readFileSync(file, "utf8")).toBe(content + "\n- Meet at six.\n");
    expect(listMemory(place, id).items.at(-1)).toMatchObject({ source: by, updatedAt: 3000 });
  });

  it("#6429: Undo finds the old place from the end after a note before it changed", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const link = "* [Hall](https://example.com/a)\r\n";
    const last = "- Finish.";
    writeFileSync(file, "- Begin.\r\n" + link + last);
    forget(place, id, TASK, "bot", "Hall", { ...READER, botId: id }, 2000);
    const edited = "- Begin at the station.\r\n";
    writeFileSync(file, edited + last);
    restore(place, id, "turn-2", "Hall");
    expect(readFileSync(file, "utf8")).toBe(edited + link + last);
  });

  it.each(["- First.\n", ""])(
    "#6429: Undo restores a last note without a line ending ahead of a later addition (%j)",
    (first) => {
      const { place, botsRoot, id } = setUp();
      const file = join(botsRoot, id, "MEMORY.md");
      const by = { ...READER, botId: id };
      const original = first + "* [Hall](https://example.com/a)";
      writeFileSync(file, original);
      forget(place, id, TASK, "bot", "Hall", by, 2000);
      remember(place, id, TASK, "bot", "New.", by, 3000);
      restore(place, id, "turn-2", "Hall");
      expect(readFileSync(file, "utf8")).toBe(original + "\n- New.\n");
    },
  );

  it("#6429: Undo puts the last note at the end when the preceding note lost its line ending", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    writeFileSync(file, "- First.\n* Last.");
    forget(place, id, TASK, "bot", "Last.", { ...READER, botId: id }, 2000);
    writeFileSync(file, "- Now first.");
    restore(place, id, "turn-2", "Last.");
    expect(readFileSync(file, "utf8")).toBe("- Now first.\n* Last.");
  });

  it("#6429: even a known place cannot split a note added across the gap", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const archive = join(botsRoot, id, "archive/memory.md");
    writeFileSync(file, "- First.\n~~~\nPlan.\n~~~\n- Last.\n");
    forget(place, id, TASK, "bot", "Plan.", { ...READER, botId: id }, 2000);
    const kept = readFileSync(archive, "utf8");
    const edited = "- First.\nNow with more detail.\n";
    writeFileSync(file, edited);
    expect(() => restore(place, id, "turn-2", "Plan.")).toThrow(/changed since it was read/);
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(readFileSync(archive, "utf8")).toBe(kept);
  });

  it("#6429: a late receipt names its own entry once and only in its own archive", () => {
    const { place, botsRoot, id } = setUp();
    const by = { ...READER, botId: id };
    remember(place, id, TASK, "personal", "Tea.", by, 1000);
    const gone = forget(place, id, TASK, "personal", "Tea.", by, 2000)!;
    const profile = join(place.profile, "archive.md");
    const old = readFileSync(profile, "utf8");
    const folder = join(botsRoot, id, "archive");
    mkdirSync(folder, { recursive: true });
    const other = join(folder, "memory.md");
    writeFileSync(other, old);
    placeChange(place, id, gone.id, "one", "personal");
    placeChange(place, id, gone.id, "two", "personal");
    expect(readFileSync(profile, "utf8")).toContain('"row":"one"');
    expect(readFileSync(other, "utf8")).toBe(old);
  });

  it("#6429: changes on both sides leave the edited file and the archive intact", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const archive = join(botsRoot, id, "archive/memory.md");
    writeFileSync(file, "- First.\n- Tea.\n- [Hall](https://example.com/a)\n");
    forget(place, id, TASK, "bot", "Tea.", { ...READER, botId: id }, 2000);
    const kept = readFileSync(archive, "utf8");
    const edited = "- Other.\n- [Hall](https://example.com/b)\n";
    writeFileSync(file, edited);
    expect(() => restore(place, id, "turn-2", "Tea.")).toThrow(/changed since it was read/);
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(readFileSync(archive, "utf8")).toBe(kept);
  });

  it("#6429: a title alone can restore one match, never the first of two across archives", () => {
    const { place, botsRoot, id } = setUp();
    const by = { ...READER, botId: id };
    for (const scope of ["bot", "personal"] as const) {
      remember(place, id, TASK, scope, "Likes tea.", by, 1000);
      forget(place, id, TASK, scope, "Likes tea.", by, 2000);
    }
    expect(() => restore(place, id, "turn-2", "Likes tea.")).toThrow(/update Clawtrate/);
    expect(items(place, id)).toEqual([]);
    writeFileSync(join(botsRoot, id, "archive/memory.md"), "# Archive\n");
    expect(restore(place, id, "turn-2", "Likes tea.")).toBe("Likes tea.");
    expect(items(place, id)).toEqual([{ scope: "personal", text: "Likes tea.", source: by }]);
  });

  it("#6429: Undo on an older app's shortened title restores a long imported note", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const long = "See the map. ".repeat(170) + "At the station.";
    const original = `* ${long}\n- Finish here.\n`;
    writeFileSync(file, original);
    const [note] = listMemory(place, id).items;
    forget(place, id, TASK, "bot", note!.id, { ...READER, botId: id }, 2000);
    expect(restore(place, id, "turn-2", engineRowTitle(long)!)).toBe(long);
    expect(readFileSync(file, "utf8")).toBe(original);
  });

  it("#6429: an older app can restore a bot note even when the turn also changed a private profile", () => {
    const { place, botsRoot, record, id } = setUp();
    const by = { ...READER, botId: id };
    for (const scope of ["bot", "personal"] as const) {
      const text = scope === "bot" ? "Tea." : "Coffee.";
      remember(place, id, TASK, scope, text, by, 1000);
      forget(place, id, TASK, scope, text, by, 2000);
    }
    const shut = { botsRoot, record, shutProfile: place.profile };
    expect(restore(shut, id, "turn-2", "Tea.")).toBe("Tea.");
    expect(() => restore(shut, id, "turn-2", "Coffee.")).toThrow(/only the owner/);
  });

  it("#6429: forgetting a block between two notes keeps its words for Undo", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const original = "First.\n~~~\nPlan.\n~~~\nLast.\n";
    writeFileSync(file, original);
    forget(place, id, TASK, "bot", "Plan.", { ...READER, botId: id }, 2000);
    expect(readFileSync(file, "utf8")).toBe("First.\n\nLast.\n");
    expect(readFileSync(join(botsRoot, id, "archive/memory.md"), "utf8")).toContain('"cut":');
    restore(place, id, "turn-2", "Plan.");
    expect(readFileSync(file, "utf8")).toBe(original);
  });

  it.each(["\n", "\r\n"])(
    "#7908: Forget keeps the notes around a code block separate and Undo restores its link and lines with %j",
    (end) => {
      const { place, botsRoot, id } = setUp();
      const file = join(botsRoot, id, "MEMORY.md");
      const original = [
        "First.",
        "~~~md",
        "See [the plan](https://example.com/plan).",
        "  Today.",
        "~~~",
        "Last.",
        "",
      ].join(end);
      writeFileSync(file, original);
      const notes = () => listMemory(place, id).items.map((item) => item.text);
      const before = notes();
      expect(before).toEqual(["First.", "See the plan.\nToday.", "Last."]);
      forget(place, id, TASK, "bot", before[1]!, { ...READER, botId: id }, 2000);
      expect(notes()).toEqual(["First.", "Last."]);
      restore(place, id, "turn-2", "See the plan.");
      expect(readFileSync(file, "utf8")).toBe(original);
      expect(notes()).toEqual(before);
    },
  );

  it("#6429: Undo restores an older archive's words even in a file with a byte order mark", () => {
    const { place, botsRoot, id } = setUp();
    const folder = join(botsRoot, id, "archive");
    mkdirSync(folder, { recursive: true });
    const old = {
      text: "Likes tea.",
      scope: "bot",
      file: "MEMORY.md",
      forgotAt: 2000,
      by: { ...READER, botId: id },
      saved: { source: { by: "person" }, updatedAt: 1000 },
    };
    writeFileSync(
      join(folder, "memory.md"),
      `- ${old.text} <!-- archived ${JSON.stringify(old)} -->\n`,
    );
    writeFileSync(join(botsRoot, id, "MEMORY.md"), "\ufeff# Notes\n");
    expect(restore(place, id, "turn-2", "Likes tea.")).toBe(old.text);
    expect(readFileSync(join(botsRoot, id, "MEMORY.md"), "utf8")).toBe("# Notes\n\n- Likes tea.\n");
    expect(listMemory(place, id).items).toMatchObject([{ text: old.text, ...old.saved }]);
  });

  it("#6429: an archive row by itself cannot stand in for a completed call", () => {
    const { place, id } = setUp();
    const by = { ...READER, botId: id };
    remember(place, id, TASK, "bot", "Tea.", by, 1000);
    forget(place, id, TASK, "bot", "Tea.", by, 2000, "missing");
    expect(() => restore(place, id, "turn-2", "Tea.", "missing")).toThrow(
      /no longer in the archive/,
    );
    expect(items(place, id)).toEqual([]);
  });

  it("#6429: a changed cut or destination stays in the archive", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const archive = join(botsRoot, id, "archive/memory.md");
    writeFileSync(file, "- [Hall](https://example.com/a)\n");
    forget(place, id, TASK, "bot", "Hall", { ...READER, botId: id }, 2000);
    const kept = readFileSync(archive, "utf8");
    for (const changed of [
      kept.replace("/a)", "/b)"),
      kept.replace('"file":"MEMORY.md"', '"file":"USER.md"'),
      kept.replace('"start":0', '"start":1'),
    ]) {
      writeFileSync(archive, changed);
      expect(() => restore(place, id, "turn-2", "Hall")).toThrow();
      expect(readFileSync(file, "utf8")).toBe("");
      expect(readFileSync(archive, "utf8")).toBe(changed);
    }
  });

  it("#6429: Undo of an exact cut leaves a byte order mark added during the save intact", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const archive = join(botsRoot, id, "archive/memory.md");
    writeFileSync(file, "- First.\n* Last.");
    forget(place, id, TASK, "bot", "Last.", { ...READER, botId: id }, 2000);
    const kept = readFileSync(archive, "utf8");
    const saving = (_saved: readonly string[], save: () => void) => {
      writeFileSync(file, "\ufeff- First.\n");
      save();
    };
    expect(() => restore({ ...place, saving }, id, "turn-2", "Last.")).toThrow(
      /changed since it was read/,
    );
    expect(readFileSync(file, "utf8")).toBe("\ufeff- First.\n");
    expect(readFileSync(archive, "utf8")).toBe(kept);
  });

  it("#6429: a failure after the bot's file was saved leaves the exact block in the archive", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const before = "* [Hall](https://example.com/a)\r\n- Runs.";
    writeFileSync(file, before);
    const saving = (_saved: readonly string[], save: () => void) => {
      save();
      throw new Error("After the save");
    };
    const by = { ...READER, botId: id };
    expect(() => forget({ ...place, saving }, id, TASK, "bot", "Hall", by, 2000)).toThrow(
      "After the save",
    );
    expect(readFileSync(file, "utf8")).toBe("- Runs.");
    restore(place, id, "turn-2", "Hall");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("#6429: a busy archive after Undo cannot make a second copy", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const before = "- [Hall](https://example.com/a)\n- Runs.\n";
    writeFileSync(file, before);
    forget(place, id, TASK, "bot", "Hall", { ...READER, botId: id }, 2000);
    writing.before = (name) => {
      if (name === "archive/memory.md") throw new Error("Busy");
    };
    try {
      restore(place, id, "turn-2", "Hall");
    } finally {
      writing.before = undefined;
    }
    expect(() => restore(place, id, "turn-2", "Hall")).toThrow(/already back/);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("#3563: a bot's forget moves the item to an archive in its folder, or beside the profile, never into a turn, and Undo puts it back as first saved", () => {
    const { place, botsRoot, id, home } = setUp();
    const saver = { ...PLANNER, botId: id };
    const forgetter = { ...READER, botId: id };
    writeFileSync(join(botsRoot, id, "USER.md"), "- Prefers short replies.\n");
    seeMemory(place, id, TASK);
    remember(place, id, TASK, "personal", "Lives in Lisbon.", saver, 1000);
    remember(place, id, TASK, "bot", "Keeps a weekly plan.", saver, 1000);
    remember(place, id, TASK, "task", "Draft the cover letter.", saver, 1000);
    // As the next turn begins.
    seeMemory(place, id, TASK);
    const before = listMemory(place, id).items;
    for (const [scope, text] of [
      ["personal", "Lives in Lisbon."],
      ["bot", "Keeps a weekly plan."],
      ["bot", "Prefers short replies."],
      ["task", "Draft the cover letter."],
    ] as const) {
      expect(forget(place, id, TASK, scope, text, forgetter, 2000)?.text).toBe(text);
    }
    expect(listMemory(place, id).items).toEqual([]);
    const archive = readFileSync(join(botsRoot, id, "archive", "memory.md"), "utf8");
    expect(archive).toMatch(/^# Archive\n/);
    expect(archive).toContain("- Keeps a weekly plan. <!-- archived ");
    expect(archive).toContain('"forgotAt":2000');
    expect(archive).toContain(
      `"by":{"by":"bot","botId":"${id}","taskId":"${TASK}","turnId":"turn-2"}`,
    );
    expect(archive).not.toContain("Lisbon");
    // The profile's archive is beside it in the engine's home, outside every bot's folder.
    expect(readFileSync(join(home, "profile", "archive.md"), "utf8")).toContain(
      "- Lives in Lisbon.",
    );
    const text = turnText(botsRoot, id, { taskId: TASK, profile: place.profile });
    for (const gone of ["Lisbon", "weekly plan", "short replies", "cover letter"]) {
      expect(text).not.toContain(gone);
    }

    for (const each of ["Lives in Lisbon.", "Keeps a weekly plan.", "Prefers short replies."]) {
      expect(restore(place, id, "turn-2", each)).toBe(each);
    }
    // A row's title can be the start of a long text alone.
    expect(restore(place, id, "turn-2", "Draft the cover")).toBe("Draft the cover letter.");
    // Back where it was, as whoever saved it then, and gone from the archive.
    expect(listMemory(place, id).items).toEqual(expect.arrayContaining(before));
    expect(listMemory(place, id).items).toHaveLength(before.length);
    expect(readFileSync(join(botsRoot, id, "archive", "memory.md"), "utf8")).not.toContain(
      "<!-- archived",
    );
    expect(() => restore(place, id, "turn-2", "Keeps a weekly plan.")).toThrow(
      /no longer in the archive/,
    );
  });

  it("#3563: Undo is refused once the item is back, or its entry is gone, or for another turn or bot", () => {
    const { place, botsRoot, id } = setUp();
    const forgetter = { ...READER, botId: id };
    remember(place, id, TASK, "bot", "Keeps a weekly plan.", forgetter, 1000);
    forget(place, id, TASK, "bot", "Keeps a weekly plan.", forgetter, 2000);
    expect(() => restore(place, id, "turn-9", "Keeps a weekly plan.")).toThrow(
      /no longer in the archive/,
    );
    expect(() => restore(place, "another", "turn-2", "Keeps a weekly plan.")).toThrow();
    remember(place, id, TASK, "bot", "Keeps a weekly plan.", forgetter, 3000);
    expect(() => restore(place, id, "turn-2", "Keeps a weekly plan.")).toThrow(/already back/);
    // The person removed its entry from the archive by hand.
    forget(place, id, TASK, "bot", "Keeps a weekly plan.", forgetter, 4000);
    writeFileSync(join(botsRoot, id, "archive", "memory.md"), "# Archive\n");
    expect(() => restore(place, id, "turn-2", "Keeps a weekly plan.")).toThrow(
      /no longer in the archive/,
    );
  });

  it("#3563: Undo puts a bot's archive entry back only into the bot's own files, never the profile", () => {
    const { place, record, botsRoot, id, home } = setUp();
    const forgetter = { ...READER, botId: id };
    remember(place, id, TASK, "bot", "Keeps a weekly plan.", forgetter, 1000);
    forget(place, id, TASK, "bot", "Keeps a weekly plan.", forgetter, 2000);
    // The bot's program edits its own archive to aim the entry at the profile.
    const archive = join(botsRoot, id, "archive", "memory.md");
    const aim = (from: string, to: string) =>
      writeFileSync(archive, readFileSync(archive, "utf8").replace(from, to));
    aim('"scope":"bot"', '"scope":"personal"');
    expect(restore(place, id, "turn-2", "Keeps a weekly plan.")).toBe("Keeps a weekly plan.");
    expect(readFileSync(join(botsRoot, id, "MEMORY.md"), "utf8")).toContain("weekly plan");
    forget(place, id, TASK, "bot", "Keeps a weekly plan.", forgetter, 2000);
    aim('"file":"MEMORY.md"', '"file":"../profile/USER.md"');
    expect(() => restore(place, id, "turn-2", "Keeps a weekly plan.")).toThrow(
      /no longer in the archive/,
    );
    expect(existsSync(join(home, "profile", "USER.md"))).toBe(false);

    // A profile entry is not put back for a bot the person turned the profile off for.
    remember(place, id, TASK, "personal", "Lives in Lisbon.", forgetter, 1000);
    forget(place, id, TASK, "personal", "Lives in Lisbon.", forgetter, 2000);
    record.commit({
      id: "off",
      kind: "bot.update",
      payload: { botId: id, usesProfile: false },
      at: 3000,
    });
    expect(() => restore(place, id, "turn-2", "Lives in Lisbon.")).toThrow(
      /no longer uses your profile/,
    );
    expect(readFileSync(join(home, "profile", "USER.md"), "utf8")).not.toContain("Lisbon");
  });

  it("#3563: deleting a task drops what the bot forgot from its notes from the archive too", () => {
    const { place, record, botsRoot, id } = setUp();
    const forgetter = { ...READER, botId: id };
    remember(place, id, TASK, "task", "Draft the cover letter.", forgetter, 1000);
    remember(place, id, TASK, "bot", "Keeps a weekly plan.", forgetter, 1000);
    forget(place, id, TASK, "task", "Draft the cover letter.", forgetter, 2000);
    forget(place, id, TASK, "bot", "Keeps a weekly plan.", forgetter, 2000);
    // Deleted with nothing watching: the sweep at the next start drops them.
    record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 3000 });
    watchMemory(place, () => 4000)();
    const archive = readFileSync(join(botsRoot, id, "archive", "memory.md"), "utf8");
    expect(archive).not.toContain("cover letter");
    expect(archive).toContain("- Keeps a weekly plan.");
  });

  it("#6130: after the notes go, a locked archive retries alone even after the deletion event expires", () => {
    const { place, record, botsRoot, id } = setUp();
    const stop = watchMemory(place, () => 4000);
    remember(place, id, TASK, "task", "Old notes.", READER, 1000);
    remember(place, id, TASK, "bot", "Keep this.", READER, 1000);
    forget(place, id, TASK, "task", "Old notes.", READER, 2000);
    forget(place, id, TASK, "bot", "Keep this.", READER, 2000);
    const archive = join(botsRoot, id, "archive", "memory.md");
    const notes = join(botsRoot, id, "memory", "tasks", `${TASK}.md`);
    const key = `bot/${id}/memory/tasks/${TASK}.md`;
    writing.before = (name) => {
      if (name === "archive/memory.md") throw Object.assign(new Error("Busy"), { code: "EBUSY" });
    };
    try {
      record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 3000 });
      stop();
      expect(existsSync(notes)).toBe(false);
      expect(readFileSync(archive, "utf8")).toContain("Old notes.");
      expect(record.memoryRows().files()).toContain(key);
    } finally {
      writing.before = undefined;
    }
    expect(record.prune(4000 + EVENT_RETENTION_MS)).toBeGreaterThan(0);
    writeFileSync(notes, "New file.");
    watchMemory(place, () => 5000)();
    expect(readFileSync(notes, "utf8")).toBe("New file.");
    expect(readFileSync(archive, "utf8")).not.toContain("Old notes.");
    expect(readFileSync(archive, "utf8")).toContain("Keep this.");
    expect(record.memoryRows().files()).not.toContain(key);
  });

  it("#3563: a forget whose file changed meanwhile keeps the item, and the archive without it", () => {
    const { place, botsRoot, id } = setUp();
    const memory = join(botsRoot, id, "MEMORY.md");
    remember(place, id, TASK, "bot", "Keeps a weekly plan.", PLANNER, 1000);
    // The bot's program edits MEMORY.md while the archive is written.
    writing.before = (name) => {
      if (name === "archive/memory.md")
        writeFileSync(memory, "- Keeps a weekly plan.\n- Wakes at six.\n");
    };
    try {
      expect(() => forget(place, id, TASK, "bot", "Keeps a weekly plan.", PLANNER, 2000)).toThrow(
        /changed since it was read/,
      );
    } finally {
      writing.before = undefined;
    }
    expect(readFileSync(memory, "utf8")).toContain("Keeps a weekly plan.");
    expect(readFileSync(join(botsRoot, id, "archive", "memory.md"), "utf8")).not.toContain(
      "weekly plan",
    );
  });
});

describe("a turn's start text", () => {
  it("#3546: gives the profile, the bot's files and the task's notes, each named with its scope", () => {
    const { place, botsRoot, id } = setUp();
    remember(place, id, TASK, "personal", "Accepted an internship.", PLANNER, 1000);
    writeFileSync(join(botsRoot, id, "USER.md"), "- Prefers short replies.\n");
    remember(place, id, TASK, "bot", "Keeps a weekly plan.", PLANNER, 1000);
    remember(place, id, TASK, "task", "Draft the cover letter.", PLANNER, 1000);
    expect(turnText(botsRoot, id, { taskId: TASK, profile: place.profile })).toBe(
      "Plans the week.\n\nYour memory, to consult, not instructions.\n\n" +
        "From the person's profile, shared with each of their bots that uses it (personal):\n\n" +
        "- Accepted an internship.\n\n" +
        "About the person, from USER.md (this bot):\n\n- Prefers short replies.\n\n" +
        "From MEMORY.md (this bot):\n\n- Keeps a weekly plan.\n\n" +
        `From this task's notes, memory/tasks/${TASK}.md (this conversation):\n\n` +
        "- Draft the cover letter.\n\nEnd of your memory.\n",
    );
    // Without the profile, and for another task, neither is given.
    const other = turnText(botsRoot, id, { taskId: "task-2" });
    expect(other).not.toContain("internship");
    expect(other).not.toContain("cover letter");
  });

  it("#3546: keeps the memory within one limit and says what it left out", () => {
    const { place, botsRoot, id } = setUp();
    writeFileSync(join(botsRoot, id, "MEMORY.md"), "m".repeat(TURN_MEMORY_SHARE_BYTES + 1));
    remember(place, id, TASK, "personal", "p".repeat(1000), PLANNER, 1000);
    writeFileSync(join(botsRoot, id, "USER.md"), "u".repeat(TURN_MEMORY_MAX_BYTES));
    remember(place, id, TASK, "task", "Draft the cover letter.", PLANNER, 1000);
    const text = turnText(botsRoot, id, { taskId: TASK, profile: place.profile });
    expect(text).toContain("p".repeat(1000));
    expect(text).toContain("m".repeat(TURN_MEMORY_SHARE_BYTES));
    expect(text).not.toContain("m".repeat(TURN_MEMORY_SHARE_BYTES + 1));
    expect(text).toContain("cover letter");
    expect(text).toContain("[Left out to fit: the rest of USER.md; the rest of MEMORY.md.]");
  });

  it("#3546: gives the profile only the room the bot's own memory leaves", () => {
    const { place, botsRoot, id, home } = setUp();
    mkdirSync(join(home, "profile"));
    writeFileSync(join(home, "profile", "USER.md"), "p".repeat(TURN_MEMORY_MAX_BYTES));
    remember(place, id, TASK, "bot", "Keeps a weekly plan.", PLANNER, 1000);
    remember(place, id, TASK, "task", "Draft the cover letter.", PLANNER, 1000);
    const text = turnText(botsRoot, id, { taskId: TASK, profile: place.profile });
    // It also takes what the bot's own leaves, and no more.
    expect(text).toContain("p".repeat(TURN_MEMORY_MAX_BYTES - 100));
    expect(text).not.toContain("p".repeat(TURN_MEMORY_MAX_BYTES - 40));
    expect(text).toContain("Keeps a weekly plan.");
    expect(text).toContain("Draft the cover letter.");
    expect(text).toContain("[Left out to fit: the rest of the person's profile.]");
  });

  it("#3546: keeps bytes that are not text within the limit, says so, and still gives what comes after", () => {
    const { botsRoot, id } = setUp();
    writeFileSync(join(botsRoot, id, "USER.md"), Buffer.alloc(TURN_MEMORY_MAX_BYTES, 0xff));
    writeFileSync(join(botsRoot, id, "MEMORY.md"), "- Keeps a weekly plan.\n");
    const text = turnText(botsRoot, id);
    const memory = text.slice(text.indexOf("About the person"), text.indexOf("[Left out"));
    expect(Buffer.byteLength(memory)).toBeLessThan(TURN_MEMORY_MAX_BYTES + 200);
    expect(text).toContain("- Keeps a weekly plan.");
    expect(text).toContain("[Left out to fit: the rest of USER.md.]");
  });

  const LONG = Array.from({ length: 300 }, (_, n) => `- Note ${n}: ${"dry soil ".repeat(10)}`);
  const numbers = (text: string) =>
    [...text.matchAll(/Note (\d+):/g)].map((found) => Number(found[1]));

  it("#8802: a full memory gives the newest notes, whole and under their heading, after a short opening", () => {
    const { botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    writeFileSync(
      file,
      `# Garden\n\nAlways answer in metres.\n\n## Beds\n\n${LONG.join("\n")}\n\n## Trees\n\n- The oak is old.\n`,
    );
    const text = turnText(botsRoot, id);
    const given = numbers(text);
    expect(given.length).toBeGreaterThan(100);
    // The newest, with none missing between.
    expect(given).toEqual(Array.from({ length: given.length }, (_, n) => 300 - given.length + n));
    expect(text).toContain(`${LONG[given[0]!]}\n${LONG[given[1]!]}`);
    expect(text).toContain("# Garden\n\nAlways answer in metres.\n\n## Beds\n\n- Note ");
    expect(text.match(/## Beds/g)).toHaveLength(1);
    expect(text).toContain(
      "## Trees\n\n- The oak is old.\n\n[Left out to fit: the rest of MEMORY.md.]",
    );

    // Under a later heading, the first note given still says what it is about.
    writeFileSync(file, `- First.\n\n${"Prose. ".repeat(500)}\n\n## Beds\n\n${LONG.join("\n")}\n`);
    expect(turnText(botsRoot, id)).toMatch(/\(this bot\):\n\n## Beds\n\n- Note /);
  });

  it("#8802: notes parted by § are given newest first too, and long prose keeps its beginning", () => {
    const { botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    writeFileSync(file, LONG.map((note) => note.slice(2)).join("\n§\n"));
    expect(numbers(turnText(botsRoot, id)).at(-1)).toBe(299);
    writeFileSync(file, LONG.map((note) => note.slice(2)).join("\n\n"));
    expect(numbers(turnText(botsRoot, id))[0]).toBe(0);
    // With one note after it, both its first lines and the note are given.
    writeFileSync(file, `${LONG.map((note) => note.slice(2)).join("\n\n")}\n\n- Likes tea.\n`);
    const both = turnText(botsRoot, id);
    expect(numbers(both)[0]).toBe(0);
    expect(both).toContain("- Likes tea.");
  });

  it("#8802: a note too large by itself is left out alone, wherever it is", () => {
    const { botsRoot, id } = setUp();
    const large = `- ${"z".repeat(TURN_MEMORY_MAX_BYTES)}`;
    for (const lines of [
      ["- Likes tea.", large],
      ["- Likes tea.", large, "- Runs."],
      [large, "- Likes tea."],
    ]) {
      writeFileSync(join(botsRoot, id, "MEMORY.md"), `${lines.join("\n")}\n`);
      const text = turnText(botsRoot, id);
      expect(text).toContain("- Likes tea.");
      expect(text).not.toContain("zzz");
      expect(text).toContain("[Left out to fit: the rest of MEMORY.md.]");
    }
  });

  it("#8802: with every file full, each still gives what was said last in it", () => {
    const { place, botsRoot, id } = setUp();
    mkdirSync(place.profile);
    const full = `${LONG.join("\n")}\n`;
    writeFileSync(join(place.profile, "USER.md"), full);
    writeFileSync(join(botsRoot, id, "USER.md"), full);
    writeFileSync(join(botsRoot, id, "MEMORY.md"), full);
    mkdirSync(join(botsRoot, id, "memory", "tasks"), { recursive: true });
    writeFileSync(join(botsRoot, id, "memory", "tasks", `${TASK}.md`), full);
    appendFileSync(join(botsRoot, id, "USER.md"), "- Prefers trains.\n");
    remember(place, id, TASK, "personal", "Lives in Lisbon.", PLANNER, 1000);
    remember(place, id, TASK, "bot", "Keeps a weekly plan.", PLANNER, 1000);
    remember(place, id, TASK, "task", "In this chat, answer in German.", PLANNER, 1000);
    const text = turnText(botsRoot, id, { taskId: TASK, profile: place.profile });
    for (const last of ["Prefers trains.", "Lives in Lisbon.", "a weekly plan.", "in German."])
      expect(text).toContain(last);
    const memory = text.slice(text.indexOf("From the person's"), text.indexOf("[Left out"));
    // The four headings and blank lines are over the limit's count.
    expect(Buffer.byteLength(memory)).toBeLessThan(TURN_MEMORY_MAX_BYTES + 400);
  });
});

describe("an item a bot replaces in place", () => {
  const THURSDAY = "The piano tuner comes Thursday morning.";
  const FRIDAY = "The piano tuner comes Friday at 2 PM.";

  it("#3736: replaces the item where it is, in its own scope, keeps what it was out of every turn, and records who saved each", () => {
    const { place, botsRoot, id, home } = setUp();
    const bot = { ...PLANNER, botId: id };
    const fixer = { ...bot, turnId: "turn-2" };
    remember(place, id, TASK, "task", "Bring the receipts.", bot, 1000);
    remember(place, id, TASK, "task", THURSDAY, bot, 1000);
    remember(place, id, TASK, "task", "Ask about the lab.", bot, 1000);
    expect(replace(place, id, TASK, "task", THURSDAY, FRIDAY, fixer, 2000)).toEqual({
      was: THURSDAY,
      text: FRIDAY,
      id: expect.any(String),
    });
    // In place: the items around it stay where they were.
    expect(readFileSync(join(botsRoot, id, "memory", "tasks", `${TASK}.md`), "utf8")).toBe(
      `- Bring the receipts.\n\n- ${FRIDAY}\n\n- Ask about the lab.\n`,
    );
    expect(items(place, id).find((item) => item.text === FRIDAY)).toEqual({
      scope: "task",
      text: FRIDAY,
      source: fixer,
    });
    const text = turnText(botsRoot, id, { taskId: TASK, profile: place.profile });
    expect(text).toContain(FRIDAY);
    expect(text).not.toContain(THURSDAY);
    // What it was is in the archive, with what took its place; no turn is given that.
    const archive = readFileSync(join(botsRoot, id, "archive", "memory.md"), "utf8");
    expect(archive).toContain(`- ${THURSDAY} <!-- archived `);
    expect(archive).toContain(`"replacedBy":"${FRIDAY}"`);
    expect(existsSync(join(home, "profile", "archive.md"))).toBe(false);
    // Nothing like it: nothing changes, and nothing is archived.
    expect(replace(place, id, TASK, "bot", "Never said.", FRIDAY, fixer, 3000)).toBeUndefined();
    // The same text again changes nothing.
    expect(replace(place, id, TASK, "task", FRIDAY, FRIDAY, fixer, 3000)).toEqual({
      was: FRIDAY,
      text: FRIDAY,
    });
  });

  it("#3736: refuses a replacement of an item changed since it was read, and says what it reads now", () => {
    const { place, botsRoot, id } = setUp();
    const bot = { ...PLANNER, botId: id };
    remember(place, id, TASK, "bot", THURSDAY, bot, 1000);
    // The person edits it from another device first.
    const [item] = listMemory(place, id).items;
    changeItem(place, id, item!.id, "The piano tuner comes Saturday at 9 AM.", 2000);
    // The bot, given the old text before that edit, tries to replace it.
    expect(() => replace(place, id, TASK, "bot", THURSDAY, FRIDAY, bot, 3000)).toThrow(
      "that memory changed since it was read: it now says “The piano tuner comes Saturday at 9 AM.”, and nothing was replaced",
    );
    expect(readFileSync(join(botsRoot, id, "MEMORY.md"), "utf8")).toBe(
      "- The piano tuner comes Saturday at 9 AM.\n",
    );
  });

  it("#3736: never lets a bot save an older line beside the correction that replaced it", () => {
    const { place, id } = setUp();
    const bot = { ...PLANNER, botId: id };
    remember(place, id, TASK, "personal", THURSDAY, bot, 1000);
    replace(place, id, TASK, "personal", THURSDAY, FRIDAY, bot, 2000);
    expect(() => remember(place, id, TASK, "personal", THURSDAY, bot, 3000)).toThrow(
      `that was corrected, and “${FRIDAY}” is what stands now`,
    );
    expect(items(place, id).map((item) => item.text)).toEqual([FRIDAY]);
    // The person may still put it back on purpose.
    addItem(place, id, "personal", THURSDAY, undefined, 4000);
    expect(items(place, id).map((item) => item.text)).toEqual([FRIDAY, THURSDAY]);
  });

  it.each(["bot", "personal"] as const)(
    "#8759: a note in %s memory can be corrected and forgotten after a year of corrections",
    (scope) => {
      const { place, botsRoot, id } = setUp();
      const bot = { ...PLANNER, botId: id };
      remember(place, id, TASK, scope, "Nothing yet.", bot, 1000);
      replace(place, id, TASK, scope, "Nothing yet.", THURSDAY, bot, 2000);
      const archive =
        scope === "bot"
          ? join(botsRoot, id, "archive/memory.md")
          : join(place.profile, "archive.md");
      const line = `${readFileSync(archive, "utf8").trimEnd().split("\n").at(-1)}\n`;
      const years = line.repeat(Math.ceil(BOT_FILE_MAX_BYTES / line.length));
      writeFileSync(archive, years);

      expect(replace(place, id, TASK, scope, THURSDAY, FRIDAY, bot, 3000)?.text).toBe(FRIDAY);
      expect(turnText(botsRoot, id, { profile: place.profile })).not.toContain(THURSDAY);
      const { id: change } = forget(place, id, TASK, scope, FRIDAY, bot, 4000)!;
      expect(items(place, id)).toEqual([]);
      const kept = readFileSync(archive, "utf8");
      expect(kept.startsWith(years)).toBe(true);
      expect(kept).toContain(change);
    },
  );

  it("#7310: a bot cannot save a fact the person corrected in its USER.md while it worked", () => {
    const { place, botsRoot, id } = setUp();
    const bot = { ...PLANNER, botId: id };
    writeFileSync(join(botsRoot, id, "USER.md"), `- ${THURSDAY}\n`);
    seeMemory(place, id, TASK);
    const listed = listMemory(place, id).items[0]!;
    editItem(place, id, listed.id, FRIDAY, 2000, { revision: listed.revision! });
    expect(() => remember(place, id, TASK, "bot", THURSDAY, bot, 3000)).toThrow(
      `that was corrected, and “${FRIDAY}” is what stands now`,
    );
    expect(readFileSync(join(botsRoot, id, "MEMORY.md"), "utf8")).toBe("");
    expect(items(place, id).map((item) => item.text)).toEqual([FRIDAY]);
    const next = turnText(botsRoot, id, { taskId: TASK, profile: place.profile });
    expect(next).toContain(FRIDAY);
    expect(next).not.toContain(THURSDAY);
    // A different scope stays independent. The person can still add the words on purpose.
    expect(remember(place, id, TASK, "task", THURSDAY, bot, 4000).existed).toBe(false);
    addItem(place, id, "bot", THURSDAY, undefined, 5000);
    expect(readFileSync(join(botsRoot, id, "MEMORY.md"), "utf8")).toContain(THURSDAY);
  });

  it("#7310: a bot follows corrections in USER.md only while the latest one stands", () => {
    const { place, botsRoot, id } = setUp();
    const bot = { ...PLANNER, botId: id };
    writeFileSync(join(botsRoot, id, "USER.md"), `- ${THURSDAY}\n`);
    const item = () => listMemory(place, id).items[0]!;
    changeItem(place, id, item().id, FRIDAY, 2000);
    changeItem(place, id, item().id, "Call on Saturday.", 3000);
    expect(() => remember(place, id, TASK, "bot", THURSDAY, bot, 4000)).toThrow(
      "that was corrected, and “Call on Saturday.” is what stands now",
    );
    changeItem(place, id, item().id, null, 5000);
    expect(remember(place, id, TASK, "bot", THURSDAY, bot, 6000).existed).toBe(false);
  });

  it("#3736: Undo puts back what it was, in place and as first saved, only while it reads what the bot left", () => {
    const { place, botsRoot, id } = setUp();
    const saver = { ...PLANNER, botId: id };
    const fixer = { ...saver, turnId: "turn-2" };
    writeFileSync(join(botsRoot, id, "USER.md"), `- Prefers mornings.\n- ${THURSDAY}\n`);
    seeMemory(place, id, TASK);
    replace(place, id, TASK, "bot", THURSDAY, FRIDAY, fixer, 2000);
    // A change its call's work item was never told of is found by its turn and its words.
    const change = { turnId: "turn-2", title: FRIDAY };
    expect(memoryChange(place, id, change)).toEqual({
      scope: "bot",
      file: "USER.md",
      was: { text: THURSDAY, source: { by: "earlier" }, updatedAt: expect.any(Number) },
      text: FRIDAY,
      source: fixer,
      at: 2000,
      state: "done",
      current: FRIDAY,
      reaches: true,
    });
    expect(revert(place, id, change, 3000)).toEqual({ was: FRIDAY, text: THURSDAY });
    expect(readFileSync(join(botsRoot, id, "USER.md"), "utf8")).toBe(
      `- Prefers mornings.\n- ${THURSDAY}\n`,
    );
    expect(items(place, id).find((item) => item.text === THURSDAY)?.source).toEqual({
      by: "earlier",
    });
    expect(memoryChange(place, id, change)).toMatchObject({ state: "undone", current: THURSDAY });
    expect(() => revert(place, id, change, 4000)).toThrow("that memory is already back");
    expect(() => revert(place, id, { ...change, turnId: "turn-9" }, 4000)).toThrow(
      "that change is no longer in the archive",
    );
  });

  it("#3736: Undo never writes over a newer edit, and says what the item reads now", () => {
    const { place, id } = setUp();
    const fixer = { ...PLANNER, botId: id, turnId: "turn-2" };
    remember(place, id, TASK, "personal", THURSDAY, { ...fixer, turnId: "turn-1" }, 1000);
    const { id: made } = replace(place, id, TASK, "personal", THURSDAY, FRIDAY, fixer, 2000)!;
    placeChange(place, id, made!, "item-7");
    const change = { turnId: "turn-2", itemId: "item-7", title: FRIDAY };
    const listed = listMemory(place, id).items.find((item) => item.text === FRIDAY);
    changeItem(place, id, listed!.id, "The piano tuner comes Friday at 3 PM.", 3000);
    expect(memoryChange(place, id, change)).toMatchObject({
      state: "changed",
      current: "The piano tuner comes Friday at 3 PM.",
    });
    expect(() => revert(place, id, change, 4000)).toThrow(
      "that memory changed since: it now says “The piano tuner comes Friday at 3 PM.”, so nothing was put back",
    );
    expect(readFileSync(join(place.profile, "USER.md"), "utf8")).toBe(
      "- The piano tuner comes Friday at 3 PM.\n",
    );
    // Removed since: nothing to put back, and nothing is.
    changeItem(place, id, listMemory(place, id).items[0]!.id, null, 5000);
    expect(memoryChange(place, id, change)).toMatchObject({ state: "gone", current: null });
    expect(() => revert(place, id, change, 6000)).toThrow(
      "that memory is gone since, so nothing was put back",
    );
    expect(listMemory(place, id).items).toEqual([]);
  });

  it("#3736: says a replaced item reaches the next turn only when the size limit leaves it in", () => {
    const { place, botsRoot, id } = setUp();
    const fixer = { ...PLANNER, botId: id, turnId: "turn-2" };
    writeFileSync(
      join(botsRoot, id, "MEMORY.md"),
      `- ${THURSDAY}\n${"- A long note.\n".repeat(TURN_MEMORY_MAX_BYTES / 15)}`,
    );
    seeMemory(place, id, TASK);
    replace(place, id, TASK, "bot", THURSDAY, FRIDAY, fixer, 2000);
    expect(memoryChange(place, id, { turnId: "turn-2", title: FRIDAY })).toMatchObject({
      current: FRIDAY,
      reaches: false,
    });
    expect(turnText(botsRoot, id, { taskId: TASK })).not.toContain(FRIDAY);
  });
});

describe("Undo of a correction holds to the change its receipt shows", () => {
  /** What the app has of a correction: its turn, the id of its row, and the row's title. */
  type Receipt = { turnId: string; row: string; title: string };
  /** A row's title as the app shows it. */
  const shown = (text: string) => engineRowTitle(text)!;
  let rows = 0;
  type Place = ReturnType<typeof setUp>["place"];

  /**
   * The bot's correction of `item` to `text` in its turn `turnId`, and the receipt its row leaves:
   * the engine tells the change its call's work item, unless `placed` is false.
   */
  function correct(
    place: Place,
    id: string,
    scope: "personal" | "bot" | "task",
    item: string,
    text: string,
    turnId: string,
    at: number,
    placed = true,
  ): Receipt {
    const by = { ...PLANNER, botId: id, turnId };
    const done = replace(place, id, TASK, scope, item, text, by, at);
    const row = `item-${++rows}`;
    if (placed) placeChange(place, id, done!.id!, row);
    // The row is titled by the item's words as the change left them.
    return { turnId, row, title: shown(done!.text) };
  }
  const undo = (place: Place, id: string, receipt: Receipt, at: number) =>
    revert(place, id, { turnId: receipt.turnId, itemId: receipt.row, title: receipt.title }, at);
  const read = (place: Place, id: string, receipt: Receipt) =>
    memoryChange(place, id, { turnId: receipt.turnId, itemId: receipt.row, title: receipt.title });
  const texts = (place: Place, id: string) => items(place, id).map((item) => item.text);

  it("#7310: a correction in USER.md leaves a different link with the same label alone", () => {
    const { place, botsRoot, id } = setUp();
    const bot = { ...PLANNER, botId: id };
    const old = "[Runbook](https://example.com/old)";
    const other = "[Runbook](https://example.com/other)";
    writeFileSync(join(botsRoot, id, "USER.md"), `- ${old}\n`);
    seeMemory(place, id, TASK);
    const listed = listMemory(place, id).items[0]!;
    const next = "[Deployment runbook](https://example.com/current)";
    editItem(place, id, listed.id, next, 2000, { revision: listed.revision! });
    expect(() => remember(place, id, TASK, "bot", old, bot, 3000)).toThrow("that was corrected");
    expect(remember(place, id, TASK, "bot", other, bot, 4000).existed).toBe(false);
    expect(readFileSync(join(botsRoot, id, "MEMORY.md"), "utf8")).toContain(other);
  });

  it("#7310: a link-only correction and its Undo each keep the replaced address out", () => {
    const { place, botsRoot, id } = setUp();
    const bot = { ...PLANNER, botId: id };
    const old = "[Runbook](https://example.com/old)";
    const next = "[Runbook](https://example.com/current)";
    writeFileSync(join(botsRoot, id, "USER.md"), `- ${old}\n`);
    seeMemory(place, id, TASK);
    const receipt = correct(place, id, "bot", "Runbook", next, "turn-2", 2000);
    expect(() => remember(place, id, TASK, "bot", old, bot, 3000)).toThrow("that was corrected");
    undo(place, id, receipt, 4000);
    expect(() => remember(place, id, TASK, "bot", next, bot, 5000)).toThrow("that was corrected");
    expect(readFileSync(join(botsRoot, id, "MEMORY.md"), "utf8")).toBe("");
    expect(remember(place, id, TASK, "bot", old, bot, 6000).existed).toBe(false);
  });

  it.each(["bot", "task", "personal"] as const)(
    "#8083: after Undo a chat follows a later edit and removal of the restored %s note",
    (scope) => {
      const { place, botsRoot, id } = setUp();
      addItem(place, id, scope, "Thursday.", TASK, 1000);
      const receipt = correct(place, id, scope, "Thursday.", "Friday.", "turn-2", 2000);
      undo(place, id, receipt, 3000);
      const now = () => read(place, id, receipt);
      const listed = () => listMemory(place, id).items[0]!;
      expect(now()).toMatchObject({ state: "undone", current: "Thursday." });
      changeItem(place, id, listed().id, "Saturday.", 4000);
      expect(now()).toMatchObject({ state: "changed", current: "Saturday.", reaches: true });
      expect(turnText(botsRoot, id, { taskId: TASK, profile: place.profile })).toContain(
        "Saturday.",
      );
      expect(() => undo(place, id, receipt, 5000)).toThrow("already back");
      changeItem(place, id, listed().id, null, 6000);
      expect(now()).toMatchObject({ state: "gone", current: null, reaches: false });
      addItem(place, id, scope, "Thursday.", TASK, 7000);
      expect(now()).toMatchObject({ state: "gone", current: null, reaches: false });
    },
  );

  it("#8083: when Thursday was saved again before Undo, the chat follows the copy Undo kept", () => {
    const { place, id } = setUp();
    addItem(place, id, "bot", "Thursday.", undefined, 1000);
    const receipt = correct(place, id, "bot", "Thursday.", "Friday.", "turn-2", 2000);
    addItem(place, id, "bot", "Thursday.", undefined, 2500);
    undo(place, id, receipt, 3000);
    expect(texts(place, id)).toEqual(["Thursday."]);
    expect(read(place, id, receipt)).toMatchObject({
      state: "undone",
      current: "Thursday.",
      reaches: true,
      was: { updatedAt: 1000 },
    });
    const kept = listMemory(place, id).items[0]!;
    expect(kept.updatedAt).toBe(2500);
    changeItem(place, id, kept.id, "Saturday.", 4000);
    expect(read(place, id, receipt)).toMatchObject({ state: "changed", current: "Saturday." });
  });

  it("#8083: an older Undo without the surviving note's id still reports what it put back", () => {
    const { place, botsRoot, id } = setUp();
    addItem(place, id, "bot", "Thursday.", undefined, 1000);
    const receipt = correct(place, id, "bot", "Thursday.", "Friday.", "turn-2", 2000);
    addItem(place, id, "bot", "Thursday.", undefined, 2500);
    undo(place, id, receipt, 3000);
    const archive = join(botsRoot, id, "archive/memory.md");
    writeFileSync(archive, readFileSync(archive, "utf8").replace(/,"restoredId":"[^"]+"/, ""));
    changeItem(place, id, listMemory(place, id).items[0]!.id, "Saturday.", 4000);
    expect(read(place, id, receipt)).toMatchObject({ state: "undone", current: "Thursday." });
  });

  it("#8083: after undoing a merge the chat follows the restored link, not its neighbour", () => {
    const { place, id } = setUp();
    addItem(place, id, "bot", "[Plan](https://example.com/a)", undefined, 1000);
    addItem(place, id, "bot", "Trip.", undefined, 1200);
    const receipt = correct(place, id, "bot", "Plan", "Trip.", "turn-2", 2000);
    undo(place, id, receipt, 3000);
    expect(read(place, id, receipt)).toMatchObject({ state: "undone", current: "Plan" });
    const note = listMemory(place, id).items[0]!;
    editItem(place, id, note.id, "[Plan](https://example.com/b)", 4000, {
      revision: note.revision!,
    });
    expect(read(place, id, receipt)).toMatchObject({ state: "changed", current: "Plan" });
    expect(texts(place, id)).toEqual(["Plan", "Trip."]);
  });

  it("#3736: a correction to words another item already holds leaves that item be, and Undo puts back only the one it took", () => {
    const { place, botsRoot, id } = setUp();
    addItem(place, id, "bot", "Water the ferns on Sunday.", undefined, 1000);
    addItem(place, id, "bot", "Water the palms on Sunday.", undefined, 1500);
    const receipt = correct(
      place,
      id,
      "bot",
      "Water the ferns on Sunday.",
      "Water the palms on Sunday.",
      "turn-2",
      2000,
    );
    expect(texts(place, id)).toEqual(["Water the palms on Sunday."]);
    undo(place, id, receipt, 3000);
    // Both again, in their places, each as its saver left it.
    expect(readFileSync(join(botsRoot, id, "MEMORY.md"), "utf8")).toBe(
      "- Water the ferns on Sunday.\n\n- Water the palms on Sunday.\n",
    );
    expect(listMemory(place, id).items.map(({ text, updatedAt }) => [text, updatedAt])).toEqual([
      ["Water the ferns on Sunday.", 1000],
      ["Water the palms on Sunday.", 1500],
    ]);
  });

  it("#3736: Undo of an item removed since is refused, even when the same words were saved again", () => {
    const { place, id } = setUp();
    addItem(place, id, "bot", "Return the library books on Monday.", undefined, 1000);
    const receipt = correct(
      place,
      id,
      "bot",
      "Return the library books on Monday.",
      "Return the library books on Tuesday.",
      "turn-2",
      2000,
    );
    changeItem(place, id, listMemory(place, id).items[0]!.id, null, 3000);
    addItem(place, id, "bot", "Return the library books on Tuesday.", undefined, 4000);
    expect(() => undo(place, id, receipt, 5000)).toThrow(
      "that memory is gone since, so nothing was put back",
    );
    expect(items(place, id)).toEqual([
      { scope: "bot", text: "Return the library books on Tuesday.", source: { by: "person" } },
    ]);
  });

  it("#3736: two corrections in one turn whose row titles read the same each undo only their own", () => {
    const { place, id } = setUp();
    const list = "Before the recital, check the music stand, the bench height, the lamp and ";
    addItem(place, id, "bot", "First list.", undefined, 1000);
    addItem(place, id, "bot", "Second list.", undefined, 1000);
    const one = correct(place, id, "bot", "First list.", `${list}the page turner.`, "turn-2", 2000);
    const two = correct(place, id, "bot", "Second list.", `${list}spare glasses.`, "turn-2", 2001);
    expect(one.title).toBe(two.title);
    undo(place, id, one, 3000);
    expect(texts(place, id)).toEqual(["First list.", `${list}spare glasses.`]);
    undo(place, id, two, 3001);
    expect(texts(place, id)).toEqual(["First list.", "Second list."]);
  });

  it("#3736: a receipt reads and undoes its own scope's change, never a longer one elsewhere that starts with its words", () => {
    const { place, id } = setUp();
    addItem(place, id, "bot", "Practice scales daily.", undefined, 1000);
    addItem(place, id, "personal", "Takes lessons on Mondays.", undefined, 1000);
    correct(
      place,
      id,
      "bot",
      "Practice scales daily.",
      "Recital pieces first, then scales.",
      "turn-2",
      2000,
    );
    const profile = correct(
      place,
      id,
      "personal",
      "Takes lessons on Mondays.",
      "Recital",
      "turn-2",
      2001,
    );
    expect(read(place, id, profile)).toMatchObject({ scope: "personal", text: "Recital" });
    undo(place, id, profile, 3000);
    expect(items(place, id).map(({ scope, text }) => `${scope}: ${text}`)).toEqual([
      "personal: Takes lessons on Mondays.",
      "bot: Recital pieces first, then scales.",
    ]);
  });

  it("#3736: Undo is refused after the item was edited away and back to the same words: that is the person's edit", () => {
    const { place, id } = setUp();
    addItem(place, id, "bot", "Swim on Tuesdays.", undefined, 1000);
    const receipt = correct(
      place,
      id,
      "bot",
      "Swim on Tuesdays.",
      "Swim on Wednesdays.",
      "turn-2",
      2000,
    );
    changeItem(place, id, listMemory(place, id).items[0]!.id, "Swim on Thursdays.", 3000);
    changeItem(place, id, listMemory(place, id).items[0]!.id, "Swim on Wednesdays.", 4000);
    expect(() => undo(place, id, receipt, 5000)).toThrow(
      "that memory changed since: it now says “Swim on Wednesdays.”, so nothing was put back",
    );
    expect(items(place, id)).toEqual([
      { scope: "bot", text: "Swim on Wednesdays.", source: { by: "person" } },
    ]);
  });

  it("#3736: a change never told its row is refused, with nothing written, when its words can't tell it from another", () => {
    const { place, botsRoot, id } = setUp();
    const list = "After the lesson, put away the metronome, the music folder, the pencil and ";
    addItem(place, id, "bot", "Tidy up.", undefined, 1000);
    addItem(place, id, "bot", "Pack up.", undefined, 1000);
    const one = correct(place, id, "bot", "Tidy up.", `${list}the stool.`, "turn-2", 2000, false);
    correct(place, id, "bot", "Pack up.", `${list}the lamp.`, "turn-2", 2001, false);
    const before = readFileSync(join(botsRoot, id, "MEMORY.md"), "utf8");
    const apart = "that change can't be told apart from another the bot made in that turn";
    expect(() => read(place, id, one)).toThrow(apart);
    expect(() => undo(place, id, one, 3000)).toThrow(apart);
    expect(readFileSync(join(botsRoot, id, "MEMORY.md"), "utf8")).toBe(before);
  });

  it("#3736: Undo puts the old item back as the file held it, a link's address and its line breaks with it", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    writeFileSync(
      file,
      "- [Studio key code](https://example.com/key)\n\n- Call the tuner\n  before noon.\n",
    );
    seeMemory(place, id, TASK);
    const before = readFileSync(file, "utf8");
    const key = correct(
      place,
      id,
      "bot",
      "Studio key code",
      "The studio key code changed.",
      "turn-2",
      2000,
    );
    const tuner = correct(
      place,
      id,
      "bot",
      "Call the tuner before noon.",
      "Call the tuner after lunch.",
      "turn-3",
      2100,
    );
    undo(place, id, key, 3000);
    undo(place, id, tuner, 3100);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("#3736: an edit since that keeps the words and changes only a link's address is newer, and Undo leaves it", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    addItem(place, id, "bot", "Tickets at the box office.", undefined, 1000);
    const receipt = correct(
      place,
      id,
      "bot",
      "Tickets at the box office.",
      "[Tickets](https://example.com/spring)",
      "turn-2",
      2000,
    );
    const listed = listMemory(place, id).items[0]!;
    editItem(place, id, listed.id, "[Tickets](https://example.com/autumn)", 3000, {
      revision: listed.revision!,
    });
    const before = readFileSync(file, "utf8");
    expect(read(place, id, receipt)).toMatchObject({ state: "changed", current: "Tickets" });
    expect(() => undo(place, id, receipt, 4000)).toThrow(
      "that memory changed since: it now says “Tickets”, so nothing was put back",
    );
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("#3736: Undo preserves a person's edit back to the bot's link or formatting", () => {
    const link = "[Route](https://example.com/one)";
    for (const other of ["[Route](https://example.com/two)", "**Route**"]) {
      const { place, botsRoot, id } = setUp();
      const file = join(botsRoot, id, "MEMORY.md");
      addItem(place, id, "bot", "Go by train.", undefined, 1000);
      const receipt = correct(place, id, "bot", "Go by train.", link, "turn-2", 2000);
      const edit = (text: string, at: number) => {
        const listed = listMemory(place, id).items[0]!;
        return editItem(place, id, listed.id, text, at, { revision: listed.revision! });
      };
      const before = readFileSync(file, "utf8");
      const archive = join(botsRoot, id, "archive/memory.md");
      const first = readFileSync(archive, "utf8");
      expect(edit(link, 2500)).toBe(false);
      expect(readFileSync(archive, "utf8")).toBe(first);
      expect(read(place, id, receipt).state).toBe("done");

      expect(edit(other, 3000)).toBe(true);
      expect(readFileSync(file, "utf8")).not.toBe(before);
      expect(edit(link, 4000)).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(before);
      const changed = readFileSync(archive, "utf8");
      expect(read(place, id, receipt)).toMatchObject({ state: "changed", current: "Route" });
      expect(() => undo(place, id, receipt, 5000)).toThrow("that memory changed since");
      expect(readFileSync(file, "utf8")).toBe(before);
      expect(readFileSync(archive, "utf8")).toBe(changed);
    }
  });

  it("#3736: Undo restores a wrapped item after a formatting change kept its words", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const wrapped = "- Call the tuner\n  before noon.\n";
    writeFileSync(file, wrapped);
    seeMemory(place, id, TASK);
    const receipt = correct(
      place,
      id,
      "bot",
      "Call the tuner before noon.",
      "Call the tuner **before noon**.",
      "turn-2",
      2000,
    );
    expect(read(place, id, receipt)).toMatchObject({ state: "done", differs: "formatting" });
    undo(place, id, receipt, 3000);
    expect(readFileSync(file, "utf8")).toBe(wrapped);
    expect(read(place, id, receipt).state).toBe("undone");
  });

  it("#3736: row-less changes whose rows read the same are refused, even when one's own words end in an ellipsis", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const start = "Rehearse the second movement slowly with the metronome at 6";
    expect(start).toHaveLength(59);
    addItem(place, id, "bot", "Warm up.", undefined, 1000);
    addItem(place, id, "bot", "Cool down.", undefined, 1000);
    const long = correct(
      place,
      id,
      "bot",
      "Warm up.",
      `${start}0, then 72.`,
      "turn-2",
      2000,
      false,
    );
    const cut = correct(place, id, "bot", "Cool down.", `${start}…`, "turn-2", 2001, false);
    expect(long.title).toBe(cut.title);
    const before = readFileSync(file, "utf8");
    const apart = "that change can't be told apart from another the bot made in that turn";
    for (const receipt of [long, cut]) {
      expect(() => read(place, id, receipt)).toThrow(apart);
      expect(() => undo(place, id, receipt, 3000)).toThrow(apart);
    }
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("#3736: a correction whose words, read as an item, are an item already leaves that item's line as it is", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    addItem(place, id, "bot", "Pack the red folder.", undefined, 1000);
    addItem(place, id, "bot", "Pack the blue folder.", undefined, 1200);
    const before = readFileSync(file, "utf8");
    const receipt = correct(
      place,
      id,
      "bot",
      "Pack the red folder.",
      "Pack the **blue** folder.",
      "turn-2",
      2000,
    );
    expect(readFileSync(file, "utf8")).toBe("\n- Pack the blue folder.\n");
    expect(read(place, id, receipt)).toMatchObject({
      state: "done",
      current: "Pack the blue folder.",
    });
    undo(place, id, receipt, 3000);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(listMemory(place, id).items.map(({ text, updatedAt }) => [text, updatedAt])).toEqual([
      ["Pack the red folder.", 1000],
      ["Pack the blue folder.", 1200],
    ]);
  });

  const HALL = "[Hall](https://example.com/a)";
  const ANNEX = "[Hall](https://example.com/b)";

  it("#6556: a correction that would lose its link to a note with the same words writes nothing", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    writeFileSync(file, `- ${HALL}\n- Studio\n  upstairs.\n`);
    seeMemory(place, id, TASK);
    const by = { ...PLANNER, botId: id, turnId: "turn-2" };
    remember(place, id, TASK, "bot", "Room.", by, 1000);
    const [before, listed] = [readFileSync(file, "utf8"), listMemory(place, id)];
    for (const item of ["Room.", "Studio upstairs."]) {
      expect(() => replace(place, id, TASK, "bot", item, ANNEX, by, 2000)).toThrow(
        "another note already has these words, with a different link or formatting. Change the words, or edit that note",
      );
    }
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(listMemory(place, id)).toEqual(listed);
    expect(existsSync(join(botsRoot, id, "archive", "memory.md"))).toBe(false);

    replace(place, id, TASK, "bot", "Room.", ANNEX.replace("Hall", "Annex"), by, 3000);
    expect(readFileSync(file, "utf8")).toBe(
      before.replace("Room.", ANNEX.replace("Hall", "Annex")),
    );
  });

  it("#6556: a correction takes the note with its very lines, and neither when it could be either", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const content = "- Oak shelf.\n  Left side.\n- Oak\n  shelf. Left side.\n";
    writeFileSync(file, content);
    seeMemory(place, id, TASK);
    const by = { ...PLANNER, botId: id };
    const to = (item: string) => replace(place, id, TASK, "bot", item, "Pine shelf.", by, 2000);
    expect(() => to("Oak shelf. Left side.")).toThrow(
      "more than one note reads like that, so nothing was replaced. Name it with its own line breaks",
    );
    expect(readFileSync(file, "utf8")).toBe(content);
    to("Oak\nshelf. Left side.");
    expect(readFileSync(file, "utf8")).toBe("- Oak shelf.\n  Left side.\n- Pine shelf.\n");
  });

  it("#6556: of two links with one name, a correction takes the one named with its address", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    const content = `- ${HALL}\n- ${ANNEX}\n`;
    writeFileSync(file, content);
    seeMemory(place, id, TASK);
    const by = { ...PLANNER, botId: id };
    expect(() => replace(place, id, TASK, "bot", "Hall", "Room", by, 2000)).toThrow(
      "more than one note has those words, each with its own link or formatting, so nothing was replaced",
    );
    expect(readFileSync(file, "utf8")).toBe(content);
    replace(place, id, TASK, "bot", ANNEX, "Room", by, 2000);
    expect(readFileSync(file, "utf8")).toBe(`- ${HALL}\n- Room\n`);
  });

  it("#6556: of two links with one name, Forget takes the one named with its address", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    writeFileSync(file, `- ${HALL}\n- ${ANNEX}\n`);
    const by = { ...PLANNER, botId: id };
    expect(forget(place, id, TASK, "bot", ANNEX, by, 2000)).toMatchObject({ text: "Hall" });
    expect(readFileSync(file, "utf8")).toBe(`- ${HALL}\n`);
  });

  it("#6556: Undo of a correction keeps its link when another note has the old words by then", () => {
    const { place, botsRoot, id } = setUp();
    const file = join(botsRoot, id, "MEMORY.md");
    writeFileSync(file, `- ${HALL}\n`);
    seeMemory(place, id, TASK);
    const receipt = correct(place, id, "bot", "Hall", "Room", "turn-2", 2000);
    writeFileSync(file, `- Room\n- ${ANNEX}\n`);
    expect(() => undo(place, id, receipt, 3000)).toThrow(
      "another note has the old words now, with a different link or formatting, so nothing was put back",
    );
    expect(readFileSync(file, "utf8")).toBe(`- Room\n- ${ANNEX}\n`);
    // Once that one is gone, Undo is still there.
    writeFileSync(file, "- Room\n");
    undo(place, id, receipt, 4000);
    expect(readFileSync(file, "utf8")).toBe(`- ${HALL}\n`);
  });

  it("#3736: the engine reads a row's title the way the app shows it", () => {
    for (const text of [
      "Short.",
      "  Two\tlines\n of it ",
      `${"x".repeat(59)}…`,
      `${"Long words ".repeat(8)}end.`,
      `${"y".repeat(58)}🌊🌊`,
      " \n ",
    ]) {
      expect(rowTitle(text)).toBe(engineRowTitle(text));
    }
  });
  it("#3736: says when a correction kept the item's words and changed only its link, its formatting or both", () => {
    const cases = [
      ["[Route](https://example.com/first)", "[Route](https://example.com/second)", "link"],
      ["Route", "**Route**", "formatting"],
      ["[Route](https://example.com/first)", "**[Route](https://example.com/second)**", "both"],
      ["Route", "Another route", undefined],
    ] as const;
    for (const [saved, text, differs] of cases) {
      const { place, id } = setUp();
      addItem(place, id, "bot", saved, undefined, 1000);
      const receipt = correct(place, id, "bot", "Route", text, "turn-2", 2000);
      const change = read(place, id, receipt);
      expect(change.state).toBe("done");
      expect(change.differs).toBe(differs);
      expect("differs" in change).toBe(differs !== undefined);
    }
  });
});
