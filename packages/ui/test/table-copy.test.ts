// Copying from a table open in the reader (F-636): a range as tab-separated text in the order and
// with the rows shown, the quoting that brings a cell back whole, a formula-like cell as it stands,
// the Markdown table's escapes, a partial table's rows only, and the bound. What a browser does
// (dragging, keys, the clipboard, the pictures) is held by visual/table-copy-cells.visual.spec.ts.

import { MAX_COPY_CELLS, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS } from "@clawtrate/core";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TRAIL_LOG } from "../../../apps/desktop/src/fixture/bot-tables.ts";
import { tableOf } from "../src/work/table.ts";
import {
  copyIsPart,
  inRange,
  markdownField,
  markdownTable,
  rangeText,
  rangeWords,
  TOO_MANY_CELLS,
  tooManyCells,
  tsvField,
} from "../src/work/table-copy.ts";
import { filterRows, sortRows } from "../src/work/table-order.ts";
import { TableView } from "../src/work/TableView.tsx";

const [head, ...rows] = tableOf(TRAIL_LOG, ",").rows;
const column = (name: string) => head!.indexOf(name);

describe("F-636: a range of cells", () => {
  it("F-636: a range is the rectangle between its two cells, whichever way it was drawn", () => {
    const range = { anchor: { row: 3, column: 2 }, focus: { row: 1, column: 0 } };
    expect(inRange(range, 1, 0)).toBe(true);
    expect(inRange(range, 2, 1)).toBe(true);
    expect(inRange(range, 3, 2)).toBe(true);
    expect(inRange(range, 0, 0)).toBe(false);
    expect(inRange(range, 2, 3)).toBe(false);
    expect(inRange(range, 4, 1)).toBe(false);
    expect(inRange(null, 0, 0)).toBe(false);
    expect(rangeWords(range)).toBe("3 rows, 3 columns");
    expect(rangeWords({ anchor: { row: 0, column: 0 }, focus: { row: 0, column: 0 } })).toBe(
      "1 row, 1 column",
    );
  });

  it("F-636: copies as tab-separated text, a line a row, in the order shown when sorted", () => {
    const sorted = sortRows(rows, { column: column("climb_m"), direction: "ascending" });
    const range = { anchor: { row: 0, column: 0 }, focus: { row: 2, column: 3 } };
    expect(rangeText(sorted, range)).toBe(
      ["L7\tLong descent\t13.8\t-300", "L6\tScree\t9.0\t-120", "L8\tCreek\t16.1\t-40"].join("\n"),
    );
  });

  it("F-636: copies only the rows a filter left, in their order", () => {
    const left = filterRows(rows, "lake");
    const range = { anchor: { row: 1, column: 1 }, focus: { row: 0, column: 0 } };
    expect(rangeText(left, range)).toBe("L1\tLake car park\nL12\tLake car park");
  });

  it("F-636: a cell with a tab, a line break or a quote is quoted, and pastes back into the same cells", () => {
    const awkward = [
      ["one\ttab", 'say "hi"', "two\nlines"],
      ["plain", "", "back\r\nslash \\"],
    ];
    expect(tsvField("plain")).toBe("plain");
    expect(tsvField('say "hi"')).toBe('"say ""hi"""');
    const copied = rangeText(awkward, {
      anchor: { row: 0, column: 0 },
      focus: { row: 1, column: 2 },
    });
    // Read back as a spreadsheet reads pasted tab-separated text.
    expect(tableOf(copied, "\t").rows).toEqual(awkward);
  });

  it('#1514: copying a single column quotes empty cells as "" so each keeps its row', () => {
    const down = (cells: string[][]) => ({
      anchor: { row: 0, column: 0 },
      focus: { row: cells.length - 1, column: 0 },
    });
    // Alone, first, between, last and every one; a cell holding two quotes stays apart from an
    // empty one.
    const cases: [string[], string][] = [
      [[""], '""'],
      [["", "b"], '""\nb'],
      [["a", "", "b"], 'a\n""\nb'],
      [["a", ""], 'a\n""'],
      [["", ""], '""\n""'],
      [['""', ""], '""""""\n""'],
    ];
    for (const [values, text] of cases) {
      const cells = values.map((cell) => [cell]);
      const copied = rangeText(cells, down(cells));
      expect(copied).toBe(text);
      // A row for each cell, none lost.
      expect(tableOf(copied, "\t").rows).toEqual(cells);
    }
    // In the order shown: sorted high to low, the empty cell last.
    const climb = column("climb_m");
    const sorted = sortRows(rows, { column: climb, direction: "descending" });
    expect(
      rangeText(sorted, { anchor: { row: 9, column: climb }, focus: { row: 11, column: climb } }),
    ).toBe('-120\n-300\n""');
    const note = column("note");
    expect(
      rangeText(rows, { anchor: { row: 3, column: note }, focus: { row: 1, column: note } }),
    ).toBe('Muddy after rain\n""\nBest view');
  });

  it("#1514: empty cells beside others and columns without empty cells copy unchanged", () => {
    const cells = [
      ["a", ""],
      ["", "b"],
      ["", ""],
    ];
    const copied = rangeText(cells, {
      anchor: { row: 0, column: 0 },
      focus: { row: 2, column: 1 },
    });
    expect(copied).toBe("a\t\n\tb\n\t");
    expect(tableOf(copied, "\t").rows).toEqual(cells);
    expect(
      rangeText([["a"], ["b"]], { anchor: { row: 0, column: 0 }, focus: { row: 1, column: 0 } }),
    ).toBe("a\nb");
  });

  it("F-636: a cell is copied as it stands: a formula is not worked out, spaces are kept", () => {
    const cells = [["=SUM(C2:C6)", "+1", "-2", "@here", "  spaced  "]];
    expect(rangeText(cells, { anchor: { row: 0, column: 0 }, focus: { row: 0, column: 4 } })).toBe(
      "=SUM(C2:C6)\t+1\t-2\t@here\t  spaced  ",
    );
    const formula = rows.find((row) => row[column("note")]!.startsWith("="))!;
    expect(tsvField(formula[column("note")]!)).toBe("=SUM(C2:C6)");
  });
});

describe("F-636: the whole table as a Markdown table", () => {
  it("F-636: the heading and the rows shown, a pipe escaped and a line break as <br>", () => {
    expect(markdownField("a|b")).toBe("a\\|b");
    expect(markdownField("one\ntwo\r\nthree")).toBe("one<br>two<br>three");
    expect(markdownField("<b>loose</b>")).toBe("<b>loose</b>");
    expect(
      markdownTable(
        ["leg", "note"],
        [
          ["L1", "a | b"],
          ["L2", "two\nlines"],
        ],
      ),
    ).toBe(
      ["| leg | note |", "| --- | --- |", "| L1 | a \\| b |", "| L2 | two<br>lines |"].join("\n"),
    );
  });

  it("#1514: a backslash in a cell, before a pipe or anywhere else, comes back as it was", () => {
    const cells = [
      "a\\|b",
      "a\\\\|b",
      "D:\\_archive\\.old",
      "100\\%",
      "ends\\",
      "ends\\\\",
      "\\d+",
    ];
    const [table] = fromMarkdown(
      markdownTable(
        ["note", "after"],
        cells.map((cell) => [cell, "x"]),
      ),
      { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] },
    ).children;
    if (table?.type !== "table") throw new Error("not a table");
    expect(
      table.children
        .slice(1)
        .map((row) =>
          row.children.map((each) =>
            each.children.map((part) => ("value" in part ? part.value : part.type)).join(""),
          ),
        ),
    ).toEqual(cells.map((cell) => [cell, "x"]));
    // Before a line break too, whose <br> it would otherwise turn into text.
    expect(markdownField("one\\\ntwo")).toBe("one\\\\<br>two");
  });

  it("F-636: of a filtered table, only the rows left, in the order shown", () => {
    const left = sortRows(filterRows(rows, "rock"), {
      column: column("km"),
      direction: "descending",
    });
    const lines = markdownTable(head!, left).split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[2]).toMatch(/^\| L5 \| Summit \|/);
    expect(lines[3]).toMatch(/^\| L3 \| Ridge top \|/);
  });

  it("F-636: of a table shown in part, only the rows drawn", () => {
    const text = [
      "id,reading",
      ...Array.from({ length: MAX_TABLE_ROWS + 99 }, (_, n) => `${n + 1},${n}`),
    ].join("\n");
    const [first, ...part] = tableOf(text, ",").rows;
    const lines = markdownTable(first!, part).split("\n");
    expect(lines).toHaveLength(MAX_TABLE_ROWS + 1);
    expect(lines.at(-1)).toBe(`| ${MAX_TABLE_ROWS - 1} | ${MAX_TABLE_ROWS - 2} |`);
  });
});

describe("F-636: a copy of part of the file says so", () => {
  it("F-636: cut by rows or by columns alone, a copy is of part of the file", () => {
    const wide = tableOf(
      Array.from({ length: 3 }, () =>
        Array.from({ length: MAX_TABLE_COLUMNS + 1 }, (_, at) => `c${at}`).join(","),
      ).join("\n"),
      ",",
    );
    expect(wide.columns).toBe(MAX_TABLE_COLUMNS);
    expect(copyIsPart(wide, false)).toBe(true);
    const whole = tableOf(TRAIL_LOG, ",");
    expect(copyIsPart(whole, false)).toBe(false);
    expect(copyIsPart(whole, true)).toBe(true);
  });
});

describe("F-636: the bound on a copy", () => {
  it("F-636: at most 50,000 cells; past them nothing is copied and one line says so", () => {
    expect(MAX_COPY_CELLS).toBe(50_000);
    expect(tooManyCells(1_000, 50)).toBe(false);
    expect(tooManyCells(1_001, 50)).toBe(true);
    expect(TOO_MANY_CELLS).toBe("Too many cells to copy: at most 50,000");
    // Every table the reader draws fits in one copy, its heading included.
    expect(tooManyCells(MAX_TABLE_ROWS, MAX_TABLE_COLUMNS)).toBe(false);
  });
});

describe("F-636: the table is a grid", () => {
  it("F-636: a grid of selectable cells with one tab stop, and Copy table beside the filter", () => {
    const html = renderToStaticMarkup(
      createElement(TableView, {
        table: tableOf(TRAIL_LOG, ","),
        name: "trail-log.csv",
        text: TRAIL_LOG,
      }),
    );
    expect(html).toContain('role="grid" aria-multiselectable="true"');
    expect(html.match(/role="gridcell"/g)).toHaveLength(12 * 6);
    // Every cell is selectable and none is selected (the Table and Chart tabs aside).
    expect(html.match(/data-cell="[^"]*" aria-selected="false"/g)).toHaveLength(12 * 6);
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    // Copy table is named by its words, beside Table and Chart, never an icon alone.
    expect(html).toMatch(
      /<div class="table-tools"><div class="seg table-seen".*<button type="button" class="button" data-size="sm" aria-haspopup="menu" aria-expanded="false"><svg[^]*?<\/svg>Copy table<\/button>/,
    );
    expect(html).not.toContain('aria-label="Copy table"');
    // No range yet: no Copy cells.
    expect(html).not.toContain("Copy cells");
  });
});
