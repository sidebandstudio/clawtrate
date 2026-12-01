// The outline of a handed-over Markdown file (F-632): what it lists of the headings drawn, their
// levels and order, its bound and its words, which section is at the top, and how focus moves.
// What it does in the reader is in visual/markdown-outline.visual.spec.ts.

import { MAX_OUTLINE_HEADING_CHARS, MAX_OUTLINE_HEADINGS } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  currentEntry,
  entryName,
  headingText,
  moveFocus,
  outlineCut,
  outlineOf,
} from "../src/work/outline.ts";

describe("the outline of a Markdown file", () => {
  it("F-632: the list holds the headings in the document's order, each with its level and set in by it", () => {
    const outline = outlineOf([
      { level: 2, text: "Beds" },
      { level: 3, text: "North bed" },
      { level: 2, text: "Soil" },
      { level: 4, text: "pH" },
    ]);
    expect(outline?.entries).toEqual([
      { at: 0, level: 2, text: "Beds", indent: 0 },
      { at: 1, level: 3, text: "North bed", indent: 1 },
      { at: 2, level: 2, text: "Soil", indent: 0 },
      { at: 3, level: 4, text: "pH", indent: 2 },
    ]);
    expect(outline?.entries.map(entryName)).toEqual([
      "Beds, level 2",
      "North bed, level 3",
      "Soil, level 2",
      "pH, level 4",
    ]);
  });

  it("F-632: there is no outline for one heading, for none, or for headings with no text", () => {
    expect(outlineOf([])).toBeNull();
    expect(outlineOf([{ level: 1, text: "Watering" }])).toBeNull();
    expect(
      outlineOf([
        { level: 1, text: "Watering" },
        { level: 2, text: "  \n " },
      ]),
    ).toBeNull();
    // A heading with no text is left out; its place among those drawn is kept.
    expect(
      outlineOf([
        { level: 1, text: "" },
        { level: 2, text: "A" },
        { level: 2, text: "B" },
      ])?.entries.map((entry) => entry.at),
    ).toEqual([1, 2]);
  });

  it("F-632: a heading that looks like markup or a link is listed as its text, on one line", () => {
    const outline = outlineOf([
      { level: 2, text: "Watering <b>schedule</b>" },
      { level: 2, text: "[Seed list](https://seeds.example/list)" },
      { level: 2, text: "Two\n  lines" },
    ]);
    expect(outline?.entries.map((entry) => entry.text)).toEqual([
      "Watering <b>schedule</b>",
      "[Seed list](https://seeds.example/list)",
      "Two lines",
    ]);
  });

  it("F-632: a long heading is cut with an ellipsis at its bound", () => {
    const long = "word ".repeat(60).trim();
    const shown = headingText(long);
    expect([...shown]).toHaveLength(MAX_OUTLINE_HEADING_CHARS);
    expect(shown.endsWith("…")).toBe(true);
    expect(long.startsWith(shown.slice(0, -1))).toBe(true);
    const exact = "x".repeat(MAX_OUTLINE_HEADING_CHARS);
    expect(headingText(exact)).toBe(exact);
  });

  it("F-632: at most 200 headings are listed, and the list says so in a few words past that", () => {
    expect(MAX_OUTLINE_HEADINGS).toBe(200);
    const many = Array.from({ length: 1250 }, (_, at) => ({ level: 2, text: `Plant ${at + 1}` }));
    const outline = outlineOf(many)!;
    expect(outline.entries).toHaveLength(MAX_OUTLINE_HEADINGS);
    expect(outline.entries.at(-1)?.text).toBe("Plant 200");
    expect(outlineCut(outline)).toBe("First 200 of 1,250 headings");
    expect(outlineCut(outlineOf(many.slice(0, MAX_OUTLINE_HEADINGS))!)).toBeNull();
  });

  it("F-632: the section marked is the last heading at or above the top of the view", () => {
    expect(currentEntry([100, 400, 900], 50)).toBeNull();
    expect(currentEntry([100, 400, 900], 100)).toBe(0);
    expect(currentEntry([100, 400, 900], 401)).toBe(1);
    expect(currentEntry([-2000, -900, -30], 0)).toBe(2);
  });

  it("F-632: arrow keys move through the list and wrap; other keys move nothing", () => {
    expect(moveFocus("ArrowDown", 0, 3)).toBe(1);
    expect(moveFocus("ArrowDown", 2, 3)).toBe(0);
    expect(moveFocus("ArrowUp", 0, 3)).toBe(2);
    expect(moveFocus("Home", 2, 3)).toBe(0);
    expect(moveFocus("End", 0, 3)).toBe(2);
    expect(moveFocus("ArrowRight", 0, 3)).toBeNull();
    expect(moveFocus("a", 0, 3)).toBeNull();
  });
});
