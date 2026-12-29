// Find in a PDF in the Work pane (#1370, F-307): every page's text within one budget, a new query
// stopping the last, the count, next and previous wrapping, letter case and accents as the reader's
// Find matches them, what can't be searched said in one sentence; and the head's fold rule.

import { MAX_PDF_SEARCH_CHARS } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { FOLD_ORDER, foldHead, HEAD_FIXED, MORE_WIDTH, NAME_MIN } from "../src/work/head-fold.ts";
import {
  drawnPlaces,
  PdfSearch,
  searchCount,
  searchedText,
  searchNote,
  stepMatch,
  type PageRead,
  type SearchState,
} from "../src/work/pdf-find.ts";

/** Made-up pages, read as the viewer would: each read recorded, and cancellable. */
function pages(texts: string[], cut: number[] = []) {
  const log = { reads: [] as number[], cancelled: [] as number[] };
  const read = (page: number): PageRead => {
    log.reads.push(page);
    let stop: () => void = () => {};
    const done = new Promise<{ text: string; cut: boolean }>((resolve, reject) => {
      stop = () => reject(new Error("stopped"));
      queueMicrotask(() => resolve({ text: texts[page] ?? "", cut: cut.includes(page) }));
    });
    return { done, cancel: () => (log.cancelled.push(page), stop()) };
  };
  return { read, log };
}

const settled = (search: PdfSearch, query: string) =>
  new Promise<SearchState>((resolve) =>
    search.run(query, (state) => {
      if (state.done) resolve(state);
    }),
  );

describe("#1370 F-307: Find searches every page of a PDF", () => {
  it("F-307: the text of every page is searched, not only the pages drawn, with a line end as a space and not across pages", async () => {
    const { read } = pages(["Lake loop", "the ridge", "Ridge top", "", "far creek ridge"]);
    const state = await settled(new PdfSearch(5, read), "ridge");
    expect(state.matches.map((match) => match.page)).toEqual([1, 2, 4]);
    expect(searchedText([{ str: "steep", hasEOL: true }, { str: "start" }])).toBe("steep start");
    const across = await settled(new PdfSearch(2, pages(["steep", "start"]).read), "steep start");
    expect(across.matches).toEqual([]);
  });

  it("F-307: one budget for the whole document: past it no more pages are read, and the sentence says how far it covers", async () => {
    const { read, log } = pages(["a".repeat(60), "b".repeat(60), "c".repeat(60), "d".repeat(60)]);
    const search = new PdfSearch(4, read, 130);
    const state = await settled(search, "c");
    expect(search.size).toBeLessThanOrEqual(130);
    expect(log.reads).toEqual([0, 1, 2]);
    expect(state.covered).toBe(2);
    expect(searchNote(state)).toBe(
      "The search covers pages 1 to 2 of 4: the rest is past the text Clawtrate reads of a document.",
    );
    expect(MAX_PDF_SEARCH_CHARS).toBe(2_097_152);
  });

  it("#1530: Find names the preview limit only when the PDF has more pages", async () => {
    const state = await settled(new PdfSearch(100, pages(["ridge"]).read), "lake");
    expect(searchNote(state, 100)).toBeNull();
    expect(searchNote(state, 120)).toBe(
      "Find searches only the preview, which shows the first 100 of 120 pages.",
    );
    expect(searchNote({ ...state, done: false }, 120)).toBeNull();
    expect(searchNote({ ...state, query: "" }, 120)).toBeNull();
  });

  it("#1530: Find reports missing text only for the pages in the preview", async () => {
    const state = await settled(new PdfSearch(100, pages([]).read), "ridge");
    expect(searchNote(state, 1_200)).toBe(
      "Find searches only the preview, which shows the first 100 of 1,200 pages. This preview has no text to search.",
    );
  });

  it("#1530: Find distinguishes the preview limit from an earlier text limit", async () => {
    const state = await settled(new PdfSearch(100, pages(["a", "b", "c"]).read, 2), "c");
    expect(searchNote(state, 120)).toBe(
      "Find searches only the preview, which shows the first 100 of 120 pages. The search covers pages 1 to 2 of 100: the rest is past the text Clawtrate reads of a document.",
    );
  });

  it("F-307: a page's text is read once; a new query stops the last search, and nothing of it is reported after", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const log: number[] = [];
    const cancelled: number[] = [];
    const read = (page: number): PageRead => {
      log.push(page);
      return {
        done: gate.then(() => ({ text: `page ${page} ridge`, cut: false })),
        cancel: () => cancelled.push(page),
      };
    };
    const search = new PdfSearch(3, read);
    const old: SearchState[] = [];
    search.run("ridge", (state) => old.push(state));
    await Promise.resolve();
    const fresh = settled(search, "page");
    expect(cancelled).toEqual([0]);
    release();
    const state = await fresh;
    expect(state.matches).toHaveLength(3);
    expect(old.filter((each) => each.done)).toEqual([]);
    // Read again only what the stopped search hadn't kept, then never again.
    await settled(search, "ridge");
    expect(log).toEqual([0, 0, 1, 2]);
  });

  it("F-307: the count reads 3 of 17, says while it searches, and next and previous wrap round", async () => {
    const state = await settled(
      new PdfSearch(2, pages(["ridge ridge ridge", "ridge"]).read),
      "ridge",
    );
    expect(searchCount(state, 2)).toBe("3 of 4");
    expect(searchCount({ ...state, done: false, matches: [], searched: 11, pages: 40 }, 0)).toBe(
      "Searching… page 12 of 40",
    );
    expect(searchCount({ ...state, matches: [] }, 0)).toBe("No matches");
    expect(stepMatch(3, 1, 4)).toBe(0);
    expect(stepMatch(0, -1, 4)).toBe(3);
    expect(stepMatch(0, 1, 0)).toBe(0);
  });

  it("F-307: letter case is ignored and accents are matched as written, as the reader's Find does", async () => {
    const { read } = pages(["Ridge RIDGE café cafe"]);
    expect((await settled(new PdfSearch(1, read), "ridge")).matches).toHaveLength(2);
    expect((await settled(new PdfSearch(1, read), "CAFÉ")).matches).toHaveLength(1);
  });

  it("F-307: a page that can't be read isn't searched as empty: the count and the sentence say so, and the next search reads it again", async () => {
    let fail = true;
    const reads: number[] = [];
    const read = (page: number): PageRead => {
      reads.push(page);
      return {
        done:
          page === 1 && fail
            ? Promise.reject(new Error("unreadable"))
            : Promise.resolve({ text: ["lake", "ridge top", "creek"][page]!, cut: false }),
        cancel: () => {},
      };
    };
    const search = new PdfSearch(3, read);
    const first = await settled(search, "ridge");
    expect(first.matches).toEqual([]);
    expect(first.unread).toEqual([2]);
    expect(searchCount(first, 0)).toBe("No matches in the pages read");
    expect(searchNote(first)).toBe("Page 2 couldn't be read, so it isn't searched.");
    expect(first.noText).toBe(false);
    // Readable now: read again, and found.
    fail = false;
    const again = await settled(search, "ridge");
    expect(reads).toEqual([0, 1, 2, 1]);
    expect(again.matches.map((match) => match.page)).toEqual([1]);
    expect(searchNote(again)).toBeNull();
  });

  it("F-307: an unread page before the page the budget cut is read again by the next search, and the pages kept before the cut are searched", async () => {
    let fail = true;
    const reads: number[] = [];
    const texts = ["lake loop", "ridge top", "c".repeat(200), "far ridge"];
    const read = (page: number): PageRead => {
      reads.push(page);
      return {
        done:
          page === 0 && fail
            ? Promise.reject(new Error("unreadable"))
            : Promise.resolve({ text: texts[page]!, cut: false }),
        cancel: () => {},
      };
    };
    // Page 1 can't be read, page 2 has the word, page 3 is past the budget.
    const search = new PdfSearch(4, read, 100);
    const first = await settled(search, "ridge");
    expect(first.unread).toEqual([1]);
    expect(first.matches.map((match) => match.page)).toEqual([1]);
    expect(first.covered).toBe(2);
    // The next search reads page 1 again, still finds page 2's word, and stops at the same cut.
    fail = false;
    const again = await settled(search, "ridge");
    expect(reads).toEqual([0, 1, 2, 0]);
    expect(again.matches.map((match) => match.page)).toEqual([1]);
    expect(again.unread).toEqual([]);
    expect(again.covered).toBe(2);
  });

  it("F-307: a page read again before the cut that doesn't fit is left out alone and said so; the cut stays, and the pages kept are still searched", async () => {
    let fail = true;
    const texts = ["z".repeat(70), "ridge ".repeat(6) + "ridge", "c".repeat(200)];
    const read = (page: number): PageRead => ({
      done:
        page === 0 && fail
          ? Promise.reject(new Error("unreadable"))
          : Promise.resolve({ text: texts[page]!, cut: false }),
      cancel: () => {},
    });
    // Page 1 can't be read, page 2 is kept with its seven matches, page 3 is past the budget.
    const search = new PdfSearch(3, read, 100);
    const first = await settled(search, "ridge");
    expect(first.matches).toHaveLength(7);
    expect(first.covered).toBe(2);
    // Page 1 can be read now, but doesn't fit beside page 2: it is left out, said so, and page 2
    // is still searched, now and after.
    fail = false;
    for (const query of ["ridge", "ridge"]) {
      const again = await settled(search, query);
      expect(again.matches).toHaveLength(7);
      expect(again.leftOut).toEqual([1]);
      expect(again.covered).toBe(2);
      expect(searchNote(again)).toBe(
        "Page 1 is past the text Clawtrate reads of a document, so it isn't searched. The search covers pages 1 to 2 of 3: the rest is past the text Clawtrate reads of a document.",
      );
    }
    expect(searchCount({ ...first, matches: [], unread: [], leftOut: [1] }, 0)).toBe(
      "No matches in the pages read",
    );
  });

  it("#1530: each match counted is marked where it is, over a line's end and past runs of spaces too", async () => {
    const items = [
      { str: "Follow the ridge", hasEOL: true },
      { str: "" },
      { str: "top.  The  RIDGE  " },
      { str: "", hasEOL: true },
      { str: " top and the ridge top" },
    ];
    // As the text layer draws them: each string, and a break at a line's end.
    const parts = items.flatMap(({ str, hasEOL }) => [
      ...(str ? [str] : []),
      ...(hasEOL ? ["\n"] : []),
    ]);
    const marked = async (query: string) => {
      const { matches } = await settled(new PdfSearch(1, pages([searchedText(items)]).read), query);
      return drawnPlaces(parts, matches).map((place) => {
        const [[from, start], [to, end]] = [place!.start, place!.end];
        return from === to
          ? parts[from]!.slice(start, end)
          : [
              parts[from]!.slice(start),
              ...parts.slice(from + 1, to),
              parts[to]!.slice(0, end),
            ].join("");
      });
    };
    expect(await marked("  ridge   top ")).toEqual(["ridge\ntop", "RIDGE  \n top", "ridge top"]);
    expect(await marked("the ridge")).toEqual(["the ridge", "The  RIDGE", "the ridge"]);
    expect(await marked("p")).toEqual(["p", "p", "p"]);
    // Text drawn shorter than the text searched has no place for a match past it.
    const past = [{ page: 0, from: 11, length: 9 }];
    expect(drawnPlaces(["Follow the ridge"], past)).toEqual([null]);
  });

  it("#1546: past the document's budget, the sentence still says which pages were cut", async () => {
    const texts = ["a".repeat(60), "b".repeat(60), "c".repeat(60)];
    const state = await settled(new PdfSearch(3, pages(texts, [1]).read, 130), "a");
    expect(searchNote(state)).toBe(
      "The search covers pages 1 to 2 of 3: the rest is past the text Clawtrate reads of a document. The search covers the first part of page 2's text, as much as Clawtrate reads of a page.",
    );
  });

  it("F-307: a PDF with no text, and one whose page text was cut, say so in one sentence", async () => {
    const none = await settled(new PdfSearch(3, pages(["", "", ""]).read), "ridge");
    expect(searchNote(none)).toBe("This PDF has no text to search.");
    const cut = await settled(new PdfSearch(3, pages(["a", "b", "c"], [1]).read), "a");
    expect(searchNote(cut)).toBe(
      "The search covers the first part of page 2's text, as much as Clawtrate reads of a page.",
    );
    const whole = await settled(new PdfSearch(2, pages(["a", "b"]).read), "a");
    expect(searchNote(whole)).toBeNull();
  });
});

describe("#1370 F-307: the head folds its actions into More, least used first", () => {
  const icon = (id: string) => ({ id, width: 36 });
  const three = [icon("find"), icon("download"), icon("copy")];
  const six = [
    { id: "page", width: 96 },
    icon("outline"),
    icon("find"),
    icon("download"),
    icon("copy"),
    { id: "zoom", width: 124 },
  ];
  const nine = [...six, icon("print"), icon("share"), icon("open")];
  const at = (width: number) => width - HEAD_FIXED - NAME_MIN;

  it("F-307: three actions: all shown with room; short of it, Copy and Save fold (one alone would only trade places with More), Find last", () => {
    expect(foldHead(three, HEAD_FIXED + NAME_MIN + 108).folded).toEqual([]);
    const short = foldHead(three, HEAD_FIXED + NAME_MIN + 107);
    expect(short.folded).toEqual(["copy", "download"]);
    expect(short.shown).toEqual(["find"]);
    expect(foldHead(three, HEAD_FIXED + NAME_MIN + 40).folded).toEqual([
      "copy",
      "download",
      "find",
    ]);
  });

  it("F-307: six, a PDF's: the page field and the zoom fold last, the zoom after the page field", () => {
    expect(foldHead(six, 1000).folded).toEqual([]);
    const narrow = foldHead(six, HEAD_FIXED + NAME_MIN + 96 + 124 + MORE_WIDTH);
    expect(narrow.folded).toEqual(["copy", "download", "outline", "find"]);
    expect(narrow.shown).toEqual(["page", "zoom"]);
    expect(foldHead(six, HEAD_FIXED + NAME_MIN + 124 + MORE_WIDTH).folded.at(-1)).toBe("page");
    expect(foldHead(six, 150).folded).toEqual([
      "copy",
      "download",
      "outline",
      "find",
      "page",
      "zoom",
    ]);
  });

  it("F-307: nine: any action not named folds before the named ones, in its own order", () => {
    const wide = foldHead(nine, 2000);
    expect(wide.folded).toEqual([]);
    const middle = foldHead(nine, HEAD_FIXED + NAME_MIN + at(HEAD_FIXED + NAME_MIN + 300));
    expect(middle.folded.slice(0, 3)).toEqual(["print", "share", "open"]);
    expect(foldHead(nine, 100).shown).toEqual([]);
    expect(Object.keys(FOLD_ORDER)).toEqual([
      "copy",
      "download",
      "compare",
      "outline",
      "find",
      "page",
      "zoom",
    ]);
  });
});
