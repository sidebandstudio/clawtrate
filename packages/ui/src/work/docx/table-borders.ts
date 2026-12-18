// A Word table's borders as collapsed CSS borders (#3343): the table's own lines, each cell's own
// over them, and the line between two rows decided a segment at a time. No stylesheet is imported
// here, so the drawing can be measured on its own.

import type { CSSProperties } from "react";
import type { Block, Border } from "./docx.ts";

/** `n` points on the sheet, at its scale. */
export const pt = (n: number) => `calc(${Math.round(n * 100) / 100} * var(--docx-pt))`;

/** A side of a cell as CSS: its line at the sheet's scale, never thinner than a pixel. */
export function sideStyle(border: Border | undefined): string {
  if (!border || border.line === "none" || border.width <= 0) return "none";
  const least = border.line === "double" ? "3px" : "1px";
  return `max(${least}, ${pt(border.width)}) ${border.line} var(--text)`;
}

type Table = Extract<Block, { kind: "table" }>;

/**
 * A line drawn by a row of its own between two rows, one cell for each segment: where the cells'
 * own sides can't draw every segment's line (`tableBorders`).
 */
export type RuleRow = Array<{ span: number; style: CSSProperties }>;

export type TableStyles = {
  /** Each cell's sides, by row and cell. */
  cells: CSSProperties[][];
  /** The line drawn above a row by a row of its own, by that row's index. */
  rules: Map<number, RuleRow>;
};

const DRAWN = { double: 4, solid: 3, dashed: 2, dotted: 1, none: 0 } as const;

/** Of two sides meeting, the one collapsed borders draw: the wider, then the stronger kind. */
function winner(a: Border | undefined, b: Border | undefined): Border | undefined {
  if (sideStyle(a) === "none") return b;
  if (sideStyle(b) === "none") return a;
  if (a!.width !== b!.width) return a!.width > b!.width ? a : b;
  return DRAWN[b!.line] > DRAWN[a!.line] ? b : a;
}

/** A row of its own drawing nothing but the line over each segment. */
const ruleStyle = (line: Border | undefined): CSSProperties => ({
  padding: 0,
  height: 0,
  fontSize: 0,
  lineHeight: 0,
  borderTop: sideStyle(line),
});

/**
 * Collapsed borders compete by width and style. Where either cell sets a shared edge, leave
 * the table line off its neighbour, even for an explicit "none".
 */
export function tableBorders({ rows, borders = {} }: Table): TableStyles {
  const cells = rows.map(({ cells: row }, at) =>
    row.map(({ borders: own = {} }, column) => {
      const left =
        column === 0 ? borders.left : row[column - 1]?.borders?.right ? undefined : borders.insideV;
      const right =
        column === row.length - 1
          ? borders.right
          : row[column + 1]?.borders?.left
            ? undefined
            : borders.insideV;
      return {
        borderLeft: sideStyle(own.left ?? left),
        borderRight: sideStyle(own.right ?? right),
        borderTop: sideStyle(own.top ?? (at === 0 ? borders.top : borders.insideH)),
        borderBottom: sideStyle(
          own.bottom ?? (at === rows.length - 1 ? borders.bottom : borders.insideH),
        ),
      } as CSSProperties;
    }),
  );
  const rules = new Map<number, RuleRow>();
  if (!borders.insideH) return { cells, rules };
  for (let row = 1; row < rows.length; row++) {
    const rule = betweenRows(row, borders.insideH);
    if (!rule) continue;
    // The row's own line stands for both sides: neither cell's side draws there.
    for (const each of cells[row - 1]!) each.borderBottom = "none";
    for (const each of cells[row]!) each.borderTop = "none";
    rules.set(row, rule);
  }
  return { cells, rules };

  /**
   * The line between two rows, a segment at a time: a stretch of grid columns where the same two
   * cells meet. Where one of them sets its side, the table line comes off the other's. A wide
   * cell's side covers several segments, so it comes off only where every other segment it covers
   * is still drawn by the cell across; otherwise a cell's explicit none is drawn as hidden, which
   * takes the line off its own segments only. Where neither can keep a segment's line, as two thin
   * lines set either side of a wide cell, a row of its own draws the line: a segment no cell sets
   * keeps the table's. Returns that row, or sets the cells' sides and returns nothing.
   */
  function betweenRows(rowAt: number, line: Border): RuleRow | undefined {
    const above = rows[rowAt - 1]!.cells;
    const below = rows[rowAt]!.cells;
    type Segment = { upper: number; lower: number; span: number };
    const meet: Segment[] = [];
    // Walk the two rows together by grid column. A wide cell can touch several on the other side.
    let upper = 0;
    let lower = 0;
    let upperEnd = above[0]?.span ?? 0;
    let lowerEnd = below[0]?.span ?? 0;
    let from = 0;
    while (upper < above.length && lower < below.length) {
      const end = Math.min(upperEnd, lowerEnd);
      meet.push({ upper, lower, span: end - from });
      from = end;
      if (upperEnd === end) upperEnd += above[++upper]?.span ?? 0;
      if (lowerEnd === end) lowerEnd += below[++lower]?.span ?? 0;
    }
    const sides = ["upper", "lower"] as const;
    type Which = (typeof sides)[number];
    const across = (which: Which): Which => (which === "upper" ? "lower" : "upper");
    const ownOf = (which: Which, at: number) =>
      which === "upper" ? above[at]!.borders?.bottom : below[at]!.borders?.top;
    // Each cell side's segments, worked out once.
    const segmentsOf = { upper: new Map<number, Segment[]>(), lower: new Map<number, Segment[]>() };
    for (const segment of meet)
      for (const which of sides) {
        const at = segment[which];
        segmentsOf[which].set(at, [...(segmentsOf[which].get(at) ?? []), segment]);
      }
    const key = (which: Which, at: number) => `${which} ${at}`;
    // An inherited side the table line must come off, and the segments whose cell across set theirs.
    const asked = new Map<string, { which: Which; at: number; by: Segment[] }>();
    for (const segment of meet)
      for (const which of sides) {
        const other = across(which);
        if (ownOf(which, segment[which]) || !ownOf(other, segment[other])) continue;
        const name = key(which, segment[which]);
        const entry = asked.get(name) ?? { which, at: segment[which], by: [] };
        entry.by.push(segment);
        asked.set(name, entry);
      }
    const off = new Set<string>();
    const hidden = new Set<string>();
    /** Whether a cell's explicit none, meeting only table lines, can take the line off itself. */
    const canHide = (which: Which, at: number) =>
      sideStyle(ownOf(which, at)) === "none" &&
      segmentsOf[which].get(at)!.every((segment) => !ownOf(across(which), segment[across(which)]));
    const askersHide = (entry: { which: Which; by: Segment[] }) =>
      entry.by.every((segment) => canHide(across(entry.which), segment[across(entry.which)]));
    const hide = (entry: { which: Which; by: Segment[] }) => {
      for (const segment of entry.by)
        hidden.add(key(across(entry.which), segment[across(entry.which)]));
    };
    /** The segments a side needs drawn by the cell across: none of them set by either cell. */
    const needs = (which: Which, at: number) =>
      segmentsOf[which].get(at)!.filter((segment) => !ownOf(across(which), segment[across(which)]));
    for (const entry of asked.values()) {
      const blocked = needs(entry.which, entry.at).filter((segment) =>
        off.has(key(across(entry.which), segment[across(entry.which)])),
      );
      if (blocked.length === 0) {
        off.add(key(entry.which, entry.at));
        continue;
      }
      if (askersHide(entry)) {
        hide(entry);
        continue;
      }
      // Its askers draw lines of their own, so it must come off: give back the sides across it
      // needs, where their own askers can take the line off themselves.
      for (const segment of blocked) {
        const back = asked.get(key(across(entry.which), segment[across(entry.which)]))!;
        if (!askersHide(back)) continue;
        off.delete(key(back.which, back.at));
        hide(back);
      }
      off.add(key(entry.which, entry.at));
    }
    const lost = meet.some(
      (segment) =>
        !ownOf("upper", segment.upper) &&
        !ownOf("lower", segment.lower) &&
        off.has(key("upper", segment.upper)) &&
        off.has(key("lower", segment.lower)),
    );
    if (lost)
      return meet.map((segment): RuleRow[number] => ({
        span: segment.span,
        style: ruleStyle(
          ownOf("upper", segment.upper) || ownOf("lower", segment.lower)
            ? winner(ownOf("upper", segment.upper), ownOf("lower", segment.lower))
            : line,
        ),
      }));
    for (const name of off) setSide(name, "none");
    for (const name of hidden) setSide(name, "hidden");
    return undefined;

    function setSide(name: string, value: string) {
      const [which, at] = name.split(" ") as [Which, string];
      if (which === "upper") cells[rowAt - 1]![Number(at)]!.borderBottom = value;
      else cells[rowAt]![Number(at)]!.borderTop = value;
    }
  }
}
