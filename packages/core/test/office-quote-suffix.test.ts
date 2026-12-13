// A Word heading whose words end like the note that a passage was cut (#1627): "Appendix, cut to
// its first 1,000 characters", typed so or with a soft line break after the comma. Its place is
// sent so that it reads back whole and the passage not cut, while a passage that was cut still
// says so in the words it always has, and messages sent before read back as they did. The
// headings and passages are made up.
import { describe, expect, it } from "vitest";
import { headingWhere, quotedMessage, splitQuotes, type Quote } from "../src/quotes.ts";

const TITLE = "site-notes.docx";
const passage = (where: string | null, cut = false, text = "Short note on the rail."): Quote => ({
  title: TITLE,
  where,
  text,
  cut,
});
const roundTrip = (quote: Quote) => splitQuotes(quotedMessage([quote], "Why?"));
const firstLine = (quote: Quote) => quotedMessage([quote], "Why?").split("\n")[0];

/** Headings the read-back would take as ending in the cut note, at every count it accepts. */
const CUT_LIKE = [
  "Appendix, cut to its first 1,000 characters",
  "Notes, cut to its first 5 characters",
  "Log, cut to its first 1000 characters",
  "Log, cut to its first 1,000,000 characters",
  "Log, cut to its first , characters",
  "Log, cut to its first 1 characters, cut to its first 2 characters",
  "Bridge ⟨U+202E⟩B2, cut to its first 1,000 characters",
];

describe("#1627: a heading that ends like the cut note", () => {
  it("F-650: reads back whole and not cut, at any count and in a table, and a cut passage under it still cut", () => {
    for (const heading of CUT_LIKE)
      for (const inTable of [false, true])
        for (const cut of [false, true]) {
          const quote = passage(headingWhere(heading, inTable), cut);
          expect(roundTrip(quote), `${heading} ${inTable} ${cut}`).toEqual({
            command: "",
            quotes: [quote],
            words: "Why?",
          });
        }
  });

  it("F-650: is sent with its own word cut in quotes, while a cut passage says so as it always has", () => {
    const heading = headingWhere("Appendix, cut to its first 1,000 characters");
    expect(heading).toBe("under Appendix, cut to its first 1,000 characters");
    expect(firstLine(passage(heading))).toBe(
      '> Quoting "site-notes.docx", under Appendix, "cut" to its first 1,000 characters:',
    );
    expect(firstLine(passage(heading, true))).toBe(
      '> Quoting "site-notes.docx", under Appendix, "cut" to its first 1,000 characters, cut to its first 1,000 characters:',
    );
    expect(firstLine(passage(headingWhere("Appendix, cut to its first 5 characters", true)))).toBe(
      '> Quoting "site-notes.docx", in a table under Appendix, "cut" to its first 5 characters:',
    );
    // A passage cut under a heading of other words: the line it always was.
    const appendix = passage(headingWhere("Appendix"), true);
    expect(firstLine(appendix)).toBe(
      '> Quoting "site-notes.docx", under Appendix, cut to its first 1,000 characters:',
    );
    expect(roundTrip(appendix).quotes).toEqual([appendix]);
  });

  it("F-650: keeps its passage whole, its lines and blank lines too", () => {
    const quote = passage(
      headingWhere("Appendix, cut to its first 1,000 characters"),
      false,
      'Day 1: "boards"\n\n  Day 2: rail, cut to its first 1,000 characters:\n> not a quote',
    );
    expect(roundTrip(quote)).toEqual({ command: "", quotes: [quote], words: "Why?" });
    const two = quotedMessage([quote, passage("line 3")], "Why?");
    expect(splitQuotes(two).quotes).toEqual([quote, passage("line 3")]);
  });

  it("F-650: leaves every other place as it was written before", () => {
    for (const where of [
      "line 3",
      "lines 3–5",
      "page 2",
      "slides 3–4",
      "notes of slide 3",
      "rows 3–5",
      "sheet Hours, 2 rows as shown, filtered",
      "in a table",
      headingWhere("Costs"),
      headingWhere("Costs", true),
      headingWhere('Say "hi": then go:'),
      headingWhere('Appendix, "cut" to its first 1,000 characters'),
      headingWhere("“Appendix, cut to its first 1,000 characters”"),
      headingWhere("Appendix,cut to its first 1,000 characters"),
      headingWhere("Appendix, cut to its first 1,000 characters."),
      headingWhere("Appendix, Cut to its first 1,000 characters"),
      headingWhere("Appendix, cut to its first ten characters"),
      headingWhere(", cut to its first 5 characters"),
      headingWhere("Costs, cut short"),
    ]) {
      const quote = passage(where);
      expect(firstLine(quote), String(where)).toBe(`> Quoting "site-notes.docx", ${where}:`);
      expect(roundTrip(quote).quotes, String(where)).toEqual([quote]);
    }
  });

  it("F-650: reads a message sent before as it read it then, an ambiguous one too", () => {
    const read = (line: string) => splitQuotes(`${line}\n> Short note on the rail.\n\nWhy?`).quotes;
    // Written with no space at a soft break: whole, and not cut.
    expect(
      read('> Quoting "site-notes.docx", under Appendix,cut to its first 1,000 characters:'),
    ).toEqual([passage("under Appendix,cut to its first 1,000 characters")]);
    // A heading's words that could be the note: still read as the note, as before.
    expect(
      read('> Quoting "site-notes.docx", under Appendix, cut to its first 1,000 characters:'),
    ).toEqual([passage("under Appendix", true)]);
    // A heading in curly quotes, or with its double quotes written as ”: as written.
    expect(
      read('> Quoting "site-notes.docx", under “Appendix, cut to its first 1,000 characters”:'),
    ).toEqual([passage("under “Appendix, cut to its first 1,000 characters”")]);
    expect(
      read('> Quoting "site-notes.docx", under Appendix, ”cut” to its first 1,000 characters:'),
    ).toEqual([passage("under Appendix, ”cut” to its first 1,000 characters")]);
  });
});
