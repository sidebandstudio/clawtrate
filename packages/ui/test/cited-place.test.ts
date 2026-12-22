// Opening a file at the row or page an answer names (#3880): which answers offer it, which file
// they belong to, what a press opens while older messages aren't loaded, where a table opens for
// the row named, and that the place stays with that file. The files and the conversation are made
// up.

import {
  MAX_CHAT_FILE_BYTES,
  quoteTitle,
  type ChatFile,
  type HandedFileEntry,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import type { ArtifactRequest } from "../src/work/artifact-request.ts";
import {
  CITED_WORDS,
  citedPlace,
  fileMentions,
  pressChoice,
  type Cited,
} from "../src/work/cited-place.ts";
import { steppedRequest, type Handed } from "../src/work/reader-steps.ts";
import { namedOpening } from "../src/work/TableView.tsx";

const file = (name: string, messageId: string, sizeBytes: number | null = 120): ChatFile => ({
  artifactId: `artifact_${messageId}_${name}`,
  name,
  mimeType: null,
  sizeBytes,
  messageId,
});
const handed = (each: ChatFile): Handed => ({ file: each, sentAt: 1 });
/** A question that quotes `names`, each at row 4, as "Ask about this" sends it. */
const asked = (...names: string[]) => {
  const quotes = names.map((name) => `> Quoting "${quoteTitle(name)}", row 4:\n> Cheese`);
  return `${quotes.join("\n\n")}\n\nWhich row?`;
};
/**
 * What `reply` offers, for a question `question` with `before` handed over before it; `later` are
 * the names of files handed over after it, up to the answer.
 */
const cite = (
  reply: string,
  question: string | null,
  before: readonly Handed[],
  whole = true,
  later: readonly string[] = [],
) =>
  citedPlace(reply, question, before, [...before.map((each) => each.file.name), ...later], whole);

const STALL = handed(file("stall.csv", "m1"));
const OTHER = handed(file("other.csv", "m2"));
const NOTES = handed(file("notes.pdf", "m3"));

describe("an answer naming a place of the file its question quoted", () => {
  it("#3880: offers the row or the page of the one file quoted", () => {
    expect(cite("Row 4 is the dearest.", asked("stall.csv"), [STALL], true)).toEqual({
      kind: "open",
      name: "stall.csv",
      handed: STALL,
      at: { row: 4 },
      check: false,
    });
    expect(cite("It's on page 2.", asked("notes.pdf"), [NOTES], true)).toEqual({
      kind: "open",
      name: "notes.pdf",
      handed: NOTES,
      at: { page: 2 },
      check: false,
    });
    expect(CITED_WORDS.open({ row: 4 })).toBe("Open at row 4");
    expect(CITED_WORDS.open({ page: 2 })).toBe("Open at page 2");
    expect(CITED_WORDS.openName("stall.csv", { row: 4 })).toBe("Open stall.csv at row 4");
  });

  it("#3880: offers nothing for anything but a plain mention of one place", () => {
    const offered = (reply: string) => cite(reply, asked("stall.csv"), [STALL], true);
    expect(offered("The cheese is dearest.")).toBeNull();
    expect(offered("See rows 3 and 4.")).toBeNull();
    expect(offered("See row 3–4.")).toBeNull();
    expect(offered("Row 4 and row 6 both cost more.")).toBeNull();
    expect(offered("Row 4.5 is not a row.")).toBeNull();
    expect(offered("Row 0 is nothing.")).toBeNull();
    // A page of a table, or a row of a PDF, isn't a place the reader opens at.
    expect(offered("Page 2 has it.")).toBeNull();
    expect(cite("Row 4 has it.", asked("notes.pdf"), [NOTES], true)).toBeNull();
    // The same place said twice is still one place.
    expect(offered("Row 4. Yes, row 4.")).toMatchObject({ at: { row: 4 } });
    // A question that quoted nothing offers nothing, whatever the answer names.
    expect(cite("Row 4 of stall.csv.", "Which row?", [STALL], true)).toBeNull();
    expect(cite("Row 4.", null, [STALL], true)).toBeNull();
    // An answer that names another file of the conversation isn't about the file quoted.
    expect(cite("Row 4 of other.csv.", asked("stall.csv"), [STALL, OTHER], true)).toBeNull();
  });

  it("#3880: with two quoted tables, an explicit citation of one of them is kept", () => {
    const two = asked("stall.csv", "other.csv");
    expect(cite("See row 4 of other.csv.", two, [STALL, OTHER], true)).toMatchObject({
      kind: "open",
      name: "other.csv",
      handed: OTHER,
    });
    // Naming neither, or both, leaves it unclear: nothing is offered.
    expect(cite("See row 4.", two, [STALL, OTHER], true)).toBeNull();
    expect(cite("Row 4 of stall.csv and other.csv.", two, [STALL, OTHER], true)).toBeNull();
    // A name inside a longer name isn't that file.
    expect(cite("See row 4 of old-other.csv.", two, [STALL, OTHER], true)).toBeNull();
  });

  it("#3880: a later file with the same name never takes over an older answer's citation", () => {
    // The conversation before the question holds one stall.csv: the answer is about that one,
    // whatever came after it.
    const older = cite("Row 4.", asked("stall.csv"), [STALL], true);
    expect(older).toMatchObject({ kind: "open", handed: STALL });
    // Two files of that name before the question can't be told apart: no link at all.
    const later = handed(file("stall.csv", "m9"));
    expect(cite("Row 4.", asked("stall.csv"), [STALL, OTHER, later], true)).toBeNull();
  });

  it("#3880: a file the conversation no longer holds says so, only when it is held from its start", () => {
    expect(cite("Row 4.", asked("stall.csv"), [OTHER], true)).toEqual({
      kind: "not-here",
      name: "stall.csv",
    });
    expect(CITED_WORDS.notHere("stall.csv")).toBe("stall.csv is no longer in this conversation.");
    // Earlier messages not loaded may hold it: it is offered, and the press reads the task's list.
    expect(cite("Row 4.", asked("stall.csv"), [OTHER], false)).toEqual({
      kind: "open",
      name: "stall.csv",
      handed: null,
      at: { row: 4 },
      check: true,
    });
    // The one the loaded part holds before the question is checked at the press too.
    expect(cite("Row 4.", asked("stall.csv"), [STALL], false)).toMatchObject({
      handed: STALL,
      check: true,
    });
  });

  it("#3880: a file over the viewer's size limit is offered, never called gone", () => {
    const large = handed(file("stall.csv", "m1", MAX_CHAT_FILE_BYTES + 1));
    expect(cite("Row 4.", asked("stall.csv"), [large], true)).toMatchObject({
      kind: "open",
      handed: large,
    });
  });
});

describe("a table opened at the row an answer named", () => {
  it("#3880: row 1, a row past the end (row 99) and a row within are handled plainly", () => {
    // Five rows under the heading, three columns: row 4 is the third under the heading.
    expect(namedOpening(4, 5, 3)).toEqual({
      range: { anchor: { row: 2, column: 0 }, focus: { row: 2, column: 2 } },
    });
    expect(namedOpening(6, 5, 3)?.range).toEqual({
      anchor: { row: 4, column: 0 },
      focus: { row: 4, column: 2 },
    });
    // Row 1 is the heading: the table's top, nothing selected.
    expect(namedOpening(1, 5, 3)).toEqual({ range: null });
    // Past the rows drawn: the table opens as it was left, and the reader says so.
    expect(namedOpening(7, 5, 3)).toBeNull();
    expect(namedOpening(99, 5, 3)).toBeNull();
    expect(CITED_WORDS.noPlace("stall.csv", { row: 99 })).toBe("stall.csv has no row 99.");
    expect(CITED_WORDS.noPlace("notes.pdf", { page: 99 })).toBe("notes.pdf has no page 99.");
  });

  it("#3880: Next file doesn't carry the cited row over to the next file", () => {
    const request: ArtifactRequest = {
      taskKey: "agent:pip:stall",
      file: STALL.file,
      sentAt: 1,
      shown: { gatewayId: "gateway-a", target: 1, connectedAt: 1 },
      rowId: "",
      openedOn: { gatewayId: "gateway-a", target: 1, connectedAt: 1 },
      nonce: 1,
      at: { row: 4 },
    };
    const moved = steppedRequest(request, OTHER);
    expect(moved.file).toBe(OTHER.file);
    expect(moved).not.toHaveProperty("at");
  });
});

const REPORT = handed(file("report.csv", "m4"));
const NAMED = (name: string) => ({ kind: "open", name, at: { row: 4 } });

describe("an answer that names a file", () => {
  // The question quotes report.csv, handed over before it. `later` were handed over after it.
  const table: [reply: string, later: string[], offers: string | null][] = [
    ["See row 4 of report.csv.", [], "report.csv"],
    ['Row 4 of "report.csv".', [], "report.csv"],
    ["Row 4 of [report.csv](report.csv).", [], "report.csv"],
    ["It's row 4 of report.csv's list.", [], "report.csv"],
    // A known longer name holds the quoted one and is still another file, handed over when.
    ["See row 4 of old-report.csv.", ["old-report.csv"], null],
    ["See row 4 of the old report.csv.", ["the old report.csv"], null],
    // A name the conversation doesn't hold: another file, however it is written.
    ["See row 4 of old-report.csv.", [], null],
    ["See row 4 of notes.csv.", [], null],
    ["See row 4 of data/report.csv.", [], null],
    ['Row 4 of "my report.csv".', [], null],
    ["Row 4 of ‘my report.csv’.", [], null],
    ["Row 4 of `data.tsv`.", [], null],
    ["Row 4 of **Sales.pdf**.", [], null],
    ["Row 4 of [old report.csv](old-report.csv).", [], null],
    ["Row 4 of REPORT.CSV.", [], null],
    ["Row 4 matches what summary.PDF says.", [], null],
    // In italics, or with the sentence's own mark inside the closing one.
    ["Row 4 of _report.csv_.", [], "report.csv"],
    ["Row 4 of _other.csv_.", [], null],
    ["Row 4 of **report.csv.**", [], "report.csv"],
    ['Row 4 of "my report.csv."', [], null],
    // Any other file an answer may name a place of, and any other file the conversation holds.
    ["Row 4 of budget.xlsx.", ["budget.xlsx"], null],
    ["Row 4 of budget.xlsx.", [], null],
    ["Row 4 of the table in Notes.md.", ["notes.md"], null],
    ["Row 4, as notes.md.txt says.", ["notes.md"], null],
    ["See row 4 of `notes.txt`.", [], null],
    ["See row 4 of notes.txt.", [], null],
    ["Row 4 is the build that broke, says run.log.", [], null],
    ["Row 4 of layout.sketch.", ["layout.sketch"], null],
    ["Row 4, e.g. the 3.5 km leg, is on example.com.", [], "report.csv"],
    ["Row 4 of report.csv.bak.", [], null],
    // A link's address names a file too.
    ["See [row 4](other.csv).", [], null],
    ["See [row 4](<old report.csv>).", [], null],
    ["See [row 4](my%20report.csv).", [], null],
    ["See [row 4](notes.md).", ["notes.md"], null],
    ["See [row 4](https://example.com/report.csv).", [], null],
    ["See [row 4](/work/files/report.csv).", [], "report.csv"],
    ["See [row 4](https://example.com/rows), it's the dearest.", [], "report.csv"],
    // Unmarked, a word before the name can't be told from a name no one knows: it is read as
    // the quoted file's.
    ["See row 4 of the old report.csv.", [], "report.csv"],
  ];
  for (const [reply, later, offers] of table) {
    const also = later.length ? `, ${later.join(", ")} handed over,` : "";
    it(`#3880: "${reply}"${also} offers ${offers ?? "nothing"}`, () => {
      const cited = cite(reply, asked("report.csv"), [REPORT], true, later);
      if (offers === null) expect(cited).toBeNull();
      else expect(cited).toMatchObject({ ...NAMED(offers), handed: REPORT });
    });
  }

  it("#3880: the names an answer holds are read whole, the known longer one first", () => {
    expect(fileMentions("Row 4 of old-report.csv and report.csv.", ["report.csv"])).toEqual([
      "old-report.csv",
      "report.csv",
    ]);
    expect(fileMentions("See **Q1  report.csv**, row 4.", [])).toEqual(["Q1 report.csv"]);
    expect(fileMentions("Nothing here is a table.csvx.", [])).toEqual([]);
    expect(fileMentions("Row 4 of report.csv.bak.", ["report.csv"])).toEqual(["report.csv.bak"]);
  });
});

describe("names compared in the form a quote gives them", () => {
  it("#3880: a name with a run of spaces is the file its quote names", () => {
    const spaced = handed(file("Q1  report.csv", "m5"));
    expect(cite("Row 4.", asked("Q1  report.csv"), [spaced])).toMatchObject({
      ...NAMED("Q1 report.csv"),
      handed: spaced,
    });
    expect(cite("Row 4 of Q1  report.csv.", asked("Q1  report.csv"), [spaced])).toMatchObject({
      handed: spaced,
    });
  });

  it("#3880: two files of one name in that form offer nothing", () => {
    const spaced = handed(file("Q1  report.csv", "m5"));
    const single = handed(file("Q1 report.csv", "m6"));
    expect(cite("Row 4.", asked("Q1 report.csv"), [spaced, single])).toBeNull();
    expect(cite("Row 4.", asked("Q1  report.csv"), [spaced, single])).toBeNull();
  });

  it("#3880: a name cut to a quote's length is the file it was cut from", () => {
    const long = handed(file(`${"Quarterly stall takings ".repeat(6)}final.csv`, "m7"));
    const title = quoteTitle(long.file.name);
    expect(title.endsWith("…")).toBe(true);
    expect(cite("Row 4.", asked(long.file.name), [long])).toMatchObject({
      ...NAMED(title),
      handed: long,
    });
    // Named whole in the answer, it is still that file.
    expect(cite(`Row 4 of ${long.file.name}.`, asked(long.file.name), [long])).toMatchObject({
      handed: long,
    });
    // A page of it isn't a place a table has.
    expect(cite("Page 4.", asked(long.file.name), [long])).toBeNull();
  });
});

describe("an answer that names more than one place", () => {
  const rows = [
    "Row 4 to 6.",
    "Row 4 through 6.",
    "Row 4 and 6.",
    "Row 4 until 6.",
    "Rows 4, 6.",
    "Row 4, 6 and 9 cost most.",
    "Row 4 or row 6.",
    "Row 4 (and 6).",
    "Compare row 4–6 with row 9.",
    "Row 9, and also rows 4 to 6.",
  ];
  for (const reply of rows)
    it(`#3880: "${reply}" offers nothing`, () => {
      expect(cite(reply, asked("report.csv"), [REPORT])).toBeNull();
      const pages = reply.replace(/Row/g, "Page").replace(/row/g, "page");
      expect(cite(pages, asked("notes.pdf"), [NOTES])).toBeNull();
    });

  it("#3880: one place, said again, is still offered", () => {
    expect(cite("Row 4. Yes, row 4.", asked("report.csv"), [REPORT])).toMatchObject(
      NAMED("report.csv"),
    );
    expect(cite("Page 2 has it.", asked("notes.pdf"), [NOTES])).toMatchObject({
      at: { page: 2 },
    });
  });
});

describe("an exact name over one in other capitals", () => {
  const lower = handed(file("report.csv", "m8"));
  const upper = handed(file("Report.csv", "m9"));

  it("#3880: report.csv and Report.csv are each their own file", () => {
    expect(cite("Row 4.", asked("report.csv"), [lower, upper])).toMatchObject({ handed: lower });
    expect(cite("Row 4.", asked("Report.csv"), [lower, upper])).toMatchObject({ handed: upper });
    expect(cite("Row 4 of report.csv.", asked("report.csv"), [upper, lower])).toMatchObject({
      handed: lower,
    });
    // Asked about report.csv, an answer about Report.csv is about another file.
    expect(cite("Row 4 of Report.csv.", asked("report.csv"), [lower, upper])).toBeNull();
  });
});

describe("a press while older messages aren't loaded", () => {
  const listed = (name: string, id: string): HandedFileEntry => ({
    artifactId: id,
    name,
    mimeType: "text/csv",
    sizeBytes: 40,
    seq: 1,
  });
  const offer = (handed: Handed | null): Extract<Cited, { check: true }> => ({
    kind: "open",
    name: "report.csv",
    at: { row: 4 },
    handed,
    check: true,
  });
  const held = new Set([REPORT.file.artifactId!]);
  const older = listed("report.csv", "older-report");
  const olderFile = {
    file: { artifactId: "older-report", name: "report.csv", mimeType: "text/csv", sizeBytes: 40 },
    sentAt: null,
  };

  it("#3880: opens the one file of that name sent before the question", () => {
    // Only an older one: the list's.
    expect(pressChoice(offer(null), { files: [older], total: 1 }, held)).toEqual({
      open: olderFile,
    });
    // Only the loaded one: the list holds it too, and it isn't counted twice.
    const loaded = listed("report.csv", REPORT.file.artifactId!);
    expect(pressChoice(offer(REPORT), { files: [loaded], total: 1 }, held)).toEqual({
      open: REPORT,
    });
    // A file of another name, or one sent after the question, the loaded part holds, is no match.
    const after = listed("report.csv", "after");
    expect(
      pressChoice(
        offer(REPORT),
        { files: [after, listed("other.csv", "o")], total: 2 },
        new Set([...held, "after"]),
      ),
    ).toEqual({ open: REPORT });
    // In the form a quote gives a name.
    expect(
      pressChoice(offer(null), { files: [listed("report.csv  ", "spaced")], total: 1 }, held),
    ).toMatchObject({ open: { file: { artifactId: "spaced" } } });
  });

  it("#3880: two of that name open none, and the line says so", () => {
    expect(pressChoice(offer(REPORT), { files: [older], total: 1 }, held)).toEqual({ many: true });
    const another = listed("report.csv", "another-report");
    expect(pressChoice(offer(null), { files: [another, older], total: 2 }, held)).toEqual({
      many: true,
    });
    expect(CITED_WORDS.many("report.csv")).toBe(
      "More than one report.csv was sent here. Open the one you mean.",
    );
  });

  it("#3880: a list that can't be read opens nothing, though a file of that name is loaded", () => {
    // An older one of that name may be in the part not loaded.
    expect(pressChoice(offer(REPORT), null, held)).toBeNull();
    expect(pressChoice(offer(null), null, held)).toBeNull();
  });

  it("#3880: a list cut short counts the files it shows, and says nothing is gone", () => {
    // Cut short and showing one: that one.
    expect(pressChoice(offer(null), { files: [older], total: 400 }, held)).toEqual({
      open: olderFile,
    });
    // Cut short and showing none: the loaded one, or nothing.
    expect(pressChoice(offer(REPORT), { files: [], total: 400 }, held)).toEqual({ open: REPORT });
    expect(pressChoice(offer(null), { files: [], total: 400 }, held)).toBeNull();
    // Whole and showing none: no longer in this conversation.
    expect(pressChoice(offer(null), { files: [], total: 0 }, held)).toEqual({ notHere: true });
  });
});
