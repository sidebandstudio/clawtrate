// "Ask about this" (#1370): a passage from what a person selected in an item a bot handed over,
// the form it is sent in at the top of the message, and that form read back for the conversation.
import { describe, expect, it } from "vitest";
import { goesUnmarked } from "../src/send-marker.ts";
import {
  cellsWhere,
  headingWhere,
  MAX_QUOTE_HEADING_CHARS,
  slidesWhere,
  firstWords,
  linesWhere,
  MAX_QUOTE_CHARS,
  MAX_QUOTE_TITLE_CHARS,
  quotedMessage,
  quoteOf,
  quoteTitle,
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
      text: "  Photos: 212 GB\n\nBackups: 96 GB",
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

  it("#3880: names its item in the one form a file's name is compared in", () => {
    const names = ["Q1  report.csv", " stall\n log.csv ", "n".repeat(MAX_QUOTE_TITLE_CHARS + 5)];
    for (const name of names) expect(quoteOf("x", name, null)!.title).toBe(quoteTitle(name));
    expect(quoteTitle("Q1  report.csv")).toBe("Q1 report.csv");
    expect(quoteTitle(" stall\n log.csv ")).toBe("stall log.csv");
  });

  it("keeps the first line's indentation, and drops only blank lines before it (#1513)", () => {
    expect(
      quoteOf("\n  \n        total += size\n    return total\n", "disk_sizes.py", "lines 9–10")
        ?.text,
    ).toBe("        total += size\n    return total");
    expect(quoteOf("  \n\t \n", "disk_sizes.py", null)).toBeNull();
  });

  it("is cut at the last whole character a reader sees, never inside one (#1513)", () => {
    // A letter with a combining mark, and a family of joined emoji, each straddling the bound.
    const accent = `${"a".repeat(MAX_QUOTE_CHARS - 1)}e\u0301 and more`;
    expect(quoteOf(accent, "notes.txt", null)!.text).toBe("a".repeat(MAX_QUOTE_CHARS - 1));
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    const joined = `${"a".repeat(MAX_QUOTE_CHARS - 4)}${family} and more`;
    expect(quoteOf(joined, "notes.txt", null)!.text).toBe("a".repeat(MAX_QUOTE_CHARS - 4));
    // Whole within the bound, it is kept.
    const fits = `${"a".repeat(MAX_QUOTE_CHARS - 9)}${family} more`;
    expect(quoteOf(fits, "notes.txt", null)!.text).toBe(
      `${"a".repeat(MAX_QUOTE_CHARS - 9)}${family}`,
    );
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
      expect(splitQuotes(quotedMessage(quotes, words))).toEqual({ command: "", quotes, words });
    }
  });

  it("reads only blocks at the very start in exactly that form as passages", () => {
    for (const text of [
      'Why?\n\n> Quoting "disk-report.md", line 3:\n> Photos',
      '> Quoting "disk-report.md", line 3:\nPhotos',
      '> Quoting "disk-report.md", around here:\n> Photos',
      '> Quoting "disk-report.md", line 3:\n> Photos\nWhy?',
    ]) {
      expect(splitQuotes(text), text).toEqual({ command: "", quotes: [], words: text });
    }
  });

  it("puts a skill's command first, on its own line: still a command, its quotes and words its input, read back", () => {
    const sent = quotedMessage([report], "Why so large?", "/skill summarize");
    expect(sent).toBe(
      [
        "/skill summarize",
        "",
        '> Quoting "disk-report.md", lines 3–4:',
        "> Photos: 212 GB",
        "> Backups: 96 GB",
        "",
        "Why so large?",
      ].join("\n"),
    );
    // The gateway reads a command only at the very start of the text, as Clawtrate's marker
    // rule does: this order is still the command.
    expect(goesUnmarked(sent)).toBe(true);
    expect(splitQuotes(sent)).toEqual({
      command: "/skill summarize",
      quotes: [report],
      words: "Why so large?",
    });
    // The other order, the quotes first and the command after them, is no command at all.
    const quotesFirst = `${quotedMessage([report], "")}\n\n/skill summarize Why so large?`;
    expect(goesUnmarked(quotesFirst)).toBe(false);
    // With no quote, the command and the words share one line, as without this feature.
    expect(quotedMessage([], "Why?", "/skill summarize")).toBe("/skill summarize Why?");
    // A line that only looks like a command, with no quote after it, is words.
    expect(splitQuotes("/skill summarize\n\nWhy?")).toEqual({
      command: "",
      quotes: [],
      words: "/skill summarize\n\nWhy?",
    });
  });
});

describe("where a table's cells are", () => {
  it("names the file's own rows only in the file's order, and says how many as shown otherwise", () => {
    expect(cellsWhere({ rows: { first: 3, last: 3 } })).toBe("row 3");
    expect(cellsWhere({ rows: { first: 3, last: 5 } })).toBe("rows 3–5");
    const shown = { count: 3, filtered: false, sorted: false };
    expect(cellsWhere({ rows: shown })).toBe("3 rows");
    expect(cellsWhere({ rows: { ...shown, count: 1 } })).toBe("1 row");
    expect(cellsWhere({ rows: { ...shown, filtered: true } })).toBe("3 rows as shown, filtered");
    expect(cellsWhere({ rows: { ...shown, sorted: true } })).toBe("3 rows as shown, sorted");
    expect(cellsWhere({ rows: { ...shown, filtered: true, sorted: true } })).toBe(
      "3 rows as shown, filtered and sorted",
    );
  });

  it("#1593: a sheet keeps punctuation and spaces within the name limit", () => {
    const rows = { count: 2, filtered: false, sorted: false };
    expect(cellsWhere({ sheet: "Q3 totals", rows })).toBe("sheet Q3 totals, 2 rows");
    expect(cellsWhere({ sheet: ' Trail, "north":\nline\u0007 ', rows })).toBe(
      'sheet  Trail, "north":\nline , 2 rows',
    );
    expect(cellsWhere({ sheet: "x".repeat(40), rows })).toBe(`sheet ${"x".repeat(31)}, 2 rows`);
    expect(cellsWhere({ sheet: ' ,:" ', rows })).toBe('sheet  ,:" , 2 rows');
  });

  it("#1593: a sheet name round-trips in a single header that older readers can still split", () => {
    const rows = { count: 2, filtered: true, sorted: true };
    for (const sheet of [
      "Jan, Feb",
      "Jan Feb",
      ",",
      "Jan\nFeb",
      "Jan， Feb",
      "↵",
      "\\n",
      "a\\，,\r\n↵",
      ' "north":\t',
      "A, 3 rows",
    ]) {
      for (const cut of [false, true]) {
        const where = cellsWhere({ sheet, rows });
        expect(where).toBe("sheet " + sheet + ", 2 rows as shown, filtered and sorted");
        const quote = { title: "book.xlsx", where, text: "Day", cut };
        const sent = quotedMessage([quote], "Why?");
        expect(sent.split("\n")[0]).toMatch(
          /^> Quoting "book\.xlsx", sheet [^,:"\r\n]+, 2 rows as shown, filtered and sorted(?:, cut to its first 1,000 characters)?:$/,
        );
        expect(splitQuotes(sent)).toEqual({ command: "", quotes: [quote], words: "Why?" });
      }
    }
  });

  it("#1593: old sheet names keep literal marks and a malformed escape stays ordinary text", () => {
    const old = '> Quoting "book.xlsx", sheet Jan， Feb↵\\n, 2 rows:\n> Day';
    expect(splitQuotes(old).quotes[0]?.where).toBe("sheet Jan， Feb↵\\n, 2 rows");
    const broken = '> Quoting "book.xlsx", sheet  Jan\\x， Feb, 2 rows:\n> Day';
    expect(splitQuotes(broken)).toEqual({ command: "", quotes: [], words: broken });
  });

  it("is read back from the message in every form it takes", () => {
    for (const where of [
      cellsWhere({ rows: { first: 2, last: 2 } }),
      cellsWhere({ rows: { first: 2, last: 9 } }),
      cellsWhere({ sheet: "Trail log", rows: { count: 1, filtered: false, sorted: false } }),
      cellsWhere({ sheet: "Trail log", rows: { count: 4, filtered: true, sorted: true } }),
      cellsWhere({ rows: { count: 4, filtered: false, sorted: true } }),
    ]) {
      const quote: Quote = { title: "trail-log.csv", where, text: "Day\tMiles\n1\t12", cut: true };
      expect(splitQuotes(quotedMessage([quote], "Which day?")), where).toEqual({
        command: "",
        quotes: [quote],
        words: "Which day?",
      });
    }
    // A place in no form a passage is written in is words.
    const text = '> Quoting "trail-log.csv", sheet a, b, rows 1–2:\n> Day';
    expect(splitQuotes(text).quotes).toEqual([]);
  });
});

describe("where a passage of a presentation or a Word document is", () => {
  it("#1370: names a slide, the notes of a slide, and the slides a passage runs across, in the deck's own count", () => {
    expect(slidesWhere(3, 3)).toBe("slide 3");
    expect(slidesWhere(3, 3, true)).toBe("notes of slide 3");
    expect(slidesWhere(3, 4)).toBe("slides 3–4");
    // Across two slides' notes, both slides are named.
    expect(slidesWhere(3, 4, true)).toBe("slides 3–4");
    // A deck cut at its 200th slide still counts as the deck does.
    expect(slidesWhere(200, 200)).toBe("slide 200");
  });

  it("#1370: names the heading over a passage in its own words, says when it is in a table, and names nothing without a heading", () => {
    expect(headingWhere("Costs")).toBe("under Costs");
    expect(headingWhere("Costs", true)).toBe("in a table under Costs");
    expect(headingWhere(null)).toBeNull();
    expect(headingWhere("  \n ")).toBeNull();
    expect(headingWhere(null, true)).toBe("in a table");
    // On one line.
    expect(headingWhere("What we\nfound\t now")).toBe("under What we found now");
  });

  it("#1370: cuts a long heading to its bound, and shows a character that turns direction as its code", () => {
    const long = `Bridge at the fern gully: ${"its boards, rail and footings ".repeat(4)}`;
    const where = headingWhere(long)!;
    expect(where.startsWith("under Bridge at the fern gully: its boards")).toBe(true);
    expect(where.endsWith("…")).toBe(true);
    expect(where.length).toBe("under ".length + MAX_QUOTE_HEADING_CHARS);
    expect(headingWhere("Bridge \u202eB2\u202c")).toBe("under Bridge ⟨U+202E⟩B2⟨U+202C⟩");
    expect(headingWhere("Say \u2067hi\u2069")).toBe("under Say ⟨U+2067⟩hi⟨U+2069⟩");
  });

  it("#1627: a Word heading counts each direction code as shown and never cuts one in two", () => {
    const code = "⟨U+2066⟩";
    expect(headingWhere("\u2066".repeat(80))).toBe(`under ${code.repeat(9)}…`);
    const exact = "a".repeat(72);
    expect(headingWhere(`${exact}\u2066`)).toBe(`under ${exact}${code}`);
    expect(headingWhere(`${exact}\u2066b`)).toBe(`under ${exact}…`);
    const prefix = "a".repeat(70);
    const where = headingWhere(`\u2066${prefix}e\u0301nd`, true);
    expect(where).toBe(`in a table under ${code}${prefix}…`);
    const quote: Quote = { title: "trail-report.docx", where, text: "Boards", cut: false };
    expect(splitQuotes(quotedMessage([quote], "Why?")).quotes).toEqual([quote]);
  });

  it("#1370: is read back from the message in every form, a heading's double quotes and colons included", () => {
    for (const where of [
      slidesWhere(3, 3),
      slidesWhere(3, 3, true),
      slidesWhere(3, 4),
      headingWhere("Costs")!,
      headingWhere("Costs", true)!,
      headingWhere(null, true)!,
      headingWhere('Say "hi": then go:')!,
    ]) {
      const quote: Quote = { title: "trail-report.docx", where, text: "Boards\t2", cut: false };
      expect(splitQuotes(quotedMessage([quote], "Why?")), where).toEqual({
        command: "",
        quotes: [quote],
        words: "Why?",
      });
    }
    expect(headingWhere('Say "hi": then go:')).toBe("under Say ”hi”: then go:");
    // A place in no form a passage is written in is words.
    for (const text of [
      '> Quoting "deck.pptx", slide three:\n> Hi',
      '> Quoting "deck.pptx", notes of slides 3–4:\n> Hi',
      '> Quoting "report.docx", over Costs:\n> Hi',
    ])
      expect(splitQuotes(text).quotes, text).toEqual([]);
  });
});
