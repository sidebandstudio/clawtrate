// Find in a PDF (#1546, F-307): a page that couldn't be read, read again once the budget has gone to
// pages after it, is left out on its own whether or not the budget has cut the document yet, so the
// pages kept after it are still searched; a first search cuts as before, a page read again with no
// page after it kept and no cut yet is the cut as on a first search, a cut already made stays, and
// a page that fits when read again is kept.

import { describe, expect, it } from "vitest";
import {
  PdfSearch,
  searchCount,
  searchNote,
  type PageRead,
  type SearchState,
} from "../src/work/pdf-find.ts";

/**
 * Made-up pages, each read recorded; the pages in `failOnce` can't be read the first time, and
 * those in `cut` come back cut at a page's limit.
 */
function pages(texts: string[], failOnce: number[] = [], cut: number[] = []) {
  const reads: number[] = [];
  const read = (page: number): PageRead => {
    const first = !reads.includes(page);
    reads.push(page);
    return {
      done:
        first && failOnce.includes(page)
          ? Promise.reject(new Error("unreadable"))
          : Promise.resolve({ text: texts[page]!, cut: cut.includes(page) }),
      cancel: () => {},
    };
  };
  return { read, reads };
}

const settled = (search: PdfSearch, query: string) =>
  new Promise<SearchState>((resolve) =>
    search.run(query, (state) => {
      if (state.done) resolve(state);
    }),
  );

/** Page 2's text: 40 characters, eight matches. */
const BIRDS = "bird ".repeat(8);

describe("#1546 F-307: Find keeps the pages it has when a page it couldn't read is read again", () => {
  it("F-307: page 1 read again past the budget before any cut is left out alone and said so; page 2's eight matches are still found, search after search", async () => {
    const { read, reads } = pages(["z".repeat(70), BIRDS], [0]);
    const search = new PdfSearch(2, read, 100);
    const first = await settled(search, "bird");
    expect(first.matches).toHaveLength(8);
    expect(first.unread).toEqual([1]);
    expect(first.covered).toBeNull();
    // Page 1 can be read now: 70 characters beside page 2's 40 is past the 100. It is left out and
    // said so, nothing is cut, and page 2, kept, is still searched.
    for (const query of ["bird", "bird"]) {
      const again = await settled(search, query);
      expect(again.matches).toHaveLength(8);
      expect(again.matches.every((match) => match.page === 1)).toBe(true);
      expect(again.unread).toEqual([]);
      expect(again.leftOut).toEqual([1]);
      expect(again.searched).toBe(2);
      expect(again.covered).toBeNull();
      expect(searchCount(again, 0)).toBe("1 of 8");
      expect(searchNote(again)).toBe(
        "Page 1 is past the text Clawtrate reads of a document, so it isn't searched.",
      );
      expect(search.size).toBe(40);
    }
    // Page 2 is read once and kept; page 1, left out, is tried by each search.
    expect(reads).toEqual([0, 1, 0, 0]);
  });

  it("F-307: a first search over the same pages, all readable, cuts at page 2 as before: page 1 kept, page 2 past the budget and not searched", async () => {
    const { read, reads } = pages(["z".repeat(70), BIRDS]);
    const search = new PdfSearch(2, read, 100);
    for (const query of ["bird", "bird"]) {
      const state = await settled(search, query);
      expect(state.matches).toEqual([]);
      expect(state.leftOut).toEqual([]);
      expect(state.covered).toBe(1);
      expect(searchNote(state)).toBe(
        "The search covers pages 1 to 1 of 2: the rest is past the text Clawtrate reads of a document.",
      );
      expect(search.size).toBe(70);
    }
    expect(reads).toEqual([0, 1]);
  });

  it("F-307: page 1 read again past the budget with no page after it kept and no cut yet is the cut, as on a first search", async () => {
    const { read, reads } = pages(["z".repeat(120), BIRDS], [0, 1]);
    const search = new PdfSearch(2, read, 100);
    const first = await settled(search, "bird");
    expect(first.unread).toEqual([1, 2]);
    const again = await settled(search, "bird");
    expect(again.matches).toEqual([]);
    expect(again.unread).toEqual([]);
    expect(again.leftOut).toEqual([]);
    expect(again.covered).toBe(0);
    expect(search.size).toBe(0);
    // Past the cut, page 2 is not read again.
    expect(reads).toEqual([0, 1, 0]);
  });

  it("F-307: page 1 read again past the budget before the cut, with no page after it kept yet, is still left out alone: the cut stays at page 3", async () => {
    const { read, reads } = pages(["z".repeat(150), BIRDS, "c".repeat(200)], [0, 1]);
    const search = new PdfSearch(3, read, 100);
    const first = await settled(search, "bird");
    expect(first.unread).toEqual([1, 2]);
    expect(first.covered).toBe(2);
    const again = await settled(search, "bird");
    expect(again.matches).toHaveLength(8);
    expect(again.leftOut).toEqual([1]);
    expect(again.covered).toBe(2);
    expect(search.size).toBe(40);
    expect(reads).toEqual([0, 1, 2, 0, 1]);
  });

  it("F-307: page 1 read again that fits beside page 2, to the budget's last character, is kept and searched with it", async () => {
    const { read, reads } = pages(["bird " + "z".repeat(55), BIRDS], [0]);
    const search = new PdfSearch(2, read, 100);
    const first = await settled(search, "bird");
    expect(first.matches).toHaveLength(8);
    expect(first.unread).toEqual([1]);
    for (const query of ["bird", "bird"]) {
      const again = await settled(search, query);
      expect(again.matches.map((match) => match.page)).toEqual([0, 1, 1, 1, 1, 1, 1, 1, 1]);
      expect(again.unread).toEqual([]);
      expect(again.leftOut).toEqual([]);
      expect(again.covered).toBeNull();
      expect(searchCount(again, 0)).toBe("1 of 9");
      expect(searchNote(again)).toBeNull();
      expect(search.size).toBe(100);
    }
    expect(reads).toEqual([0, 1, 0]);
  });
});

describe("#1546 F-307: a page is said to be searched in part only when its text is kept", () => {
  it("F-307: page 1 read again cut at a page's limit, and past the budget beside page 2, is said to be left out, not searched in part", async () => {
    const { read } = pages(["z".repeat(70), BIRDS], [0], [0]);
    const search = new PdfSearch(2, read, 100);
    await settled(search, "bird");
    const again = await settled(search, "bird");
    expect(again.matches).toHaveLength(8);
    expect(again.leftOut).toEqual([1]);
    expect(again.pagesCut).toEqual([]);
    expect(again.covered).toBeNull();
    expect(searchNote(again)).toBe(
      "Page 1 is past the text Clawtrate reads of a document, so it isn't searched.",
    );
  });

  it("F-307: a page cut at a page's limit and past the budget on a first search isn't said to be searched in part", async () => {
    const { read } = pages(["z".repeat(70), BIRDS], [], [1]);
    const state = await settled(new PdfSearch(2, read, 100), "bird");
    expect(state.covered).toBe(1);
    expect(state.pagesCut).toEqual([]);
    expect(searchNote(state)).toBe(
      "The search covers pages 1 to 1 of 2: the rest is past the text Clawtrate reads of a document.",
    );
  });

  it("F-307: page 1 read again cut at a page's limit that fits is searched, and said to be searched in part", async () => {
    const { read } = pages(["bird " + "z".repeat(45), BIRDS], [0], [0]);
    const search = new PdfSearch(2, read, 100);
    const first = await settled(search, "bird");
    expect(first.pagesCut).toEqual([]);
    const again = await settled(search, "bird");
    expect(again.matches.map((match) => match.page)).toEqual([0, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(again.leftOut).toEqual([]);
    expect(again.pagesCut).toEqual([1]);
    expect(searchNote(again)).toBe(
      "The search covers the first part of page 1's text, as much as Clawtrate reads of a page.",
    );
  });
});
