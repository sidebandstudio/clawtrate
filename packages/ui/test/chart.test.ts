// A table seen as a chart (#1370, F-640): what each column holds and the first choices made from
// it, the scales and their ticks, missing values as gaps, every bound, text that looks like markup
// staying text, and the keys that step through the values.

import {
  MAX_CHART_LABEL_CHARS,
  MAX_CHART_POINTS,
  MAX_CHART_ROWS,
  MAX_CHART_SERIES,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  chartData,
  chartLayout,
  CHART_WORDS,
  choiceForKind,
  finiteGeometry,
  fitText,
  ROW_NUMBER,
  shownText,
  columnKinds,
  dateOf,
  dateTicks,
  firstChoice,
  hasValues,
  inspectKey,
  isGap,
  lineXColumns,
  MIN_BAR,
  numberOf,
  numberTicks,
  shortLabel,
  tickWords,
  valueColumns,
  valueWords,
} from "../src/work/chart.ts";
import { ChartDrawing, TableChart } from "../src/work/TableChart.tsx";
import { Select } from "../src/bots/parts.tsx";
import { act, create, type Renderer } from "./rail-harness.ts";

const LOG = [
  ["leg", "stop", "km", "climb_m", "surface"],
  ["L1", "Lake car park", "0", "0", "path"],
  ["L2", "Fern gully", "3.1", "120", "mud"],
  ["L3", "Ridge top", "6.0", "410", "rock"],
  ["L4", "Saddle", "7.5", "-35", "scree"],
  ["L11", "Car park", "23.0", "", "road"],
];
const head = LOG[0]!;
const body = LOG.slice(1);

it("#9013: a column with decimal commas is charted by its amounts, its cells said as written", () => {
  const rows = [
    ["Mai", "1.234,5"],
    ["Juni", "950"],
    ["Juli", "2.000"],
    ["August", "n/a"],
  ];
  const kinds = columnKinds(rows, 2);
  expect(kinds).toEqual(["text", "number"]);
  const choice = firstChoice(kinds)!;
  const data = chartData(["Monat", "Umsatz"], rows, kinds, choice);
  expect(data.rows.map((row) => row.values[0])).toEqual([1234.5, 950, 2000, null]);
  expect(data.rows[0]!.cells).toEqual(["1.234,5"]);
  // Filtered to a row that alone would read as two.
  const one = chartData(["Monat", "Umsatz"], rows.slice(2, 3), kinds, choice, rows);
  expect(one.rows[0]!.values).toEqual([2000]);
});

describe("#1370 F-640: what a table's columns hold, and the first choices", () => {
  it("F-640: numbers, dates, text and empty columns are told apart; a gap word or an empty cell is a gap", () => {
    expect(columnKinds(body, 5)).toEqual(["text", "text", "number", "number", "text"]);
    expect(
      columnKinds(
        [
          ["2026-05-14", "1,200", "n/a", ""],
          ["2026-05-15 08:30", "+7.5", "-", ""],
          ["", "-3e2", "", ""],
        ],
        4,
      ),
    ).toEqual(["date", "number", "empty", "empty"]);
    // A column with a word in it is text: it is never offered as values.
    expect(columnKinds([["4"], ["four"]], 1)).toEqual(["text"]);
    expect(numberOf("1,200")).toBe(1200);
    expect(numberOf("59.4%")).toBe(59.4);
    expect(numberOf("12 km")).toBeNull();
    expect(numberOf("1e999")).toBeNull();
    expect(dateOf("2026-05-14")).toBe(Date.UTC(2026, 4, 14));
    expect(dateOf("14/05/2026")).toBeNull();
  });

  it("#8915: a column of money is charted, a loss below zero, and two currencies in one column aren't", () => {
    const months = [
      ["May", "$1,234.50", "1"],
      ["June", "$(300.00)", "2"],
      ["July", "$-", "3"],
    ];
    const kinds = columnKinds(months, 3);
    expect(kinds).toEqual(["text", "number", "number"]);
    const choice = firstChoice(kinds)!;
    expect(choice.values).toEqual([1]);
    const data = chartData(["Month", "Profit", "Rank"], months, kinds, choice);
    expect(data.rows.map((row) => row.values[0])).toEqual([1234.5, -300, 0]);
    expect(data.rows.map((row) => row.cells[0])).toEqual(["$1,234.50", "$(300.00)", "$-"]);
    expect(columnKinds([["$5"], ["€4"]], 1)).toEqual(["text"]);
  });

  it("F-640: the first choices: bars by the first text or date column, of the first column of numbers; a line along dates; none with no numbers", () => {
    expect(firstChoice(columnKinds(body, 5))).toEqual({ kind: "bars", x: 0, values: [2] });
    expect(firstChoice(["date", "number", "number"])).toEqual({ kind: "line", x: 0, values: [1] });
    expect(firstChoice(["number", "number"])).toEqual({ kind: "bars", x: 1, values: [0] });
    expect(firstChoice(["text", "date"])).toBeNull();
    // Values are numbers alone and never the x; a line's x is a date first, then a number.
    expect(valueColumns(["text", "number", "date", "number"], 3)).toEqual([1]);
    // A line goes along a column only when a column of numbers is left to draw along it.
    expect(lineXColumns(["number", "text", "date"])).toEqual([2]);
    expect(lineXColumns(["number"])).toEqual([]);
  });
});

describe("#1370 F-640: scales and their ticks", () => {
  it("F-640: plain steps of 1, 2 or 5; negative values; bars from zero; one value and all equal given room", () => {
    expect(numberTicks(0, 24.2)).toMatchObject({ min: 0, max: 25, step: 5 });
    expect(numberTicks(-300, 410, 5, true)).toMatchObject({ min: -400, max: 600, step: 200 });
    expect(numberTicks(3, 7, 5, true).min).toBe(0);
    expect(numberTicks(-7, -3, 5, true).max).toBe(0);
    const one = numberTicks(6, 6);
    expect(one.min).toBeLessThan(6);
    expect(one.max).toBeGreaterThan(6);
    // All equal, as bars: from zero to the value, with ticks between.
    const equal = numberTicks(6, 6, 5, true);
    expect(equal.min).toBe(0);
    expect(equal.max).toBeGreaterThanOrEqual(6);
    expect(equal.ticks.length).toBeGreaterThan(2);
    expect(numberTicks(0, 0).ticks.length).toBeGreaterThan(1);
    expect(numberTicks(0.1, 0.3).ticks).toEqual([0.1, 0.15, 0.2, 0.25, 0.3]);
  });

  it("F-640: huge and tiny numbers have short ticks; a value inspected is exact", () => {
    const huge = numberTicks(0, 4.2e9);
    expect(huge.ticks.map((tick) => tickWords(tick, huge.step))).toContain("1B");
    expect(tickWords(0.00002, 0.00001)).toBe("2.0e-5");
    expect(tickWords(1.5, 0.5)).toBe("1.5");
    expect(valueWords(21.4)).toBe("21.4");
    expect(valueWords(0.000012345)).toBe("0.000012345");
    expect(valueWords(null)).toBe("No value");
  });

  it("#1584: month and year marks stay in the first century of the ISO calendar", () => {
    const months = dateTicks(Date.parse("0099-10-01"), Date.parse("0100-03-01"));
    expect(months.ticks).toEqual([
      { at: Date.parse("0099-11-01"), words: "Nov 99" },
      { at: Date.parse("0100-01-01"), words: "Jan 100" },
      { at: Date.parse("0100-03-01"), words: "Mar 100" },
    ]);
    const years = dateTicks(Date.parse("0000-01-01"), Date.parse("0099-01-01"));
    expect(years.ticks.map(({ at }) => new Date(at).getUTCFullYear())).toEqual([0, 20, 40, 60, 80]);
  });

  it("#1584: the chart accepts leap day in year zero and rejects it in year one", () => {
    expect(dateOf("0000-02-29")).toBe(Date.parse("0000-02-29"));
    expect(dateOf("0001-02-29")).toBeNull();
  });

  it("#1584: years 0 to 99 survive a space before a time with a zone", () => {
    expect([dateOf("0000-02-29 00:00Z"), dateOf("0099-01-01 03:00+02:00")]).toEqual([
      Date.parse("0000-02-29T00:00Z"),
      Date.parse("0099-01-01T03:00+02:00"),
    ]);
  });

  it("F-640: dates have ticks at whole days, months or years as the span asks", () => {
    const days = dateTicks(Date.UTC(2026, 4, 14), Date.UTC(2026, 4, 21));
    expect(days.ticks[0]!.words).toBe("14 May");
    expect(days.ticks.length).toBeLessThanOrEqual(8);
    const months = dateTicks(Date.UTC(2026, 0, 10), Date.UTC(2026, 11, 1));
    expect(months.ticks.every((tick) => / 2026$/.test(tick.words))).toBe(true);
    const years = dateTicks(Date.UTC(2001, 0, 1), Date.UTC(2026, 0, 1));
    expect(years.ticks.every((tick) => /^\d{4}$/.test(tick.words))).toBe(true);
    // One date: a day either side.
    expect(dateTicks(Date.UTC(2026, 4, 14), Date.UTC(2026, 4, 14)).ticks.length).toBeGreaterThan(0);
  });
});

describe("#1370 F-640: what a chart draws", () => {
  it("F-640: a missing or non-finite value is a gap, never zero; a line leaves out a row whose x is missing and takes its points in x order", () => {
    const kinds = columnKinds(body, 5);
    const bars = chartData(head, body, kinds, { kind: "bars", x: 0, values: [3] });
    expect(bars.rows.map((row) => row.values[0])).toEqual([0, 120, 410, -35, null]);
    const dated = [
      ["day", "cost"],
      ["2026-05-16", "38"],
      ["", "5"],
      ["2026-05-14", "64"],
      ["2026-05-15", "NaN"],
    ];
    const line = chartData(dated[0]!, dated.slice(1), columnKinds(dated.slice(1), 2), {
      kind: "line",
      x: 0,
      values: [1],
    });
    expect(line.rows.map((row) => row.whole)).toEqual(["2026-05-14", "2026-05-15", "2026-05-16"]);
    expect(line.rows.map((row) => row.values[0])).toEqual([64, null, 38]);
    expect(
      hasValues(
        chartData(head, [["L9", "", "", "", ""]], kinds, { kind: "bars", x: 0, values: [2] }),
      ),
    ).toBe(false);
  });

  it("F-640: rows, series, points and labels are each bounded, and what is left out is counted", () => {
    expect([MAX_CHART_ROWS, MAX_CHART_SERIES, MAX_CHART_POINTS, MAX_CHART_LABEL_CHARS]).toEqual([
      500, 4, 1_000, 64,
    ]);
    const wide = ["name", ...Array.from({ length: 6 }, (_, at) => `v${at}`)];
    const many = Array.from({ length: 600 }, (_, row) => [
      `r${row}`,
      ...wide.slice(1).map(() => String(row)),
    ]);
    const kinds = columnKinds(many, wide.length);
    // One series: the rows bound.
    const one = chartData(wide, many, kinds, { kind: "bars", x: 0, values: [1] });
    expect(one.rows).toHaveLength(MAX_CHART_ROWS);
    expect(one.left).toBe(100);
    // Six asked for: four drawn, and the points bound sets the rows.
    const all = chartData(wide, many, kinds, { kind: "bars", x: 0, values: [1, 2, 3, 4, 5, 6] });
    expect(all.series).toHaveLength(MAX_CHART_SERIES);
    expect(all.rows.length * all.series.length).toBeLessThanOrEqual(MAX_CHART_POINTS);
    expect(all.rows).toHaveLength(MAX_CHART_POINTS / MAX_CHART_SERIES);
    // A long label is cut with an ellipsis; the row keeps it whole.
    const long = "x".repeat(200);
    expect(shortLabel(long)).toHaveLength(MAX_CHART_LABEL_CHARS);
    expect(shortLabel(long).endsWith("…")).toBe(true);
    const labelled = chartData(
      head,
      [[long, "", "1", "", ""]],
      columnKinds([[long, "", "1", "", ""]], 5),
      {
        kind: "bars",
        x: 0,
        values: [2],
      },
    );
    expect(labelled.rows[0]!.whole).toBe(long);
    expect(CHART_WORDS.cut(one)).toBe(
      "The chart draws the first 500 rows shown; 100 more are in the table.",
    );
  });

  it("#1584: a capped line describes the rows it takes in axis order even when the table runs backwards", () => {
    const columns = ["day", "north", "south", "east", "west"];
    const rows = Array.from({ length: 252 }, (_, row) => [String(252 - row), "1", "2", "3", "4"]);
    const data = chartData(columns, rows, columnKinds(rows, columns.length), {
      kind: "line",
      x: 0,
      values: [1, 2, 3, 4],
    });
    expect(data.rows[0]!.x).toBe(1);
    expect(data.rows.at(-1)!.x).toBe(250);
    expect(CHART_WORDS.cut(data)).toBe(
      "The chart draws the first 250 rows along the horizontal axis, leaving 2 more in the table.",
    );
  });

  it("F-640: text that looks like markup stays text: in labels, ticks, the inspection and the text alternative", () => {
    const rows = [
      ["<script>alert(1)</script>", "3"],
      ['<img src="https://example.invalid/x.png">', "5"],
    ];
    const data = chartData(["<b>name</b>", "<i>v</i>"], rows, columnKinds(rows, 2), {
      kind: "bars",
      x: 0,
      values: [1],
    });
    const html = renderToStaticMarkup(
      createElement(ChartDrawing, { data, name: "<u>file</u>.csv" }),
    );
    expect(html).not.toMatch(/<script|<img|<b>|<i>|<u>/);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;b&gt;name&lt;/b&gt;");
  });

  it("F-640: the arrow keys step through the values, Home and End go to the ends, Escape clears", () => {
    expect(inspectKey("ArrowRight", null, 5)).toBe(0);
    expect(inspectKey("ArrowRight", 3, 5)).toBe(4);
    expect(inspectKey("ArrowRight", 4, 5)).toBe(4);
    expect(inspectKey("ArrowLeft", null, 5)).toBe(4);
    expect(inspectKey("ArrowLeft", 0, 5)).toBe(0);
    expect(inspectKey("ArrowDown", 1, 5)).toBe(2);
    expect(inspectKey("ArrowUp", 1, 5)).toBe(0);
    expect(inspectKey("Home", 3, 5)).toBe(0);
    expect(inspectKey("End", 0, 5)).toBe(4);
    expect(inspectKey("Escape", 2, 5)).toBe("clear");
    expect(inspectKey("Escape", null, 5)).toBeNull();
    expect(inspectKey("Enter", 2, 5)).toBeNull();
    expect(inspectKey("ArrowRight", null, 0)).toBeNull();
  });
});

describe("#1370 F-640: what the review held", () => {
  const measure = (text: string) => [...text].length * 6.4;

  it("F-640: a column of zeros draws from zero to one; the largest and smallest numbers a cell can hold have finite ticks", () => {
    const zeros = numberTicks(0, 0, 5, true);
    expect(zeros.min).toBe(0);
    expect(zeros.max).toBeGreaterThan(0);
    expect(zeros.step).toBeGreaterThan(0);
    for (const [low, high] of [
      [-1e308, 1e308],
      [5e-324, 1e-323],
      [0, 1e308],
    ] as const) {
      const ticks = numberTicks(low, high, 5, true);
      expect(ticks.step, `${low}..${high}`).toBeGreaterThan(0);
      expect(ticks.ticks.length).toBeGreaterThan(1);
      expect(finiteGeometry(ticks)).toBe(true);
    }
  });

  it("F-640: nothing that isn't finite is ever drawn: a line from 0 to 1e308 is drawn finite, and a drawing with a number that isn't is refused", () => {
    const rows = [
      ["0", "2"],
      ["1e308", "3"],
    ];
    const kinds = columnKinds(rows, 2);
    const line = chartData(["X", "Y"], rows, kinds, { kind: "line", x: 0, values: [1] });
    const geometry = chartLayout(line, 600, measure);
    expect(geometry).not.toBeNull();
    expect(finiteGeometry(geometry)).toBe(true);
    const zeros = [
      ["A", "0"],
      ["B", "0"],
    ];
    const bars = chartData(["Label", "Value"], zeros, columnKinds(zeros, 2), {
      kind: "bars",
      x: 0,
      values: [1],
    });
    expect(finiteGeometry(chartLayout(bars, 600, measure))).toBe(true);
    expect(chartLayout(bars, 600, measure)).not.toBeNull();
    // Worked divided first: a line from the most negative number a cell holds to the most positive.
    const ends = [
      ["-1e308", "1"],
      ["1e308", "2"],
    ];
    const wideLine = chartLayout(
      chartData(["X", "Y"], ends, columnKinds(ends, 2), { kind: "line", x: 0, values: [1] }),
      600,
      measure,
    );
    expect(wideLine).not.toBeNull();
    expect(wideLine!.xs[0]!).toBeLessThan(wideLine!.xs[1]!);
    // Whatever goes wrong on the way, a drawing with a number that isn't finite isn't drawn.
    expect(chartLayout(bars, 600, () => Number.NaN)).toBeNull();
    // The rule over the finished drawing.
    expect(finiteGeometry({ bars: [{ x: 1, y: Number.NaN }] })).toBe(false);
    expect(finiteGeometry({ paths: ["M0 0L1 Infinity"] })).toBe(false);
    expect(finiteGeometry({ xs: [1, 2], words: "Infinite trail" })).toBe(true);
  });

  it("#1584: a label, a column or a value that says Infinity or NaN never refuses the chart", () => {
    const rows = [
      ["Infinity", "3"],
      ["NaN", "5"],
      ["Mount Infinity trail", "NaN"],
    ];
    const kinds = columnKinds([...rows, ["Ridge", "1"]], 2);
    const data = chartData(["Trail", "Infinity km"], [...rows, ["Ridge", "1"]], kinds, {
      kind: "bars",
      x: 0,
      values: [1],
    });
    const geometry = chartLayout(data, 900, measure);
    expect(geometry?.bars).toHaveLength(3);
    expect(geometry?.xTicks.map((tick) => tick.words)).toContain("Infinity");
    expect(finiteGeometry({ paths: ["M0 0LNaN 1"], words: "NaN" })).toBe(false);
  });

  it("#1584: bars too many for the width keep a width that tells them apart, in a wider chart; fewer stay in it", () => {
    const values = [1, 2, 3, 4];
    const rows = Array.from({ length: MAX_CHART_ROWS }, (_, row) => [
      `r${row}`,
      ...values.map((each) => String(row + each)),
    ]);
    const columns = ["name", "a", "b", "c", "d"];
    const kinds = columnKinds(rows, columns.length);
    for (const chosen of [values, [1]]) {
      const data = chartData(columns, rows, kinds, { kind: "bars", x: 0, values: chosen });
      const geometry = chartLayout(data, 600, measure)!;
      expect(geometry.width).toBeGreaterThan(600);
      expect(geometry.bars).toHaveLength(data.rows.length * chosen.length);
      let end = geometry.left;
      for (const bar of geometry.bars) {
        expect(bar.width).toBeGreaterThanOrEqual(MIN_BAR - 0.01);
        expect(bar.x).toBeGreaterThanOrEqual(end);
        end = bar.x + bar.width;
      }
      expect(end).toBeLessThanOrEqual(geometry.width);
    }
    const few = chartData(columns, rows.slice(0, 12), kinds, { kind: "bars", x: 0, values: [1] });
    expect(chartLayout(few, 600, measure)!.width).toBe(600);
    // A line is drawn in the width it has, however many its points.
    const line = chartData(columns, rows, kinds, { kind: "line", x: 1, values: [2] });
    expect(chartLayout(line, 600, measure)!.width).toBe(600);
  });

  it("#1584: the first and last labels under a chart that scrolls are whole, and no label meets the next", () => {
    const trails = ["Ridge over the old quarry", "Lake car park", "Fern gully", "Summit"];
    const rows = Array.from({ length: 200 }, (_, row) => [
      trails[row % trails.length]!,
      String(row),
    ]);
    const kinds = columnKinds(rows, 2);
    const data = chartData(["trail", "km"], rows, kinds, { kind: "bars", x: 0, values: [1] });
    for (const width of [350, 540]) {
      const geometry = chartLayout(data, width, measure)!;
      expect(geometry.width).toBeGreaterThan(width);
      const ends = geometry.xTicks.map((tick) => {
        expect(tick.words.length).toBeGreaterThan(6);
        const half = measure(tick.words) / 2;
        return [tick.x - half, tick.x + half] as const;
      });
      expect(ends[0]![0]).toBeGreaterThanOrEqual(0);
      expect(ends.at(-1)![1]).toBeLessThanOrEqual(geometry.width);
      ends.slice(1).forEach(([start], at) => expect(start).toBeGreaterThan(ends[at]![1]));
    }
  });

  it("#1584: large ticks close together are told apart; a number too small to hold is a gap, never zero", () => {
    const near = numberTicks(4_200_000_000, 4_210_000_000);
    const said = near.ticks.map((tick) => tickWords(tick, near.step));
    expect(new Set(said).size).toBe(said.length);
    expect(said).toContain("4.202B");
    expect(numberOf("1e-400")).toBeNull();
    expect(isGap("1e-400")).toBe(true);
    expect(numberOf("0e5")).toBe(0);
    expect(numberOf("-0.00")).toBe(-0);
  });

  it("#1584: an empty first column gives bars by the rows' numbers, and the only column of numbers isn't offered to go by", async () => {
    expect(firstChoice(["empty", "number"])).toEqual({ kind: "bars", x: ROW_NUMBER, values: [1] });
    expect(firstChoice(["empty", "number", "text"])).toEqual({ kind: "bars", x: 2, values: [1] });
    const offered = async (kinds: ReturnType<typeof columnKinds>) => {
      let tree: Renderer;
      await act(() => {
        tree = create(
          createElement(TableChart, {
            head: ["trail", "km", "climb"].slice(0, kinds.length),
            rows: [["Ridge", "3", "120"]],
            kinds,
            choice: firstChoice(kinds),
            onChoice: () => {},
            name: "log.csv",
          }),
        );
      });
      const { choices } = tree!.root.findAll((node) => node.type === Select)[0]!.props;
      await act(() => tree.unmount());
      return (choices as { label: string }[]).map(({ label }) => label);
    };
    expect(await offered(["text", "number"])).toEqual(["trail", "Row number"]);
    expect(await offered(["text", "number", "number"])).toEqual([
      "trail",
      "km",
      "climb",
      "Row number",
    ]);
  });

  it("F-640: choosing Line keeps a column of numbers to draw, a one-column table has bars by its rows' numbers, and Line is off where it has nothing to go along", () => {
    const kinds = columnKinds(
      [
        ["a", "10", "3"],
        ["b", "20", "4"],
      ],
      3,
    );
    const line = choiceForKind(kinds, { kind: "bars", x: 0, values: [1] }, "line")!;
    expect(line.kind).toBe("line");
    expect(line.values.length).toBeGreaterThan(0);
    expect(line.values).not.toContain(line.x);
    const one = columnKinds([["10"], ["20"]], 1);
    expect(firstChoice(one)).toEqual({ kind: "bars", x: ROW_NUMBER, values: [0] });
    expect(choiceForKind(one, firstChoice(one)!, "line")).toBeNull();
    const data = chartData(["Value"], [["10"], ["20"]], one, firstChoice(one)!);
    expect(data.rows.map((row) => row.whole)).toEqual(["1", "2"]);
    expect(data.xName).toBe("Row");
  });

  it("F-640: the inspection and the text alternative keep each cell as written; a column of percentages and plain numbers isn't charted; a number too large to hold is a gap; a day not in the calendar isn't a date", () => {
    const tiny = [
      ["A", "1e-12"],
      ["B", "2e-12"],
    ];
    const data = chartData(["Label", "Value"], tiny, columnKinds(tiny, 2), {
      kind: "bars",
      x: 0,
      values: [1],
    });
    expect(data.rows.map((row) => row.cells[0])).toEqual(["1e-12", "2e-12"]);
    const html = renderToStaticMarkup(createElement(ChartDrawing, { data, name: "tiny.csv" }));
    expect(html).toContain("<td>1e-12</td>");
    expect(columnKinds([["10%"], ["20%"], ["0.3"]], 1)).toEqual(["text"]);
    expect(columnKinds([["10%"], ["20%"]], 1)).toEqual(["number"]);
    const huge = [
      ["A", "10"],
      ["B", "1e400"],
      ["C", "20"],
      ["D", "Infinity"],
    ];
    expect(columnKinds(huge, 2)).toEqual(["text", "number"]);
    expect(
      chartData(["L", "V"], huge, columnKinds(huge, 2), {
        kind: "bars",
        x: 0,
        values: [1],
      }).rows.map((row) => row.values[0]),
    ).toEqual([10, null, 20, null]);
    expect(dateOf("2026-02-30")).toBeNull();
    expect(dateOf("2026-02-28 24:00")).toBeNull();
    expect(dateOf("2024-02-29")).toBe(Date.UTC(2024, 1, 29));
  });

  it("F-640: a character that turns the text's direction is shown as its code; labels and ticks fit their room by their measured widths", () => {
    expect(shownText("Report\u202E123")).toBe("Report⟨U+202E⟩123");
    const rows = [["Report\u202E123", "5"]];
    const data = chartData(["Label", "Value"], rows, columnKinds(rows, 2), {
      kind: "bars",
      x: 0,
      values: [1],
    });
    const html = renderToStaticMarkup(createElement(ChartDrawing, { data, name: "r.csv" }));
    expect(html).not.toContain("\u202E");
    expect(html).toContain("⟨U+202E⟩");
    // Wide characters are measured as wide: each label fits the room its bars give it.
    const wide = (text: string) => [...text].length * 11;
    const many = Array.from({ length: 12 }, (_, at) => [`${"界".repeat(64)}${at}`, String(at + 1)]);
    const chart = chartData(["Label", "Value"], many, columnKinds(many, 2), {
      kind: "bars",
      x: 0,
      values: [1],
    });
    const geometry = chartLayout(chart, 350, wide)!;
    const band = geometry.plotWidth / many.length;
    const every =
      geometry.xTicks.length > 1
        ? (geometry.xTicks[1]!.x - geometry.xTicks[0]!.x) / band
        : many.length;
    for (const tick of geometry.xTicks) expect(wide(tick.words)).toBeLessThanOrEqual(band * every);
    expect(fitText("abcdef", 3 * 6.4 + 6.4, measure)).toBe("abc…");
    expect(fitText("abc", 100, measure)).toBe("abc");
  });

  it("F-640: a point alone between gaps keeps its marker on a long line", () => {
    const rows = Array.from({ length: 61 }, (_, x) => [String(x), x % 2 === 0 ? String(x) : ""]);
    const data = chartData(["X", "Y"], rows, columnKinds(rows, 2), {
      kind: "line",
      x: 0,
      values: [1],
    });
    const geometry = chartLayout(data, 600, measure)!;
    const points = geometry.lines[0]!.points;
    expect(points).toHaveLength(31);
    expect(points.every((point) => point.alone)).toBe(true);
  });
});

describe("#1370 F-640: what the chart's choices are called", () => {
  it("F-640: the column the bars or the line go by is named by its axis, starting with the word shown; the columns of values are named as values", () => {
    const kinds = columnKinds(body, 5);
    const choices = (choice: ReturnType<typeof firstChoice>) =>
      renderToStaticMarkup(
        createElement(TableChart, {
          head,
          rows: body,
          kinds,
          choice,
          onChoice: () => {},
          name: "log.csv",
        }),
      );
    const bars = choices(firstChoice(kinds));
    expect(bars).toMatch(
      /<label for="([^"]+)">By<\/label><button id="\1"[^>]* aria-label="By category: leg"/,
    );
    expect(bars).toContain('role="group" aria-label="Values drawn"');
    expect(bars).toMatch(/aria-pressed="true" aria-label="km values">km<\/button>/);
    expect(bars).toMatch(/aria-pressed="false" aria-label="climb_m values">climb_m<\/button>/);
    const line = choices(choiceForKind(kinds, firstChoice(kinds)!, "line"));
    expect(line).toMatch(/>Along<\/label><button [^>]*aria-label="Along the horizontal axis: /);
  });
});
