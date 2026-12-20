// Asking about a file (#3864): the place an answer names, in the one file it can be; the range a
// table opens with, the row an answer named or the cells kept for it; and the cells kept with the
// file's place, for its content and its gateway only. The table and the names are made up.

import { describe, expect, it } from "vitest";
import { citedPlace, CITED_WORDS } from "../src/work/cited-place.ts";
import {
  keepCells,
  keepPlace,
  keepRead,
  keptCells,
  type PlaceWhere,
} from "../src/work/read-places.ts";
import { openingRange } from "../src/work/TableView.tsx";
import type { CellRange } from "../src/work/table-copy.ts";

const asked = (title: string, where = "row 4") =>
  `> Quoting "${title}", ${where}:\n> item\tcost\n> Cheese\t7\n\nWhich row costs most?`;

describe("the place an answer names", () => {
  it("is a row of the table the question quoted", () => {
    expect(citedPlace("Row 4 is the dearest.", asked("stall.csv"), ["stall.csv"])).toEqual({
      name: "stall.csv",
      at: { row: 4 },
    });
    expect(citedPlace("See rows 3–4.", asked("stall.tsv"), [])).toEqual({
      name: "stall.tsv",
      at: { row: 3 },
    });
  });

  it("is a page of a PDF the answer names, handed over here", () => {
    expect(citedPlace("It's on page 2 of notes.pdf.", "What changed?", ["notes.pdf"])).toEqual({
      name: "notes.pdf",
      at: { page: 2 },
    });
  });

  it("is none without a row or a page, for a kind without one, or where two files could be meant", () => {
    expect(citedPlace("The cheese is dearest.", asked("stall.csv"), ["stall.csv"])).toBeNull();
    expect(citedPlace("Row 4 is it.", asked("notes.pdf", "page 1"), ["notes.pdf"])).toBeNull();
    expect(citedPlace("Page 2 has it.", asked("stall.csv"), ["stall.csv"])).toBeNull();
    expect(citedPlace("Row 0 is the heading.", asked("stall.csv"), [])).toBeNull();
    expect(citedPlace("Row 4 of costs.csv.", asked("stall.csv"), ["costs.csv"])).toBeNull();
    expect(citedPlace("Row 4.", "No quote here.", ["stall.csv"])).toBeNull();
  });

  it("is said in few words", () => {
    expect(CITED_WORDS.open({ row: 4 })).toBe("Open at row 4");
    expect(CITED_WORDS.open({ page: 2 })).toBe("Open at page 2");
    expect(CITED_WORDS.openName("stall.csv", { row: 4 })).toBe("Open stall.csv at row 4");
    expect(CITED_WORDS.notHere("stall.csv")).toBe("stall.csv is no longer in this conversation.");
    expect(CITED_WORDS.gone("stall.csv")).toBe("stall.csv is gone.");
  });
});

const range = (top: number, left: number, bottom: number, right: number): CellRange => ({
  anchor: { row: top, column: left },
  focus: { row: bottom, column: right },
});

describe("the range a table opens with", () => {
  it("is the row an answer named, whole, the heading being row 1", () => {
    expect(openingRange({ kept: null, at: 4 }, null, 5, 3)).toEqual(range(2, 0, 2, 2));
    // A row the table doesn't have, or the heading: none.
    expect(openingRange({ kept: null, at: 9 }, null, 5, 3)).toBeNull();
    expect(openingRange({ kept: null, at: 1 }, null, 5, 3)).toBeNull();
  });

  it("is else the cells kept for it, on the same sheet and within its rows", () => {
    const kept = { sheet: null, range: range(1, 0, 2, 1) };
    expect(openingRange({ kept, at: null }, null, 5, 3)).toEqual(kept.range);
    expect(openingRange({ kept, at: null }, "Costs", 5, 3)).toBeNull();
    expect(openingRange({ kept, at: null }, null, 2, 3)).toBeNull();
    expect(openingRange({ kept, at: null }, null, 5, 1)).toBeNull();
    expect(openingRange(null, null, 5, 3)).toBeNull();
  });
});

describe("the cells kept with a file's place", () => {
  const gateway = { target: 1, gatewayId: "gateway-a" };
  const where: PlaceWhere = { gateway, taskKey: "agent:lupin:stall", fileKey: "artifact:m:1" };
  const cells = { sheet: null, range: range(2, 0, 2, 2) };

  it("are kept for the content they were selected in, and forgotten with null", () => {
    keepPlace(where, { version: "v1", view: "preview", top: null });
    keepCells(where, "v1", cells);
    expect(keptCells(where, "v1")).toEqual(cells);
    expect(keptCells(where, "v2")).toBeNull();
    keepCells(where, "v2", { sheet: null, range: range(0, 0, 0, 0) });
    expect(keptCells(where, "v1")).toEqual(cells);
    keepCells(where, "v1", null);
    expect(keptCells(where, "v1")).toBeNull();
  });

  it("stay when the reader keeps its place again, and go with another gateway", () => {
    keepPlace(where, { version: "v1", view: "preview", top: null });
    keepCells(where, "v1", cells);
    keepRead(where, { version: "v1", view: "preview", top: { at: 3, within: 0 } });
    expect(keptCells(where, "v1")).toEqual(cells);
    const other = { ...where, gateway: { target: 1, gatewayId: "gateway-b" } };
    expect(keptCells(other, "v1")).toBeNull();
    expect(keptCells(where, "v1")).toBeNull();
  });
});
