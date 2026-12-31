// A bot's memory on the engine in three groups, each item's source line, and the item a
// "Remembered" row saved. Bots, conversations and memory are made up.

import type { MemoryEntry } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  memoryGroups,
  memorySourceLine,
  memoryWriter,
  noteName,
  noteOrigin,
  notesLine,
  noteTime,
  ownNotes,
  readingTurns,
  rememberedItem,
} from "../src/memory/memory-groups.ts";

const NOW = new Date(2026, 10, 16, 17, 40).getTime();
const entry = (id: string, fields: Partial<MemoryEntry>): MemoryEntry => ({
  id,
  scope: "bot",
  file: "MEMORY.md",
  text: id,
  source: { by: "person" },
  updatedAt: NOW,
  ...fields,
});
const ITEMS = [
  entry("internship", { scope: "personal", file: "USER.md" }),
  entry("mondays", {}),
  entry("short", { scope: "task", taskId: "week", file: "memory/tasks/week.md" }),
  entry("coast", { scope: "task", taskId: "trip", file: "memory/tasks/trip.md" }),
  entry("trains", { scope: "task", taskId: "week", file: "memory/tasks/week.md" }),
];
const NAMES = {
  bot: (id: string) => ({ pip: "Pip" })[id] ?? null,
  task: (id: string) => ({ week: "Plan the week" })[id] ?? null,
};

describe("a bot's memory groups", () => {
  it("#3546: puts About you first, then the bot's own, then each conversation's notes", () => {
    const groups = memoryGroups(ITEMS, true);
    expect(groups.personal?.map((item) => item.id)).toEqual(["internship"]);
    expect(groups.bot.map((item) => item.id)).toEqual(["mondays"]);
    expect(groups.tasks.map(({ taskId, items }) => [taskId, items.map((item) => item.id)])).toEqual(
      [
        ["week", ["short", "trains"]],
        ["trip", ["coast"]],
      ],
    );
    expect(memoryGroups(ITEMS, false).personal).toBeNull();
  });

  it("#8802: says where the bot's reading starts and stops in each group, when some of it is left out", () => {
    const turns = (out: string[], usesProfile = true) => {
      const bot = ["mondays", "tea", "ferry"].map((id) => entry(id, {}));
      const items = [...ITEMS.filter((item) => item.scope !== "bot"), ...bot].map((item) =>
        out.includes(item.id) ? { ...item, leftOut: true as const } : item,
      );
      return [...readingTurns(memoryGroups(items, usesProfile))].map(([{ id }, turn]) => [
        id,
        turn,
      ]);
    };
    expect(turns([])).toEqual([]);
    // The oldest left out, then the end, then the middle.
    expect(turns(["mondays"])).toEqual([["tea", "starts"]]);
    expect(turns(["tea", "ferry"])).toEqual([["tea", "stops"]]);
    expect(turns(["tea"])).toEqual([
      ["tea", "stops"],
      ["ferry", "starts"],
    ]);
    // Nothing of a group is given, or it isn't shown.
    expect(turns(["internship"])).toEqual([["internship", "stops"]]);
    expect(turns(["internship"], false)).toEqual([]);
    expect(turns(["mondays", "short", "coast"])).toEqual([
      ["tea", "starts"],
      ["trains", "starts"],
      ["coast", "stops"],
    ]);
  });

  it("#7154: the writer comes only from the person recorded on the note", () => {
    const line = (source: Parameters<typeof memoryWriter>[0]) =>
      memorySourceLine(entry("x", { source }), { ...NAMES, person: memoryWriter }, NOW);
    expect(line({ by: "person", from: { kind: "file", name: "guide.txt" } })).toMatch(
      /^A person · /,
    );
    expect(line({ by: "person", name: "Sam" })).toMatch(/^Sam · /);
    expect(memoryWriter({ by: "person", name: "Sam" }, true)).toBe("Sam");
    expect(line({ by: "person", owner: true })).toMatch(/^The owner · /);
    expect(line({ by: "person", you: true })).toMatch(/^You · /);
  });

  it("#3546: says who saved an item and when it last changed", () => {
    const line = (source: MemoryEntry["source"], updatedAt = NOW - 60_000) =>
      memorySourceLine(entry("x", { source, updatedAt }), NAMES, NOW);
    expect(line({ by: "person" })).toMatch(/^You · \d/);
    expect(line({ by: "earlier" }, NOW - 3 * 86_400_000)).toMatch(/^Earlier · \w{3}$/);
    expect(line({ by: "bot", botId: "pip", taskId: "week", turnId: null })).toMatch(
      /^Pip in Plan the week · /,
    );
    expect(line({ by: "bot", botId: "pip", taskId: "gone", turnId: null })).toMatch(/^Pip · /);
    expect(line({ by: "bot", botId: "gone", taskId: "week", turnId: null })).toMatch(
      /^A removed bot in Plan the week · /,
    );
  });

  it("#6692: says which app an item came from, and that the time is when it was brought over", () => {
    const line = (broughtFrom: MemoryEntry["broughtFrom"], updatedAt = NOW - 60_000) =>
      memorySourceLine(
        entry("x", { source: { by: "earlier" }, updatedAt, ...(broughtFrom && { broughtFrom }) }),
        NAMES,
        NOW,
      );
    expect(line("openclaw")).toMatch(/^From OpenClaw · Brought over 5:39/);
    expect(line("hermes", NOW - 86_400_000)).toBe("From Hermes · Brought over Yesterday");
    expect(line(undefined)).toMatch(/^Earlier · 5:39/);
  });

  it("#3546: finds a Remembered row's item by its title, only in its own conversation, and only when one matches", () => {
    expect(rememberedItem(ITEMS, "internship", "week")?.id).toBe("internship");
    expect(rememberedItem(ITEMS, "short", "week")?.id).toBe("short");
    expect(rememberedItem(ITEMS, "short", "trip")).toBeNull();
    expect(rememberedItem(ITEMS, "forgotten", "week")).toBeNull();
    const twice = [...ITEMS, entry("internship", { id: "again" })];
    expect(rememberedItem(twice, "internship", "week")).toBeNull();
    // A long item's row title is cut to one short line.
    const long = "a".repeat(80);
    expect(rememberedItem([entry(long, {})], `${"a".repeat(59)}…`, "week")?.text).toBe(long);
  });
});

describe("the notes a bot wrote for itself", () => {
  const note = (path: string, modifiedAt: number | null) => ({ path, hash: "a", modifiedAt });

  it("#5249: are listed newest first, one with no date last, without a conversation's", () => {
    const files = [
      note("memory/no-date.md", null),
      note("memory/old.md", NOW - 9 * 86_400_000),
      note("memory/tasks/week.md", NOW),
      note("memory/new.md", NOW - 60_000),
    ];
    expect(ownNotes(files).map(({ path }) => path)).toEqual([
      "memory/new.md",
      "memory/old.md",
      "memory/no-date.md",
    ]);
  });

  it("#6692: one brought over says from where, and when it came or changed; then the group names no writer", () => {
    const own = note("memory/own.md", NOW);
    const came = { ...note("memory/came.md", NOW), broughtFrom: "openclaw" as const };
    const day = (at: number) => noteTime(at, NOW);
    expect(noteOrigin(own, day)).toBeNull();
    expect(noteOrigin({ ...came, broughtAt: NOW - 86_400_000 }, day)).toBe(
      "From OpenClaw · Brought over Yesterday",
    );
    expect(noteOrigin(came, day)).toMatch(/^From OpenClaw · Changed 5:40/);
    expect(noteOrigin({ ...came, modifiedAt: null }, day)).toBe("From OpenClaw");
    expect(notesLine("Pip", [own])).toBe("Files Pip wrote for itself.");
    expect(notesLine("Pip", [own, came])).toBe("Files in Pip's memory.");
  });

  it("#5249: each is called by its file's name, in any language, with its day", () => {
    expect(noteName("memory/2026-11-16.md")).toBe("2026-11-16");
    expect(noteName("memory/Reisen/Caf\u00e9 & \u65c5\u884c.md")).toBe(
      "Reisen/Caf\u00e9 & \u65c5\u884c",
    );
    expect(noteName("memory/memory/a.md.md")).toBe("memory/a.md");
    expect(noteName("memory/to\u202edo.md")).toBe("todo");
    expect(noteTime(NOW - 60_000, NOW)).toMatch(/^5:39/);
    expect(noteTime(NOW - 86_400_000, NOW)).toBe("Yesterday");
    expect(noteTime(new Date(2026, 10, 1).getTime(), NOW)).toBe("Nov 1");
    expect(noteTime(new Date(2025, 10, 1).getTime(), NOW)).toBe("Nov 1, 2025");
  });
});
