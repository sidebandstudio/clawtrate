// The skill or command chosen from "/" for a message not sent yet, kept with its draft (#5062).
import type { MenuRow } from "@clawtrate/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

describe("#7822: two windows choose a skill for one message", () => {
  const skill = (name: string): MenuRow => ({ ...WEATHER, name, insert: `/${name}` });
  const names = (key: string) => readDraftChips(key).map(({ name }) => name);
  /** What another window has the browser keep. */
  const elsewhere = (key: string, ...chosen: string[]) =>
    chosen.length === 0
      ? kept.delete(`clawtrate.draft-chips.${key}`)
      : kept.set(`clawtrate.draft-chips.${key}`, JSON.stringify(chosen.map(skill)));
  const keptThere = (key: string) =>
    JSON.parse(kept.get(`clawtrate.draft-chips.${key}`) ?? "[]").map(
      ({ name }: MenuRow) => name,
    ) as string[];
  let full: { mockRestore(): void };
  beforeEach(() => {
    full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
  });

  it("#7822: with storage full, the one chosen here stays as the other window picks another, and both are kept once there is room", () => {
    const key = "full|otto-task";
    writeDraftChips(key, [skill("weather")]);
    elsewhere(key, "tides");
    expect(names(key)).toEqual(["tides", "weather"]);
    expect(readDraftChips(key)).toBe(readDraftChips(key));
    elsewhere(key, "moon");
    expect(names(key)).toEqual(["moon", "weather"]);
    expect(keptThere(key)).toEqual(["moon"]);

    full.mockRestore();
    writeDraftChips(key, readDraftChips(key));
    expect(keptThere(key)).toEqual(["moon", "weather"]);
  });

  it("#7822: one the other window sent or removed goes here too, and never comes back", () => {
    const key = "sent|otto-task";
    elsewhere(key, "weather");
    writeDraftChips(key, [...readDraftChips(key), skill("tides")]);
    elsewhere(key);
    expect(names(key)).toEqual(["tides"]);
    full.mockRestore();
    writeDraftChips(key, readDraftChips(key));
    expect(keptThere(key)).toEqual(["tides"]);
  });

  it("#7822: the one chosen here goes once it is sent or removed here, and the other window's stays", () => {
    const key = "gone|otto-task";
    const weather = skill("weather");
    writeDraftChips(key, [weather]);
    elsewhere(key, "tides");
    writeDraftChips(
      key,
      readDraftChips(key).filter((chip) => chip !== weather),
    );
    expect(names(key)).toEqual(["tides"]);
    elsewhere(key, "moon");
    expect(names(key)).toEqual(["moon"]);
  });

  it("#7822: both go along from a new bot's stand-in draft to the listed conversation", () => {
    writeDraftChips("along|stand-in", [skill("weather")]);
    elsewhere("along|stand-in", "tides");
    full.mockRestore();
    followDraft("along", null, "stand-in", "listed");
    expect(names("along|listed")).toEqual(["tides", "weather"]);
    expect(keptThere("along|listed")).toEqual(["tides", "weather"]);
    expect(names("along|stand-in")).toEqual([]);
  });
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
