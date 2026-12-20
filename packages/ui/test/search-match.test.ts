// What the palette matches itself (search.md §5).
import type { Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  exactFirst,
  findIn,
  hasWords,
  indexLinks,
  isExactName,
  newerMention,
  wordsMatcher,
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

  it("ignores case and accents", () => {
    expect(findIn("Café notes", "CAFE")).toEqual([0, 4]);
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

describe("newerMention", () => {
  const chat = {
    status: "ready",
    runs: [],
    items: [
      { role: "user", messageId: "u-1", blocks: [{ kind: "text", text: "Name it Beacon" }] },
      {
        role: "assistant",
        blocks: [{ kind: "text", messageId: "a-1", text: "Beacon starts at the gate." }],
      },
      { role: "user", messageId: "u-2", blocks: [{ kind: "text", text: "Something else" }] },
      {
        role: "assistant",
        blocks: [
          { kind: "text", messageId: "a-2", text: "Beacon now starts at the bridge." },
          { kind: "text", messageId: "a-3", text: "The beacon list is done." },
        ],
      },
      { role: "user", messageId: "u-3", blocks: [{ kind: "text", text: "Thanks" }] },
    ],
  } as unknown as Transcript;
  const same = (transcript: Transcript) => transcript;

  it("names the newest later message with the same words", () => {
    expect(newerMention(chat, "u-1", "beacon", same)).toBe("a-3");
    expect(newerMention(chat, "a-2", "beacon", same)).toBe("a-3");
  });

  it("names none for the newest one, an unknown message, or no words", () => {
    expect(newerMention(chat, "a-3", "beacon", same)).toBeNull();
    expect(newerMention(chat, "gone", "beacon", same)).toBeNull();
    expect(newerMention(chat, "u-1", " ", same)).toBeNull();
    expect(newerMention(chat, "u-1", "kayak", same)).toBeNull();
  });
});

describe("wordsMatcher", () => {
  it("finds the term as search folds it, case and accents, in the words' own places", () => {
    const next = wordsMatcher("CAFE creme")("Le café crème, then the Café Crème again");
    expect(next(0)).toEqual([3, 13]);
    expect(next(13)).toEqual([24, 34]);
    expect(next(34)).toBeNull();
  });

  it("keeps a character outside the basic plane whole, and a mark written apart with its letter", () => {
    expect(wordsMatcher("\u{10428}")("A\u{10400}Z")(0)).toEqual([1, 3]);
    // "é" as "e" and a combining accent: the match starts at the "e".
    expect(wordsMatcher("cafe")("Le cafe\u0301!")(0)).toEqual([3, 7]);
    expect(wordsMatcher(" ")("anything")(0)).toBeNull();
  });
});
