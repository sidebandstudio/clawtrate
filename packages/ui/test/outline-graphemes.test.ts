// Where the outline of a handed-over Markdown file (F-632) cuts a long heading: after whole
// characters as a reader sees them, within its bound, reading no more of the heading than the cut
// needs; and, where the runtime has no Intl.Segmenter, only where a cut is sure to fall between two
// characters. What it does in the reader is in visual/outline-heading-graphemes.visual.spec.ts.

import { MAX_OUTLINE_HEADING_CHARS } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { entryName, headingText, outlineOf } from "../src/work/outline.ts";

/** Woman, joiner, sheaf of rice: one woman farmer, three code points. */
const FARMER = "\u{1F469}\u200D\u{1F33E}";
/** Two regional letters: one flag. */
const FLAG = "\u{1F1EE}\u{1F1EA}";
/** An e and its accent after it: one letter, two code points. */
const ACCENTED = "e\u0301";
/** A sign written before what it marks: it joins the character after it, a space or an ellipsis. */
const PREFIX = "\u0600";
const x = (count: number) => "x".repeat(count);
const codePoints = (text: string) => [...text].length;
/** The runtime's own segmenter, kept for the checks while a test takes it away from the code. */
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const characters = (text: string) => [...segmenter.segment(text)].map((part) => part.segment);

/**
 * `cut` is `text` cut whole: what it keeps ends where a character of `text` ends, within the
 * bound, and its ellipsis is a character of its own.
 */
function cutWhole(cut: string, text: string) {
  const kept = cut.slice(0, -1);
  expect(cut.endsWith("…")).toBe(true);
  expect(text.startsWith(kept)).toBe(true);
  expect(codePoints(cut)).toBeLessThanOrEqual(MAX_OUTLINE_HEADING_CHARS);
  expect(characters(cut).at(-1)).toBe("…");
  expect(characters(text).join("").startsWith(kept)).toBe(true);
  expect(characters(kept)).toEqual(characters(text).slice(0, characters(kept).length));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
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
    for (const [text, cut] of [
      [`${x(118)}${FARMER} y`, `${x(118)}…`],
      [`${x(117)}${FARMER} y`, `${x(117)}…`],
      [`${x(118)}${FLAG} y`, `${x(118)}…`],
      [`${x(118)}${ACCENTED} y`, `${x(118)}…`],
      // One that ends within the bound is kept whole, and so is a flag before another one cut.
      [`${x(116)}${FARMER} y`, `${x(116)}${FARMER}…`],
      [`${x(117)}${FLAG}${FLAG}`, `${x(117)}${FLAG}…`],
      // Space left before the ellipsis goes, as before.
      [`${x(117)} ${FARMER} y`, `${x(117)}…`],
      [`${"word ".repeat(23)}word word`, `${"word ".repeat(23)}word…`],
    ] as const) {
      expect(headingText(text)).toBe(cut);
      cutWhole(cut, text);
    }
  });

  it("F-632: a space joined to a sign before it goes with that sign, and the ellipsis never joins what is kept", () => {
    // The sign and the space after it are one character: both go, not the space alone.
    const spaced = `${x(117)}${PREFIX} x tail`;
    expect(headingText(spaced)).toBe(`${x(117)}…`);
    cutWhole(headingText(spaced), spaced);
    // Before a control character the sign ends a character of its own, which the ellipsis would join.
    const controlled = `${x(118)}${PREFIX}\u0001tail`;
    expect(headingText(controlled)).toBe(`${x(118)}…`);
    cutWhole(headingText(controlled), controlled);
  });

  it("F-632: an outline entry cut there is listed and named with whole characters", () => {
    const outline = outlineOf([
      { level: 1, text: "Allotment rota" },
      { level: 2, text: `Who weighs the big squash ${x(91)} ${FARMER} at the market stall` },
      { level: 2, text: `${x(117)}${PREFIX} x tail` },
    ]);
    expect(outline!.entries.map((entry) => entry.text)).toEqual([
      "Allotment rota",
      `Who weighs the big squash ${x(91)}…`,
      `${x(117)}…`,
    ]);
    expect(entryName(outline!.entries[1]!)).toBe(`Who weighs the big squash ${x(91)}…, level 2`);
    expect(entryName(outline!.entries[2]!)).toBe(`${x(117)}…, level 2`);
  });

  it("F-632: a character longer than the bound is never cut inside: before it, or an ellipsis alone when it comes first", () => {
    const run = `a${"\u0301".repeat(119)}`;
    // A heading of that one character, 120 code points, fits its bound and is shown as written.
    expect(headingText(run)).toBe(run);
    expect(headingText(`${run}x`)).toBe("…");
    expect(headingText(`a${"\u0301".repeat(500)}`)).toBe("…");
    expect(headingText(`Intro ${run}`)).toBe("Intro…");
    cutWhole(headingText(`Intro ${run}`), `Intro ${run}`);
    expect(
      outlineOf([
        { level: 1, text: "Rota" },
        { level: 2, text: `${run}x` },
      ])!.entries[1],
    ).toEqual({
      at: 1,
      level: 2,
      text: "…",
      indent: 1,
    });
  });

  it("F-632: only a heading past its bound is read for characters, and only as far as its cut", () => {
    const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
    headingText(`${x(117)}${FARMER}`);
    expect(segment).not.toHaveBeenCalled();
    headingText(`Intro a${"\u0301".repeat(10_000)}`);
    expect(segment).toHaveBeenCalled();
    expect(codePoints(segment.mock.calls[0]![0])).toBe(MAX_OUTLINE_HEADING_CHARS);
    for (const [text] of segment.mock.calls)
      expect(codePoints(text)).toBeLessThanOrEqual(MAX_OUTLINE_HEADING_CHARS);
  });

  it("F-632: without Intl.Segmenter the outline loads and lists every heading, cutting a long one only between two ASCII characters", async () => {
    vi.stubGlobal("Intl", Object.create(Intl, { Segmenter: { value: undefined } }));
    expect(typeof Intl.Segmenter).toBe("undefined");
    vi.resetModules();
    const without = await import("../src/work/outline.ts");
    // Short headings, the outline and its names are as they are with it.
    const outline = without.outlineOf([
      { level: 1, text: "Allotment rota" },
      { level: 2, text: `${x(118)}${FARMER} y` },
      { level: 2, text: "Costs" },
    ]);
    expect(outline!.entries.map(without.entryName)).toEqual([
      "Allotment rota, level 1",
      `${x(117)}…, level 2`,
      "Costs, level 2",
    ]);
    expect(without.headingText(x(120))).toBe(x(120));
    expect(without.headingText(`${x(117)}${FARMER}`)).toBe(`${x(117)}${FARMER}`);
    // Past the bound it keeps no character it can't tell is whole: it cuts after the last ASCII
    // character that has another after it, and leaves space and what precedes the cut out.
    for (const [text, cut] of [
      [x(121), `${x(119)}…`],
      [`${"word ".repeat(23)}word word`, `${"word ".repeat(23)}word…`],
      [`${x(118)}${ACCENTED} y`, `${x(118)}…`],
      [`${x(117)}${FARMER} y`, `${x(116)}…`],
      [`${x(117)}${PREFIX} x tail`, `${x(116)}…`],
      [`${x(118)}${PREFIX}\u0001tail`, `${x(117)}…`],
      // With no two ASCII characters together in its first 120 code points, an ellipsis alone.
      [FARMER.repeat(41), "…"],
      [`a${"\u0301".repeat(119)}x`, "…"],
    ] as const) {
      expect(without.headingText(text)).toBe(cut);
      cutWhole(without.headingText(text), text);
    }
  });
});
