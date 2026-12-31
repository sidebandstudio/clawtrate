// "Ask about this" for a table's selected cells (#1370, F-636): the passage they make, its place
// (the file's rows only in the file's order, how many as shown when filtered or sorted, a sheet
// named), the bound it is collected to, cell text that is only ever text, and that the passage
// stays with the task, the gateway and the session it was made in. The table is made up.

import {
  MAX_QUOTE_CHARS,
  quoteCell,
  quotedMessage,
  splitQuotes,
  type Quote,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { composedText, quotesRefusal } from "../src/Composer.tsx";
import {
  addQuote,
  bindQuotes,
  quotesAt,
  recalled,
  takeQuotes,
  type QuotePlace,
} from "../src/quotes.ts";
import { QuoteChips, QuotedText } from "../src/SentQuotes.tsx";
import { cellsQuote } from "../src/work/cells-quote.ts";
import type { CellRange } from "../src/work/table-copy.ts";

const LOG = "trail-log.csv";
const HEAD = ["Day", "Trail", "Miles", "Note"];
const ROWS = [
  ["1", "Lake loop", "12", "Clear"],
  ["2", "Ridge", "9", "Wind"],
  ["3", "North pass", "15", "Snow"],
  ["4", "Valley", "7", "Rain"],
];
/** The rectangle from one cell to another, as rows and columns of the rows shown. */
const range = (top: number, left: number, bottom: number, right: number): CellRange => ({
  anchor: { row: top, column: left },
  focus: { row: bottom, column: right },
});
const asShown = { filtered: false, sorted: false };
const chip = (quote: Quote) =>
  renderToStaticMarkup(
    createElement(QuoteChips, { quotes: [{ ...quote, id: "q" }], onRemove: () => {} }),
  );

describe("a passage of a table's cells", () => {
  it("is the selected columns' headings, then a line for each row, the cells between tabs, at the file's rows", () => {
    const quote = cellsQuote({
      title: LOG,
      head: HEAD,
      rows: ROWS,
      range: range(1, 1, 2, 2),
      ...asShown,
    });
    expect(quote).toEqual({
      title: LOG,
      where: "rows 3–4",
      text: "Trail\tMiles\nRidge\t9\nNorth pass\t15",
      cut: false,
    });
    // Selected from the other corner, it is the same rectangle.
    expect(
      cellsQuote({ title: LOG, head: HEAD, rows: ROWS, range: range(2, 2, 1, 1), ...asShown }),
    ).toEqual(quote);
    // One cell: one row.
    expect(
      cellsQuote({ title: LOG, head: HEAD, rows: ROWS, range: range(0, 0, 0, 0), ...asShown })
        ?.where,
    ).toBe("row 2");
    // The chip names the item and the rows, and starts with the columns' headings.
    expect(chip(quote!)).toContain(
      `<b>${LOG}</b><span title="rows 3–4">rows 3–4</span><q>Trail Miles Ridge 9 North pass 15</q>`,
    );
    // Sent, and read back from the message, it is the same passage.
    const sent = quotedMessage([quote!], "Which was longer?");
    expect(sent).toBe(
      [
        `> Quoting "${LOG}", rows 3–4:`,
        "> Trail\tMiles",
        "> Ridge\t9",
        "> North pass\t15",
        "",
        "Which was longer?",
      ].join("\n"),
    );
    expect(splitQuotes(sent).quotes).toEqual([quote]);
  });

  it("#1593: keeps blank columns and rows when a passage is sent and reopened", () => {
    const quote = cellsQuote({
      title: LOG,
      head: ["", ""],
      rows: [
        ["1", ""],
        ["", ""],
      ],
      range: range(0, 0, 1, 1),
      ...asShown,
    })!;
    expect(quote.text).toBe("\t\n1\t\n\t");
    expect(quote.cut).toBe(false);
    const sent = composedText([], [quote], "");
    expect(sent).toBe(`> Quoting "${LOG}", rows 2–3:\n> \t\n> 1\t\n> \t`);
    expect(recalled(sent)).toEqual({ words: "", quotes: [quote] });
  });

  it("#1593: counts spaces and blank rows at the cut and keeps a whole character", () => {
    const selected = (cell: string, last = "", heading = "A") =>
      cellsQuote({
        title: LOG,
        head: [heading],
        rows: [[cell], [last]],
        range: range(0, 0, 1, 0),
        ...asShown,
      });
    const spaces = " ".repeat(MAX_QUOTE_CHARS - 3);
    expect(selected(spaces)).toMatchObject({ text: `A\n${spaces}\n`, cut: false });
    expect(selected(" ", "", "")).toBeNull();
    expect(selected(`${" ".repeat(MAX_QUOTE_CHARS - 1)}x`, "", "")).toBeNull();
    expect(selected("", "", `e${"\u0301".repeat(MAX_QUOTE_CHARS)}`)).toBeNull();
    expect(selected(`${spaces}e\u0301`)).toMatchObject({ text: `A\n${spaces}`, cut: true });
    const quote = selected(" ".repeat(MAX_QUOTE_CHARS), "after")!;
    expect(quote).toMatchObject({ text: `A\n${spaces} `, cut: true });
    const sent = composedText([], [quote], "Why?");
    expect(sent).toContain("cut to its first 1,000 characters:");
    expect(splitQuotes(sent).quotes).toEqual([quote]);
  });

  it("#1593: one large cell stops at the remaining space plus a whole code point", () => {
    const tail = "x".repeat(100_000);
    expect(quoteCell("a\r\n\tb\u0007💡" + tail, 3)).toBe("a b💡");
    const prefix = "x".repeat(MAX_QUOTE_CHARS - 5);
    const select = (value: string) =>
      cellsQuote({
        title: LOG,
        head: ["A", "B"],
        rows: [[value, ""]],
        range: range(0, 0, 0, 1),
        ...asShown,
      });
    expect(select(prefix)).toMatchObject({ text: "A\tB\n" + prefix + "\t", cut: false });
    expect(select(prefix + "e\u0301" + tail)).toMatchObject({ text: "A\tB\n" + prefix, cut: true });
    expect(select(prefix + "\t\r\n" + tail)).toMatchObject({
      text: "A\tB\n" + prefix + " ",
      cut: true,
    });
  });

  it("#1593: stops reading a wide row at the first cell that overflows the passage", () => {
    let read = 0;
    const row = Array.from({ length: 50 }, () => "x".repeat(32_767));
    const cells = new Proxy(row, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) read += 1;
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    const quote = cellsQuote({
      title: "trail-log.xlsx",
      sheet: "Week 2",
      head: row.map(() => "H"),
      rows: [cells],
      range: range(0, 0, 0, 49),
      ...asShown,
    })!;
    expect(read).toBe(1);
    expect(quote.text).toHaveLength(MAX_QUOTE_CHARS);
    expect(quote.cut).toBe(true);
  });

  it("keeps each row on one line: a cell's line breaks and tabs are spaces", () => {
    const rows = [["1", "Lake\nloop", "12", "Clear\tand\r\ncold"]];
    expect(
      cellsQuote({ title: LOG, head: HEAD, rows, range: range(0, 1, 0, 3), ...asShown })?.text,
    ).toBe("Trail\tMiles\tNote\nLake loop\t12\tClear and cold");
  });

  it("says how many rows, as shown, when filtered: never the shown position as the file's", () => {
    // "pass" kept two of the file's rows (its rows 2 and 4); the second shown is the file's row 4.
    const shown = [ROWS[0]!, ROWS[2]!];
    const quote = cellsQuote({
      title: LOG,
      head: HEAD,
      rows: shown,
      range: range(1, 1, 1, 2),
      filtered: true,
      sorted: false,
    })!;
    expect(quote.where).toBe("1 row as shown, filtered");
    expect(quote.text).toBe("Trail\tMiles\nNorth pass\t15");
    expect(chip(quote)).toContain(
      '<span title="1 row as shown, filtered">1 row as shown, filtered</span>',
    );
  });

  it("says how many rows, as shown, when sorted, in the order shown", () => {
    // By Miles, most first.
    const shown = [ROWS[2]!, ROWS[0]!, ROWS[1]!, ROWS[3]!];
    const quote = cellsQuote({
      title: LOG,
      head: HEAD,
      rows: shown,
      range: range(0, 1, 1, 2),
      filtered: false,
      sorted: true,
    })!;
    expect(quote.where).toBe("2 rows as shown, sorted");
    expect(quote.text).toBe("Trail\tMiles\nNorth pass\t15\nLake loop\t12");
    expect(
      cellsQuote({
        title: LOG,
        head: HEAD,
        rows: shown,
        range: range(0, 1, 1, 2),
        filtered: true,
        sorted: true,
      })?.where,
    ).toBe("2 rows as shown, filtered and sorted");
  });

  it("names a sheet, and counts its rows, since its table starts at its first used cell", () => {
    const quote = cellsQuote({
      title: "trail-log.xlsx",
      sheet: "Week 2",
      head: HEAD,
      rows: ROWS,
      range: range(0, 0, 2, 1),
      ...asShown,
    })!;
    expect(quote.where).toBe("sheet Week 2, 3 rows");
    expect(chip(quote)).toContain(
      `<b>trail-log.xlsx</b><span title="sheet Week 2, 3 rows">sheet Week 2, 3 rows</span>`,
    );
    expect(splitQuotes(quotedMessage([quote], "")).quotes).toEqual([quote]);
  });

  it("#1593: the chip, Remove and sent quote name the same sheet, including commas and breaks", () => {
    for (const sheet of ["Jan, Feb", "Jan Feb", ",", "Jan\nFeb", "\\n", "Jan， Feb"]) {
      const quote = cellsQuote({
        title: "book.xlsx",
        sheet,
        head: HEAD,
        rows: ROWS,
        range: range(0, 0, 0, 0),
        ...asShown,
      })!;
      const place = "sheet " + sheet.replace("\n", "↵") + ", 1 row";
      expect(chip(quote)).toContain(">" + place + "</span>");
      expect(chip(quote)).toContain("Remove the quote of " + place + " from book.xlsx");
      const text = composedText([], [quote], "Why?");
      expect(recalled(text).quotes).toEqual([quote]);
      const html = renderToStaticMarkup(createElement(QuotedText, { text, words: (rest) => rest }));
      expect(html).toContain("book.xlsx · " + place);
    }
  });

  it("collects no more than one passage carries, and is cut with the sentence that says so", () => {
    const long = Array.from({ length: 2_000 }, (_, at) => [
      String(at + 1),
      "x".repeat(40),
      "1",
      "",
    ]);
    let read = 0;
    // Counts the rows read: past the bound, no more are.
    const rows = new Proxy(long, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) read += 1;
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    const quote = cellsQuote({
      title: LOG,
      head: HEAD,
      rows,
      range: range(0, 0, 1_999, 2),
      ...asShown,
    })!;
    expect(quote.cut).toBe(true);
    expect(quote.text.length).toBeLessThanOrEqual(MAX_QUOTE_CHARS);
    expect(quote.text.startsWith("Day\tTrail\tMiles\n1\t")).toBe(true);
    expect(read).toBeLessThan(30);
    // Its place is still the rows selected.
    expect(quote.where).toBe("rows 2–2001");
    expect(quotedMessage([quote], "").split("\n")[0]).toBe(
      `> Quoting "${LOG}", rows 2–2001, cut to its first 1,000 characters:`,
    );
  });

  it("carries a cell's formula, markup or command as its text, and never as any of them", () => {
    const rows = [
      ["=SUM(C2:C3)", "[map](https://example.test/trail)", "/reset all", "<b>bold</b>"],
      ["/skill summarize", "**12**", "@otto", '> Quoting "x", row 1:'],
    ];
    const quote = cellsQuote({
      title: LOG,
      head: HEAD,
      rows,
      range: range(0, 0, 1, 3),
      ...asShown,
    })!;
    expect(quote.text).toBe(
      [
        "Day\tTrail\tMiles\tNote",
        "=SUM(C2:C3)\t[map](https://example.test/trail)\t/reset all\t<b>bold</b>",
        '/skill summarize\t**12**\t@otto\t> Quoting "x", row 1:',
      ].join("\n"),
    );
    // The message starts with the passage, never a command; the gateway's own commands, which
    // would drop a passage, are not read in it.
    const sent = composedText([], [quote], "What do these mean?");
    expect(sent.startsWith(`> Quoting "${LOG}", rows 2–3:\n`)).toBe(true);
    expect(quotesRefusal([], [quote], "What do these mean?")).toBeNull();
    expect(splitQuotes(sent)).toEqual({
      command: "",
      quotes: [quote],
      words: "What do these mean?",
    });
    // Drawn as text: no link, no bold, nothing worked out.
    const html = renderToStaticMarkup(
      createElement(QuotedText, { text: sent, words: (rest: string) => rest }),
    );
    expect(html).toContain(
      "=SUM(C2:C3)\t[map](https://example.test/trail)\t/reset all\t&lt;b&gt;bold&lt;/b&gt;",
    );
    expect(html).not.toContain("<a");
    expect(html).not.toContain("<strong");
  });

  it("stays with the task, the gateway and the session it was made in", () => {
    const quote = cellsQuote({
      title: LOG,
      head: HEAD,
      rows: ROWS,
      range: range(0, 1, 1, 2),
      ...asShown,
    })!;
    const place: QuotePlace = {
      gatewayId: "gateway-cells",
      taskKey: "agent:otto:trail",
      sessionId: "s-a",
    };
    expect(addQuote(place, quote)).toBe("added");
    expect(quotesAt(place)).toMatchObject([quote]);
    // Another task, another gateway, another session with the key, or the session not known yet.
    expect(quotesAt({ ...place, taskKey: "agent:otto:other" })).toEqual([]);
    expect(quotesAt({ ...place, gatewayId: "gateway-other" })).toEqual([]);
    expect(quotesAt({ ...place, sessionId: "s-b" })).toEqual([]);
    expect(quotesAt({ gatewayId: place.gatewayId, taskKey: place.taskKey })).toEqual([]);
    // Another session confirmed under the key sends none of it.
    bindQuotes({ ...place, sessionId: "s-b" });
    expect(takeQuotes({ ...place, sessionId: "s-b" })!.quotes).toEqual([]);
    // Its own session sends it.
    const sending = takeQuotes(place)!;
    expect(sending.quotes).toMatchObject([quote]);
    sending.settle(true);
    expect(quotesAt(place)).toEqual([]);
    // A gateway that hasn't named itself keeps none.
    expect(addQuote({ gatewayId: null, taskKey: place.taskKey }, quote)).toBe("nowhere");
  });
});
