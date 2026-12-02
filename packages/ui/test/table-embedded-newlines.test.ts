// A line end inside a quoted cell of a table file, as Copy cells gives it (F-636, #1514): a cell's
// `\r\n` is kept, from a CSV and a TSV, while the copy's rows still end at `\n`; a `\r` alone stays
// the `\n` a cell draws as a break. The preview's bounds hold inside a quoted cell too: only the
// part the preview draws is read, and Source still numbers the file's lines. A sort (F-631) and a
// chart's label (F-640) take a cell's `\r\n` as the `\n` it is drawn as, and keep the cell as it
// came. What the browser draws and writes to the clipboard is held by
// visual/table-embedded-newlines.visual.spec.ts. Made-up content only.

import {
  MAX_CHART_LABEL_CHARS,
  MAX_PREVIEW_CHARS,
  MAX_PREVIEW_LINES,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  type ChatFile,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ArtifactView, contentPhase, type ArtifactPhase } from "../src/work/ArtifactReader.tsx";
import { ARTIFACT_WORDS } from "../src/work/artifact.ts";
import { chartData, columnKinds } from "../src/work/chart.ts";
import { markdownTable, rangeText } from "../src/work/table-copy.ts";
import { sortRows } from "../src/work/table-order.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const file = (name: string, mimeType: string): ChatFile => ({
  artifactId: `artifact_managed_media_${name}`,
  name,
  mimeType,
  sizeBytes: 861,
});

const KINDS = [
  { file: file("trail-notes.csv", "text/csv"), delimiter: "," },
  { file: file("trail-notes.tsv", "text/tab-separated-values"), delimiter: "\t" },
] as const;

function render(phase: ArtifactPhase, f: ChatFile, view: "preview" | "source") {
  return renderToStaticMarkup(
    createElement(ArtifactView, {
      file: f,
      bot: "Pip",
      sentAt: null,
      phase,
      view,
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
}

/** The text a person reads in `html`, tags gone and entities read. */
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

/** The phase a file's text opens in, as a table. */
function opened(f: ChatFile, text: string) {
  const phase = contentPhase(f, f.mimeType, bytes(text));
  if (phase.status !== "content" || phase.table === null) throw new Error("not a table");
  return { phase, table: phase.table, preview: phase.preview! };
}

/** What Copy cells gives for every cell under the heading, as the table shows them unsorted. */
const copyAll = (rows: string[][]) =>
  rangeText(rows.slice(1), {
    anchor: { row: 0, column: 0 },
    focus: { row: rows.length - 2, column: rows[0]!.length - 1 },
  });

describe("F-636: a line end inside a quoted cell, copied (#1514)", () => {
  for (const { file: f, delimiter: d } of KINDS) {
    it(`F-636: ${f.name}: a cell's \\r\\n is copied as it came, a cell's \\n as it came, and the rows end at \\n`, () => {
      const text = [
        ["leg", "place", "note"],
        ["L1", "Lake car park", '"Gate shut\r\nUse the stile"'],
        ["L2", "Ridge", '"Path wet\nTake poles"'],
        ["L3", "Scree", "plain"],
      ]
        .map((row) => row.join(d))
        .join("\r\n");
      const { phase, table } = opened(f, `${text}\r\n`);
      expect(table.rows).toEqual([
        ["leg", "place", "note"],
        ["L1", "Lake car park", "Gate shut\r\nUse the stile"],
        ["L2", "Ridge", "Path wet\nTake poles"],
        ["L3", "Scree", "plain"],
      ]);
      expect(copyAll(table.rows)).toBe(
        'L1\tLake car park\t"Gate shut\r\nUse the stile"\nL2\tRidge\t"Path wet\nTake poles"\nL3\tScree\tplain',
      );
      // The cell is drawn as it is read; a Markdown copy and Copy as CSV are as they were.
      expect(render(phase, f, "preview")).toContain(">Gate shut\r\nUse the stile</td>");
      expect(markdownTable(table.rows[0]!, table.rows.slice(1, 2))).toBe(
        "| leg | place | note |\n| --- | --- | --- |\n| L1 | Lake car park | Gate shut<br>Use the stile |",
      );
      expect(phase.text).toBe(`${text}\r\n`);
    });
  }

  it("F-636: a \\r alone in a cell stays the \\n it is drawn as, as before; records split at a \\r alone too", () => {
    for (const { file: f, delimiter: d } of KINDS) {
      const { table } = opened(f, `leg${d}note\rL1${d}"Gate shut\rUse the stile"\r`);
      expect(table.rows).toEqual([
        ["leg", "note"],
        ["L1", "Gate shut\nUse the stile"],
      ]);
      expect(copyAll(table.rows)).toBe('L1\t"Gate shut\nUse the stile"');
    }
  });

  it("F-636: Source still shows the file's lines as `\\n`, numbered as the file has them", () => {
    const f = KINDS[0].file;
    const text = 'leg,note\r\nL1,"Gate shut\r\nUse the stile"\r\nL2,"one\rtwo"\r\n';
    const { phase, preview } = opened(f, text);
    expect(preview).toEqual({
      text: 'leg,note\nL1,"Gate shut\nUse the stile"\nL2,"one\ntwo"\n',
      cut: null,
    });
    expect(render(phase, f, "source").match(/class="code-line"/g)).toHaveLength(5);
  });
});

describe("F-636: the preview's bounds hold inside a quoted cell (#1514)", () => {
  for (const { file: f, delimiter: d } of KINDS) {
    it(`F-636: ${f.name}: cut by lines inside a quoted cell, the cell keeps its \\r\\n up to the cut and the sentence says so`, () => {
      const steps = Array.from({ length: 6_000 }, (_, at) => `step ${at + 1}`);
      const text = `leg${d}note\r\nL1${d}"${steps.join("\r\n")}"\r\nL2${d}after\r\n`;
      const { phase, table, preview } = opened(f, text);
      expect(preview.cut).toEqual({ by: "lines", shown: MAX_PREVIEW_LINES, total: 6_002 });
      // The cut falls after line 5,000's end, inside the quote: nothing past it is read.
      expect(table.rows).toEqual([
        ["leg", "note"],
        ["L1", `${steps.slice(0, MAX_PREVIEW_LINES - 1).join("\r\n")}\r\n`],
      ]);
      expect(words(render(phase, f, "preview"))).toContain(
        "This preview shows the first 1 rows, the most it shows; Download and Copy give the whole file.",
      );
      expect(phase.text).toBe(text);
    });

    it(`F-636: ${f.name}: cut by characters inside a quoted cell, the cell keeps its \\r\\n and ends at the bound`, () => {
      const head = `leg${d}note\r\nL1${d}"`;
      const line = "x".repeat(98);
      const text = `${head}${Array.from({ length: 3_000 }, () => line).join("\r\n")}"\r\n`;
      const { table, preview } = opened(f, text);
      expect(preview.cut).toEqual({ by: "chars", shown: MAX_PREVIEW_CHARS, total: text.length });
      const cell = table.rows[1]![1]!;
      expect(cell).toBe(text.slice(head.length, MAX_PREVIEW_CHARS));
      expect(cell).toContain(`${line}\r\n${line}`);
      expect(cell).not.toMatch(/\r(?!\n)|(?<!\r)\n/);
    });

    it(`F-636: ${f.name}: a cut between a cell's \\r and \\n leaves the \\n a cell draws, as before`, () => {
      const head = `leg${d}note\r\nL1${d}"`;
      const fill = "y".repeat(MAX_PREVIEW_CHARS - 1 - head.length);
      const { table, preview } = opened(f, `${head}${fill}\r\ntail"\r\n`);
      expect(preview.cut?.by).toBe("chars");
      expect(table.rows[1]![1]).toBe(`${fill}\n`);
    });

    it(`F-636: ${f.name}: rows and columns past the bounds are counted, not kept; the kept cells keep their \\r\\n`, () => {
      const row = (at: number) =>
        Array.from({ length: MAX_TABLE_COLUMNS + 10 }, (_, column) =>
          column === 1 ? `"r${at}\r\nnext"` : `c${column}`,
        ).join(d);
      const text = Array.from({ length: MAX_TABLE_ROWS + 100 }, (_, at) => row(at)).join("\r\n");
      const { table, preview } = opened(f, text);
      expect(preview.cut).toBeNull();
      expect(table.rows).toHaveLength(MAX_TABLE_ROWS);
      expect(table.rows.every((cells) => cells.length === MAX_TABLE_COLUMNS)).toBe(true);
      expect(table.totalRows).toBe(MAX_TABLE_ROWS + 100);
      expect(table.widest).toBe(MAX_TABLE_COLUMNS + 10);
      expect(table.rows.map((cells) => cells[1])).toEqual(
        Array.from({ length: MAX_TABLE_ROWS }, (_, at) => `r${at}\r\nnext`),
      );
      expect(ARTIFACT_WORDS.tableCut(table, preview.cut)).toBe(
        "This preview shows the first 499 of 599 rows and 50 of 60 columns, the most it shows; Download and Copy give the whole file.",
      );
    });
  }
});

describe("F-631: a cell's line ends don't move it in a sort (#1514)", () => {
  /** The rows under the heading of `rows`, by their leg, in the order `sort` gives. */
  const legs = (rows: string[][], column: number, direction: "ascending" | "descending") =>
    sortRows(rows, { column, direction }).map((row) => row[0]);

  for (const { file: f, delimiter: d } of KINDS) {
    it(`F-631: ${f.name}: a cell's \\r\\n sorts as its \\n does, both ways, and the sorted rows still copy it`, () => {
      const text = [
        ["leg", "note"],
        ["L1", '"Gate shut\r\nA"'],
        ["L2", '"Gate shut\nZ"'],
        ["L3", '"Gate shut\r\nM"'],
      ]
        .map((row) => row.join(d))
        .join("\r\n");
      const [, ...rows] = opened(f, text).table.rows;
      expect(legs(rows, 1, "ascending")).toEqual(["L1", "L3", "L2"]);
      expect(legs(rows, 1, "descending")).toEqual(["L2", "L3", "L1"]);
      const sorted = sortRows(rows, { column: 1, direction: "ascending" });
      expect(
        rangeText(sorted, { anchor: { row: 0, column: 0 }, focus: { row: 2, column: 1 } }),
      ).toBe('L1\t"Gate shut\r\nA"\nL3\t"Gate shut\r\nM"\nL2\t"Gate shut\nZ"');
    });
  }

  it("F-631: cells that differ only by \\r\\n and \\n are equal, so they keep the file's order both ways", () => {
    const text = 'leg,note\r\nL1,"Gate shut\r\nA"\r\nL2,"Gate shut\nA"\r\nL3,"Gate shut\r\nA"\r\n';
    const [, ...rows] = opened(KINDS[0].file, text).table.rows;
    expect(legs(rows, 1, "ascending")).toEqual(["L1", "L2", "L3"]);
    expect(legs(rows, 1, "descending")).toEqual(["L1", "L2", "L3"]);
    expect(rows.map((row) => row[1])).toEqual(["Gate shut\r\nA", "Gate shut\nA", "Gate shut\r\nA"]);
  });

  it("F-631: numbers sort as numbers and a cell of only a line end is empty and last, as before", () => {
    const text = 'leg,km\r\nL1,10\r\nL2,"\r\n"\r\nL3,9\r\nL4,\r\nL5,2\r\n';
    const [, ...rows] = opened(KINDS[0].file, text).table.rows;
    expect(legs(rows, 1, "ascending")).toEqual(["L5", "L3", "L1", "L2", "L4"]);
    expect(legs(rows, 1, "descending")).toEqual(["L1", "L3", "L5", "L2", "L4"]);
  });
});

describe("F-640: a chart's label is kept short by its line ends as drawn (#1514)", () => {
  /** The bar chart of a one-row CSV whose label cell is `label`, by that label. */
  function chartOf(label: string) {
    const [head, ...rows] = opened(KINDS[0].file, `name,value\r\n"${label}",3\r\n`).table.rows;
    return chartData(head!, rows, columnKinds(rows, 2), { kind: "bars", x: 0, values: [1] })
      .rows[0]!;
  }
  const dangling = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

  it("F-640: a label that fits with \\n fits with \\r\\n, whole at the bound; one past it is cut where its \\n form is", () => {
    const fits = `${"i".repeat(59)}\r\ni\u{1F600}Z`;
    const drawn = fits.replace("\r\n", "\n");
    expect(drawn).toHaveLength(MAX_CHART_LABEL_CHARS);
    const row = chartOf(fits);
    expect(row.label).toBe(drawn);
    expect(row.label).not.toMatch(dangling);
    expect(row.whole).toBe(fits);
    const over = `${"i".repeat(61)}\r\niiZ`;
    expect(chartOf(over).label).toBe(`${"i".repeat(61)}\ni…`);
    expect(chartOf(over).whole).toBe(over);
  });

  it("F-640: a label past the bound with \\r\\n in it is still cut to the bound with an ellipsis", () => {
    const long = `${"x".repeat(40)}\r\n${"y".repeat(40)}`;
    const row = chartOf(long);
    expect(row.label).toHaveLength(MAX_CHART_LABEL_CHARS);
    expect(row.label.endsWith("…")).toBe(true);
    expect(row.label.startsWith(`${"x".repeat(40)}`)).toBe(true);
    expect(row.whole).toBe(long);
  });
});
