// Links with one name in one memory file (#6556): each is told apart by its address, so a bot's
// change, its Undo and its Forget are of that very one, and nothing is changed where two are the
// same. On a real record and files, through the calls the bot's tools make. Every text is invented.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot } from "../src/bots/index.ts";
import {
  editItem,
  forget,
  listMemory,
  placeChange,
  putItemBack,
  removeItem,
  replace,
  restore,
  revert,
  seeMemory,
  watchMemory,
  writtenByPerson,
  type Listed,
  type MemoryPlace,
} from "../src/memory/index.ts";
import type { MemorySource } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";

const TASK = "task-1";
const TURN = "turn-1";
const HALL = "[Hall](https://example.com/a)";
const ANNEX = "[Hall](https://example.com/b)";
const CABIN = "[Hall](https://example.com/c)";
const SINCE = "saved by someone else after this run began";
const NOT_BACK = "another note has the old words now";
const lines = (...items: string[]) => items.map((each) => `- ${each}\n`).join("");

/** A bot whose memory the person wrote as `content`, in a turn that began with it. */
function setUp(content: string, scope: "bot" | "personal" = "bot") {
  const home = tempDir("memory-same-name-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  const path = recordPath();
  let ids = 0;
  // The first new id is the task's.
  let record = testRecord(path, { newId: () => (ids++ === 0 ? TASK : `id-${ids}`) });
  const { id } = createBot(botsRoot, { name: "Planner", job: "Plans.", agent: "codex" });
  const sql = (text: string, ...values: string[]) => {
    const db = new DatabaseSync(path);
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
  const file = scope === "bot" ? join(botsRoot, id, "MEMORY.md") : join(home, "profile", "USER.md");
  const by: MemorySource = { by: "bot", botId: id, taskId: TASK, turnId: TURN };
  let at = 1000;
  mkdirSync(dirname(file), { recursive: true });
  // Looked at with nothing in it first, so all of it is the person's.
  writeFileSync(file, "");
  seeMemory(place(), id);
  if (scope === "bot")
    writtenByPerson(place(), id, "MEMORY.md", content, ++at, () => writeFileSync(file, content));
  else {
    writeFileSync(file, content);
    listMemory(place(), id);
    sql(`UPDATE memory_items SET source_json = json_set(source_json, '$.by', 'person')`);
  }
  watchMemory(place(), () => 1);
  const begins = () => seeMemory(place(), id, TASK);
  begins();
  const listed = (text: string, nth = 0) => {
    const { id: item, ...rest } = listMemory(place(), id).items.filter(
      (each) => each.text === text,
    )[nth]!;
    return { item, as: rest as Listed };
  };
  return {
    begins,
    sql,
    read: () => readFileSync(file, "utf8"),
    /** Changed by another program. */
    write: (text: string) => writeFileSync(file, text),
    sources: () => listMemory(place(), id).items.map(({ source }) => source.by),
    /** The bot's correction, whose receipt is `row`. */
    corrects: (item: string, to: string, row = "row") => {
      const done = replace(place(), id, TASK, scope, item, to, by, ++at);
      placeChange(place(), id, done!.id!, row);
    },
    undoes: (title: string, row = "row") =>
      revert(place(), id, { turnId: TURN, itemId: row, title }, ++at),
    forgets: (item: string) => forget(place(), id, TASK, scope, item, by, ++at),
    restores: (title: string) => restore(place(), id, TURN, title),
    person: {
      edits: (text: string, to: string) => {
        const { item, as } = listed(text);
        editItem(place(), id, item, to, ++at, as);
      },
      removes: (text: string, nth?: number) => {
        const { item, as } = listed(text, nth);
        return removeItem(place(), id, item, as, ++at);
      },
      putsBack: ({ undo, text }: { undo: string; text: string }) =>
        putItemBack(place(), id, undo, text),
    },
    restarts: () => {
      record.close();
      record = testRecord(path);
    },
  };
}

describe("#6556: a bot's change of one of two links with one name", () => {
  it.each(["bot", "personal"] as const)(
    "#6556: is made after other notes changed in the same turn, one link and then the other, in %s",
    (scope) => {
      const e = setUp(lines(HALL, ANNEX, "Milk.", "Tea."), scope);
      expect(e.sources()).toEqual(["person", "person", "person", "person"]);
      e.corrects("Milk.", "Oats.");
      e.person.edits("Tea.", "Green tea.");
      e.write(`${e.read()}- Figs.\n`);
      e.corrects(ANNEX, "Room.");
      e.corrects("Oats.", "Rye.");
      e.corrects("Hall", "Lobby.");
      expect(e.read()).toBe(lines("Lobby.", "Room.", "Rye.", "Green tea.", "Figs."));
    },
  );

  it("#6556: is refused for one saved again since the turn began, and made for the one that stayed", () => {
    const e = setUp(lines(HALL, ANNEX));
    e.write(lines(HALL));
    e.sources();
    e.write(lines(HALL, ANNEX));
    expect(() => e.corrects(ANNEX, "Room.")).toThrow(SINCE);
    expect(() => e.forgets(ANNEX)).toThrow(SINCE);
    expect(e.read()).toBe(lines(HALL, ANNEX));
    e.corrects(HALL, "Lobby.");
    expect(e.read()).toBe(lines("Lobby.", ANNEX));
    // Its next turn is given the one there now.
    e.begins();
    e.corrects("Hall", "Room.");
    expect(e.read()).toBe(lines("Lobby.", "Room."));
  });

  it("#6556: stays refused between two that are just the same once their file changed, and by the name alone", () => {
    const e = setUp(lines(HALL, HALL, ANNEX, "Milk."));
    expect(() => e.corrects("Hall", "Room.")).toThrow("more than one note has those words");
    e.corrects("Milk.", "Oats.");
    expect(() => e.corrects(HALL, "Room.")).toThrow(SINCE);
    expect(e.read()).toBe(lines(HALL, HALL, ANNEX, "Oats."));
    e.corrects(ANNEX, "Room.");
    expect(e.read()).toBe(lines(HALL, HALL, "Room.", "Oats."));
  });

  it("#6556: is made for notes from before ids, listed or not, and one added in the file is not taken for either", () => {
    const e = setUp(lines(HALL, ANNEX, "Milk."));
    e.sql(`UPDATE memory_items SET source_json = '{"by":"person"}'`);
    e.restarts();
    e.begins();
    e.write(lines(CABIN, HALL, ANNEX, "Milk."));
    e.corrects("Milk.", "Oats.");
    expect(() => e.corrects(CABIN, "Den.")).toThrow(SINCE);
    e.corrects(ANNEX, "Room.");
    expect(e.read()).toBe(lines(CABIN, HALL, "Room.", "Oats."));
  });
});

it.each(["bot", "personal"] as const)(
  "#7910: a link edited during a run stays out of reach until the next run in %s",
  (scope) => {
    const e = setUp(lines(HALL, "Tea."), scope);
    e.person.edits("Hall", ANNEX);
    expect(() => e.forgets("Hall")).toThrow(SINCE);
    expect(() => e.corrects("Hall", "Room.")).toThrow(SINCE);
    e.corrects("Tea.", "Coffee.");
    expect(() => e.forgets(ANNEX)).toThrow(SINCE);
    expect(e.read()).toBe(lines(ANNEX, "Coffee."));
    e.begins();
    e.corrects("Hall", CABIN, "second");
    expect(e.read()).toBe(lines(CABIN, "Coffee."));
    e.forgets("Hall");
    expect(e.read()).toBe(lines("Coffee."));
  },
);

it("#7910: a bot can edit its own correction again until a person changes the address", () => {
  const e = setUp(lines(HALL));
  e.corrects("Hall", ANNEX);
  e.corrects(ANNEX, CABIN, "second");
  expect(e.read()).toBe(lines(CABIN));
  e.person.edits("Hall", HALL);
  expect(() => e.corrects("Hall", "Cancelled.", "third")).toThrow(SINCE);
  expect(e.read()).toBe(lines(HALL));
});

describe("#6556: Undo beside a link with the same name", () => {
  it("#6556: puts back that very link in its place, and both can be changed after", () => {
    const e = setUp(lines("First.", HALL, ANNEX, "Last."));
    const before = e.read();
    e.corrects(ANNEX, "Room.");
    e.restarts();
    e.undoes("Room.");
    expect(e.read()).toBe(before);
    expect(e.sources()).toEqual(["person", "person", "person", "person"]);
    expect(() => e.undoes("Room.")).toThrow("already back");
    e.begins();
    e.corrects("First.", "One.");
    e.corrects(HALL, "Lobby.", "again");
    e.undoes("Lobby.", "again");
    expect(e.read()).toBe(before.replace("First.", "One."));
  });

  it.each([
    ["the last first", ["annex", "hall"]],
    ["the first first", ["hall", "annex"]],
  ])("#6556: puts back both when both were corrected, %s", (_what, order) => {
    const e = setUp(lines(HALL, ANNEX));
    e.corrects(HALL, "Lobby.", "hall");
    e.corrects("Hall", "Room.", "annex");
    for (const row of order) {
      if (row === "hall") e.undoes("Lobby.", row);
      else e.undoes("Room.", row);
    }
    expect(e.read()).toBe(lines(HALL, ANNEX));
  });

  it("#6556: puts back a link that went into another note, and leaves that one", () => {
    const e = setUp(lines(HALL, ANNEX, "Room."));
    e.corrects(ANNEX, "Room.");
    expect(e.read()).toBe(lines(HALL, "Room."));
    e.undoes("Room.");
    expect(e.read()).toBe(lines(HALL, ANNEX, "Room."));
  });

  it("#6556: goes by the note that stood beside it, also when its address changed, and by no newer one", () => {
    const e = setUp(lines(HALL, ANNEX));
    e.corrects(ANNEX, "Room.");
    e.person.edits("Hall", CABIN);
    e.undoes("Room.");
    expect(e.read()).toBe(lines(CABIN, ANNEX));

    const other = setUp(lines(HALL, ANNEX));
    other.corrects(ANNEX, "Room.");
    other.person.removes("Hall");
    other.write(lines(HALL, "Room."));
    expect(() => other.undoes("Room.")).toThrow(NOT_BACK);
    expect(other.read()).toBe(lines(HALL, "Room."));
  });

  it("#6556: never makes two that are just the same", () => {
    const e = setUp(lines(HALL, ANNEX));
    e.corrects(ANNEX, "Room.");
    e.person.edits("Hall", ANNEX);
    e.undoes("Room.");
    expect(e.read()).toBe(lines(ANNEX));
  });

  it("#6556: of a Forget, the bot's or the person's, brings back that very link, which the bot can still change", () => {
    const e = setUp(lines(HALL, ANNEX));
    e.forgets(ANNEX);
    expect(e.read()).toBe(lines(HALL));
    e.restores("Hall");
    expect(e.read()).toBe(lines(HALL, ANNEX));
    e.person.putsBack(e.person.removes("Hall", 1));
    expect(e.read()).toBe(lines(HALL, ANNEX));
    e.corrects(ANNEX, "Room.");
    e.corrects("Hall", "Lobby.");
    expect(e.read()).toBe(lines("Lobby.", "Room."));
  });

  it("#6556: puts back a note beside one with the same words on other lines", () => {
    const content = "- Oak shelf.\n  Left side.\n- Oak\n  shelf. Left side.\n";
    const e = setUp(content);
    e.corrects("Oak\nshelf. Left side.", "Pine.");
    e.undoes("Pine.");
    expect(e.read()).toBe(content);
  });
});

it.each(["bot", "personal"] as const)(
  "#7909: Forget needs the address of one of two links with the same name in %s",
  (scope) => {
    for (const original of [lines(HALL, ANNEX), lines(ANNEX, HALL)]) {
      const e = setUp(original, scope);
      expect(() => e.forgets("Hall")).toThrow(
        "more than one note has those words, each with its own link or formatting, so nothing was forgotten",
      );
      expect(e.read()).toBe(original);
      e.forgets(ANNEX);
      expect(e.read()).toBe(lines(HALL));
      e.restores("Hall");
      expect(e.read()).toBe(original);
    }
  },
);

it("#7909: shortening two matching link notes to one line cannot choose which to forget", () => {
  const original = lines("Visit\n  " + HALL, "Visit\n  " + ANNEX);
  const e = setUp(original);
  expect(() => e.forgets("Visit Hall")).toThrow("nothing was forgotten");
  expect(e.read()).toBe(original);
});
