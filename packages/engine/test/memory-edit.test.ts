// An edit of one memory note (#6382): it changes that note alone, byte for byte, or nothing. Through
// the calls an app makes, on files in a bot's folder and in the person's profile. No agent runs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { botCallers, botReaders } from "../src/bots/work.ts";
import { createBot } from "../src/bots/index.ts";
import type { MemoryEntry } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";

const TASK = "task-1";
/** Where a note can be: the bot's two files, a chat's notes and the person's profile. */
const FILES = ["USER.md", "MEMORY.md", `memory/tasks/${TASK}.md`, "profile"] as const;
type File = (typeof FILES)[number];

type Answer = { value: unknown } | { refused: string };

/** An engine with one ready bot, one chat and a profile, and the calls an app makes of its memory. */
function setUp(file: File, content: string | Uint8Array) {
  const home = tempDir("memory-edit-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  const path = recordPath();
  let ids = 0;
  // The first new id is the chat's.
  const record = testRecord(path, { newId: () => (ids++ === 0 ? TASK : `id-${ids}`) });
  const { id: botId } = createBot(botsRoot, {
    name: "Planner",
    job: "Plans.",
    agent: "codex",
    at: 0,
  });
  const db = new DatabaseSync(path);
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES (?, 'Planner', 'null', 'codex', 'full', 0, 'ready')`,
  ).run(botId);
  db.close();
  record.commit({ id: "create", kind: "task.create", payload: { botId }, at: 1 });
  const place = { record, botsRoot, profile: join(home, "profile") };
  const at = file === "profile" ? join(place.profile, "USER.md") : join(botsRoot, botId, file);
  mkdirSync(dirname(at), { recursive: true });
  writeFileSync(at, content);
  const calls = { ...botReaders(place), ...botCallers(place) } as unknown as Record<
    string,
    (payload: Record<string, unknown>) => Answer
  >;
  const ask = (kind: string, payload: Record<string, unknown> = {}): Answer =>
    calls[kind]!({ botId, ...payload });
  /** The notes of the file, as an app lists them. */
  const notes = (): MemoryEntry[] => {
    const answer = ask("bot.memory");
    if ("refused" in answer) throw new Error(answer.refused);
    return (answer.value as { items: MemoryEntry[] }).items;
  };
  return {
    ask,
    notes,
    /** What an edit of the note starts from. */
    source: ({ id, revision }: MemoryEntry) => ask("bot.memory.source", { id, revision }),
    /** An edit of what the note's source gave, while its file is as it was listed. */
    edit: ({ id, revision }: MemoryEntry, text: string) =>
      ask("bot.memory.edit", { id, revision, text }),
    /** An edit as an app from before #6382 sends it. */
    old: (id: string, text: string) => ask("bot.memory.item", { id, text }),
    text: () => readFileSync(at, "utf8"),
    bytes: () => readFileSync(at),
    events: () => record.eventsAfter(0).map(({ kind }) => kind),
    archive: () => {
      const archived = file === "profile" ? join(place.profile, "archive.md") : undefined;
      try {
        return readFileSync(archived ?? join(botsRoot, botId, "archive/memory.md"), "utf8");
      } catch {
        return "";
      }
    },
  };
}

/** Notes with something an app from before doesn't show, and how it shows each. */
const HIDING = [
  ["a link", "- Book at [the hall](https://example.com/hall).", "Book at the hall."],
  ["code", "- Run `make plan` first.", "Run make plan first."],
  ["a second line", "- Call the tuner\n  before noon.", "Call the tuner\nbefore noon."],
] as const;
const AROUND = (note: string) => `# Notes\n\n- Likes tea.\n${note}\n- Runs on Fridays.\n`;

describe("#6382: an edit from an app from before", () => {
  it.each(HIDING)(
    "#6382: a note with %s saved without typing leaves the file as it was",
    (_what, note, shown) => {
      const e = setUp("MEMORY.md", AROUND(note));
      const listed = e.notes()[1]!;
      expect(listed.text).toBe(shown);
      const events = e.events();
      expect(e.old(listed.id, shown)).toEqual({ value: {} });
      expect(e.text()).toBe(AROUND(note));
      expect(e.archive()).toBe("");
      expect(e.events()).toEqual(events);
    },
  );

  it.each(HIDING)("#6382: a note with %s isn't changed", (_what, note, shown) => {
    const e = setUp("MEMORY.md", AROUND(note));
    const events = e.events();
    expect(e.old(e.notes()[1]!.id, `${shown} Soon.`)).toEqual({
      refused: "Update Clawtrate to make this change.",
    });
    expect(e.text()).toBe(AROUND(note));
    expect(e.archive()).toBe("");
    expect(e.events()).toEqual(events);
  });

  it.each(FILES)("#6382: an ordinary note in %s is changed, and only that one", (file) => {
    const content = "Likes tea.\r\n\r\n- Runs on Fridays.\r\n- [Hall](https://example.com/a)";
    const e = setUp(file, content);
    expect(e.old(e.notes()[1]!.id, "Runs on Mondays.")).toEqual({ value: {} });
    expect(e.text()).toBe(content.replace("Fridays", "Mondays"));
  });
});

describe("#6382: a change that would hide or join another note", () => {
  const THREE = "Likes tea.\n\nRuns on Fridays.\n\nSwims on Sundays.\n";

  it.each([
    ["<!-- pending", "That would change another note too, so it wasn't saved."],
    ["```", "That would change another note too, so it wasn't saved."],
    [
      "# Tea",
      "Clawtrate couldn't read this as one note. Try one paragraph of plain text without a heading.",
    ],
    [
      "<!-- done -->",
      "Clawtrate couldn't read this as one note. Try one paragraph of plain text without a heading.",
    ],
  ])("#6382: %s isn't saved, and nothing is written", (text, refused) => {
    const e = setUp("MEMORY.md", THREE);
    const events = e.events();
    expect(e.old(e.notes()[0]!.id, text)).toEqual({ refused });
    expect(e.text()).toBe(THREE);
    expect(e.archive()).toBe("");
    expect(e.events()).toEqual(events);
  });
});

const CANT = "This note can't be edited here. Ask Planner to change it.";
const LONG = `- ${"Likes tea. ".repeat(190)}[Shop](https://example.com/shop).`;

describe("#6382: an edit of a note's source", () => {
  it.each(FILES)("#6382: it starts from the note as %s holds it, which no list says", (file) => {
    const note = "- See [the plan](https://example.com/plan),\r\n  then `make  plan`.";
    const e = setUp(file, `- Likes tea.\r\n${note}\r\n`);
    const [, plan] = e.notes();
    expect(plan!.text).toBe("See the plan,\nthen make  plan.");
    expect(JSON.stringify(e.notes())).not.toContain("example.com");
    expect(e.source(plan!)).toEqual({
      value: { text: note.slice(2), revision: plan!.revision },
    });
  });

  it.each(FILES)("#6382: Save without typing writes nothing in %s", (file) => {
    const content = `${AROUND(HIDING[0][1])}${LONG}\r\n\r\n${HIDING[2][1].replace("\n", "\r\n")}`;
    const e = setUp(file, content);
    const events = e.events();
    expect(e.notes()).toHaveLength(5);
    for (const note of e.notes()) {
      const { value } = e.source(note) as { value: { text: string } };
      // A text field gives every line break as one character.
      for (const text of [value.text, value.text.replaceAll("\r\n", "\n"), `${value.text}\n`]) {
        expect(e.edit(note, text), note.text).toEqual({ value: {} });
      }
    }
    expect(e.text()).toBe(content);
    expect(e.archive()).toBe("");
    expect(e.events()).toEqual(events);
  });

  it.each(FILES)("#6382: a new link address alone changes that note in %s", (file) => {
    const note = "- Book at\r\n  [the hall](https://example.com/hall).";
    const content = `- Likes  tea.\r\n${note}\r\n- Runs \`now\` .`;
    const e = setUp(file, content);
    const hall = e.notes()[1]!;
    const changed = note.replace("/hall)", "/hall-2)");
    expect(e.edit(hall, changed.slice(2).replaceAll("\r\n", "\n"))).toEqual({ value: {} });
    expect(e.text()).toBe(content.replace(note, changed));
    // Both as the file held them, so what changed can be told.
    const held = JSON.stringify({ was: note, now: changed });
    expect(e.archive()).toContain(`"held":${held}`);
    expect(e.archive().match(/<!-- archived /g)).toHaveLength(1);
  });

  it.each([
    ["<!-- pending", "That would change another note too, so it wasn't saved."],
    ["```", "That would change another note too, so it wasn't saved."],
    [
      "# Tea",
      "Clawtrate couldn't read this as one note. Try one paragraph of plain text without a heading.",
    ],
    ["Likes tea.\n\nAnd milk.", "That would become more than one note, so it wasn't saved."],
    ["Likes tea.\n- And milk.", "That would become more than one note, so it wasn't saved."],
    [" \n ", "A memory needs some text."],
    ["x".repeat(2001), "A memory is at most 2000 characters."],
  ])("#6382: a bad edit hides nothing and writes nothing (%#)", (text, refused) => {
    const content = "Likes tea.\n\nRuns on Fridays.\n\nSwims on Sundays.\n";
    const e = setUp("MEMORY.md", content);
    const events = e.events();
    expect(e.edit(e.notes()[0]!, text)).toEqual({ refused });
    expect(e.text()).toBe(content);
    expect(e.archive()).toBe("");
    expect(e.events()).toEqual(events);
  });

  it("#6382: a note longer than a new one may be is corrected, and made no longer", () => {
    const e = setUp("MEMORY.md", `${LONG}\n`);
    const [note] = e.notes();
    const longer = `${LONG.slice(2)} More.`;
    expect(e.edit(note!, longer)).toEqual({ refused: "A memory is at most 2000 characters." });
    expect(e.edit(note!, LONG.slice(2).replace("Shop]", "Shed]"))).toEqual({ value: {} });
    expect(e.text()).toBe(`${LONG.replace("Shop]", "Shed]")}\n`);
  });

  it("#6382: a file changed since the note was listed is left as it is", () => {
    const e = setUp("MEMORY.md", AROUND(HIDING[0][1]));
    const [tea, hall] = e.notes();
    expect(e.edit(tea!, "Likes green tea.")).toEqual({ value: {} });
    const [now, archive] = [e.text(), e.archive()];
    const stale = { refused: "That memory changed since it was listed." };
    expect(e.source(hall!)).toEqual(stale);
    expect(e.edit(hall!, "Book at noon.")).toEqual(stale);
    expect(e.text()).toBe(now);
    expect(e.archive()).toBe(archive);
    // Listed again, it is there to change.
    expect(e.edit(e.notes()[1]!, "Book at noon.")).toEqual({ value: {} });
  });
});

describe("#6556: an edit that would read the same as another note", () => {
  const WORDS =
    "Another note already has these words, with a different link or formatting. Change the words, or edit that note.";
  const SAME = "Another note already says this. Change the words, or forget one of the two.";
  const HALL = "Book at [the hall](https://example.com/hall).";
  const TUNER = "Call the tuner\n  before noon.";

  it.each(
    FILES.flatMap((file) =>
      (
        [
          ["the very note", HALL, HALL, SAME],
          ["its words alone", HALL, "Book at the hall.", WORDS],
          ["a link of the same name", HALL, HALL.replace("/hall)", "/annex)"), WORDS],
          ["the very lines", TUNER, TUNER, SAME],
          ["lines set in otherwise", TUNER, "Call the tuner\nbefore noon.", WORDS],
        ] as const
      ).map((each) => [file, ...each] as const),
    ),
  )("#6556: in %s, %s leaves both as they were", (file, _what, there, typed, refused) => {
    const mine = "See [the plan](https://example.com/plan).";
    const e = setUp(file, `- ${there}\n- See [a plan](https://example.com/plan).\n- Likes tea.\n`);
    // One was there before, the other is the person's.
    expect(e.edit(e.notes()[1]!, mine)).toEqual({ value: {} });
    const [notes, text, archive, events] = [e.notes(), e.text(), e.archive(), e.events()];
    expect(notes.slice(0, 2).map(({ source }) => source.by)).toEqual(["earlier", "person"]);

    expect(e.edit(notes[1]!, typed)).toEqual({ refused });
    expect(e.text()).toBe(text);
    expect(e.archive()).toBe(archive);
    expect(e.notes()).toEqual(notes);
    expect(e.events()).toEqual(events);

    // The same version still takes the edit once corrected, and then each takes one of its own.
    const corrected = `${typed} Bring cake.`;
    expect(e.edit(notes[1]!, corrected)).toEqual({ value: {} });
    expect(e.text()).toBe(text.replace(mine, corrected));
    const [other, , tea] = e.notes();
    expect([other!.source, tea!.source]).toEqual([notes[0]!.source, notes[2]!.source]);
    expect(e.source(other!)).toEqual({ value: { text: there, revision: other!.revision } });
    expect(e.edit(other!, `${there} Soon.`)).toEqual({ value: {} });
    expect(e.text()).toBe(text.replace(mine, corrected).replace(there, `${there} Soon.`));
  });

  it("#6556: an app from before is refused too, and lines that differ stay two notes", () => {
    const content = `- ${TUNER}\n- Likes tea.\n- Likes milk.\n`;
    const e = setUp("MEMORY.md", content);
    const [, tea] = e.notes();
    expect(e.old(tea!.id, "Likes milk.")).toEqual({ refused: SAME });
    expect(e.text()).toBe(content);
    expect(e.archive()).toBe("");
    // On one line it is a note of its own, and each is still changed by itself.
    expect(e.old(tea!.id, "Call the tuner before noon.")).toEqual({ value: {} });
    const [lines, line] = e.notes();
    expect(e.edit(line!, "Call the tuner at noon.")).toEqual({ value: {} });
    expect(e.notes()[0]!.id).toBe(lines!.id);
    expect(e.text()).toBe(content.replace("Likes tea.", "Call the tuner at noon."));
  });
});

describe("#6382: a note that can't be edited by itself", () => {
  const TEA = Buffer.from("- Likes tea.\n");

  it.each([
    ["a byte order mark", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), TEA])],
    ["bytes that are no text", Buffer.concat([TEA, Buffer.from([0x2d, 0x20, 0xff, 0x0a])])],
  ])("#6382: a file with %s keeps every byte", (_what, content) => {
    for (const file of ["MEMORY.md", "profile"] as const) {
      const e = setUp(file, content);
      const note = e.notes()[0]!;
      expect(e.source(note)).toEqual({ refused: CANT });
      expect(e.edit(note, "Likes milk.")).toEqual({ refused: CANT });
      expect(e.old(note.id, "Likes milk.")).toEqual({ refused: CANT });
      expect(e.bytes().equals(content)).toBe(true);
      expect(e.archive()).toBe("");
    }
  });

  it("#6382: a note whose lines end in two ways stays as it is", () => {
    const content = "- Call the tuner\r\n  before noon\n  today.\r\n- Likes tea.\n";
    const e = setUp("MEMORY.md", content);
    const [tuner, tea] = e.notes();
    expect(e.source(tuner!)).toEqual({ refused: CANT });
    expect(e.edit(tuner!, "Call the tuner\nsoon.")).toEqual({ refused: CANT });
    // Which of the two a new line of another note would get can't be told either.
    expect(e.edit(tea!, "Likes tea\nand milk.")).toEqual({ refused: CANT });
    expect(e.text()).toBe(content);
    expect(e.edit(tea!, "Likes milk.")).toEqual({ value: {} });
    expect(e.text()).toBe(content.replace("tea", "milk"));
  });

  it("#6382: two links with one name are both left alone", () => {
    const content = "- [Hall](https://example.com/a)\n- [Hall](https://example.com/b)\n";
    const e = setUp("MEMORY.md", content);
    const [one, two] = e.notes();
    expect(one!.id).toBe(two!.id);
    expect(one!.revision).not.toBe(two!.revision);
    expect(e.source(two!)).toEqual({ refused: CANT });
    expect(e.edit(two!, "[Hall](https://example.com/c)")).toEqual({ refused: CANT });
    expect(e.old(two!.id, "Hall")).toEqual({ value: {} });
    expect(e.text()).toBe(content);
  });

  it("#6382: About you alone reads and changes its own notes, and names no bot", () => {
    const e = setUp("profile", "- See [the plan](https://example.com/plan).\n");
    const { value } = e.ask("profile.memory") as { value: { items: MemoryEntry[] } };
    const [note] = value.items;
    // The same note and version, whichever page it was reached from.
    expect(note!.revision).toBe(e.notes()[0]!.revision);
    const { id, revision } = note!;
    const text = "See [the plan](https://example.com/plan-2).";
    expect(e.ask("profile.memory.source", { id, revision })).toEqual({
      value: { text: text.replace("-2", ""), revision },
    });
    expect(e.ask("profile.memory.edit", { id, revision, text })).toEqual({ value: {} });
    expect(e.text()).toBe(`- ${text}\n`);

    const marked = setUp("profile", "\ufeff- Likes tea.\n");
    const [tea] = marked.notes();
    const about = { id: tea!.id, revision: tea!.revision };
    expect(marked.ask("profile.memory.source", about)).toEqual({
      refused: "This note can't be edited here. Ask a bot to change it.",
    });
  });
});
