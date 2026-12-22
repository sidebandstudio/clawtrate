// The plain name a bot's Knowledge page gives a file or steps (#3857): a name with nothing plain
// before its extension takes the fallback's and keeps its own extension.
import { describe, expect, it } from "vitest";
import { plainName } from "../src/bots/BotKnowledge.tsx";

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

  it("#3857: steps with no plain name take the fallback, and plain names stay as they are", () => {
    expect(plainName("旅行", "steps")).toBe("steps");
    expect(plainName("", "steps")).toBe("steps");
    expect(plainName("before-a-trip", "steps")).toBe("before-a-trip");
    expect(plainName("trip.txt", "notes.txt")).toBe("trip.txt");
  });
});
