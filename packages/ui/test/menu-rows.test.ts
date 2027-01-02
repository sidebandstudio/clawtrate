// The composer menus' rules the desktop and the iPhone share (`menu-rows.ts`).
import type { MenuRow } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  chipTag,
  chosenText,
  DESKTOP_AT_WORDS,
  DESKTOP_TAG,
  matches,
  MENU_WORDS,
  menuAt,
  sentText,
  shown,
  TAG,
} from "../src/menu-rows.ts";

const weather: MenuRow = {
  kind: "command",
  name: "weather",
  description: null,
  insert: "/weather",
};
const tide: MenuRow = {
  kind: "your-skill",
  name: "tide-table",
  description: null,
  insert: "/skill s_tide_tabl_5ace",
};
const otto: MenuRow = { kind: "bot", name: "Otto", description: null, insert: "@Otto" };

describe("the composer menus' rules (F-071, F-070)", () => {
  it('opens "/" only at the start of the message and with no chip, "@" after a space anywhere', () => {
    expect(menuAt("/wea", false)).toEqual({ trigger: "/", query: "wea", start: 0 });
    expect(menuAt("  /", false)).toEqual({ trigger: "/", query: "", start: 2 });
    expect(menuAt("look /wea", false)).toBeNull();
    expect(menuAt("/wea", true)).toBeNull();
    expect(menuAt("ask @ot", true)).toEqual({ trigger: "@", query: "ot", start: 4 });
    expect(menuAt("mail@ot", false)).toBeNull();
    expect(menuAt("@ot now", false)).toBeNull();
  });

  it('#9012: opens "@" after Chinese, Japanese and Thai, which put no space before it', () => {
    expect(menuAt("これを@ot", false)).toEqual({ trigger: "@", query: "ot", start: 3 });
    expect(menuAt("请看，@", false)).toEqual({ trigger: "@", query: "", start: 3 });
    expect(menuAt("ถาม@ot", false)).toEqual({ trigger: "@", query: "ot", start: 3 });
    expect(menuAt("これを@Garden plan", false, () => true)).toEqual({
      trigger: "@",
      query: "Garden plan",
      start: 3,
    });
    // A Japanese or Chinese keyboard types it full-width.
    expect(menuAt("これを＠ot", false)).toEqual({ trigger: "@", query: "ot", start: 3 });
    expect(menuAt("ﾃｽﾄ@ot", false)).toEqual({ trigger: "@", query: "ot", start: 3 });
    for (const text of ["été@ot", "ｍａｉｌ@ot", "１２@ot", "＠＠"])
      expect(menuAt(text, false), text).toBeNull();
    expect(menuAt("これ/wea", false)).toBeNull();
  });

  it('goes on past a space in an "@" query only where the menu says the words still match', () => {
    const asked: [string, number][] = [];
    const yes = (phrase: string, start: number) => (asked.push([phrase, start]), true);
    expect(menuAt("ask @Garden plan", false, yes)).toEqual({
      trigger: "@",
      query: "Garden plan",
      start: 4,
    });
    expect(asked).toEqual([["Garden plan", 4]]);
    expect(menuAt("@Garden plan ", true, yes)).toEqual({
      trigger: "@",
      query: "Garden plan ",
      start: 0,
    });
    // Nothing goes on: the menu closes, whatever was typed.
    expect(menuAt("@Bed and then some ordinary words", false, () => false)).toBeNull();
    // Where the menu takes no such query (the iPhone's), it ends at a space as before.
    expect(menuAt("@Garden plan", false)).toBeNull();
  });

  it('never goes on past a new line, an email address, a "/" or another "@"', () => {
    const yes = () => true;
    expect(menuAt("@Garden\nplan", false, yes)).toBeNull();
    expect(menuAt("@Garden \n", false, yes)).toBeNull();
    expect(menuAt("@Garden\r\nplan", false, yes)).toBeNull();
    expect(menuAt("me@Garden plan", false, yes)).toBeNull();
    expect(menuAt("@Garden plan/notes", false, yes)).toBeNull();
    expect(menuAt("/wea ther", false, yes)).toBeNull();
    // A fresh "@" after a mention starts its own query, by the word.
    expect(menuAt("@Ada hello @Gar", false, yes)).toEqual({
      trigger: "@",
      query: "Gar",
      start: 11,
    });
    expect(menuAt("@", false, yes)).toEqual({ trigger: "@", query: "", start: 0 });
  });

  it("matches a row by what it shows or inserts, and shows a library skill by its name", () => {
    expect(matches(tide, "TIDE")).toBe(true);
    expect(matches(tide, "s_tide")).toBe(true);
    expect(matches(weather, "tide")).toBe(false);
    expect(shown(tide)).toBe("tide-table");
    expect(shown(weather)).toBe("/weather");
  });

  it("#8860: matches a name whose accents a Mac wrote apart", () => {
    const file: MenuRow = { ...otto, kind: "file", name: "re\u0301sume\u0301.md" };
    expect(matches(file, "R\u00c9sum\u00e9")).toBe(true);
    expect(matches({ ...file, name: "r\u00e9sum\u00e9.md" }, "re\u0301s")).toBe(true);
  });

  it("#9396: matches a name with either kind of apostrophe and dash", () => {
    const chat: MenuRow = { ...otto, kind: "thread", name: "Mom’s trip 2024–2025" };
    expect(matches(chat, "mom's")).toBe(true);
    expect(matches(chat, "2024-2025")).toBe(true);
    expect(matches({ ...chat, name: "Mom's trip" }, "mom’s")).toBe(true);
  });

  it("#9465: matches a name with or without its accents", () => {
    const chat: MenuRow = { ...otto, kind: "thread", name: "São Paulo trip" };
    expect(matches(chat, "sao paulo")).toBe(true);
    expect(matches(chat, "são")).toBe(true);
    expect(matches({ ...chat, name: "Sao Paulo trip" }, "São Paulo")).toBe(true);
  });

  it("leaves a mention where it was typed with the caret after it, and takes a chip's trigger out", () => {
    expect(chosenText("ask @ot  later", menuAt("ask @ot", false)!, 7, otto)).toEqual({
      text: "ask @Otto later",
      caret: 10,
    });
    // Before a line break, the break stays where it was.
    expect(chosenText("ask @ot\nlater", menuAt("ask @ot", false)!, 7, otto)).toEqual({
      text: "ask @Otto \nlater",
      caret: 10,
    });
    expect(chosenText("/wea and then", menuAt("/wea", false)!, 4, weather)).toEqual({
      text: "and then",
      caret: null,
    });
    expect(sentText([weather], "  and then ")).toBe("/weather and then");
    expect(sentText([weather], "")).toBe("/weather");
  });

  it("shows a thread by its title, never its link, and takes its trigger out where it was typed", () => {
    const trip: MenuRow = {
      kind: "thread",
      name: "Trip notes",
      description: "Pip",
      insert: `[Trip notes](clawtrate://thread/${"0".repeat(64)}/agent:pip:trip)`,
    };
    expect(shown(trip)).toBe("Trip notes");
    expect(matches(trip, "notes")).toBe(true);
    expect(matches(trip, "agent:pip"), "never by its key").toBe(false);
    // The words around it stay as typed; the caret goes where "@" was.
    expect(chosenText("compare @tri with", menuAt("compare @tri", false)!, 12, trip)).toEqual({
      text: "compare  with",
      caret: 8,
    });
    expect(chosenText("@tri", menuAt("@tri", false)!, 4, trip)).toEqual({ text: "", caret: 0 });
  });

  it("#7262: the desktop's @ menu calls a chat a chat, and the iPhone's words stay", () => {
    expect([DESKTOP_TAG.thread, DESKTOP_AT_WORDS.label, DESKTOP_AT_WORDS.loading]).toEqual([
      "Chat",
      "Mention a bot, routine or chat",
      "Loading bots, routines and chats…",
    ]);
    expect([TAG.thread, MENU_WORDS.label["@"], MENU_WORDS.loading["@"]]).toEqual([
      "Task",
      "Mention a bot, routine or task",
      "Loading bots, routines and tasks…",
    ]);
    expect({ ...DESKTOP_TAG, thread: TAG.thread }).toEqual(TAG);
  });

  it("shows a file by its name, its folder as the detail, and leaves its path where it was typed", () => {
    const plan: MenuRow = {
      kind: "file",
      name: "plan.md",
      description: "notes/2026",
      insert: "notes/2026/plan.md",
    };
    // A row draws what it shows, then its detail, then its tag.
    expect([shown(plan), plan.description, TAG[plan.kind]]).toEqual([
      "plan.md",
      "notes/2026",
      "File",
    ]);
    expect(matches(plan, "PLAN")).toBe(true);
    expect(matches(plan, "notes"), "only by its name").toBe(false);
    expect(chosenText("read @pl now", menuAt("read @pl", false)!, 8, plan)).toEqual({
      text: "read notes/2026/plan.md now",
      caret: 24,
    });
    expect(sentText([], "read notes/2026/plan.md ")).toBe("read notes/2026/plan.md");
    // A gateway's rows show as before.
    expect([otto, weather, tide].map(shown)).toEqual(["@Otto", "/weather", "tide-table"]);
  });
});

describe("a chosen chip's tag above the composer", () => {
  it('is "Skill" on the engine for any skill, and as before for a command or on a gateway', () => {
    expect(chipTag("skill", true)).toBe("Skill");
    expect(chipTag("command", true)).toBe(TAG.command);
    expect(chipTag("skill", false)).toBe(TAG.skill);
    expect(chipTag("your-skill", false)).toBe(TAG["your-skill"]);
  });
});
