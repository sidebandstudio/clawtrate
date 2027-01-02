// Sorting and filtering a table open in the reader (F-631): the three presses of a heading, number
// and text columns, empty cells last, equal rows in the file's order, the filter and its count, a
// table shown only in part, and cells drawn as their text. What a browser does with them (focus,
// Escape, Copy, the pictures) is held by visual/table-sort-filter.visual.spec.ts.

import { MAX_TABLE_ROWS, type ChatFile } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TRAIL_LOG } from "../../../apps/desktop/src/fixture/bot-tables.ts";
import { ArtifactView, contentPhase } from "../src/work/ArtifactReader.tsx";
import { tableOf } from "../src/work/table.ts";
import {
  filterRows,
  isNumberColumn,
  nextSort,
  NO_ROWS,
  rowCount,
  sortRows,
} from "../src/work/table-order.ts";
import { TableView } from "../src/work/TableView.tsx";

const [, ...rows] = tableOf(TRAIL_LOG, ",").rows;
const column = (name: string) => tableOf(TRAIL_LOG, ",").rows[0]!.indexOf(name);
const values = (sorted: string[][], name: string) => sorted.map((row) => row[column(name)]);
const legs = (sorted: string[][]) => values(sorted, "leg");

describe("F-631: sorting by a column", () => {
  it("F-631: a heading's presses go low to high, high to low, then the file's own order", () => {
    const once = nextSort(null, 2);
    expect(once).toEqual({ column: 2, direction: "ascending" });
    const twice = nextSort(once, 2);
    expect(twice).toEqual({ column: 2, direction: "descending" });
    expect(nextSort(twice, 2)).toBeNull();
    // Another column starts low to high.
    expect(nextSort(twice, 3)).toEqual({ column: 3, direction: "ascending" });
    expect(sortRows(rows, null)).toBe(rows);
  });

  it("F-631: a column of numbers sorts as numbers, a negative one first", () => {
    expect(isNumberColumn(rows, column("climb_m"))).toBe(true);
    expect(isNumberColumn(rows, column("km"))).toBe(true);
    const up = sortRows(rows, { column: column("climb_m"), direction: "ascending" });
    expect(values(up, "climb_m")).toEqual([
      "-300",
      "-120",
      "-40",
      "-35",
      "0",
      "10",
      "15",
      "30",
      "120",
      "160",
      "410",
      "",
    ]);
    const down = sortRows(rows, { column: column("km"), direction: "descending" });
    expect(values(down, "km").slice(0, 3)).toEqual(["24.2", "23.0", "21.4"]);
    expect(values(down, "km").at(-1)).toBe("0");
  });

  it("F-631: any other column sorts as text, letter case ignored, digits inside it in number order", () => {
    expect(isNumberColumn(rows, column("leg"))).toBe(false);
    // A column with one cell that is not a number is text, whatever the rest are.
    const mixed = [["3"], ["12"], ["about 5"], ["-1"]];
    expect(isNumberColumn(mixed, 0)).toBe(false);
    expect(sortRows(mixed, { column: 0, direction: "ascending" }).flat()).toEqual([
      "-1",
      "3",
      "12",
      "about 5",
    ]);
    const up = sortRows(rows, { column: column("leg"), direction: "ascending" });
    expect(legs(up)).toEqual([
      "L1",
      "L2",
      "L3",
      "L4",
      "L5",
      "L6",
      "L7",
      "L8",
      "L9",
      "L10",
      "L11",
      "L12",
    ]);
  });

  it("F-631: empty cells go last, low to high and high to low", () => {
    const note = column("note");
    const up = sortRows(rows, { column: note, direction: "ascending" });
    const down = sortRows(rows, { column: note, direction: "descending" });
    for (const sorted of [up, down]) {
      expect(legs(sorted).slice(-3)).toEqual(["L10", "L6", "L9"]);
      expect(
        values(sorted, "note")
          .slice(0, -3)
          .every((cell) => cell !== ""),
      ).toBe(true);
    }
    const climb = sortRows(rows, { column: column("climb_m"), direction: "descending" });
    expect(legs(climb).at(-1)).toBe("L11");
  });

  it("F-631: rows that compare equal keep the file's order, either way", () => {
    const surface = column("surface");
    const up = sortRows(rows, { column: surface, direction: "ascending" });
    // "path", "Path" and "path": one word, case ignored, in the order the file has them.
    expect(up.filter((row) => row[surface]!.toLowerCase() === "path").map((row) => row[0])).toEqual(
      ["L1", "L7", "L12"],
    );
    const down = sortRows(rows, { column: surface, direction: "descending" });
    expect(down.filter((row) => row[surface] === "mud").map((row) => row[0])).toEqual(["L2", "L9"]);
    // The rows themselves are never changed or reordered in place.
    expect(legs(rows)[2]).toBe("L10");
  });
});

describe("#8915: sorting amounts as a sheet shows them", () => {
  const sorted = (cells: string[]) =>
    sortRows(
      cells.map((cell) => [cell]),
      { column: 0, direction: "descending" },
    ).flat();

  it("#8915: a column of amounts sorts by amount, not by the digits before a comma", () => {
    expect(sorted(["1,234", "950", "12,000", "", "-3,100"])).toEqual([
      "12,000",
      "1,234",
      "950",
      "-3,100",
      "",
    ]);
    expect(sorted(["$950.00", "$(1,234.50)", "$12,000.00", "$-", "-$20.00", "$1,234.50"])).toEqual([
      "$12,000.00",
      "$1,234.50",
      "$950.00",
      "$-",
      "-$20.00",
      "$(1,234.50)",
    ]);
    expect(sorted(["1.25%", "10%", "1.5%", "(3.00%)"])).toEqual([
      "10%",
      "1.5%",
      "1.25%",
      "(3.00%)",
    ]);
    expect(sorted(["950.00 USD", "1,234.00 USD"])).toEqual(["1,234.00 USD", "950.00 USD"]);
    expect(sorted(["950.00 €", "1,234.00 €"])).toEqual(["1,234.00 €", "950.00 €"]);
  });

  it("#8915: amounts in different units, dates, versions and ranges stay text", () => {
    for (const cells of [
      ["$5", "€4"],
      ["10%", "0.3"],
      ["9 MB", "1 GB"],
      ["2026-11-30", "2026-12-01"],
      ["1.2.3", "1.10.0"],
      ["1-5", "6-10"],
      ["(5", "6"],
      ["-", ""],
    ])
      expect(
        isNumberColumn(
          cells.map((cell) => [cell]),
          0,
        ),
        cells.join(),
      ).toBe(false);
  });
});

describe("#9013: numbers with a decimal comma", () => {
  const column = (cells: string[]) => cells.map((cell) => [cell]);
  const sorted = (cells: string[]) =>
    sortRows(column(cells), { column: 0, direction: "descending" }).flat();

  it("#9013: a column written with decimal commas sorts by amount", () => {
    expect(sorted(["9,5", "12,25", "", "-3,1"])).toEqual(["12,25", "9,5", "-3,1", ""]);
    expect(sorted(["950,00 €", "1.234,50 €", "12.000,00 €"])).toEqual([
      "12.000,00 €",
      "1.234,50 €",
      "950,00 €",
    ]);
    // A point between thousands is one all down the column, also where a cell has no comma.
    expect(sorted(["1.500", "2,5", "900"])).toEqual(["1.500", "900", "2,5"]);
    expect(sorted(["950,00", "1 234,50", "12\u202f000,00"])).toEqual([
      "12\u202f000,00",
      "1 234,50",
      "950,00",
    ]);
  });

  it("#9013: a filter keeps the column's own reading, and dates and mixed forms stay text", () => {
    const all = column(["1.500", "900", "2,5"]);
    const shown = all.slice(0, 2);
    expect(sortRows(shown, { column: 0, direction: "descending" }, all).flat()).toEqual([
      "1.500",
      "900",
    ]);
    expect(sorted(["1,234", "950"])).toEqual(["1,234", "950"]);
    for (const cells of [
      ["31.12.2026", "1.1.2027"],
      ["1.2.3", "1,5"],
      ["1,5", "2.25"],
      ["1,5 €", "2,5 $"],
      ["1,5", "1 2345"],
    ])
      expect(isNumberColumn(column(cells), 0), cells.join()).toBe(false);
  });
});

describe("F-631: sorting long whole numbers", () => {
  it("F-631: whole numbers too long to hold apart as numbers still sort exactly, both ways", () => {
    const big = [["9007199254740993"], ["9007199254740992"], ["+9007199254740994"], ["-1"]];
    expect(sortRows(big, { column: 0, direction: "ascending" }).flat()).toEqual([
      "-1",
      "9007199254740992",
      "9007199254740993",
      "+9007199254740994",
    ]);
    expect(sortRows(big, { column: 0, direction: "descending" }).flat()).toEqual([
      "+9007199254740994",
      "9007199254740993",
      "9007199254740992",
      "-1",
    ]);
  });
});

describe("F-631: filtering rows", () => {
  it("F-631: keeps the rows with the text in any cell, letter case ignored, as plain text", () => {
    expect(legs(filterRows(rows, "LAKE"))).toEqual(["L1", "L12"]);
    expect(legs(filterRows(rows, "scree"))).toEqual(["L4", "L6"]);
    expect(filterRows(rows, "")).toBe(rows);
    // Nothing typed is a pattern.
    expect(filterRows(rows, ".*")).toEqual([]);
    expect(legs(filterRows(rows, "(c2:"))).toEqual(["L5"]);
    // A word-final sigma is the same letter as any other.
    const greek = [["ΚΟΣ"], ["κος"], ["other"]];
    expect(filterRows(greek, "Σ")).toEqual([["ΚΟΣ"], ["κος"]]);
    expect(filterRows(greek, "κοσ")).toEqual([["ΚΟΣ"], ["κος"]]);
  });

  it("F-631: the count says how many rows of how many, and of a part shown that it is the part", () => {
    expect(rowCount(12, 12, false, false)).toBe("12 rows");
    expect(rowCount(2, 12, true, false)).toBe("2 of 12 rows");
    expect(rowCount(1, 1, false, false)).toBe("1 row");
    expect(rowCount(1_200, 1_340, true, false)).toBe("1,200 of 1,340 rows");
    expect(rowCount(499, 499, false, true)).toBe("499 rows shown");
    expect(rowCount(12, 499, true, true)).toBe("12 of 499 rows shown");
    expect(NO_ROWS).toBe("No rows match");
  });
});

describe("F-631: a table shown only in part", () => {
  const text = [
    "id,reading",
    ...Array.from({ length: MAX_TABLE_ROWS + 99 }, (_, n) => `${n + 1},${(n * 37) % 1000}`),
  ].join("\n");
  const table = tableOf(text, ",");

  it("F-631: sorts and counts only the rows the reader shows", () => {
    const [, ...part] = table.rows;
    expect(part).toHaveLength(MAX_TABLE_ROWS - 1);
    const down = sortRows(part, { column: 0, direction: "descending" });
    // The highest id is the last row drawn, not the file's last.
    expect(down[0]![0]).toBe(String(MAX_TABLE_ROWS - 1));
    const html = renderToStaticMarkup(
      createElement(TableView, { table, name: "readings.csv", partial: true }),
    );
    expect(html).toContain(">499 rows shown<");
  });

  it("F-631: says what it shows over the table, before anything is sorted or filtered", () => {
    const csv: ChatFile = {
      artifactId: "artifact_managed_media_readings",
      name: "readings.csv",
      mimeType: "text/csv",
      sizeBytes: text.length,
    };
    const phase = contentPhase(csv, "text/csv", new TextEncoder().encode(text));
    const html = renderToStaticMarkup(
      createElement(ArtifactView, {
        file: csv,
        bot: "Pip",
        sender: "Pip",
        sentAt: null,
        phase,
        view: "preview",
        onView: () => {},
        wide: false,
        backLabel: "Back to files",
        actionNote: null,
        onBack: () => {},
        onWide: () => {},
        onDownload: () => {},
        onCopy: () => {},
        onRetry: () => {},
        onShowInChat: () => {},
        onCannotDraw: () => {},
      }),
    );
    const line = html.indexOf("This preview shows the first 499 of 599 rows");
    expect(line).toBeGreaterThan(-1);
    expect(line).toBeLessThan(html.indexOf("Filter rows"));
    expect(html).toContain(">499 rows shown<");
  });
});

describe("F-631: a file of a heading alone", () => {
  it("F-631: has no rows to match, so it says nothing of a filter", () => {
    const html = renderToStaticMarkup(
      createElement(TableView, { table: tableOf("leg,km\n", ","), name: "empty.csv" }),
    );
    expect(html).toContain(">0 rows<");
    expect(html).not.toContain(NO_ROWS);
    expect(html).not.toContain("Clear filter");
  });
});

describe("F-631: every cell is drawn as its text", () => {
  it("F-631: markup, a formula and an address are text: no element, no sum, no link", () => {
    const html = renderToStaticMarkup(
      createElement(TableView, { table: tableOf(TRAIL_LOG, ","), name: "trail-log.csv" }),
    );
    expect(html).toContain(">&lt;b&gt;loose&lt;/b&gt; at the end</td>");
    expect(html).not.toContain("<b>");
    expect(html).toContain(">=SUM(C2:C6)</td>");
    expect(html).toContain(">https://maps.example/descent</td>");
    expect(html).not.toContain("<a");
    expect(html).toContain(">12 rows<");
  });
});

describe("#9427: a column of amounts where some are said to be missing", () => {
  const highestFirst = (missing: string) => {
    const csv = `Roofer,Quote\nAda,$950\nBo,"$12,000"\nCy,${missing}\nDi,"$1,234"\n`;
    const [, ...rows] = tableOf(csv, ",").rows;
    return sortRows(rows, { column: 1, direction: "descending" }).map((row) => row[1]);
  };
  it.each(["", "N/A", "n/a", "—", "–", "none"])(
    "#9427: with %j for the missing one, the highest comes first and it comes last",
    (missing) => {
      expect(highestFirst(missing)).toEqual(["$12,000", "$1,234", "$950", missing]);
    },
  );
  it("#9427: a dash is still zero, and such a word in a column of text is a word", () => {
    expect(highestFirst("-")).toEqual(["$12,000", "$1,234", "$950", "-"]);
    const words = [["Pine"], ["none"], ["Ash"]];
    expect(sortRows(words, { column: 0, direction: "ascending" })).toEqual([
      ["Ash"],
      ["none"],
      ["Pine"],
    ]);
  });
});

it("#9396: the filter finds a cell with either kind of apostrophe and dash, and accents written apart", () => {
  const cells = [
    ["McDonald’s", "2024–2025"],
    ["Cafe\u0301", "2026"],
  ];
  expect(filterRows(cells, "mcdonald's")).toEqual([cells[0]]);
  expect(filterRows(cells, "2024-2025")).toEqual([cells[0]]);
  expect(filterRows(cells, "caf\u00e9")).toEqual([cells[1]]);
});
