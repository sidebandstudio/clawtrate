// The skill or command chosen from "/" for a message not sent yet, kept with its draft (#5062).
import type { MenuRow } from "@clawtrate/core";
import { beforeEach, expect, it, vi } from "vitest";
import { followDraft } from "../src/Composer.tsx";
import { readDraftChips, writeDraftChips } from "../src/draft-chips.ts";
import { forgetWords, readDraft, writeDraft } from "../src/kept-drafts.ts";

const WEATHER: MenuRow = {
  kind: "skill",
  name: "weather",
  description: "Get the weather for a place.",
  insert: "/weather",
};
const kept = new Map<string, string>();

beforeEach(() => {
  kept.clear();
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  return () => vi.unstubAllGlobals();
});

it("#5062: a restart brings a chosen command back with its own draft, and none that can't be read", async () => {
  writeDraftChips("restart|otto-task", [WEATHER]);
  kept.set("clawtrate.draft-chips.restart|odd-task", '[{"insert":7},null,"/weather"]');
  kept.set("clawtrate.draft-chips.restart|cut-task", '[{"kind":');
  vi.resetModules();
  const after = await import("../src/draft-chips.ts");
  expect(after.readDraftChips("restart|otto-task")).toEqual([{ ...WEATHER, description: null }]);
  for (const other of ["marlow-task", "odd-task", "cut-task"])
    expect(after.readDraftChips(`restart|${other}`)).toEqual([]);
  after.writeDraftChips("restart|otto-task", []);
  expect(kept.has("clawtrate.draft-chips.restart|otto-task")).toBe(false);
});

it("#5062: of a chosen command only what its chip shows and sends is kept", () => {
  writeDraftChips("kept|otto-task", [{ ...WEATHER, source: "agent", aliases: ["/forecast"] }]);
  expect(JSON.parse(kept.get("clawtrate.draft-chips.kept|otto-task")!)).toEqual([
    { kind: "skill", name: "weather", insert: "/weather" },
  ]);
});

it("#5062: a command chosen or removed in another window on the same draft is read here", () => {
  const at = "clawtrate.draft-chips.windows|otto-task";
  const tides = { kind: "skill", name: "tides", insert: "/tides" };
  writeDraftChips("windows|otto-task", [WEATHER]);
  const here = readDraftChips("windows|otto-task");
  expect(readDraftChips("windows|otto-task")).toBe(here);
  kept.set(at, JSON.stringify([tides]));
  const there = readDraftChips("windows|otto-task");
  expect(there).toEqual([{ ...tides, description: null }]);
  expect(readDraftChips("windows|otto-task")).toBe(there);
  kept.delete(at);
  expect(readDraftChips("windows|otto-task")).toEqual([]);
});

it("#5062: a skill still being attached is kept for this page alone", () => {
  const attach = { skillId: "moon", revision: "1" };
  writeDraftChips("attach|otto-task", [{ ...WEATHER, attach }]);
  expect(readDraftChips("attach|otto-task")).toEqual([{ ...WEATHER, attach }]);
  expect(kept.size).toBe(0);
});

it("#5062: a new bot's stand-in draft takes its command along to the listed conversation, and beside one kept there", () => {
  writeDraftChips("moves|stand-in", [WEATHER]);
  expect(followDraft("moves", null, "stand-in", "listed")).toBe(true);
  expect(readDraftChips("moves|listed")).toEqual([WEATHER]);
  expect(readDraftChips("moves|stand-in")).toEqual([]);

  writeDraft("stays|stand-in", "for Otto");
  writeDraftChips("stays|listed", [WEATHER]);
  expect(followDraft("stays", null, "stand-in", "listed")).toBe(true);
  expect(readDraft("stays|listed")).toBe("for Otto");
  expect(readDraftChips("stays|listed")).toEqual([WEATHER]);
});

it("#5062: a chosen command goes with its task", () => {
  for (const task of ["beds", "tides"]) writeDraftChips(`engine:e1|${task}`, [WEATHER]);
  forgetWords("e1", "beds");
  expect(readDraftChips("engine:e1|beds")).toEqual([]);
  expect(readDraftChips("engine:e1|tides")).toEqual([WEATHER]);
  expect([...kept.keys()]).toEqual(["clawtrate.draft-chips.engine:e1|tides"]);
});
