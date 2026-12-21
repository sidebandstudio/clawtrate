// Asking about a file (#3864): a table's selected cells kept by the file's own rows and columns,
// never by where they are shown, so the same cells come back under any order or filter; and the
// cells kept with the file's place, for its content and its gateway only. The table is made up.

import { describe, expect, it } from "vitest";
import {
  keepCells,
  keepPlace,
  keepRead,
  keptCells,
  type KeptCells,
  type PlaceWhere,
} from "../src/work/read-places.ts";
import { keptOf, openingRange, shownOrder } from "../src/work/TableView.tsx";
import type { CellRange } from "../src/work/table-copy.ts";

/** Under its heading: Blanket, Bread, Cheese, Apples, Juice; who brings each, and its cost. */
const BODY = [
  ["Blanket", "Mo", "0"],
  ["Bread", "Kit", "4"],
  ["Cheese", "Mo", "7"],
  ["Apples", "Ren", "3"],
  ["Juice", "Kit", "5"],
];
const BY_ITEM = { column: 0, direction: "ascending" } as const;
const range = (top: number, left: number, bottom: number, right: number): CellRange => ({
  anchor: { row: top, column: left },
  focus: { row: bottom, column: right },
});

describe("the cells of a range, by the file's rows", () => {
  it("are the file's rows the range covers, whatever the order shown", () => {
    const sorted = shownOrder(BODY, "", BY_ITEM);
    expect(sorted).toEqual([3, 0, 1, 2, 4]);
    // Apples, first when sorted by item, is the file's fourth row under the heading.
    expect(keptOf(range(0, 0, 0, 2), sorted, { sort: BY_ITEM, query: "" })).toEqual({
      sort: BY_ITEM,
      query: "",
      anchor: { row: 3, column: 0 },
      focus: { row: 3, column: 2 },
    });
    const filtered = shownOrder(BODY, "Kit", null);
    expect(filtered).toEqual([1, 4]);
    expect(keptOf(range(1, 0, 1, 1), filtered, { sort: null, query: "Kit" })).toMatchObject({
      anchor: { row: 4, column: 0 },
      focus: { row: 4, column: 1 },
    });
  });

  it("come back on the same file rows, wherever they are shown now", () => {
    const apples = { anchor: { row: 3, column: 0 }, focus: { row: 3, column: 2 } };
    expect(openingRange(apples, shownOrder(BODY, "", BY_ITEM), 3)).toEqual(range(0, 0, 0, 2));
    expect(openingRange(apples, shownOrder(BODY, "", null), 3)).toEqual(range(3, 0, 3, 2));
    // A range that runs from Bread down to Cheese, kept the way it was made.
    const down = { anchor: { row: 2, column: 1 }, focus: { row: 1, column: 0 } };
    expect(openingRange(down, shownOrder(BODY, "", null), 3)).toEqual({
      anchor: { row: 2, column: 1 },
      focus: { row: 1, column: 0 },
    });
  });

  it("come back as none when a row is no longer shown, or a column no longer there", () => {
    const apples = { anchor: { row: 3, column: 0 }, focus: { row: 3, column: 2 } };
    expect(openingRange(apples, shownOrder(BODY, "Kit", null), 3)).toBeNull();
    expect(openingRange(apples, shownOrder(BODY, "", null), 2)).toBeNull();
    expect(openingRange(null, shownOrder(BODY, "", null), 3)).toBeNull();
  });
});

describe("the cells kept with a file's place", () => {
  const gateway = { target: 1, gatewayId: "gateway-a" };
  const where: PlaceWhere = { gateway, taskKey: "agent:lupin:stall", fileKey: "artifact:m:1" };
  const cells: KeptCells = {
    anchor: { row: 2, column: 0 },
    focus: { row: 2, column: 2 },
    sort: null,
    query: "",
  };

  it("are kept for the content they were selected in, and forgotten with null", () => {
    keepPlace(where, { version: "v1", view: "preview", top: null });
    keepCells(where, "v1", null, cells);
    expect(keptCells(where, "v1", null)).toEqual(cells);
    expect(keptCells(where, "v2", null)).toBeNull();
    keepCells(where, "v2", null, { ...cells, anchor: { row: 0, column: 0 } });
    expect(keptCells(where, "v1", null)).toEqual(cells);
    keepCells(where, "v1", null, null);
    expect(keptCells(where, "v1", null)).toBeNull();
  });

  it("are kept for each sheet of a workbook on its own", () => {
    keepPlace(where, { version: "v1", view: "preview", top: null });
    keepCells(where, "v1", "Hours", cells);
    keepCells(where, "v1", "Costs", null);
    expect(keptCells(where, "v1", "Hours")).toEqual(cells);
    expect(keptCells(where, "v1", "Costs")).toBeNull();
    expect(keptCells(where, "v1", null)).toBeNull();
  });

  it("#3864: are kept for a sheet of any name, one named after an object's own keys included", () => {
    keepPlace(where, { version: "v1", view: "preview", top: null });
    for (const sheet of ["constructor", "__proto__", "toString", "hasOwnProperty"])
      expect(keptCells(where, "v1", sheet)).toBeNull();
    keepCells(where, "v1", "Costs", cells);
    keepCells(where, "v1", "__proto__", { ...cells, query: "proto" });
    keepCells(where, "v1", "constructor", { ...cells, query: "made" });
    expect(keptCells(where, "v1", "__proto__")).toEqual({ ...cells, query: "proto" });
    expect(keptCells(where, "v1", "constructor")).toEqual({ ...cells, query: "made" });
    expect(keptCells(where, "v1", "toString")).toBeNull();
    expect(keptCells(where, "v1", "Costs")).toEqual(cells);
    keepCells(where, "v1", "__proto__", null);
    keepCells(where, "v1", "constructor", null);
    expect(keptCells(where, "v1", "__proto__")).toBeNull();
    expect(keptCells(where, "v1", "constructor")).toBeNull();
    expect(keptCells(where, "v1", "Costs")).toEqual(cells);
  });

  it("stay when the reader keeps its place again, and go with another gateway", () => {
    keepPlace(where, { version: "v1", view: "preview", top: null });
    keepCells(where, "v1", null, cells);
    keepRead(where, { version: "v1", view: "preview", top: { at: 3, within: 0 } });
    expect(keptCells(where, "v1", null)).toEqual(cells);
    const other = { ...where, gateway: { target: 1, gatewayId: "gateway-b" } };
    expect(keptCells(other, "v1", null)).toBeNull();
    expect(keptCells(where, "v1", null)).toBeNull();
  });
});
