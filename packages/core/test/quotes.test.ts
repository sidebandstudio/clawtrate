// "Ask about this" (#1370): a passage from what a person selected in an item a bot handed over,
// the form it is sent in at the top of the message, and that form read back for the conversation.
import { describe, expect, it } from "vitest";
import {
  firstWords,
  linesWhere,
  MAX_QUOTE_CHARS,
  MAX_QUOTE_TITLE_CHARS,
  quotedMessage,
  quoteOf,
  splitQuotes,
  type Quote,
} from "../src/quotes.ts";

const report: Quote = {
  title: "disk-report.md",
  where: "lines 3–4",
  text: "Photos: 212 GB\nBackups: 96 GB",
  cut: false,
};
const script: Quote = {
  title: "disk_sizes.py",
  where: "line 7",
  text: "    total += size",
  cut: false,
};

describe("a passage from a selection", () => {
  it("is the selection's plain text, its item's name on one line, and where in it", () => {
    expect(
      quoteOf("  Photos: 212 GB\r\n\r\nBackups: 96 GB\u0007 \n", "disk\n report.md", "lines 3–5"),
    ).toEqual({
      title: "disk report.md",
      where: "lines 3–5",
      text: "Photos: 212 GB\n\nBackups: 96 GB",
      cut: false,
    });
    expect(linesWhere(3, 3)).toBe("line 3");
    expect(linesWhere(3, 5)).toBe("lines 3–5");
  });

  it("is nothing for a selection of space alone", () => {
    expect(quoteOf(" \n\t ", "disk-report.md", null)).toBeNull();
  });

  it("is cut to its bound, never between the halves of a character, and says so", () => {
    const long = `${"a".repeat(MAX_QUOTE_CHARS - 1)}😀 and the rest`;
    const quote = quoteOf(long, "notes.txt", null)!;
    expect(quote.cut).toBe(true);
    expect(quote.text).toBe("a".repeat(MAX_QUOTE_CHARS - 1));
    expect(quoteOf("a".repeat(MAX_QUOTE_CHARS), "notes.txt", null)!.cut).toBe(false);
    const title = quoteOf("x", "n".repeat(MAX_QUOTE_TITLE_CHARS + 5), null)!.title;
    expect(title).toHaveLength(MAX_QUOTE_TITLE_CHARS);
    expect(title.endsWith("…")).toBe(true);
  });

  it("shows its first words on its chip, ending a word", () => {
    expect(firstWords("Photos: 212 GB\nBackups: 96 GB")).toBe("Photos: 212 GB Backups: 96 GB");
    expect(firstWords("The backup drive is nearly full and the photos folder grew again")).toBe(
      "The backup drive is nearly full and the photos…",
    );
  });
});

describe("the form a passage is sent in", () => {
  it("is a quoted block for each passage at the top of the message, naming the item and its lines, then the words", () => {
    expect(quotedMessage([report, script], "  Why so large?  ")).toBe(
      [
        '> Quoting "disk-report.md", lines 3–4:',
        "> Photos: 212 GB",
        "> Backups: 96 GB",
        "",
        '> Quoting "disk_sizes.py", line 7:',
        ">     total += size",
        "",
        "Why so large?",
      ].join("\n"),
    );
  });

  it("says where a passage was cut, keeps its blank lines, and needs no words", () => {
    expect(
      quotedMessage([{ title: "notes.txt", where: null, text: "one\n\ntwo", cut: true }], ""),
    ).toBe(
      ['> Quoting "notes.txt", cut to its first 1,000 characters:', "> one", ">", "> two"].join(
        "\n",
      ),
    );
    expect(quotedMessage([], " Just words ")).toBe("Just words");
  });

  it("is read back into the same passages and words", () => {
    const cut = { title: 'a "b" c', where: null, text: "one\n\ntwo", cut: true };
    for (const [quotes, words] of [
      [[report, script], "Why so large?\n\nAnd the backups?"],
      [[cut], ""],
      [[], "> Quoting nothing\n> here"],
    ] as const) {
      expect(splitQuotes(quotedMessage(quotes, words))).toEqual({ quotes, words });
    }
  });

  it("reads only blocks at the very start in exactly that form as passages", () => {
    for (const text of [
      'Why?\n\n> Quoting "disk-report.md", line 3:\n> Photos',
      '> Quoting "disk-report.md", line 3:\nPhotos',
      '> Quoting "disk-report.md", around here:\n> Photos',
      '> Quoting "disk-report.md", line 3:\n> Photos\nWhy?',
    ]) {
      expect(splitQuotes(text), text).toEqual({ quotes: [], words: text });
    }
  });
});
