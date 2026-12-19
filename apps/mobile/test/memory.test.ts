import type { ActionCall, MemoryEntry } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  memoryGroups,
  rememberedItem,
  shownLineOf,
  sourceLine,
} from "../src/presentation/memory.ts";

const NOW = new Date(2026, 11, 19, 15, 0).getTime();
const TODAY = new Date(2026, 11, 19, 9, 5).getTime();
const YESTERDAY = new Date(2026, 11, 18, 9, 5).getTime();

const item = (over: Partial<MemoryEntry>): MemoryEntry => ({
  id: over.text ?? "x",
  scope: "bot",
  file: "MEMORY.md",
  text: "x",
  source: { by: "person" },
  updatedAt: TODAY,
  ...over,
});

const tasks: Record<string, string> = { t1: "Trip plans", t2: "Garden" };
const taskName = (id: string) => tasks[id] ?? null;
const botName = (id: string) => (id === "a" ? "Ada" : null);

describe("memory groups", () => {
  const items = [
    item({ text: "Accepted an internship", scope: "personal", file: "profile/USER.md" }),
    item({ text: "Waters at dawn" }),
    item({ text: "Lake loop", scope: "task", taskId: "t1", updatedAt: YESTERDAY }),
    item({ text: "Roses first", scope: "task", taskId: "t2", updatedAt: TODAY }),
    item({ text: "Old note", scope: "task", taskId: "gone", updatedAt: 1 }),
  ];

  it("puts About you, the bot's own, then each conversation, newest first", () => {
    const groups = memoryGroups(items, "Ada", true, taskName);
    expect(groups.map((group) => [group.title, group.items.map((each) => each.text)])).toEqual([
      ["About you", ["Accepted an internship"]],
      ["Ada remembers", ["Waters at dawn"]],
      ["Garden", ["Roses first"]],
      ["Trip plans", ["Lake loop"]],
      ["A conversation no longer listed", ["Old note"]],
    ]);
    expect(groups[0]!.line).toBe("Shared with every bot that uses your profile.");
    expect(groups[1]!.line).toBe("Only Ada sees these.");
  });

  it("leaves About you out for a bot that doesn't use the profile, and keeps empty groups to add to", () => {
    expect(memoryGroups(items, "Ada", false, taskName)[0]!.title).toBe("Ada remembers");
    expect(memoryGroups([], "Ada", true, taskName).map((group) => group.items.length)).toEqual([
      0, 0,
    ]);
  });
});

describe("source line", () => {
  it("names the person, the bot and its conversation, or earlier, with the time", () => {
    const at = (source: MemoryEntry["source"], updatedAt = TODAY) =>
      sourceLine(item({ source, updatedAt }), botName, taskName, NOW);
    expect(at({ by: "person" })).toBe("You · 9:05 AM");
    expect(at({ by: "bot", botId: "a", taskId: "t1", turnId: "u" }, YESTERDAY)).toBe(
      "Ada in Trip plans · Yesterday",
    );
    expect(at({ by: "bot", botId: "b", taskId: "x", turnId: null })).toBe(
      "A bot since removed in a conversation no longer listed · 9:05 AM",
    );
    expect(at({ by: "earlier" })).toBe("Earlier · 9:05 AM");
  });
});

const remember = (over: Partial<ActionCall> = {}, engine = true): ActionCall => ({
  id: "c1",
  name: "remember",
  args: { scope: "personal", text: "Accepted an internship" },
  status: "returned",
  isError: false,
  text: "Remembered in your profile: Accepted an internship",
  details: null,
  commandBearing: false,
  startedAt: 1,
  endedAt: 2,
  fromHistory: false,
  ...(engine && { engineTool: "remember", engineTitle: "Accepted an internship" }),
  ...over,
});

describe("Forget on a Remembered row", () => {
  const saved = item({ id: "p1", text: "Accepted an internship", scope: "personal" });
  const note = item({ id: "n1", text: "Accepted an internship", scope: "task", taskId: "t1" });

  it("finds the item by scope and title while it is there", () => {
    expect(rememberedItem(remember(), [note, saved], "t1")).toBe(saved);
    expect(rememberedItem(remember(), [note], "t1")).toBeNull();
  });

  it("matches a task's notes only in the row's own task", () => {
    const call = remember({ args: { scope: "task", text: "Accepted an internship" } });
    expect(rememberedItem(call, [note], "t1")).toBe(note);
    expect(rememberedItem(call, [note], "t2")).toBeNull();
  });

  it("with no scope on the call, as the engine keeps it, matches only a title one item has", () => {
    const call = remember({ args: {} });
    expect(rememberedItem(call, [saved], "t1")).toBe(saved);
    expect(rememberedItem(call, [saved, { ...note, taskId: "t2" }], "t1")).toBe(saved);
    expect(rememberedItem(call, [saved, note], "t1")).toBeNull();
  });

  it("matches a long item by the row's shortened title", () => {
    const long = "Accepted an internship at the botanical garden, starting in June next year";
    const call = remember({ engineTitle: `${long.slice(0, 59).trimEnd()}…` });
    expect(rememberedItem(call, [{ ...saved, text: long }], "t1")?.id).toBe("p1");
  });

  it("offers none for an item that existed already, a failed call or another tool", () => {
    expect(rememberedItem(remember({ existed: true }), [saved], "t1")).toBeNull();
    expect(rememberedItem(remember({ isError: true }), [saved], "t1")).toBeNull();
    expect(rememberedItem(remember({ status: "running" }), [saved], "t1")).toBeNull();
    expect(rememberedItem(remember({ engineTool: "forget" }), [saved], "t1")).toBeNull();
    expect(rememberedItem(remember({}, false), [saved], "t1")).toBeNull();
  });
});

describe("a memory tool's line", () => {
  it("reads Remembered with the title, and Forgot once forgotten", () => {
    const line = shownLineOf(remember(), {});
    expect([line.verb, line.object]).toEqual(["Remembered", "“Accepted an internship”"]);
    expect(line.spoken.startsWith("Remembered “Accepted an internship”, ")).toBe(true);
    expect(shownLineOf(remember(), {}, true).title).toBe("Forgot “Accepted an internship”");
    expect(shownLineOf(remember({ status: "running", endedAt: null, text: null }), {}).verb).toBe(
      "Remembering",
    );
  });

  it("reads Already remembered for an item that was there before", () => {
    expect(shownLineOf(remember({ existed: true }), {}).title).toBe(
      "Already remembered “Accepted an internship”",
    );
  });

  it("leaves another call's line as it is", () => {
    expect(shownLineOf(remember({}, false), {}).verb).toBe("Call to");
  });
});
