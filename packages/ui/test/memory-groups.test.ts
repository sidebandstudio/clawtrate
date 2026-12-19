// A bot's memory on the engine in three groups, each item's source line, and the item a
// "Remembered" row saved. Bots, conversations and memory are made up.

import type { MemoryEntry } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { memoryGroups, memorySourceLine, rememberedItem } from "../src/memory/memory-groups.ts";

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
