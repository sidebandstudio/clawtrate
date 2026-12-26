// A pie chart (F-639), read and drawn by the app's own code. Only the declaration's own shape is
// read: `pie`, with `showData` and a title if it gives them, a `title` line, and `"label" : number`
// lines. Every number is a finite count that isn't negative, and their total is finite and more
// than nothing; anything else is refused and the block shows its source. The slices go clockwise
// from the top in the source's order, each numbered at its edge where the number has room, over a
// legend that gives every slice its number, colour, label, value and share, a very thin one too.
// Shares are rounded to a tenth of a percent and always add up to exactly 100.0%. Labels are a
// bot's text: drawn as text, a character that turns the direction shown as its code.

import { MAX_MERMAID_LABEL_CHARS, MAX_MERMAID_SLICES } from "@clawtrate/core";
import { shownText } from "../chart.ts";
import { DiagramRefused } from "./sequence.ts";
import {
  circle,
  type Colours,
  decoded,
  LINE_HEIGHT,
  type Measure,
  picture,
  polygon,
  rect,
  sliceColours,
  text,
} from "./svg.ts";

export type PieSlice = { label: string; value: string; amount: number };
export type Pie = { title: string | null; slices: PieSlice[] };

/** A count as written: digits, with a fraction if it has one. Never a sign, an exponent or more. */
const NUMBER = /^\d{1,15}(?:\.\d{1,6})?$/;
const HEADER = /^pie(?:\s+(showData))?(?:\s+title\s+(.*\S))?\s*$/;
const TITLE = /^title\s+(.*\S)\s*$/;
const SLICE = /^"([^"]*)"\s*:\s*(\S+)\s*$/;

/** Read a pie chart's source, its first statement `pie`. */
export function parsePie(source: string): Pie {
  const lines = source.split(/\r\n|\r|\n/);
  let header = false;
  let title: string | null = null;
  const slices: PieSlice[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const number = at + 1;
    const statement = lines[at]!.trim();
    if (statement === "" || statement.startsWith("%%")) continue;
    let match: RegExpExecArray | null;
    if (!header) {
      match = HEADER.exec(statement);
      if (!match) throw new DiagramRefused("parse", number);
      header = true;
      if (match[2] !== undefined) title = decoded(match[2]);
      continue;
    }
    if ((match = TITLE.exec(statement))) {
      title = decoded(match[1]!);
      continue;
    }
    match = SLICE.exec(statement);
    if (!match) throw new DiagramRefused("parse", number);
    const label = decoded(match[1]!).trim();
    if (label === "" || !NUMBER.test(match[2]!)) throw new DiagramRefused("parse", number);
    if ([...label].length > MAX_MERMAID_LABEL_CHARS) throw new DiagramRefused("bound", number);
    if (slices.length >= MAX_MERMAID_SLICES) throw new DiagramRefused("bound", number);
    slices.push({ label, value: match[2]!, amount: Number(match[2]) });
  }
  if (!header || slices.length === 0) throw new DiagramRefused("parse", lines.length);
  const total = slices.reduce((sum, each) => sum + each.amount, 0);
  if (!(Number.isFinite(total) && total > 0)) throw new DiagramRefused("parse");
  return { title, slices };
}

/** A count as written, in whole millionths: exact, as a Number past 2^53 isn't. */
const millionths = (value: string): bigint => {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole! + fraction.padEnd(6, "0"));
};

/**
 * Each slice's share in tenths of a percent, from its count as written, adding up to exactly
 * 1,000: each its exact share rounded down, the tenths left given to the largest remainders,
 * earliest first; and a slice of more than nothing shown as at least 0.1%, its tenth taken from
 * the largest share. The remainders are whole numbers out of the total, so two are equal only
 * when the shares' fractions are.
 */
export function sharesOf(values: string[]): number[] {
  const amounts = values.map(millionths);
  const total = amounts.reduce((sum, each) => sum + each, 0n);
  const tenths = amounts.map((each) => Number((each * 1000n) / total));
  const rests = amounts.map((each) => (each * 1000n) % total);
  let left = 1000 - tenths.reduce((sum, each) => sum + each, 0);
  const order = rests
    .map((rest, at) => ({ at, rest }))
    .sort((a, b) => (a.rest === b.rest ? a.at - b.at : a.rest > b.rest ? -1 : 1));
  for (const { at } of order) {
    if (left <= 0) break;
    tenths[at]! += 1;
    left -= 1;
  }
  amounts.forEach((each, at) => {
    if (each > 0n && tenths[at] === 0) {
      const largest = tenths.indexOf(Math.max(...tenths));
      tenths[largest]! -= 1;
      tenths[at] = 1;
    }
  });
  return tenths;
}

/** A share in tenths of a percent, as the legend writes it. */
export const shareText = (tenths: number): string => `${(tenths / 10).toFixed(1)}%`;

export type Box = { x: number; y: number; w: number; h: number };
export type PieLayout = {
  width: number;
  height: number;
  title: { lines: string[]; box: Box } | null;
  cx: number;
  cy: number;
  r: number;
  slices: Array<{
    label: string;
    labelLines: string[];
    value: string;
    share: string;
    /** Where the slice starts and ends, in radians clockwise from the top. */
    start: number;
    end: number;
    /** Its number at the pie's edge, when that has room. */
    number: Box | null;
    /** Its line in the legend: number, colour, label and value with share. */
    entry: Box;
  }>;
};

const MARGIN = 16;
const RADIUS = 80;
/** How far out from the pie's edge a slice's number sits, and how large it is drawn. */
const NUMBER_OUT = 13;
const NUMBER_SIZE = 12;
/** The legend: the number and colour before the text, the text wrapped at this width. */
const KEY = 38;
const LABEL_WIDTH = 240;
const ENTRY_GAP = 6;

/** Text wrapped to `width` at its spaces, a word longer than a line broken where it must be. */
export function wrap(words: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let current = "";
  const pieces = words.split(/\s+/).flatMap((word) => {
    if (measure(word) <= width) return [word];
    const parts: string[] = [];
    let part = "";
    for (const char of word) {
      if (part !== "" && measure(part + char) > width) {
        parts.push(part);
        part = "";
      }
      part += char;
    }
    return part ? [...parts, part] : parts;
  });
  for (const piece of pieces) {
    const tried = current === "" ? piece : `${current} ${piece}`;
    if (current !== "" && measure(tried) > width) {
      lines.push(current);
      current = piece;
    } else current = tried;
  }
  if (current !== "" || lines.length === 0) lines.push(current);
  return lines;
}

const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Lay a pie chart out: its title, the pie, and its legend under it. */
export function layoutPie(pie: Pie, measure: Measure): PieLayout {
  const plain = (each: string) => measure(each);
  const title =
    pie.title === null ? null : wrap(shownText(pie.title), 320, (t) => measure(t, true));
  const titleH = title ? title.length * LINE_HEIGHT + 8 : 0;
  const shares = sharesOf(pie.slices.map((each) => each.value));
  const entries = pie.slices.map((each, at) => {
    const labelLines = wrap(shownText(each.label), LABEL_WIDTH, plain);
    const valueLine = `${each.value} · ${shareText(shares[at]!)}`;
    const w = KEY + Math.max(...labelLines.map(plain), plain(valueLine));
    return { labelLines, valueLine, w, h: (labelLines.length + 1) * LINE_HEIGHT };
  });
  const legendW = Math.max(...entries.map((each) => each.w));
  const pieW = 2 * (RADIUS + NUMBER_OUT + 12);
  const titleW = title ? Math.max(...title.map((line) => measure(line, true))) : 0;
  const width = 2 * MARGIN + Math.max(pieW, legendW, titleW);
  const cx = width / 2;
  const cy = MARGIN + titleH + NUMBER_OUT + 10 + RADIUS;
  const total = pie.slices.reduce((sum, each) => sum + each.amount, 0);
  // The last slice that isn't nothing closes the turn: those after it have no width.
  const closing = pie.slices.map((each) => each.amount > 0).lastIndexOf(true);
  let angle = 0;
  let y = cy + RADIUS + NUMBER_OUT + 16;
  const numbers: Box[] = [];
  const slices = pie.slices.map((each, at) => {
    const start = angle;
    angle = at >= closing ? 2 * Math.PI : angle + (each.amount / total) * 2 * Math.PI;
    const end = angle;
    // Its number at the edge, at the slice's middle, unless it would lie on another's.
    let number: Box | null = null;
    if (each.amount > 0) {
      const mid = (start + end) / 2;
      const label = String(at + 1);
      const w = (measure(label) * NUMBER_SIZE) / 14 + 4;
      const h = 15;
      const nx = cx + (RADIUS + NUMBER_OUT) * Math.sin(mid);
      const ny = cy - (RADIUS + NUMBER_OUT) * Math.cos(mid);
      const box = { x: nx - w / 2, y: ny - h / 2, w, h };
      if (numbers.every((other) => !overlap(other, box))) {
        numbers.push(box);
        number = box;
      }
    }
    const entry = { x: MARGIN, y, w: entries[at]!.w, h: entries[at]!.h };
    y += entries[at]!.h + ENTRY_GAP;
    return {
      label: shownText(each.label),
      labelLines: entries[at]!.labelLines,
      value: each.value,
      share: shareText(shares[at]!),
      start,
      end,
      number,
      entry,
    };
  });
  return {
    width,
    height: y - ENTRY_GAP + MARGIN,
    title: title && {
      lines: title,
      box: { x: cx - titleW / 2, y: MARGIN, w: titleW, h: titleH - 8 },
    },
    cx,
    cy,
    r: RADIUS,
    slices,
  };
}

/**
 * What a person would see wrong in the picture, if anything: anything outside it, a legend line
 * on another, or a slice's number on another, on the title or on the legend.
 */
export function pieProblems(layout: PieLayout): string[] {
  const out: string[] = [];
  const within = (box: Box) =>
    box.x >= 0 && box.y >= 0 && box.x + box.w <= layout.width && box.y + box.h <= layout.height;
  const pieBox = {
    x: layout.cx - layout.r,
    y: layout.cy - layout.r,
    w: 2 * layout.r,
    h: 2 * layout.r,
  };
  if (!within(pieBox)) out.push("the pie outside the picture");
  if (layout.title && !within(layout.title.box)) out.push("the title outside the picture");
  layout.slices.forEach((slice, at) => {
    if (!within(slice.entry)) out.push(`legend line ${at} outside the picture`);
    if (slice.number && !within(slice.number))
      out.push(`number of slice ${at} outside the picture`);
    layout.slices.forEach((other, o) => {
      if (o <= at) return;
      if (overlap(slice.entry, other.entry)) out.push(`legend lines ${at} and ${o} overlap`);
      if (slice.number && other.number && overlap(slice.number, other.number))
        out.push(`numbers of slices ${at} and ${o} overlap`);
    });
    if (slice.number) {
      if (layout.title && overlap(slice.number, layout.title.box))
        out.push(`number of slice ${at} on the title`);
      layout.slices.forEach((other, o) => {
        if (overlap(slice.number!, other.entry))
          out.push(`number of slice ${at} on legend line ${o}`);
      });
    }
  });
  return out;
}

/** A slice's edge as points, from the centre round its arc, a point every two degrees or less. */
export function wedge(
  cx: number,
  cy: number,
  r: number,
  start: number,
  end: number,
): Array<[number, number]> {
  const steps = Math.max(1, Math.ceil((end - start) / (Math.PI / 90)));
  const points: Array<[number, number]> = [[cx, cy]];
  for (let at = 0; at <= steps; at += 1) {
    const angle = start + ((end - start) * at) / steps;
    points.push([cx + r * Math.sin(angle), cy - r * Math.cos(angle)]);
  }
  return points;
}

/**
 * What the page is handed besides the picture, so it can say each slice and show which one is
 * being read: the pie's place, and each slice's words, angles and legend line.
 */
export type PieData = {
  title: string | null;
  cx: number;
  cy: number;
  r: number;
  slices: Array<{
    label: string;
    value: string;
    share: string;
    start: number;
    end: number;
    entry: Box;
  }>;
};

export const pieData = (layout: PieLayout): PieData => ({
  title: layout.title && layout.title.lines.join(" "),
  cx: layout.cx,
  cy: layout.cy,
  r: layout.r,
  slices: layout.slices.map(({ label, value, share, start, end, entry }) => ({
    label,
    value,
    share,
    start,
    end,
    entry,
  })),
});

/** A pie chart's picture, in the app's colours. */
export function drawPie(layout: PieLayout, colours: Colours, label: string): string {
  const fills = sliceColours(colours);
  const parts: string[] = [];
  if (layout.title)
    parts.push(
      text(layout.title.lines, layout.cx, layout.title.box.y + LINE_HEIGHT - 4, {
        fill: colours.text,
        "font-weight": "bold",
        "text-anchor": "middle",
      }),
    );
  const drawn = layout.slices.filter((slice) => slice.end > slice.start);
  // The line between two slices never covers more than half of either.
  const between = (slice: PieLayout["slices"][number]) => {
    const at = drawn.indexOf(slice);
    const beside = [drawn.at(at - 1)!, slice, drawn[(at + 1) % drawn.length]!];
    return Math.min(1.5, ...beside.map((each) => ((each.end - each.start) * layout.r) / 2));
  };
  layout.slices.forEach((slice, at) => {
    if (slice.end <= slice.start) return;
    const style = {
      fill: fills[at]!,
      stroke: colours.ground,
      "stroke-width": between(slice),
    };
    // One slice that is the whole: a circle.
    if (drawn.length === 1)
      parts.push(circle({ cx: layout.cx, cy: layout.cy, r: layout.r, ...style }));
    else parts.push(polygon(wedge(layout.cx, layout.cy, layout.r, slice.start, slice.end), style));
  });
  layout.slices.forEach((slice, at) => {
    if (slice.number)
      parts.push(
        text([String(at + 1)], slice.number.x + slice.number.w / 2, slice.number.y + 11, {
          fill: colours.text,
          "font-size": NUMBER_SIZE,
          "text-anchor": "middle",
        }),
      );
    const { x, y } = slice.entry;
    parts.push(
      text([String(at + 1)], x + 8, y + LINE_HEIGHT - 4, {
        fill: colours.text,
        "font-size": NUMBER_SIZE,
        "text-anchor": "middle",
      }),
      rect({ x: x + 17, y: y + 3, width: 12, height: 12, rx: 2, fill: fills[at]! }),
      text(slice.labelLines, x + KEY, y + LINE_HEIGHT - 4, { fill: colours.text }),
      text(
        [`${slice.value} · ${slice.share}`],
        x + KEY,
        y + (slice.labelLines.length + 1) * LINE_HEIGHT - 4,
        { fill: colours.line },
      ),
    );
  });
  return picture(layout.width, layout.height, label, colours.ground, parts);
}
