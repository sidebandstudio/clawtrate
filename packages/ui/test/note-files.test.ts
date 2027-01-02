import { expect, it } from "vitest";
import { duplicates, notesIn } from "../src/memory/note-files.ts";

it("#8113: Markdown keeps wrapped bullets, paragraphs and link addresses while skipping headings and comments", () => {
  const notes = notesIn(
    "Trips.md",
    "# Trips\r\n- See [map](https://example.com).\n  Leave early.\n1. Buy tickets.\n\n<!-- private -->\n\nPlan\nfor rain.",
  );
  expect(notes.map((note) => note.text)).toEqual([
    "See [map](https://example.com). Leave early.",
    "Buy tickets.",
    "Plan for rain.",
  ]);
  expect(
    duplicates(
      [...notes, ...notesIn("Plans.txt", "Buy tickets.\nBring boots.\nBring boots.")],
      ["See map. Leave early."],
    ),
  ).toEqual(["Already in memory", null, null, "Also in Trips.md", null, "Repeated in this file"]);
});

it("#8113: long notes split at sentence and word boundaries without dropping emoji", () => {
  const words = "Bring a coat. ".repeat(200);
  const notes = notesIn("Plans.md", words);
  expect(notes.map((note) => note.text).join(" ")).toBe(words.trim());
  expect(notes.every((note) => note.text.endsWith("."))).toBe(true);
  const long = "a".repeat(1999) + "🥾".repeat(1500);
  const parts = notesIn("Plans.txt", long);
  expect(parts.map((note) => note.text).join("")).toBe(long);
  expect(parts.every((note) => note.text.length <= 2000 && !note.text.endsWith("\ud83e"))).toBe(
    true,
  );
});

it("#8113: text lists strip one bullet or number before checking for duplicates", () => {
  const notes = notesIn(
    "packing.txt",
    "- Pack boots.\n  1. Pack boots.\n2) Bring water.\n* Bring water.\n+ - Keep this dash.",
  );
  expect(notes.map((note) => note.text)).toEqual([
    "Pack boots.",
    "Pack boots.",
    "Bring water.",
    "Bring water.",
    "- Keep this dash.",
  ]);
  expect(duplicates(notes, ["Pack boots."])).toEqual([
    "Already in memory",
    "Already in memory",
    null,
    "Repeated in this file",
    null,
  ]);
});

it("#9524: a file with very many comments that never end is read at once", () => {
  const notes = notesIn("Trips.md", `Pack boots. ${"<!--".repeat(300_000)}`);
  expect(notes[0]?.text).toBe("Pack boots.");
});
