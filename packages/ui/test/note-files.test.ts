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
