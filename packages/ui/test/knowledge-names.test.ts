// The plain name a bot's Knowledge page gives a file or steps (#3857): a name with nothing plain
// before its extension takes the fallback's and keeps its own extension. And how long a note it
// takes to remember (#8463).
import { describe, expect, it } from "vitest";
import { TOO_LONG_TO_REMEMBER } from "../src/bots/knowledge-words.ts";
import { blank, giveProblem, giveReference, plainName } from "../src/bots/knowledge.ts";

describe("plainName", () => {
  it("#3857: a name with no Latin letters keeps its own extension", () => {
    expect(plainName("旅行.txt", "notes.txt")).toBe("notes.txt");
    expect(plainName("旅行.csv", "notes.txt")).toBe("notes.csv");
    expect(plainName("データ.md", "notes.txt")).toBe("notes.md");
    expect(plainName("Поездка.json", "notes.txt")).toBe("notes.json");
  });

  it("#3857: an accented name loses only its accents, and a name that is only an extension keeps it", () => {
    expect(plainName("café.md", "notes.txt")).toBe("cafe.md");
    expect(plainName("Ålesund trip.txt", "notes.txt")).toBe("Alesund-trip.txt");
    expect(plainName(".txt", "notes.txt")).toBe("notes.txt");
  });

  it("#3857: only a real extension counts as one, and a long name keeps its own within the limit", () => {
    expect(plainName("Trip 3. Harbour line", "notes.txt")).toBe("Trip-3.-Harbour-line");
    expect(plainName("release 1.2", "steps")).toBe("release-1.2");
    expect(plainName("旅行.データ", "notes.txt")).toBe("notes.txt");
    const long = plainName(`${"a".repeat(200)}.txt`, "notes.txt");
    expect(long).toBe(`${"a".repeat(116)}.txt`);
    expect(plainName(`.${"b".repeat(200)}`, "notes.txt")).toBe("b".repeat(120));
  });

  it("#3857: steps with no plain name take the fallback, and plain names stay as they are", () => {
    expect(plainName("旅行", "steps")).toBe("steps");
    expect(plainName("", "steps")).toBe("steps");
    expect(plainName("before-a-trip", "steps")).toBe("before-a-trip");
    expect(plainName("trip.txt", "notes.txt")).toBe("trip.txt");
  });
});

it("#8463: a note's length counts its first line's indent and no blank lines around it", () => {
  const problem = (text: string) => giveProblem({ ...blank, use: "memory", text });
  expect(problem(`\n  \n  ${"x".repeat(1998)}\n\n`)).toBeNull();
  expect(problem(`  ${"x".repeat(1999)}`)).toBe(TOO_LONG_TO_REMEMBER);
});

const stamp = { gatewayId: "engine-a", target: 1 };

describe("a skill's file given as steps", () => {
  const whenOf = (text: string) => {
    const given = giveReference({ ...blank, use: "steps", text }, "otto", false, stamp);
    return given.type === "addBotSkill" ? given.description : null;
  };

  it("#8701: when to use it starts as the file's own description, not the line above it", () => {
    const skill =
      "---\nname: trail-report\ndescription: Use when a trail closes.\n---\n\n# Report\n";
    expect(whenOf(skill)).toBe("Use when a trail closes.");
    expect(whenOf("---\nname: trail-report\n---\n\n# Report\n")).toBe("# Report");
    expect(whenOf(`---\ndescription: ${"y".repeat(2000)}\n---\n`)).toBe("y".repeat(1024));
  });

  it("#3857: with no description, it starts as the text's first line", () => {
    expect(whenOf("\n  Before a trip  \nPack.\n")).toBe("Before a trip");
  });
});
