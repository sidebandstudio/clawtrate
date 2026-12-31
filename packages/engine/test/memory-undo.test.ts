// Forget on a memory note and its Undo (#6390): the exact note goes and comes back where it was, as
// whoever saved it then, or nothing changes. Through the calls an app makes. No agent runs.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot } from "../src/bots/index.ts";
import { botCallers, botReaders } from "../src/bots/work.ts";
import { seeMemory } from "../src/memory/index.ts";
import type { MemoryEntry } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";

const TASK = "task-1";
/** Where a note can be: the bot's two files, a chat's notes and the person's profile. */
const FILES = ["USER.md", "MEMORY.md", `memory/tasks/${TASK}.md`, "profile"] as const;
type File = (typeof FILES)[number];

type Answer = { value: unknown } | { refused: string };
type Cut = { undo: string; text: string };

/** An engine with one ready bot, one chat and a profile, and the calls an app makes of its memory. */
function setUp(file: File, content: string) {
  const home = tempDir("memory-undo-");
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
    ((payload: Record<string, unknown>) => Answer) | undefined
  >;
  const ask = (kind: string, payload: Record<string, unknown> = {}): Answer =>
    calls[kind]?.({ botId, ...payload }) ?? { refused: `no call ${kind}` };
  return {
    ask,
    botId,
    record,
    /** The notes of the file, as an app lists them. */
    notes: (): MemoryEntry[] => {
      const answer = ask("bot.memory");
      if ("refused" in answer) throw new Error(answer.refused);
      return (answer.value as { items: MemoryEntry[] }).items;
    },
    /** A bot's own change of the file in one of its turns. */
    bySelf: (text: string, turnId: string) => {
      seeMemory(place, botId, TASK);
      writeFileSync(at, text);
      const source = { by: "bot", botId, taskId: TASK, turnId } as const;
      seeMemory(place, botId, TASK, { source, at: 2000 });
    },
    /** Forget as an app from before #6390 sends it. */
    old: (id: string) => ask("bot.memory.item", { id, text: null }),
    forget: ({ id, revision }: MemoryEntry): Cut => {
      const answer = ask("bot.memory.remove", { id, revision });
      if ("refused" in answer) throw new Error(answer.refused);
      return answer.value as Cut;
    },
    undo: (cut: Cut) => ask("bot.memory.put-back", cut),
    write: (text: string) => writeFileSync(at, text),
    gone: () => rmSync(at),
    text: () => readFileSync(at, "utf8"),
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

const LONG = `${"Likes tea. ".repeat(190)}[Shop](https://example.com/shop).`;
const CHANGED = { refused: "stale" };

describe("#6390: Undo of a Forget", () => {
  it.each(FILES)("#6390: it puts the exact note back where it was in %s", (file) => {
    // An imported note longer than a new one may be, between two others, and none ends the file.
    const content = `# Notes\r\n\r\n- Runs  on Fridays.\r\n\r\n${LONG}\r\n\r\n- Call the\r\n  tuner.`;
    const e = setUp(file, content);
    const before = e.notes();
    expect(before).toHaveLength(3);
    for (const note of before) {
      const cut = e.forget(note);
      expect(e.notes().map((each) => each.text)).toEqual(
        before.filter((each) => each !== note).map((each) => each.text),
      );
      // Forgotten by the person: no copy of it is kept.
      expect(e.archive()).toBe("");
      expect(e.undo(cut)).toEqual({ value: {} });
      expect(e.text()).toBe(content);
      expect(e.notes()).toEqual(before);
    }
  });

  it("#6390: the note is again whose it was, and from when", () => {
    const e = setUp("MEMORY.md", "- Likes tea.\n");
    const text = "- Likes tea.\n- See [the plan](https://example.com/plan).\n- Runs.\n";
    e.bySelf(text, "turn-1");
    const plan = e.notes()[1]!;
    expect(plan.source).toMatchObject({ by: "bot", turnId: "turn-1" });
    expect(plan.updatedAt).toBe(2000);
    expect(e.undo(e.forget(plan))).toEqual({ value: {} });
    expect(e.text()).toBe(text);
    expect(e.notes()[1]).toEqual(plan);
  });

  it("#6390: of two notes that read the same, the one pressed goes and comes back", () => {
    const content = "- [Hall](https://example.com/a)\n- Runs.\n- [Hall](https://example.com/b)\n";
    const e = setUp("MEMORY.md", content);
    const [first, , second] = e.notes();
    expect(first!.id).toBe(second!.id);
    const cut = e.forget(second!);
    expect(e.text()).toBe("- [Hall](https://example.com/a)\n- Runs.\n");
    expect(e.undo(cut)).toEqual({ value: {} });
    expect(e.text()).toBe(content);
  });

  it("#6390: a file changed since the Forget is left as it is", () => {
    const e = setUp("MEMORY.md", "- Likes tea.\n- Runs.\n");
    const cut = e.forget(e.notes()[0]!);
    expect(cut.text).toBe("- Likes tea.\n");
    const now = "- Runs.\n- Swims.\n";
    e.write(now);
    expect(e.undo(cut)).toEqual(CHANGED);
    expect(e.text()).toBe(now);
  });

  it("#6390: a second Undo adds nothing", () => {
    const content = "- Likes tea.\n- Runs.\n";
    const e = setUp("MEMORY.md", content);
    const cut = e.forget(e.notes()[0]!);
    expect(e.undo(cut)).toEqual({ value: {} });
    expect(e.undo(cut)).toEqual({ value: {} });
    expect(e.text()).toBe(content);
  });

  it.each(FILES)("#7911: an old Undo leaves a second Forget in %s alone", (file) => {
    const content = "- Likes tea.\n- Runs.\n";
    const e = setUp(file, content);
    const first = e.forget(e.notes()[0]!);
    expect(e.undo(first)).toEqual({ value: {} });
    const events = e.record.eventsAfter(0).length;
    expect(e.undo(first)).toEqual({ value: {} });
    expect(e.record.eventsAfter(0)).toHaveLength(events);
    expect(e.text()).toBe(content);

    const second = e.forget(e.notes()[0]!);
    expect(e.undo(first)).toEqual(CHANGED);
    expect(e.text()).toBe("- Runs.\n");
    expect(e.undo(second)).toEqual({ value: {} });
    expect(e.text()).toBe(content);
  });

  it.each(
    (["USER.md", "MEMORY.md"] as const).flatMap((file) =>
      (["bot.memory.remove", "bot.memory.item", "the bot"] as const).map(
        (by) => [file, by] as const,
      ),
    ),
  )(
    "#8465: an unused Undo of a note in %s is refused once the note was saved and forgotten again by %s",
    (file, by) => {
      const e = setUp(file, "* Likes tea.\n");
      const first = e.forget(e.notes()[0]!);
      let second: Cut | undefined;
      if (by === "the bot") {
        e.bySelf("- Likes tea.\n", "turn-1");
        e.bySelf("", "turn-2");
      } else {
        // A new note goes to MEMORY.md, wherever the forgotten one was.
        e.ask("bot.memory.write", { scope: "bot", text: "Likes tea." });
        const [note] = e.notes();
        if (by === "bot.memory.remove") second = e.forget(note!);
        else expect(e.old(note!.id)).toEqual({ value: {} });
      }
      expect(e.undo(first)).toEqual(CHANGED);
      expect(e.notes()).toEqual([]);
      if (second === undefined) return;
      expect(e.undo(second)).toEqual({ value: {} });
      expect(e.notes().map((note) => note.text)).toEqual(["Likes tea."]);
    },
  );

  it("#6390: other words than the forgotten ones are never put in", () => {
    const e = setUp("MEMORY.md", "- Likes tea.\n- Runs.\n");
    const cut = e.forget(e.notes()[0]!);
    expect(e.undo({ ...cut, text: "- Likes milk.\n" })).toEqual(CHANGED);
    expect(e.undo({ ...cut, undo: "another" })).toEqual(CHANGED);
    expect(e.text()).toBe("- Runs.\n");
  });

  it.each(FILES)(
    "#6390: a note too large to come back is listed so, and Forget leaves all of %s",
    (file) => {
      // As JSON: two quotes, "- " and "\\n", then two bytes for each letter. The limit is one of bytes.
      const most = "\u00e9".repeat((48 * 1024 - 6) / 2);
      const fits = `- ${most}\n- Likes tea.\n`;
      const e = setUp(file, fits);
      expect(e.notes().map((note) => note.tooLarge)).toEqual([undefined, undefined]);
      expect(e.undo(e.forget(e.notes()[0]!))).toEqual({ value: {} });
      expect(e.text()).toBe(fits);

      const over = `- ${most}a\n- Likes tea.\n`;
      e.write(over);
      const [large, tea] = e.notes();
      expect([large!.tooLarge, tea!.tooLarge]).toEqual([true, undefined]);
      expect(() => e.forget(large!)).toThrow(
        "This note is too large to forget here. Edit the original file to remove it.",
      );
      expect(e.text()).toBe(over);
      e.forget(tea!);
      expect(e.text()).toBe(`- ${most}a\n`);
    },
  );

  it("#6390: a deleted chat's note stays gone", () => {
    const e = setUp(`memory/tasks/${TASK}.md`, "- Likes tea.\n- Runs.\n");
    const cut = e.forget(e.notes()[0]!);
    e.record.commit({ id: "delete", kind: "task.delete", payload: { taskId: TASK }, at: 3000 });
    expect(e.undo(cut)).toEqual({
      refused: "That memory's task was deleted, and its notes with it.",
    });
  });
});

describe("#6390: Forget", () => {
  it("#6390: a note of a file changed since it was listed stays", () => {
    const e = setUp("MEMORY.md", "- [Hall](https://example.com/a)\n");
    const [hall] = e.notes();
    e.write("- [Hall](https://example.com/b)\n");
    expect(() => e.forget(hall!)).toThrow("That memory changed since it was listed.");
    expect(e.text()).toBe("- [Hall](https://example.com/b)\n");
  });

  it("#6390: a note whose going would join two others stays", () => {
    const content = "Likes tea.\n```\nmake it\n```\nRuns.\n";
    const e = setUp("MEMORY.md", content);
    expect(() => e.forget(e.notes()[1]!)).toThrow("This note can't be edited here.");
    expect(e.text()).toBe(content);
  });

  it("#6390: an app from before still forgets the only note that reads so", () => {
    const e = setUp("MEMORY.md", "- See [the plan](https://example.com/plan).\n- Runs.\n");
    expect(e.old(e.notes()[0]!.id)).toEqual({ value: {} });
    expect(e.text()).toBe("- Runs.\n");
  });

  it("#6390: an app from before forgets neither of two that read the same", () => {
    const content = "- [Hall](https://example.com/a)\n- [Hall](https://example.com/b)\n";
    const e = setUp("MEMORY.md", content);
    expect(e.old(e.notes()[1]!.id)).toEqual({ refused: "Update Clawtrate to make this change." });
    expect(e.text()).toBe(content);
  });
});
