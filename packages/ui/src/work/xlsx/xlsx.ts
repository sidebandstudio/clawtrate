// A spreadsheet a bot handed over, read into plain tables of text (F-651), one per visible sheet,
// for the reader's own table view. It goes through the Word document's zip and XML readers and
// their bounds (docx/zip.ts, docx/xml.ts). Each cell shows what the file stored: text, a number as
// its format draws it or as written, a date or time as one when its number format says so, a
// percentage, TRUE or FALSE, an error as its text. A formula shows its last saved result and is
// never worked out. A merged range shows its value in its first cell. Nothing is fetched, followed
// or run: not an outside link, a data connection, a macro or a picture.
//
// Every number the file gives (rows, columns, string indexes, styles, formats, dates) is a whole
// number within its range before it is used (`intIn`). A sheet's XML is cut after the rows the
// table view draws before it is parsed, so a sheet of a million rows costs one scan of its text.

import {
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  MAX_XLSX_CELL_CHARS,
  MAX_XLSX_CELLS,
  MAX_XLSX_MERGES,
  MAX_XLSX_SHARED_STRINGS,
  MAX_XLSX_SHEETS,
  MAX_XLSX_TEXT,
} from "@clawtrate/core";
import { intIn, resolveTarget } from "../docx/docx.ts";
import { elements, parseXml, unescape as unescapeXml, xmlText, type XmlNode } from "../docx/xml.ts";
import { openZip, type Zip } from "../docx/zip.ts";
import type { Table } from "../table.ts";

/** What a workbook has that the preview doesn't show, each named once over the table. */
export type XlsxLeft =
  | "formulas"
  | "charts"
  | "pictures"
  | "formatting"
  | "hidden-sheets"
  | "links"
  | "connections"
  | "macros";

export type Sheet = {
  name: string;
  table: Table;
  empty: boolean;
  hiddenRows: number;
  hiddenColumns: number;
  /**
   * The formulas with no saved result (#6464), each `row:column` in the table's rows, counted from
   * 0. Their cells hold an empty string, as a blank's do. With no table, counted from A1.
   */
  unsaved: ReadonlySet<string>;
};
export type Workbook = {
  /** The visible sheets drawn, in the workbook's order: at most `MAX_XLSX_SHEETS`. */
  sheets: Sheet[];
  /** Every visible sheet the workbook has, drawn or not. */
  totalSheets: number;
  left: XlsxLeft[];
};

/** A workbook that can't be read at all. */
export class XlsxUnreadable extends Error {}

/** The most rows and columns a sheet may name: a sheet's own size. */
const SHEET_ROWS = 1_048_576;
const SHEET_COLUMNS = 16_384;
/** The latest day a date may have, 31 December 9999, in each calendar's count. */
const LAST_DAY = { 1900: 2_958_465, 1904: 2_957_003 } as const;
/** Shown for a sheet's name, at most. */
const MAX_SHEET_NAME_CHARS = 100;

const local = (name: string) => name.slice(name.indexOf(":") + 1);
const relKind = (type: string) => type.slice(type.lastIndexOf("/") + 1);
const textOf = (node: XmlNode | undefined): string =>
  node ? node.children.map((each) => (typeof each === "string" ? each : "")).join("") : "";
const cap = (text: string) =>
  text.length > MAX_XLSX_CELL_CHARS ? text.slice(0, MAX_XLSX_CELL_CHARS) : text;

// A literal escape starts with _x005F_: never scan the replacement a second time.
const decoded = (text: string) =>
  text.replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

function stringOf(node: XmlNode): string {
  const children = elements(node);
  const direct = children.find((each) => local(each.name) === "t");
  // A reading guide (rPh) is no part of the text.
  const text = direct
    ? textOf(direct)
    : children
        .filter((each) => local(each.name) === "r")
        .map((run) => textOf(elements(run).find((each) => local(each.name) === "t")))
        .join("");
  return cap(decoded(text));
}

/** `A1`'s column and row, each 1-based and within a sheet's size; null for anything else. */
export function cellRef(ref: string | undefined): { col: number; row: number } | null {
  const match = ref === undefined ? null : /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref);
  if (!match) return null;
  let col = 0;
  for (const letter of match[1]!.toUpperCase()) col = col * 26 + (letter.charCodeAt(0) - 64);
  const row = intIn(match[2], 1, SHEET_ROWS);
  return col >= 1 && col <= SHEET_COLUMNS && row !== null ? { col, row } : null;
}

// Number formats ------------------------------------------------------------------------------

/** Built-in formats that are dates or times (ECMA-376 18.8.30 and the East Asian ones). */
const DATE_FORMATS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54,
  55, 56, 57, 58,
]);

export type Shape =
  | { kind: "plain" }
  | {
      kind: "percent" | "number";
      decimals: number;
      minimum?: number;
      grouped?: boolean;
      positive?: string;
      negative?: string;
      zero?: string;
      format?: Intl.NumberFormat;
    }
  /** A whole number written over zeros, as a ZIP code (`00000`) or an ID (`000-00-0000`) is. */
  | { kind: "digits"; mask: string }
  | {
      kind: "date";
      date: boolean;
      time: boolean;
      seconds: boolean;
      decimals?: number;
      hours?: boolean;
      /** Elapsed time counted past a day: `[h]:mm` in hours, `[mm]:ss` in minutes, `[ss]`. */
      elapsed?: "h" | "m" | "s";
      minutes?: boolean;
    };

const BUILT_IN = new Map([
  [1, "0"],
  [2, "0.00"],
  [3, "#,##0"],
  [4, "#,##0.00"],
  [9, "0%"],
  [10, "0.00%"],
  [37, "#,##0;(#,##0)"],
  [38, "#,##0;(#,##0)"],
  [39, "#,##0.00;(#,##0.00)"],
  [40, "#,##0.00;(#,##0.00)"],
  [45, "mm:ss"],
  [46, "[h]:mm:ss"],
  [47, "mm:ss.0"],
]);

/** What a number format makes of a number: plain, a percentage, or a date or time. */
export function shapeOf(id: number, code: string | undefined): Shape {
  code ??= BUILT_IN.get(id);
  if (code === undefined)
    return DATE_FORMATS.has(id)
      ? {
          kind: "date",
          // Chinese, Japanese and Korean formats agree on clocks for 32 and 33. They differ on 34 and 35.
          date: ![18, 19, 20, 21, 32, 33].includes(id),
          time: [18, 19, 20, 21, 22, 32, 33].includes(id),
          seconds: [19, 21, 33].includes(id),
        }
      : { kind: "plain" };
  // Ignore colour, column padding and the text section. Keep literal currency and signs.
  const short = code.slice(0, 200);
  const sections = short
    .replace(/\[(?:black|blue|cyan|green|magenta|red|white|yellow|color ?\d+)\]|_[()]|\* /gi, "")
    .replace(/\[\$(\p{Sc})(?:-[\da-fA-F]+)?\]|\\([ ()\p{Sc}-])/gu, "$1$2")
    .replace(/;@$/, "")
    .split(";");
  const [positive = "", negative, zero] = sections;
  // A loss told from a profit by its colour alone: the colour isn't drawn, so its minus sign is.
  const byColour = negative === positive && /^\[[a-z]/i.test(short.split(";")[1] ?? "");
  if (sections.length === 1 && code.length <= 200 && /^0[0-]*0$/.test(positive))
    return { kind: "digits", mask: positive };
  const number = /^(?:\p{Sc}|"\p{Sc}")?((#,##)?0(?:\.(0*#*))?)(?: ?[%\p{Sc}]| ?"[^"]*")?$/u.exec(
    positive,
  );
  const dash = zero && /^\p{Sc}?"-"\?*$/u.test(zero);
  if (
    number &&
    code.length <= 200 &&
    sections.length <= 3 &&
    (negative === undefined ||
      (negative.includes(number[1]!) && negative.replace(/[()+-]/g, "") === positive)) &&
    (zero === undefined || zero === positive || dash)
  ) {
    const [, digits, group, fraction = ""] = number;
    const pattern = (section: string) => section.replace(digits!, "0").replaceAll('"', "");
    const percent = positive.endsWith("%");
    if (fraction.length <= 20)
      return {
        kind: percent ? "percent" : "number",
        decimals: fraction.length,
        ...(fraction.includes("#") && { minimum: fraction.indexOf("#") }),
        ...(group && { grouped: true }),
        ...(positive !== digits + (percent ? "%" : "") && { positive: pattern(positive) }),
        ...(negative && !byColour && { negative: pattern(negative) }),
        ...(dash && { zero: zero.replace(/["?]/g, "") }),
      };
  }

  // For unfamiliar sections, recognise dates and percentages by the first section.
  // Quoted and escaped letters are literals, and a numeric placeholder isn't a date.
  const bare = short
    .replace(/"[^"]*"|\\.|\[(?![hms]+\])[^\]]*\]/gi, "")
    .split(";")[0]!
    .toLowerCase();
  if (bare.includes("%")) {
    const fraction = /\.(0*#*)/.exec(bare)?.[1]?.slice(0, 20) ?? "";
    return {
      kind: "percent",
      decimals: fraction.length,
      ...(fraction.includes("#") && { minimum: fraction.indexOf("#") }),
    };
  }
  if (/general/.test(bare) || !/[dmyhs]/.test(bare) || /[0#?]/.test(bare.replace(/s\]?\.0+/, "s")))
    return { kind: "plain" };
  const elapsed = /\[(h{1,2}|m{1,2}|s{1,2})\]/.exec(bare)?.[1];
  const clock = elapsed ? bare.replace(`[${elapsed}]`, elapsed) : bare;
  const fraction = /s\.(0{1,6})/.exec(clock)?.[1];
  const time = /[hs]/.test(clock) || !!elapsed;
  return {
    kind: "date",
    date: /[dy]/.test(clock) || (clock.includes("m") && !time),
    time,
    seconds: clock.includes("s"),
    hours: clock.includes("h"),
    minutes: clock.includes("m"),
    decimals: fraction?.length ?? 0,
    ...(elapsed && { elapsed: elapsed[0] as "h" | "m" | "s" }),
  };
}

const two = (n: number) => String(n).padStart(2, "0");

/** A date serial as the file's calendar counts it, written plainly: `2026-11-30 14:05`. */
export function dateText(
  serial: number,
  shape: Extract<Shape, { kind: "date" }>,
  from1904: boolean,
): string | null {
  if (!Number.isFinite(serial) || serial < 0) return null;
  // Round once, before separating seconds from minutes, hours and days.
  const decimals = shape.decimals ?? 0;
  const scale = 10 ** decimals;
  let days = Math.floor(serial);
  const ticks = Math.round((shape.elapsed ? serial : serial - days) * 86_400 * scale);
  if (!Number.isSafeInteger(ticks)) return null;
  let seconds = Math.floor(ticks / scale);
  const fraction = decimals ? `.${String(ticks % scale).padStart(decimals, "0")}` : "";
  const last = two(seconds % 60) + fraction;
  if (shape.elapsed === "s") return String(seconds) + fraction;
  const tail = shape.seconds ? `:${last}` : "";
  if (shape.elapsed === "m") return `${Math.floor(seconds / 60)}${tail}`;
  if (shape.elapsed === "h") {
    const minutes = shape.minutes ? `:${two(Math.floor(seconds / 60) % 60)}${tail}` : "";
    return `${Math.floor(seconds / 3600)}${minutes}`;
  }
  // A time that rounds up to midnight is the next day's start, where the format shows a time; a
  // date alone is the day the serial is in.
  if (seconds === 86_400) {
    if (shape.time) days += 1;
    seconds = 0;
  }
  if (days > LAST_DAY[from1904 ? 1904 : 1900]) return null;
  let date: string;
  if (!from1904 && days === 60) date = "1900-02-29";
  else {
    // The 1900 calendar counts a 29 February 1900 that never was.
    const base = from1904
      ? Date.UTC(1904, 0, 1)
      : days < 60
        ? Date.UTC(1899, 11, 31)
        : Date.UTC(1899, 11, 30);
    const at = new Date(base + days * 86_400_000);
    date = `${at.getUTCFullYear()}-${two(at.getUTCMonth() + 1)}-${two(at.getUTCDate())}`;
  }
  const minutes = two(Math.floor(seconds / 60) % 60);
  const clock =
    shape.hours === false
      ? shape.minutes
        ? minutes + tail
        : last
      : `${two(Math.floor(seconds / 3600) % 24)}:${minutes}${tail}`;
  // Day zero of the 1900 calendar is no date (it would be 0 January 1900): a time alone. The 1904
  // calendar's day zero is 1 January 1904, a date like any other.
  const noDate = days === 0 && !from1904;
  if (shape.time && (!shape.date || noDate)) return clock;
  return shape.time ? `${date} ${clock}` : date;
}

const NUMBER = /^-?\d{1,20}(\.\d{1,20})?([Ee][+-]?\d{1,3})?$/;

/** A saved number past the 15 digits a spreadsheet keeps, as those: 2.6749999999999998 is 2.675. */
function keptDigits(text: string): string {
  if (!text.includes(".") || !/(?:\d\D?){16}/.test(text)) return text;
  const number = Number(text);
  return Math.abs(number) < 1e15 ? String(Number(number.toPrecision(15))).toUpperCase() : text;
}

/** `digits` over the zeros of `mask`, the last on the last; more digits than zeros go first. */
function masked(digits: string, mask: string): string {
  const zeros = mask.replaceAll("-", "").length;
  const padded = digits.padStart(zeros, "0");
  let at = padded.length - zeros;
  return padded.slice(0, at) + mask.replace(/0/g, () => padded[at++]!);
}

// The workbook ---------------------------------------------------------------------------------

type Style = { shape: Shape; formatted: boolean };

async function partOf(zip: Zip, name: string): Promise<XmlNode | null> {
  const bytes = await zip.read(name);
  if (!bytes) return null;
  const text = xmlText(bytes);
  if (text === null) throw new XlsxUnreadable("not text");
  return parseXml(text);
}

async function relsOf(zip: Zip, part: string) {
  const name = `${part.slice(0, part.lastIndexOf("/") + 1)}_rels/${part.slice(part.lastIndexOf("/") + 1)}.rels`;
  const root = await partOf(zip, name);
  const rels = new Map<string, { kind: string; target: string; external: boolean }>();
  for (const rel of root ? elements(root, "pr:Relationship") : [])
    rels.set(rel.attrs.Id ?? "", {
      kind: relKind(rel.attrs.Type ?? ""),
      target: rel.attrs.Target ?? "",
      external: rel.attrs.TargetMode === "External",
    });
  return rels;
}

/** The workbook in `bytes`, read; throws `XlsxUnreadable` when it can't be read at all. */
export async function readXlsx(bytes: Uint8Array): Promise<Workbook> {
  try {
    return await read(bytes);
  } catch (error) {
    throw error instanceof XlsxUnreadable ? error : new XlsxUnreadable(String(error));
  }
}

async function read(bytes: Uint8Array): Promise<Workbook> {
  const zip = openZip(bytes);
  const left = new Set<XlsxLeft>();
  const top = await relsOf(zip, "");
  const main = [...top.values()].find((rel) => rel.kind === "officeDocument" && !rel.external);
  const part = main ? resolveTarget("", main.target) : "xl/workbook.xml";
  const workbook = await partOf(zip, part);
  if (!workbook || local(workbook.name) !== "workbook") throw new XlsxUnreadable("no workbook");
  const rels = await relsOf(zip, part);
  const named = (kind: string) => {
    const rel = [...rels.values()].find((each) => each.kind === kind && !each.external);
    return rel ? resolveTarget(part, rel.target) : null;
  };
  const from1904 = ["1", "true"].includes(
    elements(workbook).find((each) => local(each.name) === "workbookPr")?.attrs.date1904 ?? "",
  );

  // Outside links and data connections are named, never read or followed.
  if (
    [...rels.values()].some((rel) => rel.kind === "externalLink") ||
    zip.names.some((name) => name.startsWith("xl/externalLinks/"))
  )
    left.add("links");
  if ([...rels.values()].some((rel) => rel.kind === "connections") || zip.has("xl/connections.xml"))
    left.add("connections");
  if (zip.has("xl/vbaProject.bin") || [...rels.values()].some((rel) => rel.kind === "vbaProject"))
    left.add("macros");
  if (zip.names.some((name) => name.startsWith("xl/charts/"))) left.add("charts");
  if (zip.names.some((name) => name.startsWith("xl/media/"))) left.add("pictures");

  // Shared strings: counted before any is kept.
  const strings: string[] = [];
  const sharedName = named("sharedStrings");
  const shared = sharedName ? await partOf(zip, sharedName) : null;
  for (const si of shared ? elements(shared) : []) {
    if (local(si.name) !== "si") continue;
    if (strings.length >= MAX_XLSX_SHARED_STRINGS) throw new XlsxUnreadable("too many strings");
    strings.push(stringOf(si));
  }

  // Styles: each cell style's number format, and whether it carries formatting not drawn.
  const styles: Style[] = [];
  const stylesName = named("styles");
  const stylesRoot = stylesName ? await partOf(zip, stylesName) : null;
  if (stylesRoot) {
    const codes = new Map<number, string>();
    const formats = elements(stylesRoot).find((each) => local(each.name) === "numFmts");
    for (const format of formats ? elements(formats) : []) {
      const id = intIn(format.attrs.numFmtId, 0, 1_000);
      if (id !== null && format.attrs.formatCode !== undefined)
        codes.set(id, format.attrs.formatCode);
    }
    const xfs = elements(stylesRoot).find((each) => local(each.name) === "cellXfs");
    for (const xf of xfs ? elements(xfs) : []) {
      if (local(xf.name) !== "xf") continue;
      const id = intIn(xf.attrs.numFmtId ?? "0", 0, 1_000) ?? 0;
      const shape = shapeOf(id, codes.get(id));
      const plain = shape.kind !== "plain" || id === 0 || id === 49;
      const decorated = ["fontId", "fillId", "borderId"].some(
        (key) => (xf.attrs[key] ?? "0") !== "0",
      );
      styles.push({ shape, formatted: decorated || !plain });
    }
  }

  // The sheets, in the workbook's order; hidden ones are named, never drawn.
  const sheetsNode = elements(workbook).find((each) => local(each.name) === "sheets");
  const listed = (sheetsNode ? elements(sheetsNode) : []).filter(
    (each) => local(each.name) === "sheet",
  );
  // A chart sheet is a chart, not cells: named in the line, and never counted as a sheet shown.
  const visible = listed.filter((each) => {
    const kind = rels.get(each.attrs["r:id"] ?? "")?.kind;
    if (kind === "chartsheet") {
      left.add("charts");
      return false;
    }
    const hidden = each.attrs.state === "hidden" || each.attrs.state === "veryHidden";
    if (hidden) left.add("hidden-sheets");
    return !hidden;
  });
  // What the page is handed is bounded as a whole: cells, and every character of every cell,
  // each use of a shared string counted again.
  const budget = { cells: MAX_XLSX_CELLS, chars: MAX_XLSX_TEXT };
  const sheets: Sheet[] = [];
  for (const node of visible.slice(0, MAX_XLSX_SHEETS)) {
    const rel = rels.get(node.attrs["r:id"] ?? "");
    const name = decoded(node.attrs.name ?? "").slice(0, MAX_SHEET_NAME_CHARS);
    const target =
      rel && !rel.external && rel.kind === "worksheet" ? resolveTarget(part, rel.target) : null;
    const data = target ? await zip.read(target) : null;
    const text = data ? xmlText(data) : null;
    if (text === null) throw new XlsxUnreadable("no sheet");
    sheets.push({ name, ...sheetOf(text, strings, styles, from1904, left, budget) });
  }
  return {
    sheets,
    totalSheets: visible.length,
    left: LEFT_ORDER.filter((each) => left.has(each)),
  };
}

// A sheet --------------------------------------------------------------------------------------

// Track every element's depth. A quoted > does not close a tag, and comments, processing
// instructions and CDATA can contain text that looks like a tag.
const TAG =
  /<!--|<\?|<!\[CDATA\[|<(\/?)([A-Za-z_][\w.:-]*)(?=[\s/>])([^<>"']*(?:(?:"[^"<]*"|'[^'<]*')[^<>"']*)*)>/g;
/** One attribute and its value, in either quote, as the XML reader reads it (docx/xml.ts). */
const ATTR = /\s*([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;

const hidden = (value: string | undefined) => value?.trim() === "1" || value?.trim() === "true";

function address(attrs: string) {
  let r: string | undefined;
  let hide = false;
  ATTR.lastIndex = 0;
  for (let match = ATTR.exec(attrs); match; match = ATTR.exec(attrs)) {
    const value = match[2] ?? match[3]!;
    if (match[1] === "r") r = unescapeXml(value);
    if (match[1] === "hidden") hide = hidden(unescapeXml(value));
  }
  return { r, hide };
}

// Count visible positions up to each file address. Range endpoints keep even overlapping
// column definitions bounded, and a merge can start or end inside a hidden range.
function visibility(changes: Int32Array | undefined) {
  let depth = 0;
  let count = 0;
  if (changes)
    for (let i = 1; i < changes.length; i++) {
      depth += changes[i]!;
      if (depth > 0) count++;
      changes[i] = count;
    }
  const through = (n: number) => n - (changes?.[n] ?? 0);
  return { count, through, hidden: (n: number) => through(n) === through(n - 1) };
}

/**
 * The first visible rows, with their original addresses. Past the limit only the text is
 * scanned, so the count still includes sparse rows and excludes hidden ones.
 */
export function sheetHead(text: string) {
  const numbers: number[] = [];
  const kept: string[] = [];
  let start = 0;
  let changes: Int32Array | undefined;
  let depth = 0;
  let root: string | undefined;
  let rootTag = "";
  let data: string | undefined;
  let cutAt = -1;
  let lastRow = 0;
  let row: number | null = null;
  let hide = false;
  const finishRow = () => {
    const n = row ?? lastRow + 1;
    lastRow = Math.max(lastRow, n);
    if (hide) {
      changes ??= new Int32Array(SHEET_ROWS + 1);
      changes[n]!++;
      if (n < SHEET_ROWS) changes[n + 1]!--;
    } else if (numbers.length < MAX_TABLE_ROWS) numbers.push(n);
  };
  TAG.lastIndex = 0;
  for (let match = TAG.exec(text); match; match = TAG.exec(text)) {
    const [, closing, name, attrs = ""] = match;
    if (!name) {
      const end = match[0] === "<!--" ? "-->" : match[0] === "<?" ? "?>" : "]]>";
      const at = text.indexOf(end, TAG.lastIndex);
      if (at < 0) throw new XlsxUnreadable("unclosed markup");
      TAG.lastIndex = at + end.length;
      continue;
    }
    if (closing) {
      depth -= 1;
      if (depth === 1 && name === data) {
        if (start < 0) start = match.index;
        break;
      }
      if (depth === 2 && data && local(name) === "row") finishRow();
      continue;
    }
    const parentDepth = depth;
    const selfClosing = attrs.endsWith("/");
    if (!selfClosing) depth += 1;
    const tag = local(name);
    if (parentDepth === 0) {
      root = name;
      rootTag = match[0];
    } else if (parentDepth === 1 && tag === "sheetData") {
      if (selfClosing) break;
      data = name;
    } else if (parentDepth === 2 && data && tag === "row") {
      const attrsOfRow = address(attrs);
      row = intIn(attrsOfRow.r, 1, SHEET_ROWS);
      hide = attrsOfRow.hide;
      // Skip hidden rows before parsing. A long run of them costs just one slice.
      if (cutAt < 0) {
        if (hide && start >= 0) {
          kept.push(text.slice(start, match.index));
          start = -1;
        } else if (!hide) {
          if (start < 0) start = match.index;
          if (numbers.length === MAX_TABLE_ROWS) cutAt = match.index;
        }
      }
      if (selfClosing) finishRow();
    } else if (parentDepth === 3 && row === null && data && tag === "c") {
      // With no number on the row, its first addressed cell places the whole row.
      row = cellRef(address(attrs).r)?.row ?? null;
    }
  }
  const rows = visibility(changes);
  const head = { rows, numbers, lastRow: rows.through(lastRow) };
  kept.push(text.slice(start, cutAt < 0 ? undefined : cutAt));
  if (cutAt < 0) return { ...head, text: kept.join(""), truncated: false, merges: null };
  if (!data || !root) throw new XlsxUnreadable("no sheet data");
  // The merged ranges come after the rows: read on their own, with the root's namespaces.
  const merges = /<((?:[A-Za-z_][\w.-]*:)?mergeCells)\b[\s\S]*?<\/\1>/.exec(text.slice(cutAt))?.[0];
  const spaces = rootTag.match(/\sxmlns(?::[\w.-]+)?="[^"]*"/g)?.join("") ?? "";
  return {
    ...head,
    text: `${kept.join("")}</${data}></${root}>`,
    truncated: true,
    merges: merges ? `<merges${spaces}>${merges}</merges>` : null,
  };
}

type Cell = { col: number; row: number; text: string };

function sheetOf(
  full: string,
  strings: string[],
  styles: Style[],
  from1904: boolean,
  left: Set<XlsxLeft>,
  budget: { cells: number; chars: number },
): Omit<Sheet, "name"> {
  const head = sheetHead(full);
  const root = parseXml(head.text);
  const data = elements(root).find((each) => local(each.name) === "sheetData");
  const cells: Cell[] = [];
  const formulas: Array<Omit<Cell, "text">> = [];
  let changes: Int32Array | undefined;
  for (const group of elements(root).filter((each) => local(each.name) === "cols")) {
    for (const col of elements(group)) {
      if (local(col.name) !== "col" || !hidden(col.attrs.hidden)) continue;
      const min = intIn(col.attrs.min, 1, SHEET_COLUMNS);
      const max = intIn(col.attrs.max, 1, SHEET_COLUMNS);
      if (min === null || max === null || min > max) continue;
      changes ??= new Int32Array(SHEET_COLUMNS + 1);
      changes[min]!++;
      if (max < SHEET_COLUMNS) changes[max + 1]!--;
    }
  }
  const cols = visibility(changes);
  const omitted = { hiddenRows: head.rows.count, hiddenColumns: cols.count };
  let index = 0;
  for (const row of data ? elements(data) : []) {
    if (local(row.name) !== "row") continue;
    const rowNumber = head.numbers[index++]!;
    let nextCol = 1;
    for (const c of elements(row)) {
      if (local(c.name) !== "c") continue;
      const ref = cellRef(c.attrs.r);
      const col = ref?.col ?? nextCol;
      nextCol = col + 1;
      const r = ref?.row ?? rowNumber;
      if (cols.hidden(col) || head.rows.hidden(r)) continue;
      const value = cellValue(c, strings, styles, from1904, left);
      const at = { col: cols.through(col), row: head.rows.through(r) };
      if (value !== "") cells.push({ ...at, text: value });
      else if (noSavedResult(c)) formulas.push(at);
    }
  }
  if (!cells.length)
    return {
      ...omitted,
      table: { rows: [], columns: 0, totalRows: head.lastRow, widest: 0 },
      empty: !head.truncated,
      unsaved: new Set(formulas.map(({ col, row }) => `${row - 1}:${col - 1}`)),
    };
  // The table starts at the first row and column the sheet uses and ends at the last, a formula
  // with no saved result among them (#6554).
  const used = formulas.length ? [...cells, ...formulas] : cells;
  let firstRow = Infinity;
  let firstCol = Infinity;
  let lastKeptRow = 0;
  let lastCol = 0;
  for (const cell of used) {
    firstRow = Math.min(firstRow, cell.row);
    firstCol = Math.min(firstCol, cell.col);
  }
  const rowsDrawn = Math.min(MAX_TABLE_ROWS, Math.max(head.lastRow, firstRow) - firstRow + 1);
  for (const cell of used)
    if (cell.row - firstRow < rowsDrawn) {
      lastKeptRow = Math.max(lastKeptRow, cell.row);
      lastCol = Math.max(lastCol, cell.col);
    }
  const widest = lastCol - firstCol + 1;
  const columns = Math.min(widest, MAX_TABLE_COLUMNS);
  // The cells kept, counted against the workbook's budget: past it, the sheet's rows end there.
  let keptRows = lastKeptRow - firstRow + 1;
  const grid: string[][] = [];
  for (const cell of cells) {
    const r = cell.row - firstRow;
    const k = cell.col - firstCol;
    if (r >= keptRows || k >= columns) continue;
    if (budget.cells <= 0 || budget.chars < cell.text.length) {
      // Out of room: this row and every later one, in this sheet and the next, aren't kept.
      keptRows = Math.min(keptRows, r);
      budget.chars = 0;
      continue;
    }
    budget.cells -= 1;
    budget.chars -= cell.text.length;
    (grid[r] ??= [])[k] = cell.text;
  }
  keptRows = Math.max(1, keptRows);
  const rows = Array.from({ length: keptRows }, (_, r) =>
    Array.from({ length: columns }, (_, k) => grid[r]?.[k] ?? ""),
  );
  const unsaved = new Set<string>();
  for (const { col, row } of formulas)
    if (rows[row - firstRow]?.[col - firstCol] === "")
      unsaved.add(`${row - firstRow}:${col - firstCol}`);
  // A merged range shows its value in its first cell, and nothing in the others.
  const mergeRoot = head.merges ? parseXml(head.merges) : root;
  const mergeList = elements(mergeRoot).find((each) => local(each.name) === "mergeCells");
  let merges = 0;
  for (const merge of mergeList ? elements(mergeList) : []) {
    if (local(merge.name) !== "mergeCell" || merges >= MAX_XLSX_MERGES) continue;
    merges += 1;
    const [from, to] = (merge.attrs.ref ?? "").split(":").map(cellRef);
    if (!from || !to) continue;
    const top = head.rows.through(from.row - 1) + 1 - firstRow;
    const bottom = Math.min(keptRows - 1, head.rows.through(to.row) - firstRow);
    const leftmost = cols.through(from.col - 1) + 1 - firstCol;
    const rightmost = Math.min(columns - 1, cols.through(to.col) - firstCol);
    const missing = head.rows.hidden(from.row) || cols.hidden(from.col);
    for (let r = Math.max(0, top); r <= bottom; r += 1)
      for (let k = Math.max(0, leftmost); k <= rightmost; k += 1)
        if (missing || r !== top || k !== leftmost) {
          rows[r]![k] = "";
          unsaved.delete(`${r}:${k}`);
        }
  }
  const totalRows = Math.max(keptRows, Math.max(head.lastRow, firstRow) - firstRow + 1);
  return { ...omitted, table: { rows, columns, totalRows, widest }, empty: false, unsaved };
}

/**
 * Whether an empty cell is a formula the file saved no result for. Only text can be saved empty:
 * a number, TRUE or FALSE, or an error with nothing in it was never saved.
 */
function noSavedResult(c: XmlNode): boolean {
  const child = (name: string) => elements(c).find((each) => local(each.name) === name);
  if (!child("f")) return false;
  if (c.attrs.t === "inlineStr") return !child("is");
  return c.attrs.t === "str" ? !child("v") : textOf(child("v")) === "";
}

/** A cell's text, as the file stored it. */
function cellValue(
  c: XmlNode,
  strings: string[],
  styles: Style[],
  from1904: boolean,
  left: Set<XlsxLeft>,
): string {
  const v = elements(c).find((each) => local(each.name) === "v");
  const raw = textOf(v);
  // A formula is never worked out: its last saved result is what shows.
  if (elements(c).some((each) => local(each.name) === "f")) left.add("formulas");
  const style = styles[intIn(c.attrs.s ?? "0", 0, styles.length - 1) ?? 0];
  if (style?.formatted) left.add("formatting");
  switch (c.attrs.t) {
    case "s": {
      const index = intIn(raw.trim(), 0, strings.length - 1);
      return index === null ? "" : strings[index]!;
    }
    case "inlineStr": {
      const is = elements(c).find((each) => local(each.name) === "is");
      return is ? stringOf(is) : "";
    }
    case "b":
      return raw.trim() === "1" ? "TRUE" : raw.trim() === "0" ? "FALSE" : cap(raw);
    case "str":
      return cap(decoded(raw));
    case "e":
    case "d":
      return cap(raw);
  }
  const saved = raw.trim();
  if (!NUMBER.test(saved)) return cap(raw);
  const text = keptDigits(saved);
  const shape = style?.shape;
  if (!shape || shape.kind === "plain" || !Number.isFinite(Number(text))) return text;
  if (shape.kind === "date") return dateText(Number(saved), shape, from1904) ?? text;
  if (shape.kind === "digits") {
    // Some programs save a whole number as 2134.0 or 2.134E+3.
    const number = Number(text);
    const whole = /^(-?)(\d+)$/.exec(Number.isSafeInteger(number) ? String(number) : text);
    return whole ? whole[1]! + masked(whole[2]!, shape.mask) : text;
  }
  if (shape.zero && Number(text) === 0) return shape.zero;
  // Give Intl the decimal string so rounding a percentage doesn't first round a binary product.
  shape.format ??= new Intl.NumberFormat("en-US", {
    style: shape.kind === "percent" ? "percent" : "decimal",
    useGrouping: shape.grouped ?? false,
    minimumFractionDigits: shape.minimum ?? shape.decimals,
    maximumFractionDigits: shape.decimals,
  });
  const number = shape.format.format(text.replace(/^-/, "") as `${number}`);
  const fill = (pattern: string) => pattern.replace("0", number.replace(/%$/, ""));
  if (text.startsWith("-") && shape.negative) return fill(shape.negative);
  const shown = shape.positive ? fill(shape.positive) : number;
  return text.startsWith("-") ? `-${shown}` : shown;
}

const LEFT_ORDER: XlsxLeft[] = [
  "formulas",
  "charts",
  "pictures",
  "formatting",
  "hidden-sheets",
  "links",
  "connections",
  "macros",
];
