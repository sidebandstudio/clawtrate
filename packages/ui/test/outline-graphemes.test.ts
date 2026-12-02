// Where the outline of a handed-over Markdown file (F-632) cuts a long heading: after whole
// characters as a reader sees them, within its bound, reading no more of the heading than the cut
// needs. What it does in the reader is in visual/outline-heading-graphemes.visual.spec.ts.

import { MAX_OUTLINE_HEADING_CHARS } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { entryName, headingText, outlineOf } from "../src/work/outline.ts";

/** Woman, joiner, sheaf of rice: one woman farmer, three code points. */
const FARMER = "\u{1F469}\u200D\u{1F33E}";
/** Two regional letters: one flag. */
const FLAG = "\u{1F1EE}\u{1F1EA}";
/** An e and its accent after it: one letter, two code points. */
const ACCENTED = "e\u0301";
const x = (count: number) => "x".repeat(count);
const codePoints = (text: string) => [...text].length;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the outline's cut of a long heading", () => {
  it("F-632: a heading that fits its bound exactly is shown whole; one code point past it is cut", () => {
    expect(MAX_OUTLINE_HEADING_CHARS).toBe(120);
    expect(headingText(x(120))).toBe(x(120));
    expect(headingText(`${x(117)}${FARMER}`)).toBe(`${x(117)}${FARMER}`);
    const cut = headingText(x(121));
    expect(cut).toBe(`${x(119)}…`);
    expect(codePoints(cut)).toBe(MAX_OUTLINE_HEADING_CHARS);
  });

  it("F-632: a cut inside a joined emoji, a flag or a letter and its accent leaves that character out whole", () => {
    expect(headingText(`${x(118)}${FARMER} y`)).toBe(`${x(118)}…`);
    expect(headingText(`${x(117)}${FARMER} y`)).toBe(`${x(117)}…`);
    expect(headingText(`${x(118)}${FLAG} y`)).toBe(`${x(118)}…`);
    expect(headingText(`${x(118)}${ACCENTED} y`)).toBe(`${x(118)}…`);
    // One that ends within the bound is kept whole, and so is a flag before another one cut.
    expect(headingText(`${x(116)}${FARMER} y`)).toBe(`${x(116)}${FARMER}…`);
    expect(headingText(`${x(117)}${FLAG}${FLAG}`)).toBe(`${x(117)}${FLAG}…`);
    // Space left before the ellipsis goes, as before.
    expect(headingText(`${x(117)} ${FARMER} y`)).toBe(`${x(117)}…`);
  });

  it("F-632: an outline entry cut there is listed and named with whole characters", () => {
    const outline = outlineOf([
      { level: 1, text: "Allotment rota" },
      { level: 2, text: `Who weighs the big squash ${x(91)} ${FARMER} at the market stall` },
    ]);
    const entry = outline!.entries[1]!;
    expect(entry.text).toBe(`Who weighs the big squash ${x(91)}…`);
    expect(entryName(entry)).toBe(`Who weighs the big squash ${x(91)}…, level 2`);
  });

  it("F-632: a long run of accents stays within the bound: cut before it, or inside it when it comes first", () => {
    const run = `a${"\u0301".repeat(500)}`;
    expect(headingText(`Intro ${run}`)).toBe("Intro…");
    const first = headingText(run);
    expect(first).toBe(`a${"\u0301".repeat(118)}…`);
    expect(codePoints(first)).toBe(MAX_OUTLINE_HEADING_CHARS);
  });

  it("F-632: only a heading past its bound is read for characters, and only as far as its cut", () => {
    const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
    headingText(`${x(117)}${FARMER}`);
    expect(segment).not.toHaveBeenCalled();
    headingText(`Intro a${"\u0301".repeat(10_000)}`);
    expect(segment).toHaveBeenCalledTimes(1);
    expect(codePoints(segment.mock.calls[0]![0])).toBe(MAX_OUTLINE_HEADING_CHARS);
  });
});
