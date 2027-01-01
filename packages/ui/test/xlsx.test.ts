// F-651: a spreadsheet a bot hands over is read into plain tables for the reader's table view,
// within bounds, and nothing in it is worked out, followed or run. The workbooks are made up
// (xlsx-fixtures.ts).
import {
  MAX_DOCX_READ_MS,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  MAX_XLSX_CELL_CHARS,
  MAX_XLSX_CELLS,
  MAX_XLSX_MERGES,
  MAX_XLSX_SHARED_STRINGS,
  MAX_XLSX_SHEETS,
  MAX_XLSX_TEXT,
  type ChatFile,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { deflateRawSync } from "node:zlib";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { htmlTable } from "../src/rich-copy.ts";
import { ARTIFACT_WORDS, bodyOf, typeWords } from "../src/work/artifact.ts";
import { contentPhase } from "../src/work/ArtifactReader.tsx";
import { cellsQuote } from "../src/work/cells-quote.ts";
import { downloadBytes } from "../src/work/download.ts";
import { rangeText } from "../src/work/table-copy.ts";
import { XLSX_WORDS } from "../src/work/xlsx/words.ts";
import { readXlsxOffThread, readXlsxPhase, XlsxBody } from "../src/work/xlsx/XlsxBody.tsx";
import { cellRef, dateText, readXlsx, shapeOf, sheetHead } from "../src/work/xlsx/xlsx.ts";
import { zip } from "./docx-fixtures.ts";
import { budgetXlsx, longXlsx, sheetXml, workbookFiles } from "./xlsx-fixtures.ts";

const deflate = (bytes: Uint8Array) => new Uint8Array(deflateRawSync(bytes));
const one = (xml: string, strings: string[] = [], extra = {}) =>
  readXlsx(zip(workbookFiles({ sheets: [{ name: "One", xml }], strings, deflate, ...extra })));

describe("a spreadsheet read into tables", () => {
  it("F-651: each sheet is a table of what each cell stored: text, numbers, dates, percentages, TRUE and FALSE, errors and a formula's saved result", async () => {
    const book = await readXlsx(budgetXlsx(deflate));
    expect(book.sheets.map((sheet) => sheet.name)).toEqual(["Costs", "Hours"]);
    expect(book.totalSheets).toBe(2);
    expect(book.sheets[0]!.table.rows).toEqual([
      ["Item", "Count", "Cost", "Ordered", "Share", "Paid"],
      ["Boards", "2", "64", "2026-05-15", "59.4%", "TRUE"],
      ["Rail screws", "12", "9.6", "2026-05-16", "8.9%", "FALSE"],
      ["Sign", "1", "38", "2026-05-22", "35.3%", "TRUE"],
      ["Total", "15", "111.6", "", "#DIV/0!", ""],
    ]);
    expect(book.sheets[1]!.table.rows.slice(0, 4)).toEqual([
      ["Day", "Crew", "Start", "Hours", "Note"],
      ["2026-06-06", "North", "2026-06-06 07:30", "5.5", "Bridge work"],
      ["2026-06-13", "South", "2026-06-13 08:00", "3", "Sign post"],
      ["2026-06-20", "North", "07:30", "4.25", "Path clearing"],
    ]);
    // A merged range shows its value in its first cell; an inline string is text.
    expect(book.sheets[1]!.table.rows[4]).toEqual([
      "Weekend crews only; times are when the crew met.",
      "",
      "",
      "",
      "",
    ]);
    expect(book.left).toEqual(["formulas", "charts", "hidden-sheets"]);
    expect(XLSX_WORDS.left(book.left)).toBe(
      "Formulas are shown as their saved results. This preview leaves out its charts and hidden sheets.",
    );
  });

  it("F-651: a formula is never worked out: its saved result shows, and with none it is empty", async () => {
    const book = await one(
      sheetXml([
        [
          { n: "999", f: "1+1" },
          { str: "saved", f: 'CONCAT("a","b")' },
        ],
        [{ s: 0 }],
      ]).replace("<v>999</v>", ""),
      ["x"],
    );
    expect(book.sheets[0]!.table.rows).toEqual([
      ["", "saved"],
      ["x", ""],
    ]);
  });

  it("#8422: hidden and filtered rows and hidden columns stay out of the table, merges, copies and quotes", async () => {
    const xml = sheetXml([], ["A1:C1", "C3:D4"])
      .replace(
        "<sheetData>",
        `<sheetViews><sheetView><pane ySplit="2" state="frozen"/></sheetView></sheetViews>
      <cols><col min="2" max="2" hidden="1"/></cols><sheetData>
      <row r="1"><c t="str"><v>Name</v></c><c r="C1"><v>12</v></c></row>
      <row hidden='true'><c r="A2"><v>900</v></c></row>
      <row><c t="str"><v>Travel</v></c><c><v>999</v></c><c><v>200</v></c><c><f>1</f></c></row>
      <row hidden="1" r="4"><c><f>2</f></c></row>
      <row r="5"><c t="str"><v>Due</v></c><c r="C5"><f>1</f></c><c><v>7</v></c></row>`,
      )
      .replace("</sheetData>", '</sheetData><autoFilter ref="A1:D5"/>');
    const workbook = await one(xml);
    const { table, unsaved, name } = workbook.sheets[0]!;
    expect(table).toEqual({
      rows: [
        ["Name", "", ""],
        ["Travel", "200", ""],
        ["Due", "", "7"],
      ],
      columns: 3,
      widest: 3,
      totalRows: 3,
    });
    expect([...unsaved]).toEqual(["2:1"]);
    const markup = renderToStaticMarkup(createElement(XlsxBody, { workbook, name: "fees.xlsx" }));
    expect(markup).toContain("2 hidden rows and 1 hidden column aren&#x27;t shown.");
    const rows = table.rows.slice(1);
    const range = { anchor: { row: 0, column: 0 }, focus: { row: 1, column: 2 } };
    expect(rangeText(rows, range)).toBe("Travel\t200\t\nDue\t\t7");
    expect(htmlTable(null, rows)).toBe(
      "<table><tbody><tr><td>Travel</td><td>200</td><td></td></tr><tr><td>Due</td><td></td><td>7</td></tr></tbody></table>",
    );
    expect(
      cellsQuote({
        title: "fees.xlsx",
        sheet: name,
        head: table.rows[0]!,
        rows,
        range,
        filtered: false,
        sorted: false,
      })?.text,
    ).toBe("Name\t\t\nTravel\t200\t\nDue\t\t7");
  });

  it("#8422: a sheet with only hidden rows says why there are no visible values", async () => {
    const xml = sheetXml([[{ n: "900" }]]).replace("<row ", '<row hidden="1" ');
    const workbook = await one(xml);
    const markup = renderToStaticMarkup(createElement(XlsxBody, { workbook, name: "fees.xlsx" }));
    expect(markup).toContain("1 hidden row isn&#x27;t shown.");
    expect(markup).toContain("This sheet has no visible values.");
    expect(markup).not.toContain("900");
  });

  it("#8422: only visible rows use the preview limit, including when hidden rows follow it", async () => {
    const xml = sheetXml(
      Array.from({ length: MAX_TABLE_ROWS + 3 }, (_, i) => [{ n: String(i + 1) }]),
    )
      .replace('<row r="2">', '<row hidden="1" r="2">')
      .replace(`<row r="${MAX_TABLE_ROWS + 3}">`, '<row hidden="1">');
    const { table } = (await one(xml)).sheets[0]!;
    expect(table.rows).toHaveLength(MAX_TABLE_ROWS);
    expect(table.rows.at(-1)).toEqual([String(MAX_TABLE_ROWS + 1)]);
    expect(table.totalRows).toBe(MAX_TABLE_ROWS + 1);
  });

  it("#8422: Excel escapes are read once in names, shared and inline text and saved results", async () => {
    const literal = "_x005F_x0041_";
    const xml = sheetXml([
      [{ s: 0 }, { inline: literal }, { str: literal, f: "A1" }, { inline: "_x0041__x000A_B" }],
    ]);
    const book = await one(xml, [literal], { sheets: [{ name: "_x0041_", xml }] });
    expect(book.sheets[0]!.name).toBe("A");
    expect(book.sheets[0]!.table.rows[0]).toEqual(["_x0041_", "_x0041_", "_x0041_", "A\nB"]);
  });

  async function formattedRows(cases: readonly (readonly [string, string, ...string[]])[]) {
    const xml = sheetXml(
      cases.map(([, n], i) => [
        { n, style: i + 1 },
        { n: "-" + n, style: i + 1 },
        { n: "0", style: i + 1 },
        { s: 0, style: i + 1 },
      ]),
    );
    const formats = cases
      .map(
        ([code], i) =>
          `<numFmt numFmtId="${164 + i}" formatCode="${code.replaceAll('"', "&quot;")}"/>`,
      )
      .join("");
    const styles = cases.map((_, i) => `<xf numFmtId="${164 + i}"/>`).join("");
    const files = workbookFiles({ sheets: [{ name: "One", xml }], strings: ["Text"] });
    const file = files.find((file) => file.name === "xl/styles.xml")!;
    file.data = `<styleSheet><numFmts>${formats}</numFmts><cellXfs><xf/>${styles}</cellXfs></styleSheet>`;
    const { table } = (await readXlsx(zip(files))).sheets[0]!;
    return table.rows;
  }

  it("#8422: text sections, colours and signs preserve dates, percentages and accounting amounts", async () => {
    const cases = [
      ["m/d/yy;@", "46021.5", "2025-12-30", "-46021.5", "1899-12-31"],
      ["[$-409]mmmm d, yyyy;@", "46021.5", "2025-12-30", "-46021.5", "1899-12-31"],
      ["yyyy\\-mm\\-dd;@", "46021.5", "2025-12-30", "-46021.5", "1899-12-31"],
      ["h:mm;@", "0.5", "12:00", "-0.5", "00:00"],
      ["[$-409]h:mm\\ AM/PM;@", "0.5", "12:00", "-0.5", "00:00"],
      ["[h]:mm:ss;@", "1.5", "36:00:00", "-1.5", "0:00:00"],
      ["yyyy-mm-ddThh:mm", "46021.5", "2025-12-30 12:00", "-46021.5", "00:00"],
      ["h:mm a/p", "0.5", "12:00", "-0.5", "00:00"],
      ["0.0%;-0.0%", "0.123", "12.3%", "-12.3%", "0.0%"],
      ["0.00%;[Red]-0.00%", "0.123", "12.30%", "-12.30%", "0.00%"],
      ["[Blue]0.0%", "0.123", "12.3%", "-12.3%", "0.0%"],
      ["0.0\\ %", "0.123", "12.3 %", "-12.3 %", "0.0 %"],
      ["0.00%;[Red](0.00%);0.00%;@", "0.123", "12.30%", "(12.30%)", "0.00%"],
      ["#,##0.00_);[Red]\\(#,##0.00\\)", "1234.5", "1,234.50", "(1,234.50)", "0.00"],
      ["#,##0.00;(#,##0.00)", "1234.5", "1,234.50", "(1,234.50)", "0.00"],
      ["[$€-407]#,##0.00", "1234.5", "€1,234.50", "-€1,234.50", "€0.00"],
      ["#,##0.00\\ [$€-407]", "1234.5", "1,234.50 €", "-1,234.50 €", "0.00 €"],
      ["\\$#,##0", "1234", "$1,234", "-$1,234", "$0"],
      [
        '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)',
        "1234.5",
        "$1,234.50",
        "$(1,234.50)",
        "$-",
      ],
      ['0.00;0.00" kg"', "1234.5", "1234.5", "-1234.5", "0"],
      ["[>100]0.00;0.0", "1234.5", "1234.5", "-1234.5", "0"],
    ] as const;
    const rows = await formattedRows(cases);
    cases.forEach(([code, , positive, negative, zero], i) => {
      expect(rows[i], code).toEqual([positive, negative, zero, "Text"]);
    });
  });

  it("#8422: decimals, percentages and times round at the last place shown, and unknown formats keep the stored number", async () => {
    const cases = [
      ["0.0#%", "0.12345", "12.35%"],
      ["0.0#%", "0.12", "12.0%"],
      ["0.##", "2.675", "2.68"],
      ["0.##", "12", "12"],
      ["#,##0.0#", "2500.05", "2,500.05"],
      ["#,##0.0#", "2500", "2,500.0"],
      ["$#,##0.00", "2500", "$2,500.00"],
      ['0.00 "USD"', "123", "123.00 USD"],
      ["mm:ss.00", "0.00075", "01:04.80"],
      ["mm:ss.00", String(59.996 / 86400), "01:00.00"],
      ["[h]:mm:ss.0", "1.00075", "24:01:04.8"],
      ["[ss].00", "1.5", "129600.00"],
      ["yyyy-mm-dd hh:mm:ss.00", String(46000 + 86399.996 / 86400), "2025-12-10 00:00:00.00"],
      ["[>100]0%;0.00", "101", "10100%"],
      ["0.00E+00", "123.45", "123.45"],
      ["0.00 USD", "123", "123"],
    ] as const;
    const rows = await formattedRows(cases);
    expect(rows.map((row) => row[0])).toEqual(cases.map(([, , shown]) => shown));
  });

  it("#8917: ZIP codes and other numbers written with leading zeros keep them", async () => {
    const cases = [
      ["00000", "2134", "02134", "-02134", "00000"],
      ["00000", "2134.0", "02134", "-02134", "00000"],
      ["00000", "2.134E+3", "02134", "-02134", "00000"],
      ["0000", "12345", "12345", "-12345", "0000"],
      ["00000\\-0000", "21341234", "02134-1234", "-02134-1234", "00000-0000"],
      ["000\\-00\\-0000", "12345678", "012-34-5678", "-012-34-5678", "000-00-0000"],
      ["00000", "2134.5", "2134.5", "-2134.5", "00000"],
    ] as const;
    const rows = await formattedRows(cases);
    cases.forEach(([code, , positive, negative, zero], i) => {
      expect(rows[i], code).toEqual([positive, negative, zero, "Text"]);
    });
  });

  it("#8917: a number saved with 17 digits shows and rounds as the 15 a spreadsheet keeps", async () => {
    const cases = [
      ["0.00", "2.6749999999999998", "2.68"],
      ["0%", "0.28499999999999998", "29%"],
      ["$#,##0.00", "1.0049999999999999", "$1.01"],
      ["General", "1234.5600000000001", "1234.56"],
      ["General", "2.9000000000000001E-2", "0.029"],
      ["General", "9.9999999999999995E-8", "1E-7"],
      // Nothing past what it holds is lost: a long whole number stays as written.
      ["General", "12345678901234567890", "12345678901234567890"],
      ["General", "1.2345678901234568E+17", "1.2345678901234568E+17"],
      ["General", "1.50", "1.50"],
    ] as const;
    const rows = await formattedRows(cases);
    expect(rows.map((row) => row[0])).toEqual(cases.map(([, , shown]) => shown));
  });

  it("#6464: a formula with no saved result is marked in its cell and stays an empty string; a blank, zeros and saved empty text aren't marked", async () => {
    const formula = (type: string, saved: string) => `<c${type}><f>A1*2</f>${saved}</c>`;
    const cells: Array<[string, string, boolean]> = [
      // No result, or an empty one where the cell's type has no empty value, as some writers leave it.
      [formula("", ""), "", true],
      [formula("", "<v></v>"), "", true],
      [formula("", "<v/>"), "", true],
      [formula(' t="b"', "<v/>"), "", true],
      [formula(' t="str"', ""), "", true],
      [formula(' t="inlineStr"', ""), "", true],
      ['<c><f t="shared" si="0"/></c>', "", true],
      // A saved empty text is a result, and so is a zero.
      [formula(' t="str"', "<v></v>"), "", false],
      [formula(' t="inlineStr"', "<is><t></t></is>"), "", false],
      [formula("", "<v>0</v>"), "0", false],
      // A saved result that can't be read isn't said to be missing.
      [formula(' t="s"', "<v>99</v>"), "", false],
      ["<c/>", "", false],
      ["<c><v>0</v></c>", "0", false],
    ];
    const book = await one(
      sheetXml([[{ inline: "Fee" }]]).replace(
        "</sheetData>",
        `${cells.map(([xml]) => `<row>${xml}</row>`).join("")}</sheetData>`,
      ),
    );
    const { table, unsaved } = book.sheets[0]!;
    expect(table.rows).toEqual([["Fee"], ...cells.map(([, text]) => [text])]);
    expect(cells.map((_, at) => unsaved.has(`${at + 1}:0`))).toEqual(
      cells.map(([, , marked]) => marked),
    );
    expect(unsaved.size).toBe(cells.filter(([, , marked]) => marked).length);
    // The formula itself never leaves the reader.
    expect(JSON.stringify({ ...book, unsaved: [...unsaved] })).not.toContain("A1*2");
  });

  it("#6464: marks count from the table's own first cell, a merged range marks only its first cell, and none falls outside the table", async () => {
    const none = "<f>1+1</f>";
    // Start at B4. The formula on the distant row is outside the preview.
    const far = MAX_TABLE_ROWS + 4;
    const xml = sheetXml([], ["C5:D5", "C6:D6"]).replace(
      "<sheetData>",
      `<sheetData>
        <row r="1"><c r="A1"/></row>
        <row r="4"><c r="B4"><v>1</v></c><c r="D4"><v>2</v></c></row>
        <row r="5"><c r="B5"><v>3</v></c><c r="C5">${none}</c><c r="D5">${none}</c></row>
        <row r="6"><c r="C6"><v>4</v></c><c r="D6">${none}</c></row>
        <row r="${far}"><c r="Z${far}">${none}</c></row>`,
    );
    const { table, unsaved } = (await one(xml)).sheets[0]!;
    expect(table.rows).toEqual([
      ["1", "", "2"],
      ["3", "", ""],
      ["", "4", ""],
    ]);
    expect([...unsaved]).toEqual(["1:1"]);
  });

  it("#6464: a sheet of nothing but formulas with no saved results isn't called empty", async () => {
    const shown = async (xml: string) =>
      renderToStaticMarkup(
        createElement(XlsxBody, { workbook: await one(xml), name: "fees.xlsx" }),
      );
    const bare = sheetXml([[{ n: "471365", f: "1+1" }]]).replace("<v>471365</v>", "");
    expect(await shown(bare)).toContain("The formulas in this sheet have no saved results.");
    expect(await shown(sheetXml([]))).toContain("This sheet is empty.");
  });

  it("#6464: past the preview's rows, a sheet of formulas with no saved results says so, what the preview covers, and that Save has the rest", async () => {
    const xml = sheetXml(
      Array.from({ length: MAX_TABLE_ROWS + 1 }, () => [{ n: "471365", f: "1+1" }]),
    ).replaceAll("<v>471365</v>", "");
    const workbook = await one(xml);
    const [sheet] = workbook.sheets;
    expect(sheet!.table).toMatchObject({ rows: [], totalRows: MAX_TABLE_ROWS + 1 });
    expect(sheet).toMatchObject({ empty: false });
    expect(sheet!.unsaved.size).toBe(MAX_TABLE_ROWS);
    const markup = renderToStaticMarkup(createElement(XlsxBody, { workbook, name: "fees.xlsx" }));
    expect(markup).toContain(
      `The formulas in the first ${MAX_TABLE_ROWS} rows have no saved results. Save gives the whole file.`,
    );
  });

  it("#6464: a heading that is a formula with no saved result says so, and still names its column", async () => {
    const xml = sheetXml([
      [{ inline: "Shipment" }, { n: "471365", f: "1+1" }, null],
      [{ inline: "East" }, { n: "2" }, { n: "3" }],
    ]).replace("<v>471365</v>", "");
    const markup = renderToStaticMarkup(
      createElement(XlsxBody, { workbook: await one(xml), name: "fees.xlsx" }),
    );
    expect(markup).toContain('aria-label="Column 2, formula with no saved result"');
    expect(markup).toContain('aria-label="Column 3"');
    expect(markup.match(/No saved result/g)).toHaveLength(1);
  });

  it("#6554: a formula alone in the last column keeps its heading and explains the missing result", async () => {
    const xml = sheetXml([[{ n: "7" }, { n: "", f: "A1*2" }]]).replace("<v></v>", "");
    const workbook = await one(xml);
    const { table, unsaved } = workbook.sheets[0]!;
    expect(table.rows).toEqual([["7", ""]]);
    expect([...unsaved]).toEqual(["0:1"]);
    const markup = renderToStaticMarkup(createElement(XlsxBody, { workbook, name: "fees.xlsx" }));
    expect(markup).toContain('aria-label="Column 2, formula with no saved result"');
    expect(markup.match(/No saved result/g)).toHaveLength(1);
  });

  it("#6554: a formula alone in the last row explains the missing result and leaves its neighbour blank", async () => {
    const workbook = await one(
      sheetXml([
        [{ n: "7" }, { n: "0" }],
        [{ n: "", f: "A1*2" }, null],
      ]),
    );
    const { table, unsaved } = workbook.sheets[0]!;
    expect(table.rows).toEqual([
      ["7", "0"],
      ["", ""],
    ]);
    expect([...unsaved]).toEqual(["1:0"]);
    const markup = renderToStaticMarkup(createElement(XlsxBody, { workbook, name: "fees.xlsx" }));
    expect(markup).toMatch(
      /data-cell="0:0"[^>]*aria-label="Formula with no saved result"[^>]*><span[^>]*>No saved result<\/span>/,
    );
    expect(markup).toMatch(/data-cell="0:1"[^>]*><\/td>/);
    expect(markup.match(/Formula with no saved result/g)).toHaveLength(1);
  });

  it("#6554: missing results can start the table and reach its column limit without marking cells beyond it", async () => {
    const formula = { n: "", f: "B2*2" };
    const gap = Array.from({ length: MAX_TABLE_COLUMNS - 3 }, () => null);
    const workbook = await one(sheetXml([[formula], [null, { n: "7" }, ...gap, formula, formula]]));
    const { table, unsaved } = workbook.sheets[0]!;
    expect(table.columns).toBe(MAX_TABLE_COLUMNS);
    expect(table.widest).toBe(MAX_TABLE_COLUMNS + 1);
    expect(table.rows[1]![1]).toBe("7");
    expect([...unsaved]).toEqual(["0:0", `1:${MAX_TABLE_COLUMNS - 1}`]);
  });

  it("F-651: dates in the 1900 and 1904 calendars, the day that never was, and the formats it recognises", () => {
    const date = { kind: "date", date: true, time: false, seconds: false } as const;
    expect(dateText(1, date, false)).toBe("1900-01-01");
    expect(dateText(59, date, false)).toBe("1900-02-28");
    expect(dateText(60, date, false)).toBe("1900-02-29");
    expect(dateText(61, date, false)).toBe("1900-03-01");
    expect(dateText(0, date, true)).toBe("1904-01-01");
    expect(dateText(-1, date, false)).toBeNull();
    expect(dateText(Number.POSITIVE_INFINITY, date, false)).toBeNull();
    expect(dateText(3_000_000, date, false)).toBeNull();
    expect(shapeOf(14, undefined)).toMatchObject({ kind: "date", date: true, time: false });
    expect(shapeOf(22, undefined)).toMatchObject({ kind: "date", date: true, time: true });
    expect(shapeOf(20, undefined)).toMatchObject({ kind: "date", date: false, time: true });
    expect(shapeOf(164, "dd/mm/yyyy")).toMatchObject({ kind: "date", date: true });
    expect(shapeOf(164, '[Red]"Total "0.00')).toEqual({ kind: "plain" });
    expect(shapeOf(164, "0.00%")).toEqual({ kind: "percent", decimals: 2 });
    expect(shapeOf(9, undefined)).toEqual({ kind: "percent", decimals: 0 });
    expect(shapeOf(0, "General")).toEqual({ kind: "plain" });
  });

  it("#1531: spreadsheet formats 32 and 33 show a clock, with seconds only for 33", () => {
    const minutes = shapeOf(32, undefined);
    const seconds = shapeOf(33, undefined);
    if (minutes.kind !== "date" || seconds.kind !== "date") throw new Error("clock");
    expect([dateText(0.5, minutes, false), dateText(46_000.51, seconds, false)]).toEqual([
      "12:00",
      "12:14:24",
    ]);
    expect(shapeOf(32, "yyyy-mm-dd")).toMatchObject({ date: true, time: false });
  });

  it("F-651: dates at the calendars' edges: the last day, a time rounding up to midnight, and day zero", () => {
    const stamp = { kind: "date", date: true, time: true, seconds: false } as const;
    const day = { kind: "date", date: true, time: false, seconds: false } as const;
    // 31 December 9999 is the last day in both calendars, its times included.
    expect(dateText(2_958_465.5, stamp, false)).toBe("9999-12-31 12:00");
    expect(dateText(2_958_466, day, false)).toBeNull();
    expect(dateText(2_957_003, day, true)).toBe("9999-12-31");
    expect(dateText(2_957_004, day, true)).toBeNull();
    // A time that rounds up to midnight is the next day's start, not the day before's: day
    // 46,000 is 9 December 2025.
    expect(dateText(46_000, day, false)).toBe("2025-12-09");
    expect(dateText(46_000 + 0.9999999, stamp, false)).toBe("2025-12-10 00:00");
    // Day zero: in the 1904 calendar a date like any other; in the 1900 one, a time alone.
    expect(dateText(0.5, stamp, true)).toBe("1904-01-01 12:00");
    expect(dateText(0.5, stamp, false)).toBe("12:00");
  });

  it("F-651: a date alone just before midnight is that day, under every date format; a date and time rounds to the next day's start", () => {
    const late = 46_000.9999999;
    // Every built-in format the reader reads as a date alone, and a custom one.
    for (const id of [14, 15, 16, 17, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]) {
      const shape = shapeOf(id, undefined);
      if (shape.kind !== "date" || shape.time) continue;
      expect(dateText(late, shape, false), String(id)).toBe("2025-12-09");
    }
    const custom = shapeOf(164, "dd/mm/yyyy");
    if (custom.kind !== "date") throw new Error("date");
    expect(dateText(late, custom, false)).toBe("2025-12-09");
    // A date and time: the rounded midnight is the next day's start; just under it, that day.
    const stamp = shapeOf(22, undefined);
    if (stamp.kind !== "date") throw new Error("stamp");
    expect(dateText(late, stamp, false)).toBe("2025-12-10 00:00");
    expect(dateText(46_000.999, stamp, false)).toBe("2025-12-09 23:58");
  });

  it("F-651: elapsed time past a day reads as the format counts it: hours, minutes or seconds", () => {
    expect(shapeOf(164, "[h]:mm")).toMatchObject({ kind: "date", elapsed: "h" });
    expect(shapeOf(164, "[mm]:ss")).toMatchObject({ kind: "date", elapsed: "m", seconds: true });
    const hours = shapeOf(164, "[h]:mm:ss");
    const minutes = shapeOf(164, "[mm]:ss");
    const seconds = shapeOf(164, "[ss]");
    if (hours.kind !== "date" || minutes.kind !== "date" || seconds.kind !== "date")
      throw new Error("dates");
    // 1.1 days is 26 hours and 24 minutes.
    expect(dateText(1.1, hours, false)).toBe("26:24:00");
    expect(dateText(1.1, minutes, false)).toBe("1584:00");
    expect(dateText(1.1, seconds, false)).toBe("95040");
    // Built-in 46 is `[h]:mm:ss`; `[h]` alone shows the hours alone.
    const builtIn = shapeOf(46, undefined);
    const bare = shapeOf(164, "[h]");
    if (builtIn.kind !== "date" || bare.kind !== "date") throw new Error("dates");
    expect(dateText(1.1, builtIn, false)).toBe("26:24:00");
    expect(dateText(1.1, bare, false)).toBe("26");
    // Too large to count in seconds: shown as stored.
    expect(dateText(1e308, hours, false)).toBeNull();
    // A clock past a day still reads as a clock in a plain time format.
    const clock = shapeOf(164, "h:mm");
    if (clock.kind !== "date") throw new Error("clock");
    expect(dateText(1.1, clock, false)).toBe("02:24");
  });

  it("F-651: a workbook in the 1904 calendar dates from 1904", async () => {
    const book = await one(
      sheetXml([
        [
          { n: "0", style: 1 },
          { n: "1", style: 1 },
        ],
      ]),
      [],
      {
        date1904: true,
      },
    );
    expect(book.sheets[0]!.table.rows[0]).toEqual(["1904-01-01", "1904-01-02"]);
  });

  it("F-651: a cell reference is a column and row within a sheet's size", () => {
    expect(cellRef("A1")).toEqual({ col: 1, row: 1 });
    expect(cellRef("XFD1048576")).toEqual({ col: 16_384, row: 1_048_576 });
    for (const bad of ["XFE1", "A0", "A1048577", "1A", "A1.5", "A1e3", undefined])
      expect(cellRef(bad)).toBeNull();
  });

  it("F-651: a spreadsheet opens as one; a file named as one that isn't a zip has no preview", () => {
    const bytes = budgetXlsx();
    expect(bodyOf("trail-budget.xlsx", null, bytes)).toBe("xlsx");
    expect(
      bodyOf("budget", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes),
    ).toBe("xlsx");
    expect(bodyOf("with-macros.xlsm", null, bytes)).toBe("xlsx");
    expect(bodyOf("broken.xlsx", null, new TextEncoder().encode("not a zip"))).toBe("none");
    expect(typeWords("trail-budget.xlsx", null)).toBe("Spreadsheet");
  });

  it("F-651: a spreadsheet that isn't a zip says it can't be shown, in the spreadsheet's own words", () => {
    const named = (name: string): ChatFile =>
      ({ name, mimeType: null, sizeBytes: null, artifactId: "a" }) as unknown as ChatFile;
    const notZip = new TextEncoder().encode("not a zip");
    const byName = contentPhase(named("broken.xlsx"), null, notZip);
    expect(byName.status === "content" && byName.why).toBe(XLSX_WORDS.unreadable);
    const byType = contentPhase(
      named("broken"),
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      notZip,
    );
    expect(byType.status === "content" && byType.why).toBe(XLSX_WORDS.unreadable);
  });
});

describe("a spreadsheet, bounded", () => {
  it("F-651: past its rows or columns a sheet is cut, and the table view says how many of how many", async () => {
    const rows = await readXlsx(longXlsx(MAX_TABLE_ROWS + 100, 4, deflate));
    const table = rows.sheets[0]!.table;
    expect(table.rows).toHaveLength(MAX_TABLE_ROWS);
    expect(table.totalRows).toBe(MAX_TABLE_ROWS + 100);
    const wide = await readXlsx(longXlsx(3, MAX_TABLE_COLUMNS + 10, deflate));
    expect(wide.sheets[0]!.table.columns).toBe(MAX_TABLE_COLUMNS);
    expect(wide.sheets[0]!.table.widest).toBe(MAX_TABLE_COLUMNS + 10);
  });

  it("F-651: only the rows drawn are parsed: a sheet's text past them is only scanned", () => {
    const xml = sheetXml(Array.from({ length: MAX_TABLE_ROWS + 5 }, () => [{ n: "1" }]));
    const head = sheetHead(xml);
    expect(head.lastRow).toBe(MAX_TABLE_ROWS + 5);
    expect(head.text.match(/<row /g)).toHaveLength(MAX_TABLE_ROWS);
    expect(head.text.endsWith("</sheetData></worksheet>")).toBe(true);
  });

  // Two rows, the first and one far below it: only how each row tag spells its number changes.
  const sparse = (far: number, spell: (n: number) => string) =>
    `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac"><sheetData><row ${spell(1)}><c r="A1"><v>1</v></c></row><row ${spell(far)}><c r="A${far}"><v>${far}</v></c></row></sheetData></worksheet>`;

  it("F-651: a row's number reads the same in either quote and with spaces around its `=`, so a row far below is drawn and counted", async () => {
    const spellings = [
      (n: number) => `r='${n}'`,
      (n: number) => `r = '${n}'`,
      (n: number) => `spans="1:1"\n\tr\t=\n"${n}"`,
      (n: number) => `r=" ${n} "`,
    ];
    const doubled = (await one(sparse(10, (n) => `r="${n}"`))).sheets[0]!.table;
    expect(doubled.rows).toEqual(
      Array.from({ length: 10 }, (_, r) => [r === 0 ? "1" : r === 9 ? "10" : ""]),
    );
    expect(doubled.totalRows).toBe(10);
    for (const spell of spellings) {
      expect(sheetHead(sparse(10, spell)).lastRow, spell(10)).toBe(10);
      expect((await one(sparse(10, spell))).sheets[0]!.table, spell(10)).toEqual(doubled);
    }
    // Past the rows the table view draws: how many the sheet has, and that Save has them.
    for (const spell of [(n: number) => `r="${n}"`, ...spellings]) {
      const table = (await one(sparse(701, spell))).sheets[0]!.table;
      expect(table.rows, spell(701)).toEqual([["1"]]);
      expect(table.totalRows, spell(701)).toBe(701);
      expect(ARTIFACT_WORDS.tableCut(table, null, false)).toBe(
        "This preview shows the first 499 of 700 rows, the most it shows; Save gives the whole file.",
      );
    }
    // A sheet past those rows is cut at the same row, its own numbers in single quotes.
    const long = sheetXml(Array.from({ length: MAX_TABLE_ROWS + 5 }, () => [{ n: "1" }]));
    const quoted = (xml: string) => xml.replace(/<row r="(\d+)"/g, "<row r='$1'");
    const single = sheetHead(quoted(long));
    expect(single.lastRow).toBe(MAX_TABLE_ROWS + 5);
    expect(single.text).toBe(quoted(sheetHead(long).text));
  });

  it("#1531: cell addresses place unnumbered rows and the cells that follow them", async () => {
    const xml = sparse(10, () => "").replace(
      "</sheetData>",
      "<row><c><v>11</v></c></row></sheetData>",
    );
    const table = (await one(xml)).sheets[0]!.table;
    expect(table.totalRows).toBe(11);
    expect(table.rows[0]).toEqual(["1"]);
    expect(table.rows.slice(9)).toEqual([["10"], ["11"]]);
    const far = (await one(sparse(701, () => ""))).sheets[0]!.table;
    expect(far.totalRows).toBe(701);
    expect(far.rows).toEqual([["1"]]);
  });

  it("#1531: only rows inside sheet data count towards the preview limit", async () => {
    const xml = sheetXml([[{ n: "1" }]])
      .replace("<sheetData>", '<!-- <row r="800"/> --><sheetData>')
      .replace(
        "</sheetData>",
        '<!-- <row r="900"/> --></sheetData><extLst><ext><row r="1000"/></ext></extLst>',
      );
    expect((await one(xml)).sheets[0]!.table.totalRows).toBe(1);
  });

  it("#1531: nested sheet data and rows leave the worksheet's own row limit intact", async () => {
    const xml = sheetXml(
      Array.from({ length: MAX_TABLE_ROWS + 1 }, (_, i) => [{ n: String(i + 1) }]),
    )
      .replace(
        "<sheetData>",
        '<sheetPr><extLst><ext xmlns:vendor="urn:example"><vendor:sheetData/></ext></extLst></sheetPr><sheetData>',
      )
      .replace("</row>", '<extLst><ext><row r="900"/></ext></extLst></row>');
    const head = sheetHead(xml);
    expect(head.truncated).toBe(true);
    expect(head.lastRow).toBe(MAX_TABLE_ROWS + 1);
    expect(head.text).not.toContain(`r="A${MAX_TABLE_ROWS + 1}"`);
    const table = (await one(xml)).sheets[0]!.table;
    expect(table.rows).toHaveLength(MAX_TABLE_ROWS);
    expect(table.rows.at(-1)).toEqual([String(MAX_TABLE_ROWS)]);
    expect(table.totalRows).toBe(MAX_TABLE_ROWS + 1);
  });

  it("#1531: XML character references put cells and rows at the decoded address", async () => {
    const xml = sparse(10, () => "").replace('r="A10"', 'r="A&#49;0"');
    const table = (await one(xml)).sheets[0]!.table;
    expect(table.rows[9]).toEqual(["10"]);
    expect(table.totalRows).toBe(10);
    const far = sparse(701, (n) => (n === 1 ? 'r="1"' : 'r="&#x37;01"'));
    expect(sheetHead(far).lastRow).toBe(701);
  });

  it("#1531: a sheet with no values before the row limit keeps its cutoff notice", async () => {
    const blank = Array.from({ length: MAX_TABLE_ROWS }, () => []);
    const xml = sheetXml([...blank, [{ n: "12" }]]).replace(
      `<row r="${MAX_TABLE_ROWS + 1}"><c r="A${MAX_TABLE_ROWS + 1}">`,
      '<row><c r="A701">',
    );
    const full = (await one(xml)).sheets[0]!;
    expect(full.table.totalRows).toBe(701);
    expect(full.table.rows).toEqual([]);
    expect(full.empty).toBe(false);
    const empty = (await one(sheetXml(blank))).sheets[0]!;
    expect(empty.empty).toBe(true);
  });

  it("F-651: a row's number is never taken from another attribute, its name or its value, and stays within a sheet's rows", async () => {
    // An r in an extension's namespace, and one inside an extension attribute's value.
    const tags = [`r='1' x14ac:note='r="700"'`, `x14ac:r="700" r='2'`];
    const xml = sparse(2, (n) => tags[n - 1]!);
    expect(sheetHead(xml).lastRow).toBe(2);
    const table = (await one(xml)).sheets[0]!.table;
    expect(table.rows).toEqual([["1"], ["2"]]);
    expect(table.totalRows).toBe(2);
    // Past a sheet's last row, a number is ignored in either quote: the row follows the one before.
    expect(sheetHead(sparse(1_048_577, (n) => `r='${n}'`)).lastRow).toBe(2);
    expect(sheetHead(sparse(1_048_577, (n) => `r="${n}"`)).lastRow).toBe(2);
  });

  it("F-651: past its sheets a workbook shows the first ones and says so", async () => {
    const sheets = Array.from({ length: MAX_XLSX_SHEETS + 1 }, (_, n) => ({
      name: `Week ${n + 1}`,
      xml: sheetXml([[{ n: String(n) }]]),
    }));
    const book = await readXlsx(zip(workbookFiles({ sheets, strings: [], deflate })));
    expect(book.sheets).toHaveLength(MAX_XLSX_SHEETS);
    expect(book.totalSheets).toBe(MAX_XLSX_SHEETS + 1);
    expect(XLSX_WORDS.sheetsCut(16, 17)).toBe("This preview shows the first 16 of 17 sheets.");
  });

  it("F-651: past the cells it keeps, a workbook's later rows aren't kept", async () => {
    // Full sheets of the table view's size until the budget runs out partway through one.
    const full = MAX_TABLE_ROWS * MAX_TABLE_COLUMNS;
    const count = Math.ceil(MAX_XLSX_CELLS / full) + 1;
    const xml = sheetXml(
      Array.from({ length: MAX_TABLE_ROWS }, () =>
        Array.from({ length: MAX_TABLE_COLUMNS }, () => ({ n: "1" })),
      ),
    );
    const sheets = Array.from({ length: count }, (_, n) => ({ name: `S${n}`, xml }));
    const book = await readXlsx(zip(workbookFiles({ sheets, strings: [], deflate })));
    const kept = book.sheets.reduce(
      (sum, sheet) => sum + sheet.table.rows.flat().filter((each) => each !== "").length,
      0,
    );
    expect(kept).toBeLessThanOrEqual(MAX_XLSX_CELLS);
    expect(book.sheets.at(-1)!.table.rows.length).toBeLessThan(MAX_TABLE_ROWS);
  }, 60_000);

  it("F-651: past its shared strings a workbook isn't read; a long cell is cut", async () => {
    const many = Array.from({ length: MAX_XLSX_SHARED_STRINGS + 1 }, () => "a");
    await expect(one(sheetXml([[{ s: 0 }]]), many)).rejects.toThrow();
    const long = await one(sheetXml([[{ s: 0 }]]), ["x".repeat(MAX_XLSX_CELL_CHARS + 10)]);
    expect(long.sheets[0]!.table.rows[0]![0]).toHaveLength(MAX_XLSX_CELL_CHARS);
  }, 60_000);

  it("F-651: past its merged ranges, the rest show as their cells", async () => {
    // The sheet's first ranges lie below what it draws; the one past the bound would merge A1:B1.
    const below = Array.from({ length: MAX_XLSX_MERGES }, (_, n) => `A${n + 600}:B${n + 600}`);
    const book = await one(sheetXml([[{ n: "1" }, { n: "2" }]], [...below, "A1:B1"]));
    expect(book.sheets[0]!.table.rows[0]).toEqual(["1", "2"]);
    const merged = await one(sheetXml([[{ n: "1" }, { n: "2" }]], ["A1:B1"]));
    expect(merged.sheets[0]!.table.rows[0]).toEqual(["1", ""]);
  });
});

describe("a spreadsheet's output, bounded as a whole", () => {
  it("F-651: one long shared string in every cell can't make the page hold more than the workbook's text bound", async () => {
    // About half a megabyte of XML: 500 by 50 cells, each the same 32,767-character string.
    const xml = sheetXml(
      Array.from({ length: MAX_TABLE_ROWS }, () =>
        Array.from({ length: MAX_TABLE_COLUMNS }, () => ({ s: 0 })),
      ),
    );
    const sheets = Array.from({ length: 3 }, (_, n) => ({ name: `S${n}`, xml }));
    const book = await readXlsx(
      zip(workbookFiles({ sheets, strings: ["x".repeat(MAX_XLSX_CELL_CHARS)], deflate })),
    );
    const emitted = book.sheets.reduce(
      (sum, sheet) => sum + sheet.table.rows.flat().reduce((n, cell) => n + cell.length, 0),
      0,
    );
    expect(emitted).toBeLessThanOrEqual(MAX_XLSX_TEXT);
    // The first sheet is cut, and the table view's sentence says so.
    const first = book.sheets[0]!.table;
    expect(first.rows.length).toBeLessThan(MAX_TABLE_ROWS);
    expect(first.totalRows).toBe(MAX_TABLE_ROWS);
  }, 60_000);

  it("F-651: a chart sheet is skipped and named; the worksheets beside it are read", async () => {
    const files = workbookFiles({
      sheets: [{ name: "Costs", xml: sheetXml([[{ n: "1" }]]) }],
      strings: [],
      deflate,
    }).map((file) =>
      file.name === "xl/workbook.xml"
        ? {
            ...file,
            data: String(file.data).replace(
              "</sheets>",
              '<sheet name="Chart" sheetId="9" r:id="rChart"/></sheets>',
            ),
          }
        : file.name === "xl/_rels/workbook.xml.rels"
          ? {
              ...file,
              data: String(file.data).replace(
                "</Relationships>",
                '<Relationship Id="rChart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>',
              ),
            }
          : file,
    );
    const book = await readXlsx(
      zip([...files, { name: "xl/chartsheets/sheet1.xml", data: "<chartsheet/>" }]),
    );
    expect(book.sheets.map((sheet) => sheet.name)).toEqual(["Costs"]);
    expect(book.totalSheets).toBe(1);
    expect(book.left).toContain("charts");
  });
});

describe("a crafted spreadsheet", () => {
  it("F-651: outside links, data connections and macros are named and never read; numbers out of range are ignored", async () => {
    const xml = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1e400"><c r="A1" s="999999"><v>5</v></c><c r="ZZZZ9" t="s"><v>77</v></c><c t="s"><v>-1</v></c><c r="D1" t="s"><v>1.5</v></c><c r="E1" t="s"><v>0x0</v></c></row><row r="2"><c r="A2"><v>1e999</v></c><c r="B2"><v>=HYPERLINK("https://elsewhere.example")</v></c></row></sheetData><mergeCells><mergeCell ref="A3:XFD1048576"/></mergeCells></worksheet>`;
    const book = await one(xml, ["only"], {
      rels: [
        [
          "rLink",
          "http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink",
          "externalLinks/externalLink1.xml",
        ],
        [
          "rConn",
          "http://schemas.openxmlformats.org/officeDocument/2006/relationships/connections",
          "connections.xml",
        ],
        [
          "rVba",
          "http://schemas.microsoft.com/office/2006/relationships/vbaProject",
          "vbaProject.bin",
        ],
      ],
      extra: [
        { name: "xl/externalLinks/externalLink1.xml", data: "<externalLink/>" },
        { name: "xl/connections.xml", data: "<connections/>" },
        { name: "xl/vbaProject.bin", data: new Uint8Array([0xd0, 0xcf]) },
      ],
    });
    expect(book.left).toEqual(["links", "connections", "macros"]);
    expect(XLSX_WORDS.left(book.left)).toBe(
      "This preview leaves out its links to other workbooks and data connections. Its macros never run here.",
    );
    // `1e400` as a row, an unknown style, a string index past the strings, a negative or broken
    // one, an out-of-sheet reference: each is ignored; text that looks like a formula is text.
    const rows = book.sheets[0]!.table.rows;
    expect(rows[0]![0]).toBe("5");
    expect(rows.flat().every((each) => typeof each === "string")).toBe(true);
    expect(rows.flat()).not.toContain("only");
    expect(rows.flat()).toContain('=HYPERLINK("https://elsewhere.example")');
    expect(rows.flat()).toContain("1e999");
  });

  it("F-651: a sheet with a DOCTYPE, or with markup of its own, can't declare or run anything", async () => {
    const doctype = `<?xml version="1.0"?><!DOCTYPE w [<!ENTITY a "aaaa">]><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>`;
    await expect(one(doctype)).rejects.toThrow();
    const markup = sheetXml([[{ inline: '<script>alert("x")</script>' }, { s: 0 }]]);
    const book = await one(markup, ['<img src=x onerror="alert(1)">']);
    expect(book.sheets[0]!.table.rows[0]).toEqual([
      '<script>alert("x")</script>',
      '<img src=x onerror="alert(1)">',
    ]);
  });
});

describe("a spreadsheet in the reader", () => {
  afterEach(() => vi.useRealTimers());
  const file = (name: string): ChatFile =>
    ({ name, mimeType: null, sizeBytes: null, artifactId: "a" }) as unknown as ChatFile;

  it("#6554: Save hands the host the original workbook bytes after previewing a formula at the edge", async () => {
    const xml = sheetXml([[{ n: "7" }], [null, { n: "", f: "A1*2" }]]);
    const bytes = zip(workbookFiles({ sheets: [{ name: "Fees", xml }], strings: [], deflate }));
    const original = Uint8Array.from(bytes);
    const name = "fees.xlsx";
    const phase = contentPhase(file(name), null, bytes);
    if (phase.status !== "content") throw new Error("content");
    const preview = await readXlsxPhase(phase, readXlsx, () => true);
    if (!preview?.xlsx) throw new Error("workbook");
    expect([...preview.xlsx.sheets[0]!.unsaved]).toEqual(["1:1"]);
    const save = vi.fn(async ({ name }: { name: string; data: ArrayBuffer }) => ({
      status: "saved" as const,
      name,
    }));
    const result = await downloadBytes({ save } as unknown as ClawtrateBridge, name, preview.data);
    expect(result?.ok).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    const [saved] = save.mock.calls[0]!;
    expect(saved.name).toBe(name);
    expect(new Uint8Array(saved.data)).toEqual(original);
  });

  it("F-651: a read answered after the reader moved on is dropped; one that can't be read says so", async () => {
    const phase = contentPhase(file("trail-budget.xlsx"), null, budgetXlsx());
    if (phase.status !== "content") throw new Error("content");
    let current = true;
    const slow = (data: Uint8Array) =>
      readXlsx(data).then((read) => {
        current = false;
        return read;
      });
    expect(await readXlsxPhase(phase, slow, () => current)).toBeNull();
    expect((await readXlsxPhase(phase, readXlsx, () => true))?.xlsx?.sheets).toHaveLength(2);
    const broken = await readXlsxPhase(
      { ...phase, data: new Uint8Array([0x50, 0x4b, 3, 4, 9]) },
      readXlsx,
      () => true,
    );
    expect(broken).toMatchObject({ body: "none", why: XLSX_WORDS.unreadable });
    expect(XLSX_WORDS.unreadable).toBe(
      "This spreadsheet can't be shown here. Save gives the file as it is.",
    );
  });

  it("F-651: its worker is ended at the deadline", async () => {
    vi.useFakeTimers();
    let terminated = 0;
    const worker = {
      onmessage: null,
      onmessageerror: null,
      onerror: null,
      postMessage: () => {},
      terminate: () => {
        terminated += 1;
      },
    };
    const settled = readXlsxOffThread(
      new Uint8Array([1]),
      () => true,
      () => worker,
    ).catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(MAX_DOCX_READ_MS);
    expect(await settled).toBe("deadline");
    expect(terminated).toBe(1);
  });
});

async function shown(code: string) {
  const files = workbookFiles({
    strings: [],
    sheets: [
      {
        name: "Profit",
        xml: sheetXml([
          [
            { n: "1234.5", style: 1 },
            { n: "-1234.5", style: 1 },
          ],
        ]),
      },
    ],
  });
  const styles = files.find((file) => file.name === "xl/styles.xml")!;
  styles.data = `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="${code.replaceAll('"', "&quot;")}"/></numFmts><cellXfs><xf/><xf numFmtId="164"/></cellXfs></styleSheet>`;
  return (await readXlsx(zip(files))).sheets[0]!.table.rows[0];
}

// Excel's Number, Currency and Percentage lists each offer a loss in red with no minus sign.
describe("a loss in a spreadsheet's preview", () => {
  it("#9416: a loss whose format writes a minus sign or brackets shows it", async () => {
    expect(await shown("#,##0.00;[Red]-#,##0.00")).toEqual(["1,234.50", "-1,234.50"]);
    expect(await shown("#,##0.00_);[Red]\\(#,##0.00\\)")).toEqual(["1,234.50", "(1,234.50)"]);
  });

  it("#9416: a loss that Excel shows only in red is not shown as a profit", async () => {
    expect(await shown("#,##0.00;[Red]#,##0.00")).toEqual(["1,234.50", "-1,234.50"]);
  });

  it("#9416: the same in dollars", async () => {
    expect(await shown('"$"#,##0.00;[Red]"$"#,##0.00')).toEqual(["$1,234.50", "-$1,234.50"]);
  });

  it("#9416: a format that hides the sign without a colour shows what Excel shows", async () => {
    expect(await shown("#,##0.00;#,##0.00")).toEqual(["1,234.50", "1,234.50"]);
  });
});
