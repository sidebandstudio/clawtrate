// Opening a file at the row or page an answer names (#3880, #4223): which answers offer it, which
// question they answer and which file they belong to, what a press opens while older messages
// aren't loaded, where a table opens for the row named, and that the place stays with that file.
// The files and the conversation are made up.

import {
  MAX_CHAT_FILE_BYTES,
  quoteTitle,
  type ChatFile,
  type HandedFileEntry,
  type TranscriptItem,
} from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import type { ArtifactRequest } from "../src/work/artifact-request.ts";
import {
  CITED_WORDS,
  citedPlace,
  fileMentions,
  loadedFiles,
  pressChoice,
  runQuestions,
  type Cited,
} from "../src/work/cited-place.ts";
import { choose } from "../src/work/links.tsx";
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
  citedPlace(
    reply,
    question === null ? [] : [{ id: "asked", text: question, before }],
    [...before.map((each) => each.file.name), ...later],
    whole,
  );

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
      before: "asked",
    });
    expect(cite("It's on page 2.", asked("notes.pdf"), [NOTES], true)).toEqual({
      kind: "open",
      name: "notes.pdf",
      handed: NOTES,
      at: { page: 2 },
      check: false,
      before: "asked",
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
  });

  it("#4223: with several files of that name before the question, all of them are offered, newest first", () => {
    const later = handed(file("stall.csv", "m9"));
    const latest = handed(file("stall.csv", "m10"));
    for (const whole of [true, false]) {
      const offer = cite("Row 4.", asked("stall.csv"), [STALL, OTHER, later, latest], whole);
      expect(offer).toMatchObject({ kind: "open", at: { row: 4 }, check: !whole });
      expect(loadedFiles(offer!)).toEqual([latest, later, STALL]);
      // One more sent while the bot worked: the answer may be about that one.
      const since = ["stall.csv"];
      expect(cite("Row 4.", asked("stall.csv"), [STALL, later], whole, since)).toBeNull();
    }
    // One that was never handed over can't be opened, so the person couldn't pick it.
    const none = handed({ ...later.file, artifactId: null });
    expect(cite("Row 4.", asked("stall.csv"), [STALL, none])).toBeNull();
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
      before: "asked",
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
    ["Row 4 of report.csv.bak.", [], null],
    // A link's address names a file too.
    ["See [row 4](other.csv).", [], null],
    ["See [row 4](<old report.csv>).", [], null],
    ["See [row 4](my%20report.csv).", [], null],
    ["See [row 4](notes.md).", ["notes.md"], null],
    ["See [row 4](https://example.com/report.csv).", [], null],
    ["See [row 4](/work/files/report.csv).", [], "report.csv"],
    ["See [row 4](https://example.com/rows), it's the dearest.", [], "report.csv"],
    // A page or a site on the web is no file, in the words or behind a link.
    ["Row 4 of the list, as https://example.com says.", [], "report.csv"],
    ["Row 4 (see [the shop](https://example.com)).", [], "report.csv"],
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

  // Asked about report.csv, any other name with an ending is another file, of whatever kind.
  const others: [reply: string, offers: string | null][] = [
    ["See row 4 of `notes.py`.", null],
    ["See row 4 of notes.py.", null],
    ["See row 4 of [the notes](notes.py).", null],
    ["Row 4, as in backup.7z.", null],
    ["Row 4 of .env.", null],
    ["Row 4 of report.csv, not notes.py.", null],
    // A site's bare name looks like a file's.
    ["Row 4 is on example.com.", null],
    // A whole web address is no file, unless it ends in one's name.
    ["Row 4, from https://example.com/report.", "report.csv"],
    ["Row 4, from [the report](https://example.com/report).", "report.csv"],
    ["Row 4, from <https://example.com/prices/>.", "report.csv"],
    ["Row 4, from https://example.com/other.csv.", null],
    ["Row 4, from [the report](https://example.com/other.csv).", null],
    ["Row 4: ask [Kit](mailto:kit@example.com).", "report.csv"],
    // What ends in a dot and letters and is no name.
    ["Row 4, e.g. the 3.5 km leg, costs $2.50.", "report.csv"],
    ["Row 4 weighs 7.5kg, i.e. the most, at 10 a.m.", "report.csv"],
    ["Row 4...that's the dearest.", "report.csv"],
    ["Row 4 of version 1.2.3.", "report.csv"],
    // Behind a link, a file's address of any kind names it.
    ["See [row 4](sandbox:/mnt/data/other.csv).", null],
    ["See [row 4](computer:///x/other.csv).", null],
    ["See [row 4](attachment:other.csv).", null],
    ["See [row 4](sandbox:/mnt/data/report.csv).", "report.csv"],
    ["Row 4: call [Kit](tel:+15550100).", "report.csv"],
    // A line of a file, after its name.
    ["See [row 4](other.csv:4).", null],
    ["See [row 4](/work/notes.py:4).", null],
    ["See [row 4](/work/notes.py:4:12).", null],
    ["See [row 4](/work/report.csv:4).", "report.csv"],
    // A link's address with spaces, or with a title.
    ["See [row 4](Q1 other.csv).", null],
    ['See [row 4](other.csv "The stalls").', null],
    ['See [row 4](report.csv "Not other.csv").', "report.csv"],
    // A file further inside a web address, or with more of the sentence right after it.
    ["Row 4, from https://example.com/get?file=other.csv.", null],
    ["Row 4, from [the list](https://example.com/get?file=other.csv).", null],
    ["Row 4, from https://example.com/other.csv/.", null],
    ["Row 4, from https://example.com/other.csv—ok.", null],
    // Endings and names that look like a number, or like a slip.
    ["Row 4 of other..csv.", null],
    ["Row 4 of backup.001.", null],
    ["Row 4 of `2024.7z`.", null],
    ['Row 4 of "2024.7z".', null],
    ["Row 4 of “2024.7z”.", null],
    ["Row 4 costs 1.200 in all.", "report.csv"],
    // A name without an ending isn't told from a word.
    ["Row 4, as in Makefile.", "report.csv"],
  ];
  for (const [reply, offers] of others)
    it(`#4223: "${reply}" offers ${offers ?? "nothing"}`, () => {
      const cited = cite(reply, asked("report.csv"), [REPORT]);
      if (offers === null) expect(cited).toBeNull();
      else expect(cited).toMatchObject({ ...NAMED(offers), handed: REPORT });
    });

  it("#4223: a dot inside the quoted file's own name makes no other file of it", () => {
    const dotted = handed(file("Mt.Rowan stalls.csv", "m10"));
    for (const reply of ["Row 4 of Mt.Rowan stalls.csv.", 'Row 4 of "Mt.Rowan stalls.csv".'])
      expect(cite(reply, asked("Mt.Rowan stalls.csv"), [dotted])).toMatchObject({ handed: dotted });
    expect(cite("Row 4 of Mt.Rowan.", asked("Mt.Rowan stalls.csv"), [dotted])).toBeNull();
  });

  it("#4223: the same name sent again while the bot worked offers nothing", () => {
    // "See row 4 of report.csv" may be about the new one, whether or not the older part is loaded.
    for (const whole of [true, false])
      for (const reply of ["See row 4.", "See row 4 of report.csv."])
        expect(cite(reply, asked("report.csv"), [REPORT], whole, ["report.csv"])).toBeNull();
    // In the form a quote gives a name; another name sent on the way takes nothing away.
    expect(cite("Row 4.", asked("report.csv"), [REPORT], true, ["report.csv "])).toBeNull();
    expect(cite("Row 4.", asked("report.csv"), [REPORT], true, ["other.csv"])).toMatchObject({
      handed: REPORT,
    });
  });

  it("#4223: a long answer takes work in step with its length, spaces in it or not", () => {
    // How many characters the reading looks at one by one, and how many it is handed to search.
    const steps = (reply: string) => {
      const test = vi.spyOn(RegExp.prototype, "test");
      const cut = vi.spyOn(String.prototype, "slice");
      try {
        fileMentions(reply, ["report.csv"]);
        return test.mock.calls.length + cut.mock.calls.length;
      } finally {
        test.mockRestore();
        cut.mockRestore();
      }
    };
    for (const part of [".a/", "](", "a.b", "[x](", '"a.b', "https://a.b/"]) {
      const short = steps(part.repeat(400));
      // Twice as long is about twice the work, never four times.
      expect(steps(part.repeat(800)), part).toBeLessThan(short * 2.5 + 50);
    }
    // A word past the length of any file's name is another file, and what is kept of it is short.
    const long = fileMentions(`Row 4 of ${"x/".repeat(10_000)}report.csv.`, ["report.csv"]);
    expect(long).toHaveLength(1);
    expect(long).not.toContain("report.csv");
  });

  it("#3880: the names an answer holds are read whole, the known longer one first", () => {
    expect(fileMentions("Row 4 of old-report.csv and report.csv.", ["report.csv"])).toEqual([
      "old-report.csv",
      "report.csv",
    ]);
    expect(fileMentions("See **Q1  report.csv**, row 4.", [])).toEqual(["Q1 report.csv"]);
    expect(fileMentions("Nothing here ends in a name.", [])).toEqual([]);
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

  it("#4223: two files of one name in that form are both offered", () => {
    const spaced = handed(file("Q1  report.csv", "m5"));
    const single = handed(file("Q1 report.csv", "m6"));
    for (const name of ["Q1 report.csv", "Q1  report.csv"])
      expect(loadedFiles(cite("Row 4.", asked(name), [spaced, single])!)).toEqual([single, spaced]);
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

describe("a name so long that its quote cuts its ending off", () => {
  const LONG = `${"quarterly-stall-takings-".repeat(6)}final`;
  /** A question quoting `name` at `where`, answered while no file of that name is loaded. */
  const offered = (reply: string, name: string, where: string, whole = false) =>
    cite(reply, `> Quoting "${quoteTitle(name)}", ${where}:\n> Cheese\n\nWhich?`, [], whole);
  const title = quoteTitle(`${LONG}.csv`);

  it("#4223: the button shows before its file is loaded, by where it was quoted", () => {
    for (const where of ["row 4", "rows 4–6", "3 rows", "3 rows as shown, sorted"])
      expect(offered("Row 4.", `${LONG}.csv`, where)).toMatchObject({
        ...NAMED(title),
        handed: null,
        check: true,
      });
    expect(offered("Page 4.", `${LONG}.pdf`, "page 2")).toMatchObject({ at: { page: 4 } });
    // Held from its start, the conversation has no such file.
    expect(offered("Row 4.", `${LONG}.csv`, "row 4", true)).toEqual({
      kind: "not-here",
      name: title,
    });
  });

  it("#4223: a file of another kind whose name is cut to the same words is never offered", () => {
    // The table quoted isn't one of this conversation's: another bot sent it.
    for (const ending of ["md", "pdf", "xlsx", "docx"]) {
      const other = handed(file(`${LONG}.${ending}`, "m8"));
      for (const whole of [true, false])
        expect(cite("Row 4.", asked(`${LONG}.csv`), [other], whole)).toBeNull();
    }
    const page = `> Quoting "${quoteTitle(`${LONG}.pdf`)}", page 2:\n> Cheese\n\nWhich?`;
    expect(cite("Page 4.", page, [handed(file(`${LONG}.csv`, "m8"))])).toBeNull();
  });

  it("#4223: a press that finds only a file of another kind opens none, and the line says it isn't here", () => {
    const listed = (ending: string): HandedFileEntry => ({
      artifactId: `older-${ending}`,
      name: `${LONG}.${ending}`,
      mimeType: null,
      sizeBytes: 40,
      seq: 1,
    });
    const press = (at: Extract<Cited, { check: true }>["at"], ...endings: string[]) =>
      pressChoice(
        { kind: "open", name: title, at, handed: null, check: true, before: "asked" },
        { files: endings.map(listed), total: endings.length },
      );
    expect(press({ row: 4 }, "md")).toEqual({ notHere: true });
    expect(press({ row: 4 }, "pdf", "xlsx", "docx")).toEqual({ notHere: true });
    expect(press({ page: 4 }, "csv")).toEqual({ notHere: true });
  });

  it("#4223: a table beside a file of another kind with the same cut name never opens by itself", () => {
    const table = handed(file(`${LONG}.csv`, "m8"));
    const book = handed(file(`${LONG}.xlsx`, "m9"));
    const cells = `> Quoting "${title}", sheet Costs, 3 rows:\n> Cheese\n\nWhich?`;
    for (const whole of [true, false]) {
      // The question may be about either, however the answer names it.
      for (const question of [cells, asked(`${LONG}.csv`)])
        for (const reply of ["See row 4.", `See row 4 of ${LONG}.xlsx.`])
          for (const before of [
            [table, book],
            [book, table],
          ])
            expect(cite(reply, question, before, whole)).toBeNull();
      // The workbook sent while the bot worked: the answer may be about it.
      const later = [`${LONG}.xlsx`];
      expect(cite("See row 4.", asked(`${LONG}.csv`), [table], whole, later)).toBeNull();
    }
    // One of them, or both, in the part not loaded: the press asks which.
    const listed = (each: Handed) => ({ ...each.file, artifactId: each.file.artifactId!, seq: 1 });
    const offer = { kind: "open", name: title, at: { row: 4 }, check: true, before: "q" } as const;
    const loaded = { ...offer, handed: table };
    // Only the table is one to pick.
    expect(pressChoice(loaded, { files: [listed(book)], total: 1 })).toEqual({ many: [table] });
    expect(pressChoice(loaded, { files: [listed(table), listed(book)], total: 2 })).toEqual({
      many: [table],
    });
    const none = { ...offer, handed: null };
    expect(pressChoice(none, { files: [listed(book), listed(table)], total: 2 })).toMatchObject({
      many: [{ file: { artifactId: table.file.artifactId } }],
    });
  });

  it("#4223: a quote made in neither rows nor pages shows none", () => {
    for (const where of ["line 4", "sheet Costs, row 4", "slide 4", "under Costs", "page 4"])
      expect(offered("Row 4.", `${LONG}.csv`, where)).toBeNull();
    expect(offered("Page 4.", `${LONG}.pdf`, "row 4")).toBeNull();
    // An ending that is there says what the file is, wherever it was quoted.
    expect(offered("Row 4.", "notes.md", "row 4")).toBeNull();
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
    before: "asked",
  });
  const older = listed("report.csv", "older-report");
  const olderFile = {
    file: { artifactId: "older-report", name: "report.csv", mimeType: "text/csv", sizeBytes: 40 },
    sentAt: null,
  };

  it("#3880: opens the one file of that name sent before the question", () => {
    // Only an older one: the list's.
    expect(pressChoice(offer(null), { files: [older], total: 1 })).toEqual({ open: olderFile });
    // Only the loaded one: the list holds it too, and it isn't counted twice.
    const loaded = listed("report.csv", REPORT.file.artifactId!);
    expect(pressChoice(offer(REPORT), { files: [loaded], total: 1 })).toEqual({ open: REPORT });
    // In the form a quote gives a name; a file of another name is no match.
    const files = [listed("report.csv  ", "spaced"), listed("other.csv", "o")];
    expect(pressChoice(offer(null), { files, total: 2 })).toMatchObject({
      open: { file: { artifactId: "spaced" } },
    });
    // None at all: no longer in this conversation.
    expect(pressChoice(offer(null), { files: [], total: 0 })).toEqual({ notHere: true });
  });

  it("#4223: of several of that name the person picks: each once, newest first, with when it was sent", () => {
    const sent = { ...older, at: 7 };
    const many = [REPORT, { ...olderFile, sentAt: 7 }];
    expect(pressChoice(offer(REPORT), { files: [sent], total: 1 })).toEqual({ many });
    const another = listed("report.csv", "another-report");
    expect(pressChoice(offer(null), { files: [another, sent], total: 2 })).toMatchObject({
      many: [{ file: { artifactId: "another-report" } }, { file: { artifactId: "older-report" } }],
    });
    // Two loaded ones, which the list holds too.
    const before = handed(file("report.csv", "m0"));
    const files = [REPORT, before].map((each) => listed("report.csv", each.file.artifactId!));
    const two = { ...offer(REPORT), earlier: [before] };
    expect(pressChoice(two, { files: [...files, sent], total: 3 })).toEqual({
      many: [REPORT, before, { ...olderFile, sentAt: 7 }],
    });
    expect(CITED_WORDS.many("report.csv")).toBe(
      "More than one report.csv was sent here. Open the one you mean.",
    );
  });

  it("#3880: a list that can't be read opens nothing, though a file of that name is loaded", () => {
    // An older one of that name may be in the part not loaded.
    expect(pressChoice(offer(REPORT), null)).toBeNull();
    expect(pressChoice(offer(null), null)).toBeNull();
  });

  it("#4223: a list cut short opens nothing, as one that can't be read", () => {
    // The part cut off may hold another of that name.
    expect(pressChoice(offer(null), { files: [older], total: 400 })).toBeNull();
    expect(pressChoice(offer(REPORT), { files: [], total: 400 })).toBeNull();
    expect(pressChoice(offer(null), { files: [], total: 400 })).toBeNull();
    // Two of them in the part it has are more than one already.
    expect(pressChoice(offer(REPORT), { files: [older], total: 400 })).toEqual({
      many: [REPORT, olderFile],
    });
  });
});

describe("the question an answer answers", () => {
  const person = (
    id: string,
    text: string,
    more: Partial<TranscriptItem> = {},
  ): TranscriptItem => ({
    id,
    role: "user",
    timestamp: 1,
    blocks: [{ kind: "text", text }],
    model: null,
    ...more,
  });
  const hands = (id: string, ...files: ChatFile[]): TranscriptItem => ({
    ...person(id, "Here."),
    role: "assistant",
    files,
  });
  const first = file("report.csv", "f1");
  const second = file("report.csv", "f2");
  const other = file("other.csv", "f3");
  const runs = [
    { id: "r1", anchorItemId: "q1" },
    { id: "r2", anchorItemId: "q2" },
  ];
  /** What `reply` offers as the answer of the run `run` (the one `q1` started), among `items`. */
  const offered = (items: TranscriptItem[], reply = "See row 4.", run = "r1") => {
    const known = items.flatMap((item) => item.files ?? []).map((each) => each.name);
    return citedPlace(reply, runQuestions(items, runs).get(run) ?? [], known, true);
  };
  /** A message the bot's program took into the run `r1`. */
  const INTO = { steered: true, intoRun: "r1" };
  const QUESTION = person("q1", asked("report.csv"));

  it("#4223: a message sent while the bot works doesn't replace the question", () => {
    const steer = person("s1", "And be quick, please.", INTO);
    expect(offered([hands("h", first), QUESTION, steer])).toMatchObject({
      ...NAMED("report.csv"),
      handed: { file: first },
    });
    // Nor does one that starts a run of its own, or goes straight to another bot.
    const next = person("q2", asked("other.csv"));
    expect(offered([hands("h", first, other), QUESTION, next])).toMatchObject({
      handed: { file: first },
    });
  });

  it("#4223: a file quoted in a message given on the way is asked about too", () => {
    const steer = (more = {}) => person("s1", asked("other.csv"), { ...INTO, ...more });
    const plain = person("q1", "Which row?");
    expect(offered([hands("h", other), plain, steer()])).toMatchObject({ handed: { file: other } });
    // Two files asked about: only the one the answer names.
    const both = [hands("h", first, other), QUESTION, steer()];
    expect(offered(both)).toBeNull();
    expect(offered(both, "See row 4 of other.csv.")).toMatchObject({ handed: { file: other } });
    // One the bot's program hasn't taken yet asked nothing.
    const waiting = [hands("h", first, other), QUESTION, steer({ steerWaiting: true })];
    expect(offered(waiting)).toMatchObject({ handed: { file: first } });
  });

  it("#4223: only files sent before the message that quotes one count", () => {
    // Sent on the way, and quoted by a message sent into the run after it.
    const steer = person("s1", asked("other.csv"), INTO);
    const plain = person("q1", "Which row?");
    expect(offered([plain, hands("h", other), steer])).toMatchObject({ handed: { file: other } });
    // Of two of a name before it, the person picks; with one before and one after, the answer may be
    // about either.
    const again = person("s1", asked("report.csv"), INTO);
    const two = offered([hands("h", first), QUESTION, hands("i", second), again]);
    expect(loadedFiles(two!).map((each) => each.file)).toEqual([second, first]);
    expect(offered([hands("h", first), QUESTION, hands("i", second)])).toBeNull();
  });

  it("#4223: an answer whose question isn't loaded offers nothing", () => {
    const steer = person("s1", asked("other.csv"), INTO);
    expect(offered([hands("h", other), steer])).toBeNull();
  });

  it("#4223: an answer to a card given after its run ended asks the run it starts", () => {
    const card = { id: "card", question: "Which stall?" };
    const late = person("q2", asked("other.csv"), { answers: card });
    const items = [hands("h", first, other), QUESTION, late];
    expect(offered(items)).toMatchObject({ handed: { file: first } });
    expect(offered(items, "See row 4.", "r2")).toMatchObject({ handed: { file: other } });
    // And a message sent into that run after it is that run's, not the one before.
    const steer = person("s1", asked("report.csv"), { steered: true, intoRun: "r2" });
    expect(offered([...items, steer])).toMatchObject({ handed: { file: first } });
    expect(offered([...items, steer], "See row 4 of report.csv.", "r2")).toMatchObject({
      handed: { file: first },
    });
    // One given while its run still ran is that run's.
    const inTime = person("a1", asked("other.csv"), { answers: card, intoRun: "r1" });
    const both = [hands("h", first, other), QUESTION, inTime];
    expect(offered(both, "See row 4 of other.csv.")).toMatchObject({ handed: { file: other } });
  });

  it("#4223: a message sent into a run that isn't loaded doesn't join the one before it", () => {
    // The run's first message is further up, not loaded; a routine's, waiting, is loaded since.
    const steer = person("s1", asked("other.csv"), { steered: true, intoRun: "r0" });
    const items = [hands("h", first, other), QUESTION, steer];
    expect(offered(items)).toMatchObject({ handed: { file: first } });
    expect(offered(items, "See row 4.", "r0")).toBeNull();
    // Nor is one that names no run guessed at: what the run before it was asked isn't certain.
    const unnamed = person("s1", asked("other.csv"), { steered: true });
    expect(offered([hands("h", first, other), QUESTION, unnamed])).toBeNull();
  });
});

describe("the last file chosen", () => {
  it("#4223: a newer choice wins over one still being looked for", () => {
    const first = choose();
    expect(first()).toBe(true);
    const second = choose();
    expect([first(), second()]).toEqual([false, true]);
  });
});
