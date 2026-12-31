// Two handed-over text files compared (#1370, F-638): the lines only in each, the words that differ
// inside a changed line, the long unchanged stretches folded, the count, two files that are the
// same, every bound of the comparison, and text that looks like markup staying text.

import {
  MAX_COMPARE_CHARS,
  MAX_COMPARE_LINES,
  MAX_COMPARE_MARKS,
  MAX_COMPARE_WORK,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  changedWords,
  compareChoices,
  COMPARE_LIMITS,
  compareTexts,
  countWords,
  editScript,
  folded,
  foldWords,
  FOLD_CONTEXT,
  MAX_LINE_WORDS,
  swapped,
  visibleText,
  type Row,
} from "../src/work/compare.ts";
import { CHUNK_ROWS, chunksOf, CompareLines, LINES_A_FRAME } from "../src/work/CompareLines.tsx";
import { exactDate, stampTime } from "../src/format.ts";
import { COMPARE_WORDS, comparisonHeadings } from "../src/work/ReaderCompare.tsx";
import { wrapFromStored, wrapsFirst, wrapToStore } from "../src/work/reader-find.ts";

const lines = (count: number, word = "line") =>
  Array.from({ length: count }, (_, at) => `${word} ${at + 1}`).join("\n");
/** `count` lines of `length` signs each, every sign a piece of the line's words. */
const signs = (sign: string, count: number, length = 380) =>
  Array.from({ length: count }, () => sign.repeat(length)).join("\n");
const compared = (first: string, second: string) => {
  const result = compareTexts(first, second);
  if (result.status !== "compared") throw new Error(`not compared: ${result.status}`);
  return result;
};
const kinds = (rows: Row[]) =>
  rows.map((row) => `${row.kind === "same" ? " " : row.kind === "removed" ? "-" : "+"}${row.text}`);
/** A row's number in each file it is in. */
const numbers = (row: Row) =>
  row.kind === "same" ? [row.left, row.right] : row.kind === "removed" ? row.left : row.right;
/** Each item shown: an unchanged row, a changed one, or a fold's length. */
const shape = (rows: Row[]) =>
  folded(rows).map((item) =>
    item.kind === "fold" ? item.rows.length : item.kind === "same" ? "same" : "changed",
  );

describe("#1370 F-638: two text files compared line by line", () => {
  it("F-638: the lines only in the first are removed, those only in the second added, the rest kept, each with its number", () => {
    const result = compared("a\nb\nc\nd\n", "a\nc\nd\ne\n");
    expect(kinds(result.rows)).toEqual([" a", "-b", " c", " d", "+e"]);
    expect(result.rows[2]).toMatchObject({ kind: "same", left: 3, right: 2 });
    expect(result.rows[4]).toMatchObject({ kind: "added", right: 4 });
    expect([result.added, result.removed]).toEqual([1, 1]);
    // The shortest change: a line moved down is one removed and one added, never more.
    const moved = compared("x\ny\nz", "y\nz\nx");
    expect([moved.added, moved.removed]).toEqual([1, 1]);
  });

  it("F-638: inside a changed line the words that differ are marked, on both sides, and the parts give the line back", () => {
    const words = changedWords("Start before 7:00 today.", "Start before 6:30 today.")!;
    expect(words.removed.filter((part) => part.changed).map((part) => part.text)).toEqual([
      "7",
      "00",
    ]);
    expect(words.added.filter((part) => part.changed).map((part) => part.text)).toEqual([
      "6",
      "30",
    ]);
    expect(words.removed.map((part) => part.text).join("")).toBe("Start before 7:00 today.");
    expect(words.added.map((part) => part.text).join("")).toBe("Start before 6:30 today.");
    // Paired in a comparison: the removed line and the added one carry their parts.
    const result = compared("Up: 2 hours.\nDown: 1 hour.", "Up: 3 hours.\nDown: 1 hour.");
    const [removed, added] = result.rows as Array<Extract<Row, { kind: "removed" | "added" }>>;
    expect(removed!.parts?.find((part) => part.changed)?.text).toBe("2");
    expect(added!.parts?.find((part) => part.changed)?.text).toBe("3");
  });

  it("F-638: a long unchanged stretch is folded, with three lines kept each side of a change; a short one shows whole", () => {
    const first = ["changed", ...lines(20).split("\n"), "end"].join("\n");
    const second = ["altered", ...lines(20).split("\n"), "finish"].join("\n");
    const shown = folded(compared(first, second).rows);
    const fold = shown.find((item) => item.kind === "fold");
    expect(fold && "rows" in fold ? fold.rows.length : 0).toBe(20 - 2 * FOLD_CONTEXT);
    expect(shown.filter((item) => item.kind === "same")).toHaveLength(2 * FOLD_CONTEXT);
    expect(foldWords(14)).toBe("14 unchanged lines");
    expect(foldWords(1)).toBe("1 unchanged line");
    // Unchanged lines before the first change keep only the three next to it.
    const start = folded(compared(`${lines(10)}\nlast`, `${lines(10)}\nfinal`).rows);
    expect(start[0]!.kind).toBe("fold");
    // Five lines between two changes: fewer than four would fold, so all show.
    const short = folded(compared(`a\n${lines(5)}\nb`, `A\n${lines(5)}\nB`).rows);
    expect(short.some((item) => item.kind === "fold")).toBe(false);
  });

  it("F-638: the count says what was added and removed, in words", () => {
    expect(countWords(14, 3)).toBe("14 added, 3 removed");
    expect(countWords(1_200, 0)).toBe("1,200 added, 0 removed");
    const result = compared(lines(3), `${lines(3)}\nfour\nfive`);
    expect(countWords(result.added, result.removed)).toBe("2 added, 0 removed");
  });

  it("F-638: two files that are the same say so, and are not laid out line by line", () => {
    expect(compareTexts(lines(40), lines(40))).toEqual({ status: "same" });
    expect(COMPARE_WORDS.same).toBe("These two files are the same.");
  });

  it("F-638: past the lines, the characters or the steps of the comparison, it stops and says so", () => {
    expect([MAX_COMPARE_LINES, MAX_COMPARE_CHARS, MAX_COMPARE_WORK]).toEqual([
      5_000, 262_144, 2_000_000,
    ]);
    // Lines: both files together, at the bound and past it.
    expect(compareTexts(lines(2_500), lines(2_500, "row")).status).not.toBe("too-long");
    expect(compareTexts(lines(2_500), lines(2_501, "row")).status).toBe("too-long");
    // Characters: both files together.
    const half = "x".repeat(MAX_COMPARE_CHARS / 2);
    expect(compareTexts(half, `${half.slice(1)}y`).status).not.toBe("too-long");
    expect(compareTexts(half, `${half}y`).status).toBe("too-long");
    // Steps: two files with nothing in common take the most; past the work it stops.
    const limits = {
      lines: MAX_COMPARE_LINES,
      chars: MAX_COMPARE_CHARS,
      work: 1_000,
      marks: MAX_COMPARE_MARKS,
    };
    expect(compareTexts(lines(40), lines(40, "row"), limits).status).toBe("too-different");
    expect(compareTexts(lines(10), lines(10, "row"), limits).status).toBe("compared");
    expect(compareTexts(lines(2_000), lines(2_000, "row")).status).toBe("too-different");
    expect(COMPARE_WORDS.tooLong).toBe("These files are too long to compare line by line.");
    expect(COMPARE_WORDS.tooDifferent).toBe(
      "These files are too different to compare line by line.",
    );
  });

  it("F-638: when the words inside changed lines spend the comparison's steps, it stops and says the files are too different, not a comparison with lines left unmarked", () => {
    expect(380).toBeLessThan(MAX_LINE_WORDS);
    // One pair of 380 signs against 380 others takes well within the steps; twelve take more.
    const budget = { left: MAX_COMPARE_WORK };
    changedWords("+".repeat(380), "-".repeat(380), budget);
    const pair = MAX_COMPARE_WORK - budget.left;
    expect(pair).toBeLessThan(MAX_COMPARE_WORK / 6);
    expect(12 * pair).toBeGreaterThan(MAX_COMPARE_WORK);
    expect(compareTexts(signs("+", 12), signs("-", 12))).toEqual({ status: "too-different" });
    // One pair is compared, each line marked as changed throughout.
    const one = compared(signs("+", 1), signs("-", 1));
    expect(one.rows.map((row) => (row.kind === "same" ? null : row.parts))).toEqual([
      [{ text: "+".repeat(380), changed: true }],
      [{ text: "-".repeat(380), changed: true }],
    ]);
  });

  it("F-638: the steps run out only past them: a comparison that takes exactly its steps marks every pair, one step fewer is too different, and fewer than the lines take stops before any word", () => {
    const lineBudget = { left: MAX_COMPARE_WORK };
    editScript([0, 0, 0], [1, 1, 1], lineBudget);
    const wordBudget = { left: MAX_COMPARE_WORK };
    changedWords("+".repeat(40), "-".repeat(40), wordBudget);
    const forLines = MAX_COMPARE_WORK - lineBudget.left;
    const steps = forLines + 3 * (MAX_COMPARE_WORK - wordBudget.left);
    const at = (work: number) =>
      compareTexts(signs("+", 3, 40), signs("-", 3, 40), { ...COMPARE_LIMITS, work });
    const exact = at(steps);
    if (exact.status !== "compared") throw new Error(exact.status);
    expect(exact.rows.map((row) => row.kind !== "same" && row.parts !== null)).toEqual(
      Array(6).fill(true),
    );
    expect(at(steps - 1)).toEqual({ status: "too-different" });
    expect(at(forLines - 1)).toEqual({ status: "too-different" });
  });

  it("F-638: a line past MAX_LINE_WORDS is marked whole and takes none of the steps, and past MAX_COMPARE_MARKS no more words are matched, so neither makes the files too different", () => {
    const long = compared(signs("+", 12, MAX_LINE_WORDS + 1), signs("-", 12, MAX_LINE_WORDS + 1));
    expect(long.rows.map((row) => row.kind !== "same" && row.parts)).toEqual(Array(24).fill(null));
    expect(long.marksCut).toBe(false);
    // The twelve pairs that spend the steps, with marks for one pair: the rest marked whole.
    const cut = compareTexts(signs("+", 12), signs("-", 12), { ...COMPARE_LIMITS, marks: 2 });
    if (cut.status !== "compared") throw new Error(cut.status);
    expect(cut.marksCut).toBe(true);
    expect(cut.rows.filter((row) => row.kind !== "same" && row.parts)).toHaveLength(2);
  });

  it("F-638: Swap shows the same comparison from the other side, not the texts compared again: two files too different one way round stay so, two compared stay compared with the same line kept, and swapping twice gives it back", () => {
    const plus = "+".repeat(380);
    const minus = "-".repeat(380);
    const plusFirst = `start\n${signs("+", 12)}\nend`;
    const minusFirst = `${signs("-", 12)}\nend\nstart`;
    // Compared again the other way round, these pair their lines otherwise: shown, or not.
    expect(compareTexts(plusFirst, minusFirst)).toEqual({ status: "too-different" });
    expect(swapped(compareTexts(plusFirst, minusFirst))).toEqual({ status: "too-different" });
    const shown = compared(minusFirst, plusFirst);
    expect(kinds(shown.rows)).toEqual([
      ...Array<string>(12).fill(`-${minus}`),
      "-end",
      " start",
      ...Array<string>(12).fill(`+${plus}`),
      "+end",
    ]);
    const other = swapped(shown);
    if (other.status !== "compared") throw new Error(other.status);
    // "start" still kept; each run of changes its removed lines first; each line its number.
    expect(kinds(other.rows)).toEqual([
      ...Array<string>(12).fill(`+${minus}`),
      "+end",
      " start",
      ...Array<string>(12).fill(`-${plus}`),
      "-end",
    ]);
    expect(other.rows.map(numbers)).toEqual([
      ...Array.from({ length: 13 }, (_, at) => at + 1),
      [1, 14],
      ...Array.from({ length: 13 }, (_, at) => at + 2),
    ]);
    expect([other.added, other.removed, other.marksCut]).toEqual([13, 13, false]);
    expect(swapped(other)).toEqual(shown);
    for (const status of ["same", "line-ends", "too-long", "too-different"] as const)
      expect(swapped({ status })).toEqual({ status });
  });

  it("F-638: swapped, a comparison keeps each pair with its words marked on the other side, its line numbers, its folds and its cut marks: the same as comparing the other way round when no lines tie", () => {
    const first = `Up: 2 hours.\n${lines(10)}\nDown: 1 hour.`;
    const second = `Up: 3 hours.\nStart early.\n${lines(10)}\nDown: 2 hours.`;
    const shown = compared(first, second);
    const other = swapped(shown);
    expect(other).toEqual(compared(second, first));
    if (other.status !== "compared") throw new Error(other.status);
    const [up, early, was] = other.rows as Array<Extract<Row, { kind: "removed" | "added" }>>;
    expect([up!.kind, up!.text, numbers(up!)]).toEqual(["removed", "Up: 3 hours.", 1]);
    expect(up!.parts?.filter((part) => part.changed).map((part) => part.text)).toEqual(["3"]);
    expect([early!.kind, early!.parts]).toEqual(["removed", null]);
    expect([was!.kind, numbers(was!)]).toEqual(["added", 1]);
    expect(was!.parts?.filter((part) => part.changed).map((part) => part.text)).toEqual(["2"]);
    expect(numbers(other.rows[3]!)).toEqual([3, 2]);
    expect([other.added, other.removed]).toEqual([shown.removed, shown.added]);
    expect(shape(other.rows)).toEqual(shape(shown.rows));
    // Past the marks, the same pairs stay marked and the rest whole.
    const cut = compareTexts("a b\nc d", "a x\nc y", { ...COMPARE_LIMITS, marks: 4 });
    if (cut.status !== "compared") throw new Error(cut.status);
    const cutOther = swapped(cut);
    if (cutOther.status !== "compared") throw new Error(cutOther.status);
    expect([cut.marksCut, cutOther.marksCut]).toEqual([true, true]);
    expect(cutOther.rows.map((row) => row.kind !== "same" && row.parts !== null)).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });

  it("F-638: at exactly the steps a comparison takes it shows, one step fewer it is too different, and swapped each stays so, though compared the other way round one step fewer would show", () => {
    const plusFirst = `start\n${signs("+", 3, 40)}\nend`;
    const minusFirst = `${signs("-", 3, 40)}\nend\nstart`;
    const at = (work: number, first = plusFirst, second = minusFirst) =>
      compareTexts(first, second, { ...COMPARE_LIMITS, work });
    // The fewest steps it shows with, found by halving.
    let low = 0;
    let high = MAX_COMPARE_WORK;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (at(middle).status === "compared") high = middle;
      else low = middle + 1;
    }
    const whole = compareTexts(plusFirst, minusFirst);
    expect(
      whole.status === "compared" && whole.rows.some((row) => row.kind !== "same" && row.parts),
    ).toBe(true);
    expect(at(low)).toEqual(whole);
    expect(swapped(at(low))).toEqual(swapped(whole));
    expect(at(low - 1)).toEqual({ status: "too-different" });
    expect(swapped(at(low - 1))).toEqual({ status: "too-different" });
    expect(at(low - 1, minusFirst, plusFirst).status).toBe("compared");
  });

  it("F-638: text that looks like markup stays text: drawn as written, never as elements", () => {
    const first =
      '<p>Trail</p>\n<script>alert("x")</script>\n<img src="https://example.invalid/a.png">';
    const second =
      '<p>Trails</p>\n<script>alert("x")</script>\n<img src="https://example.invalid/a.png">';
    const result = compared(first, second);
    const html = renderToStaticMarkup(createElement(CompareLines, { rows: result.rows }));
    expect(html).not.toMatch(/<script|<img|<p>/);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img src=");
  });

  it("F-638: the words marked inside changed lines stay within MAX_COMPARE_MARKS for the whole comparison; past them a line is marked whole, and one sentence says so", () => {
    expect(MAX_COMPARE_MARKS).toBe(2_000);
    // Two files of 1,600 lines: every other line the same, the rest each with 32 changed words.
    const file = (letter: string) =>
      Array.from({ length: 1_600 }, (_, at) =>
        at % 2 === 1 ? `keep ${at}` : `${`${letter} ! `.repeat(16)}${at}`,
      ).join("\n");
    const result = compared(file("A"), file("B"));
    expect(result.marksCut).toBe(true);
    const pieces = result.rows.reduce(
      (sum, row) => sum + (row.kind === "same" ? 0 : (row.parts?.length ?? 0)),
      0,
    );
    expect(pieces).toBeLessThanOrEqual(MAX_COMPARE_MARKS);
    const html = renderToStaticMarkup(createElement(CompareLines, { rows: result.rows }));
    expect((html.match(/<(del|ins)>/g) ?? []).length).toBeLessThanOrEqual(MAX_COMPARE_MARKS);
    // Every changed line is still there, marked whole past the bound.
    expect([result.added, result.removed]).toEqual([800, 800]);
    expect(COMPARE_WORDS.marksCut).toBe(
      "Past the first changes, a changed line is marked whole, not word by word.",
    );
    // The lines are drawn a step at a time: the first draw holds no more than a step.
    expect((html.match(/class="diff-line"/g) ?? []).length).toBe(LINES_A_FRAME);
    // A small comparison marks every word it can.
    expect(compared("a b c", "a x c").marksCut).toBe(false);
  });

  it("F-638: a character that turns the text's direction is shown as its code, in lines, in marked words and in names; the comparison is of the text as it came", () => {
    const result = compared("\u202EABC DEF", "\u202EABC XYZ");
    const html = renderToStaticMarkup(createElement(CompareLines, { rows: result.rows }));
    expect(html).not.toContain("\u202E");
    expect(html).toContain("⟨U+202E⟩");
    expect(visibleText("notes\u2067.md\u200F")).toBe("notes⟨U+2067⟩.md⟨U+200F⟩");
    expect(COMPARE_WORDS.file("a\u202Eb.md", null)).toBe("a⟨U+202E⟩b.md");
    // The rows keep the text itself.
    expect(result.rows.some((row) => row.text.startsWith("\u202E"))).toBe(true);
  });

  it("F-638: two files whose lines are the same and differ only in how the last one ends say so, not 0 added and 0 removed", () => {
    expect(compareTexts("same", "same\n")).toEqual({ status: "line-ends" });
    expect(COMPARE_WORDS.lineEnds).toBe(
      "These two files have the same lines; only how the last one ends differs.",
    );
  });

  it("F-638: the files offered: the same name first, then the rest, each newest first; none is chosen", () => {
    const at = (name: string, sentAt: number | null) => ({ file: { name }, sentAt });
    const choices = compareChoices("notes.md", [
      at("list.txt", 5),
      at("notes.md", 1),
      at("log.txt", 9),
      at("notes.md", 7),
      at("notes.md", null),
    ]);
    expect(choices.named.map((each) => each.sentAt)).toEqual([7, 1, null]);
    expect(choices.rest.map((each) => each.file.name)).toEqual(["log.txt", "list.txt"]);
  });

  it("#1370: Compare keeps same-minute deliveries of one name distinct when their sides swap", () => {
    const at = new Date(2026, 10, 12, 9, 30, 10).getTime();
    const a = { name: "notes.md", sentAt: at, text: "one", source: "chosen" } as const;
    const b = { name: "notes.md", sentAt: at + 5000, text: "two", source: "open" } as const;
    const one = `notes.md, sent ${exactDate(a.sentAt)}`;
    const two = `notes.md, sent ${exactDate(b.sentAt)}`;
    expect(comparisonHeadings(a, b)).toEqual([`− ${one}`, `+ ${two}`]);
    expect(comparisonHeadings(b, a)).toEqual([`− ${two}`, `+ ${one}`]);

    // Two files can arrive in one message, or with no recorded time.
    for (const sentAt of [at, null]) {
      const chosen = { ...a, sentAt };
      const open = { ...b, sentAt };
      const file = sentAt === null ? "notes.md" : one;
      expect(comparisonHeadings(chosen, open)).toEqual([
        `− ${file} · Chosen file`,
        `+ ${file} · Open file`,
      ]);
      expect(comparisonHeadings(open, chosen)).toEqual([
        `− ${file} · Open file`,
        `+ ${file} · Chosen file`,
      ]);
    }
    expect(comparisonHeadings(a, { ...b, name: "list.txt" })).toEqual([
      `− notes.md, sent ${stampTime(at)}`,
      `+ list.txt, sent ${stampTime(b.sentAt)}`,
    ]);
  });

  it("F-638: no word calls one file the other's version", () => {
    const words = Object.values(COMPARE_WORDS)
      .map((each) =>
        typeof each === "function"
          ? (each as (...args: never[]) => string)(...(["notes.md", "notes.md", null] as never[]))
          : each,
      )
      .join(" ");
    expect(words).not.toMatch(/version|draft|earlier|updated/i);
  });

  it("F-638: a comparison's long lines wrap until the person chooses otherwise, and the choice is kept apart from code's", () => {
    expect(wrapsFirst("compare")).toBe(true);
    expect(wrapsFirst("code")).toBe(false);
    // Nothing kept: wrapped; "off" kept: not; and code's own choice says nothing of it.
    expect(wrapFromStored("compare", null)).toBe(true);
    expect(wrapFromStored("compare", "off")).toBe(false);
    expect(wrapFromStored("code", null)).toBe(false);
    expect(wrapToStore("compare", false)).toBe("off");
    expect(wrapToStore("compare", true)).toBeNull();
    expect(wrapToStore("code", true)).toBe("on");
    // Drawn wrapped by default, each row's number and sign before its text.
    const result = compareTexts(`${"long ".repeat(80)}a`, `${"long ".repeat(80)}b`);
    if (result.status !== "compared") throw new Error(result.status);
    const html = renderToStaticMarkup(createElement(CompareLines, { rows: result.rows }));
    expect(html).toContain('data-wrap="true"');
    expect(html).toMatch(
      /<span class="ln"[^>]*>1<\/span><span class="sign"[^>]*>−<\/span><span class="lc">/,
    );
    const flat = renderToStaticMarkup(
      createElement(CompareLines, { rows: result.rows, wrap: false }),
    );
    expect(flat).not.toContain("data-wrap");
    expect(COMPARE_WORDS.wrap).toBe("Wrap lines");
  });

  it("F-638: the rows are drawn in chunks of a hundred the browser may leave undrawn, each chunk no list item of its own", () => {
    expect(CHUNK_ROWS).toBe(100);
    expect(
      chunksOf(Array.from({ length: 250 }, (_, at) => at)).map((chunk) => chunk.length),
    ).toEqual([100, 100, 50]);
    expect(chunksOf([])).toEqual([]);
    const result = compareTexts(
      Array.from({ length: 300 }, (_, at) => `a ${at}`).join("\n"),
      Array.from({ length: 300 }, (_, at) => `b ${at}`).join("\n"),
      { lines: 5_000, chars: 262_144, work: 2_000_000, marks: 0 },
    );
    if (result.status !== "compared") throw new Error(result.status);
    const html = renderToStaticMarkup(createElement(CompareLines, { rows: result.rows }));
    // The first step's 400 rows, in four chunks; the chunks are no part of the list's structure.
    expect(html.match(/class="compare-chunk" role="none"/g)).toHaveLength(
      LINES_A_FRAME / CHUNK_ROWS,
    );
    expect(html.match(/role="listitem"/g)).toHaveLength(LINES_A_FRAME);
  });
});
