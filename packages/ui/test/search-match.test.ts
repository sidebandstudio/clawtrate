// What the palette matches itself (search.md §5).
import type { Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  exactFirst,
  findIn,
  findNamed,
  hasWords,
  indexLinks,
  isExactName,
  nameRank,
  rankGroups,
  rankRows,
  textRank,
} from "../src/search/match.ts";

const transcript = (text: string) =>
  ({
    status: "ready",
    runs: [],
    items: [{ role: "user", messageId: "m-1", blocks: [{ kind: "text", text }] }],
  }) as unknown as Transcript;

describe("findIn", () => {
  it("marks only the character a supplementary match covers", () => {
    expect(findIn("A\u{10400}Z", "\u{10428}")).toEqual([1, 3]);
  });

  it("#7326: marks a letter with its accent when that is a character of its own", () => {
    expect(findIn("Cafe\u0301 notes", "café")).toEqual([0, 5]);
    expect(findIn("Cafe\u0301 notes", "notes")).toEqual([6, 11]);
    // Not another letter of its script.
    expect(findIn("がぎ", "か")).toBeNull();
  });

  it("#7942: marks the same letters in a name with either form of Greek sigma", () => {
    for (const query of ["δρομος", "δρομοσ", "ΔΡΟΜΟΣ"]) {
      for (const name of ["ΔΡΟΜΟΣ", "δρομος", "δρομοσ", "δρόμος"]) {
        expect(findIn(`🔎 ${name}!`, query)).toEqual([3, 3 + name.length]);
        expect(isExactName(name, query)).toBe(true);
      }
    }
  });

  it("#9332: finds a name that holds the words apart, and marks the longest", () => {
    expect(findNamed("Friday with the dentist", "dentist friday")).toEqual([16, 23]);
    expect(findNamed("Friday with the dentist", "dentist, monday")).toBeNull();
    expect(findIn("Friday with the dentist", "dentist friday")).toBeNull();
    // Side by side is what is marked when they stand so.
    expect(findNamed("the dentist, a dentist friday", "dentist friday")).toEqual([15, 29]);
  });

  it("ignores case and accents", () => {
    expect(findIn("Café notes", "CAFE")).toEqual([0, 4]);
  });

  it("#8909: takes either kind of apostrophe, quote and hyphen", () => {
    expect(findIn("Plan Ada’s day", "ada's")).toEqual([5, 10]);
    expect(findIn("Ada's check-up", "check\u2011up")).toEqual([6, 14]);
    expect(hasWords("Read “the plan” first", '"the plan"')).toBe(true);
  });
});

describe("indexLinks", () => {
  it("reads www. in any case as a web address, and keeps one result per address in a message", () => {
    const links = indexLinks({
      "agent:pip:week": transcript("See WWW.Example.com and again WWW.Example.com"),
    });
    expect(links).toEqual([
      {
        address: "http://www.example.com/",
        host: "www.example.com",
        refused: null,
        sessionKey: "agent:pip:week",
        messageId: "m-1",
        role: "user",
      },
    ]);
  });

  const addresses = (text: string) =>
    indexLinks({ week: transcript(text) }).map((link) => link.address);

  it("#9524: reads links, pictures and addresses in their order, also beside open brackets", () => {
    expect(
      addresses(
        '[ ] [the [menu]( <https://a.example/1> ) ![Map](https://b.example/2 "A map"), ' +
          "x[0] (https://c.example/3). [none]() www.d.example. [open](https://e.example/5",
      ),
    ).toEqual([
      "https://a.example/1",
      "https://b.example/2",
      "https://c.example/3",
      "http://www.d.example/",
      "https://e.example/5",
    ]);
  });

  it("#9611: leaves out the links that open a setting, a file in the chat or the main chat", () => {
    expect(
      addresses(
        "[Weekly limit](clawtrate-setting:week-limit/engine-1/wren) [list](clawtrate://file/engine-1/f1) " +
          "[Open main chat](clawtrate-chat:main) [the menu](https://example.com/menu) [mail](mailto:a@example.com)",
      ),
    ).toEqual(["https://example.com/menu", "mailto:a@example.com"]);
  });

  it("#9524: reads a message with very many links that never end at once", () => {
    const text = `[The menu](https://example.com/menu) ${"[](a".repeat(2_500)}`;
    expect(addresses(text)).toEqual(["https://example.com/menu"]);
  });
});

describe("exact matches", () => {
  it("finds the words as typed, not inside a longer word", () => {
    expect(hasWords("Meet at the beacon.", "beacon")).toBe(true);
    expect(hasWords("Two beacons by the door", "beacon")).toBe(false);
    expect(hasWords("beacons, then a beacon", "beacon")).toBe(true);
    expect(hasWords("The café opens at nine", " CAFE ")).toBe(true);
    expect(hasWords("anything", "  ")).toBe(false);
  });

  it("takes a name that is the query itself, ignoring case, accents and spaces around it", () => {
    expect(isExactName(" Pip ", "pip")).toBe(true);
    expect(isExactName("Pippa", "pip")).toBe(false);
    expect(isExactName("Renée", "renee")).toBe(true);
    expect(isExactName("Pip", "")).toBe(false);
  });

  it("puts exact rows first, keeping each part's order", () => {
    expect(exactFirst(["b1", "a1", "b2", "a2"], (row) => row.startsWith("a"))).toEqual([
      "a1",
      "a2",
      "b1",
      "b2",
    ]);
  });
});

describe("ranking", () => {
  const group = (id: string, ...rows: object[]) => ({ id, sections: [{ rows }] });

  it("puts a group holding a task named by the query before a bot that only has its words", () => {
    const bots = group("bots", {
      name: "Reviewplace Annex",
      ...nameRank("Reviewplace Annex", "reviewplace"),
    });
    const tasks = group("tasks", {
      name: "Reviewplace",
      ...nameRank("Reviewplace", "reviewplace"),
    });
    const messages = group("messages", { ...textRank("the reviewplace notes", "reviewplace") });
    expect(rankGroups([bots, tasks, messages]).map((each) => each.id)).toEqual([
      "tasks",
      "bots",
      "messages",
    ]);
  });

  it("ranks nothing by a single character, so the sidebar's order stands", () => {
    const names = ["Zed", "Z", "Ziggy z"];
    const rows = names.map((name) => ({ name, ...nameRank(name, "z") }));
    expect(rankRows(rows).map((row) => row.name)).toEqual(names);
    expect(nameRank("Z", " z ")).toEqual({});
    expect(textRank("z is a letter", "z")).toEqual({});
  });

  it("puts rows named by the query first, then those with its words, then the rest", () => {
    const names = ["Pippa", "Pip helper", "Pip", "Garden"];
    const rows = names.map((name) => ({ name, ...nameRank(name, "pip") }));
    expect(rankRows(rows).map((row) => row.name)).toEqual(["Pip", "Pip helper", "Pippa", "Garden"]);
  });
});
