// A new memory note as the person typed it (#6451): one note with its line breaks, spacing, links
// and code, the notes around it untouched, or nothing written and the reason said. Through the calls
// an app makes, on real files. No agent runs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot } from "../src/bots/index.ts";
import { botCallers, botReaders } from "../src/bots/work.ts";
import { remember, replace } from "../src/memory/index.ts";
import type { MemoryEntry } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";

const TASK = "task-1";
const SCOPES = ["bot", "personal", "task"] as const;
type Scope = (typeof SCOPES)[number];
type Answer = { value: unknown } | { refused: string };

/** An engine with two ready bots, a chat of the first and a profile; `again` is it started anew. */
function setUp() {
  const home = tempDir("memory-write-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  const path = recordPath();
  let ids = 0;
  // The first new id is the chat's.
  let record = testRecord(path, { newId: () => (ids++ === 0 ? TASK : `id-${ids}`) });
  const [botId, other] = ["Planner", "Packer"].map((name) => {
    const { id } = createBot(botsRoot, { name, job: "Plans.", agent: "codex", at: 0 });
    const db = new DatabaseSync(path);
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
       VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready')`,
    ).run(id, name);
    db.close();
    return id;
  }) as [string, string];
  record.commit({ id: "create", kind: "task.create", payload: { botId }, at: 1 });
  const place = () => ({ record, botsRoot, profile: join(home, "profile") });
  const at = (scope: Scope) =>
    scope === "personal"
      ? join(home, "profile", "USER.md")
      : join(botsRoot, botId, scope === "bot" ? "MEMORY.md" : `memory/tasks/${TASK}.md`);
  const ask = (kind: string, payload: Record<string, unknown> = {}): Answer => {
    const calls = { ...botReaders(place()), ...botCallers(place()) } as unknown as Record<
      string,
      (payload: Record<string, unknown>) => Answer
    >;
    return calls[kind]!({ botId, ...payload });
  };
  const notes = (scope: Scope, of = botId): MemoryEntry[] => {
    const answer = ask("bot.memory", { botId: of });
    if ("refused" in answer) throw new Error(answer.refused);
    const { items } = answer.value as { items: MemoryEntry[] };
    return items.filter((item) => item.scope === scope);
  };
  return {
    botId,
    other,
    place,
    ask,
    notes,
    write: (scope: Scope, text: string) =>
      ask("bot.memory.write", { scope, text, ...(scope === "task" ? { taskId: TASK } : {}) }),
    source: ({ id, revision }: MemoryEntry) => ask("bot.memory.source", { id, revision }),
    edit: ({ id, revision }: MemoryEntry, text: string) =>
      ask("bot.memory.edit", { id, revision, text }),
    put: (scope: Scope, content: string | Uint8Array) => {
      mkdirSync(dirname(at(scope)), { recursive: true });
      writeFileSync(at(scope), content);
    },
    file: (scope: Scope) => {
      try {
        return readFileSync(at(scope), "utf8");
      } catch {
        return "";
      }
    },
    bytes: (scope: Scope) => readFileSync(at(scope)),
    events: () => record.eventsAfter(0).length,
    again: () => {
      record = testRecord(path);
    },
  };
}

const NOTE = "Gate [map](https://example.com/gate)\n  Bring  two `keys`.\n\tBack door.";
const FENCE = "```sh\nmake plan\n\n  make pack\n```";

describe("#6451: a new note keeps what the person typed", () => {
  it.each(SCOPES)(
    "#6451: line breaks, spacing, a link and code stay in %s, also after a restart",
    (scope) => {
      const e = setUp();
      const around = "# Notes\n\n- Likes [tea](https://example.com/tea).\n* Runs  on Fridays.";
      e.put(scope, around);
      const before = e.notes(scope);
      const others = SCOPES.filter((each) => each !== scope);
      expect(e.write(scope, NOTE)).toEqual({ value: {} });
      expect(e.file(scope)).toBe(`${around}\n\n- ${NOTE}\n`);
      for (const each of others) expect(e.file(each)).toBe("");
      const check = () => {
        const listed = e.notes(scope);
        expect(listed).toHaveLength(3);
        expect(listed[2]).toMatchObject({
          text: "Gate map\nBring  two keys.\nBack door.",
          source: { by: "person" },
        });
        // The notes around it are still whoever's they were.
        for (const [index, { text, source, updatedAt }] of before.entries())
          expect(listed[index]).toMatchObject({ text, source, updatedAt });
        expect(e.source(listed[2]!)).toMatchObject({ value: { text: NOTE } });
        // A bot's own page never shows another's.
        expect(e.notes(scope, e.other)).toHaveLength(scope === "personal" ? 3 : 0);
      };
      check();
      e.again();
      check();
    },
  );

  it.each([
    ["a fenced block", FENCE],
    ["spaces before its first word", "  Oak shelf.\n    Left side."],
    ["a list mark", "- Oak shelf."],
    ["a heading's mark", "# Oak shelf"],
    ["spaces at the end of a line", "Oak shelf.  \nLeft side."],
  ])("#6451: %s stays, and the note after it is one of its own", (_what, text) => {
    const e = setUp();
    e.put("bot", "- Likes tea.\n");
    expect(e.write("bot", text)).toEqual({ value: {} });
    expect(e.write("bot", "Runs on Fridays.")).toEqual({ value: {} });
    const listed = e.notes("bot");
    expect(listed).toHaveLength(3);
    expect(e.source(listed[1]!)).toMatchObject({ value: { text } });
    expect(e.file("bot").startsWith("- Likes tea.\n")).toBe(true);
    expect(e.file("bot").endsWith("\n\n- Runs on Fridays.\n")).toBe(true);
  });

  it("#6451: only the blank lines around it go, and a field's line breaks are the file's own", () => {
    const e = setUp();
    expect(e.write("personal", "\n \nOak shelf.\r\nLeft side.\r\n\r\n")).toEqual({ value: {} });
    expect(e.file("personal")).toBe("- Oak shelf.\nLeft side.\n");
  });

  it.each(
    SCOPES.flatMap((scope) => [
      {
        scope,
        end: "a line break",
        around: "# Notes\r\n\r\n- Likes tea.\r\n* Runs  on Fridays.\r\n",
      },
      { scope, end: "no line break", around: "# Notes\r\n\r\n- Likes tea.\r\n* Runs  on Fridays." },
    ]),
  )(
    "#6451: a CRLF file with $end at its end stays CRLF in $scope, and a new line can be added to a note there",
    ({ scope, around }) => {
      const e = setUp();
      e.put(scope, around);
      const before = `${around}${around.endsWith("\n") ? "" : "\r\n"}\r\n`;
      expect(e.write(scope, "Oak shelf.")).toEqual({ value: {} });
      expect(e.file(scope)).toBe(`${before}- Oak shelf.\r\n`);
      expect(e.write(scope, NOTE)).toEqual({ value: {} });
      expect(e.write(scope, FENCE)).toEqual({ value: {} });
      const rest = `\r\n- ${NOTE}\n\n${FENCE}\n`.replace(/\r?\n/g, "\r\n");
      expect(e.file(scope)).toBe(`${before}- Oak shelf.\r\n${rest}`);
      // The very same note is still known by its words, whatever ends its lines.
      expect(e.write(scope, NOTE)).toEqual({ value: {} });
      expect(e.file(scope)).toBe(`${before}- Oak shelf.\r\n${rest}`);

      // One line becomes two, in the note just added and in one that was there.
      expect(e.edit(e.notes(scope)[2]!, "Oak shelf.\n  Left side.")).toMatchObject({ value: {} });
      expect(e.edit(e.notes(scope)[0]!, "Likes tea.\nNo milk.")).toMatchObject({ value: {} });
      expect(e.file(scope)).toBe(
        `${before.replace("tea.", "tea.\r\nNo milk.")}- Oak shelf.\r\n  Left side.\r\n${rest}`,
      );
    },
  );

  it("#6451: a file with both kinds of line break gets no third way, and its one-line notes stay guarded", () => {
    const e = setUp();
    const mixed = "- Likes tea.\r\n- Runs on Fridays.\n";
    e.put("bot", mixed);
    expect(e.write("bot", "Oak shelf.\nLeft side.")).toEqual({ value: {} });
    const added = `${mixed}\n- Oak shelf.\nLeft side.\n`;
    expect(e.file("bot")).toBe(added);
    expect(e.edit(e.notes("bot")[0]!, "Likes tea.\nNo milk.")).toEqual({
      refused: "This note can't be edited here. Ask Planner to change it.",
    });
    expect(e.file("bot")).toBe(added);
  });

  it("#6451: the very same note again writes nothing, and a new line break is a new note", () => {
    const e = setUp();
    e.put("bot", `- ${NOTE}\n`);
    const events = e.events();
    expect(e.write("bot", NOTE)).toEqual({ value: {} });
    expect(e.file("bot")).toBe(`- ${NOTE}\n`);
    expect(e.events()).toBe(events);
    e.put("bot", "- Oak shelf. Left side.\n");
    expect(e.write("bot", "Oak shelf.\nLeft side.")).toEqual({ value: {} });
    expect(e.file("bot")).toBe("- Oak shelf. Left side.\n\n- Oak shelf.\nLeft side.\n");
  });

  it("#6451: a bot's own save, and an app's from before, still go on one line", () => {
    const e = setUp();
    remember(e.place(), e.botId, TASK, "bot", "Oak\nshelf.", { by: "person" }, 5);
    expect(e.ask("bot.memory.add", { scope: "bot", text: "Left\n  side." })).toEqual({ value: {} });
    expect(e.file("bot")).toBe("- Oak shelf.\n\n- Left side.\n");
  });
});

it.each(["bot", "personal"] as const)(
  "#7441: Remember this keeps a pasted address on two lines in %s, with its source",
  (scope) => {
    const e = setUp();
    const text = "12 North Street\nFlat  4";
    const from = { kind: "passage" };
    const add = (text: string) => e.ask("bot.memory.add", { scope, text, from });
    expect(add(text)).toEqual({ value: {} });
    e.again();
    expect(e.notes(scope)).toMatchObject([{ text, source: { by: "person", from } }]);
    expect(e.source(e.notes(scope)[0]!)).toMatchObject({ value: { text } });
    expect(add(text)).toEqual({ value: {} });
    expect(add("First note.\n\nSecond note.")).toHaveProperty("refused");
    expect(e.file(scope)).toBe(`- ${text}\n`);
  },
);

it("#7441: a reference keeps its lines even beside an older one-line address", () => {
  const e = setUp();
  const text = "12 North Street\nFlat 4";
  const from = { kind: "file", name: "address.txt" };
  e.put("bot", "- 12 North Street Flat 4\n");
  expect(e.ask("bot.memory.add", { scope: "bot", text, from })).toEqual({ value: {} });
  expect(e.file("bot")).toBe(`- 12 North Street Flat 4\n\n- ${text}\n`);
  expect(e.notes("bot")[1]?.source).toEqual({ by: "person", from });
});

describe("#6451: what can't be one note is refused, and nothing is written", () => {
  const SEVERAL = "That would become more than one note, so it wasn't saved.";
  const NONE =
    "Clawtrate couldn't read this as one note. Try one paragraph of plain text without a heading.";
  it("#7591: a note with a heading can be saved as the suggested plain paragraph", () => {
    const e = setUp();
    e.put("bot", "- Likes tea.\n");
    expect(e.write("bot", "Tulips.\n# Roses")).toEqual({ refused: NONE });
    expect(e.write("bot", "Tulips and roses.")).toEqual({ value: {} });
    expect(e.file("bot")).toBe("- Likes tea.\n\n- Tulips and roses.\n");
  });

  it.each([
    ["Tulips.\n\nRoses.", SEVERAL],
    ["Tulips.\n- Roses.", SEVERAL],
    ["Run this:\n```\nmake\n```", SEVERAL],
    ["Tulips.\n# Roses", NONE],
    ["Tulips.\n<!-- pending", NONE],
    ["<!-- done -->", NONE],
    [" \n\t\n", "A memory needs some text."],
    ["x".repeat(2001), "A memory is at most 2000 characters."],
  ])("#6451: %j", (text, refused) => {
    const e = setUp();
    e.put("bot", "- Likes tea.\n");
    const events = e.events();
    expect(e.write("bot", text)).toEqual({ refused });
    expect(e.file("bot")).toBe("- Likes tea.\n");
    expect(e.events()).toBe(events);
  });

  it("#6451: one that reads like a note there but links elsewhere isn't dropped as saved", () => {
    const e = setUp();
    const there = "- See [the plan](https://example.com/one).\n";
    e.put("bot", there);
    expect(e.write("bot", "See [the plan](https://example.com/two).")).toEqual({
      refused:
        "Another note already has these words, with a different link or formatting. Change the words, or edit that note.",
    });
    expect(e.file("bot")).toBe(there);
  });

  it("#6451: a file whose end hides a new note, or whose bytes can't be kept, stays as it is", () => {
    const e = setUp();
    e.put("bot", "- Likes tea.\n\n<!-- pending\n");
    expect(e.write("bot", "Oak shelf.")).toEqual({
      refused: "The end of that file would hide a new item.",
    });
    expect(e.file("bot")).toBe("- Likes tea.\n\n<!-- pending\n");
    const bytes = Buffer.from([0x2d, 0x20, 0x54, 0xe9, 0x61, 0x0a]);
    e.put("bot", bytes);
    expect(e.write("bot", "Oak shelf.")).toEqual({
      refused: "This memory file has characters that can't be read, so nothing was added to it.",
    });
    expect(e.bytes("bot")).toEqual(bytes);
    // A byte order mark says nothing of the notes.
    e.put("bot", "\uFEFF- Likes tea.\n");
    expect(e.write("bot", "Oak shelf.")).toEqual({ value: {} });
    expect(e.notes("bot").map(({ text }) => text)).toEqual(["Likes tea.", "Oak shelf."]);
  });

  it("#6451: another bot's chat takes no note", () => {
    const e = setUp();
    const note = { botId: e.other, scope: "task", taskId: TASK, text: "Oak shelf." };
    expect(e.ask("bot.memory.write", note)).toEqual({ refused: "That conversation is gone." });
  });
});

const notes = [
  { name: "Travel plans.md", text: "See [map](https://example.com/west)." },
  { name: "packing.txt", text: "Pack boots." },
];

it("#8113: one Undo restores the original bytes and leaves other bots and earlier notes alone", () => {
  const e = setUp();
  const before = "# Trips\r\n\r\n- Leave early.";
  e.put("bot", before);
  const saved = e.ask("bot.memory.import", { notes });
  if ("refused" in saved) throw new Error(saved.refused);
  expect(
    e
      .notes("bot")
      .slice(1)
      .map((item) => item.source),
  ).toEqual(notes.map(({ name }) => ({ by: "person", importedFile: name })));
  const { undo } = saved.value as { undo: string };
  expect(e.ask("bot.memory.undo-import", { botId: e.other, undo })).toHaveProperty("refused");
  expect(e.ask("bot.memory.undo-import", { undo })).toEqual({ value: { removed: 2 } });
  expect(e.file("bot")).toBe(before);
  expect(e.ask("bot.memory.undo-import", { undo })).toHaveProperty("refused");
});

it("#8113: Undo keeps a bot correction, a new copy and a changed link with the same words", () => {
  const e = setUp();
  const more = [
    ...notes,
    { name: "days.txt", text: "Sunday." },
    { name: "days.txt", text: "Monday." },
  ];
  const saved = e.ask("bot.memory.import", { notes: more });
  if ("refused" in saved) throw new Error(saved.refused);
  const { undo } = saved.value as { undo: string };
  const bot = { by: "bot", botId: e.botId, taskId: TASK, turnId: "turn-1" } as const;
  replace(e.place(), e.botId, TASK, "bot", "Pack boots.", "Pack shoes.", bot, Date.now());
  const sunday = e.notes("bot").find((item) => item.text === "Sunday.")!;
  expect(e.ask("bot.memory.remove", { id: sunday.id, revision: sunday.revision })).toHaveProperty(
    "value",
  );
  e.write("bot", "Sunday.");
  e.put("bot", e.file("bot").replace("/west", "/east"));
  expect(e.ask("bot.memory.undo-import", { undo })).toEqual({ value: { removed: 1 } });
  expect(e.file("bot")).toContain("/east");
  expect(e.notes("bot").map((item) => item.text)).toEqual(["See map.", "Pack shoes.", "Sunday."]);
  expect(e.notes("bot")[1]?.source).toEqual(bot);
});

it("#8113: an invalid or duplicate selection cannot partially import or relabel an existing note", () => {
  const e = setUp();
  e.put("bot", "- Pack **boots**.\n");
  const before = e.notes("bot");
  for (const batch of [
    notes,
    [notes[0], notes[0]],
    [notes[0], { name: "../notes.txt", text: "Late." }],
    [],
  ]) {
    expect(e.ask("bot.memory.import", { notes: batch })).toHaveProperty("refused");
    expect(e.notes("bot")).toEqual(before);
  }
  e.put("bot", new Uint8Array([255, 10]));
  expect(e.ask("bot.memory.import", { notes })).toHaveProperty("refused");
  expect([...e.bytes("bot")]).toEqual([255, 10]);
});

it("#8113: Knowledge counts only notes from its own file, even when an import shares its name", () => {
  const e = setUp();
  expect(e.ask("bot.memory.import", { notes })).toHaveProperty("value");
  e.again();
  expect(e.ask("bot.references")).toMatchObject({ value: { files: [], memory: [] } });
  const name = "packing.txt";
  const text = "Take the tram.";
  expect(e.ask("bot.reference.add", { name, text })).toEqual({ value: {} });
  const from = { kind: "file", name };
  expect(e.ask("bot.memory.add", { scope: "bot", text, from })).toHaveProperty("value");
  expect(e.ask("bot.references")).toMatchObject({ value: { memory: [{ text, from }] } });
});
