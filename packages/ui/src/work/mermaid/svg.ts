// The pictures of a diagram (F-639), written as SVG text by the app's own code: only its own
// elements, every number rounded, every piece of text escaped. Nothing from a diagram's source is
// written as markup, an attribute, an address or a style; the picture holds no link, script,
// outside reference or font file. The same diagram and colours always give the same text.

/** The colours a diagram is drawn in: the app's, read on the page as `rgb()` values. */
export type Colours = {
  /** The picture's own ground, so it reads the same in a message, a report or the large view. */
  ground: string;
  /** Text. */
  text: string;
  /** Lines, arrows and lifelines. */
  line: string;
  /** A box's fill. */
  box: string;
  /** A box's outline. */
  outline: string;
  /** A note's fill and outline. */
  note: string;
  noteLine: string;
  /** A block's tag and the numbers of messages. */
  accent: string;
  /** Text on the accent. */
  onAccent: string;
  /** A pie's slices, in order: the chart series' four, then the same a lightness step apart. */
  chart1: string;
  chart2: string;
  chart3: string;
  chart4: string;
  chart5: string;
  chart6: string;
  chart7: string;
  chart8: string;
};

/** The colours of a pie's slices, in order. */
export const sliceColours = (colours: Colours): string[] => [
  colours.chart1,
  colours.chart2,
  colours.chart3,
  colours.chart4,
  colours.chart5,
  colours.chart6,
  colours.chart7,
  colours.chart8,
];

/** The font every label is measured and drawn in: the system's sans, the same in both. */
export const FONT_FAMILY = "sans-serif";
export const FONT_SIZE = 14;
export const LINE_HEIGHT = 18;

/** Colours the page could not read, or read as something other than a colour value. */
export const FALLBACK_COLOURS: Colours = {
  ground: "rgb(240, 240, 238)",
  text: "rgb(17, 18, 19)",
  line: "rgb(85, 87, 91)",
  box: "rgb(240, 240, 238)",
  outline: "rgb(85, 87, 91)",
  note: "rgb(240, 240, 238)",
  noteLine: "rgb(13, 143, 119)",
  accent: "rgb(10, 110, 92)",
  onAccent: "rgb(255, 255, 255)",
  chart1: "rgb(42, 111, 201)",
  chart2: "rgb(196, 86, 31)",
  chart3: "rgb(15, 138, 95)",
  chart4: "rgb(154, 106, 0)",
  chart5: "rgb(23, 74, 143)",
  chart6: "rgb(138, 53, 16)",
  chart7: "rgb(10, 92, 63)",
  chart8: "rgb(102, 70, 0)",
};

const COLOUR =
  /^rgba?\(\s*\d{1,3}(\.\d+)?\s*,\s*\d{1,3}(\.\d+)?\s*,\s*\d{1,3}(\.\d+)?\s*(,\s*(0|1|0?\.\d+)\s*)?\)$/;

/** Each colour as given when it is an `rgb()` or `rgba()` value, else the fallback's. */
export function checkedColours(given: Partial<Record<keyof Colours, unknown>>): Colours {
  const out = { ...FALLBACK_COLOURS };
  for (const key of Object.keys(out) as Array<keyof Colours>) {
    const value = given[key];
    if (typeof value === "string" && COLOUR.test(value)) out[key] = value;
  }
  return out;
}

/** Whether a character may appear in XML text: no control character but tab and line ends. */
const allowed = (code: number) =>
  code === 0x09 ||
  code === 0x0a ||
  code === 0x0d ||
  (code >= 0x20 && code < 0xd800) ||
  (code >= 0xe000 && code <= 0x10ffff && code !== 0xfffe && code !== 0xffff);

/** Text as SVG character data or an attribute value: nothing in it is markup. */
export function escapeText(text: string): string {
  let kept = "";
  for (const char of text) if (allowed(char.codePointAt(0)!)) kept += char;
  return kept
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const NAMED: Record<string, string> = { quot: '"', amp: "&", lt: "<", gt: ">" };
/** A character written as its code in a label (`#59;`, `#quot;`), without its semicolon. */
export const CODE = "#(?:3[2-9]|[4-9]\\d|\\d{3,}|quot|amp|lt|gt)";

/** A label's text, each character written as its code read as that character: a code that is no
 * character's stays as it is written. */
export const decoded = (label: string): string =>
  label.replace(new RegExp(`${CODE};`, "g"), (code) => {
    const name = code.slice(1, -1);
    return NAMED[name] ?? (allowed(Number(name)) ? String.fromCodePoint(Number(name)) : code);
  });

/** A number written for SVG: rounded to a tenth, never `NaN` or an infinity. */
export const n = (value: number): string =>
  Number.isFinite(value) ? String(Math.round(value * 10) / 10) : "0";

type Attrs = Record<string, string | number>;

const attrs = (list: Attrs) =>
  Object.entries(list)
    .map(([key, value]) => ` ${key}="${typeof value === "number" ? n(value) : escapeText(value)}"`)
    .join("");

export const rect = (a: Attrs) => `<rect${attrs(a)}/>`;
export const line = (a: Attrs) => `<line${attrs(a)}/>`;
export const circle = (a: Attrs) => `<circle${attrs(a)}/>`;
export const polygon = (points: Array<[number, number]>, a: Attrs) =>
  `<polygon points="${points.map(([x, y]) => `${n(x)},${n(y)}`).join(" ")}"${attrs(a)}/>`;
export const polyline = (points: Array<[number, number]>, a: Attrs) =>
  `<polyline points="${points.map(([x, y]) => `${n(x)},${n(y)}`).join(" ")}"${attrs(a)}/>`;

/** Lines of text, the first at `y`'s baseline, each `LINE_HEIGHT` below the one before. */
export function text(
  lines: string[],
  x: number,
  y: number,
  a: Attrs & { "text-anchor"?: "start" | "middle" | "end" },
): string {
  const spans = lines
    .map(
      (each, index) =>
        `<tspan x="${n(x)}" y="${n(y + index * LINE_HEIGHT)}">${escapeText(each)}</tspan>`,
    )
    .join("");
  return `<text${attrs({ "font-family": FONT_FAMILY, "font-size": FONT_SIZE, ...a })}>${spans}</text>`;
}

/** The whole picture, `width` by `height`, its parts in drawing order. */
export function picture(
  width: number,
  height: number,
  label: string,
  ground: string,
  parts: string[],
): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}" height="${n(height)}" ` +
    `viewBox="0 0 ${n(width)} ${n(height)}" role="img"><title>${escapeText(label)}</title>` +
    rect({ x: 0, y: 0, width, height, rx: 8, fill: ground }) +
    parts.join("") +
    `</svg>`
  );
}

/** How wide a line of text is at the diagram's size: the worker measures, a test stands in. */
export type Measure = (text: string, bold?: boolean) => number;
