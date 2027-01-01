// A Word document a bot handed over, read into a small tree of plain kinds (F-650): headings with
// their level, paragraphs, runs of text with their marks, lists with their items' numbers and
// levels, tables, pictures, line and page breaks and notes. Each kind is drawn by the app's own
// components (DocxView.tsx); no markup, attribute or address from the file is ever drawn as such.
//
// What it reads: the main part (`word/document.xml`, or whatever `_rels/.rels` names), its
// relationships, styles (for headings and list styles), numbering, footnotes and endnotes, the
// headers and footers its sections use, its settings (only whether even pages have their own), and
// the pictures inside the file, as PNG, JPEG, GIF or WebP only, at most `MAX_PICTURE_BYTES` each.
// What it never loads or runs: a picture or link kept outside the file, an embedded object, a
// macro, a field's code (only the result the file stored is shown, and a form's tick or choice; in
// a header or footer a page number's or count's code is matched against `PAGE` and `NUMPAGES`,
// never run, so the sheet's own number and the count of sheets can stand in), an embedded font.
// Tracked changes are read as accepted. What a document has that this can't show is named once
// (`left`).
//
// Each header and footer part is read once, into the same kinds as the body, and each section says
// which part each of its pages draws (`SectionFrames`): the first page's own (`w:titlePg`), even
// pages' own (`w:evenAndOddHeaders`), the default for the rest. A kind a section doesn't give is
// the section before's, as in Word.
//
// How it is laid out, as bounded numbers and named choices only: each paragraph's alignment, line
// spacing, indents, space before and after, size and family of type (`Look`), each run's own size
// and family, and each section's page size and margins (`PageLayout`). A font's name is read only
// to choose serif, sans or mono (`familyOf`); no font is ever loaded from the file. Where Word last
// broke the body's pages (`w:lastRenderedPageBreak`), a page starts too; a paragraph a page splits
// is two blocks, `continues` and `continued`. Nothing is measured.

import {
  isReducedPictureArea,
  MAX_DOCX_BLOCKS,
  MAX_DOCX_CELLS,
  MAX_DOCX_CHARS,
  MAX_DOCX_NESTING,
  MAX_DOCX_PICTURES,
  MAX_PICTURE_BYTES,
  pictureDimensions,
  pictureTypeOf,
} from "@clawtrate/core";
import { child, elements, parseXml, xmlText, type XmlNode } from "./xml.ts";
import { Comments, type CommentRef } from "./comments.ts";
import { symbolOf } from "./symbols.ts";
import { openZip, type Zip } from "./zip.ts";

/** The local family a font of the file is drawn in: never the file's own font. */
export type Family = "serif" | "sans" | "mono";

export type Marks = {
  bold?: true;
  italic?: true;
  underline?: true;
  strike?: true;
  sup?: true;
  sub?: true;
  highlight?: true;
  /** The run's own size in points, where it sets one. */
  size?: number;
  /** The run's own family, where it sets one. */
  family?: Family;
};

/**
 * How a paragraph is set, as its file and its styles say; only what they set is here. Lengths are
 * in points. `first` is the first line's indent, negative for a hanging one. A line is a multiple
 * of a single line, or exact or at least a number of points.
 */
export type Look = {
  align?: "start" | "center" | "end" | "justify";
  line?: { rule: "multiple" | "exact" | "atLeast"; value: number };
  before?: number;
  after?: number;
  start?: number;
  end?: number;
  first?: number;
  size?: number;
  family?: Family;
};

/**
 * A paragraph's look, and where a page splits it: `continues` on the part before a new page,
 * `continued` on the part after one. Only what is so is here.
 */
export type Split = { look?: Look; continues?: true; continued?: true };

/** A section's page: its size and margins, in points. */
export type PageLayout = {
  width: number;
  height: number;
  top: number;
  right: number;
  bottom: number;
  left: number;
};

export type Inline =
  | CommentRef
  | { kind: "text"; text: string; marks: Marks }
  | { kind: "break" }
  /** `href` only for a web link. An email address is part of the text to copy. */
  | { kind: "link"; href: string | null; content: Inline[] }
  | { kind: "picture"; picture: number; alt: string; width: number | null }
  | { kind: "note"; number: number }
  /**
   * A header's or footer's page number (`page`) or count of pages (`pages`): the sheet's own and
   * the count of sheets where the sheets are known, else `text`, the result the file stored.
   */
  | { kind: "page-field"; field: PageField; text: string; marks: Marks };

/** The fields a header or footer draws from its sheets: its page's number, the count of pages. */
export type PageField = "page" | "pages";

/**
 * Where a list item sits, in points from the margin: its text at `start`, its number `hanging`
 * points before it. As its numbering's level gives it, or the paragraph's own indent over that.
 */
export type ListIndent = { start: number; hanging: number };
export type ListItem = {
  label: string;
  content: Inline[];
  lists: ListBlock[];
  indent?: ListIndent;
} & Split;
export type ListBlock = { kind: "list"; ordered: boolean; items: ListItem[] };

/** A border's line, as one of the kinds drawn, and its width in points. */
export type Border = { line: "solid" | "double" | "dashed" | "dotted" | "none"; width: number };
export type Side = "top" | "bottom" | "left" | "right";
/** A table's borders: its outside edges, and the lines between its rows and its columns. */
export type TableBorders = Partial<Record<Side | "insideH" | "insideV", Border>>;
/** A cell's own borders, over its table's. */
export type Cell = { span: number; blocks: Block[]; borders?: Partial<Record<Side, Border>> };
export type Row = { header: boolean; cells: Cell[] };

export type Block =
  /** `title` for the document's Title style. */
  | ({ kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; content: Inline[]; title?: true } & Split)
  /** An empty `content`: an empty paragraph, drawn as one blank line. */
  | ({ kind: "paragraph"; content: Inline[] } & Split)
  | ListBlock
  /** `borders` only where the table or its style gives any; a table with none draws none. */
  | { kind: "table"; rows: Row[]; borders?: TableBorders }
  /** A new page; what follows it is on a page of `sections[section]`. */
  | { kind: "page"; section: number };

/** What a document has that the preview doesn't show, each named once over the text. */
export type Left =
  | "changes"
  | "comments"
  | "some-comments"
  | "text-boxes"
  | "shapes"
  | "charts"
  | "diagrams"
  | "equations"
  | "objects"
  | "linked-pictures"
  | "other-pictures"
  | "symbols"
  | "macros";

export type DocxPicture = { type: string; bytes: Uint8Array };

/** Which part a section's pages draw, by its number in `DocxDocument.parts`; none where absent. */
export type Frames = { default?: number; first?: number; even?: number };

/**
 * A section's header and footer: how far each sits from its page's top and bottom edge, in points,
 * which part each kind of page draws, and whether its first page draws its own (`w:titlePg`).
 */
export type SectionFrames = {
  header: number;
  footer: number;
  headers: Frames;
  footers: Frames;
  titlePage?: true;
};

export type DocxDocument = {
  blocks: Block[];
  notes: Array<{ number: number; blocks: Block[] }>;
  comments?: number;
  /** Each picture drawn, by its number in the tree; null for one that isn't drawn. */
  pictures: Array<DocxPicture | null>;
  left: Left[];
  /** Past a bound (`MAX_DOCX_BLOCKS` and the rest): what is drawn is the document's first part. */
  cut: boolean;
  /** Each section's page, in order; the first page is the first section's. Never empty. */
  sections: PageLayout[];
  /**
   * Each section's header and footer, by the same index as `sections`, and the parts they draw;
   * absent when no section draws one.
   */
  frames?: SectionFrames[];
  parts?: Block[][];
  /** Even pages draw their own header and footer (`w:evenAndOddHeaders`). */
  evenAndOdd?: true;
};

/** A document that can't be read at all. */
export class DocxUnreadable extends Error {}

type Rel = { type: string; target: string; external: boolean };
type Style = {
  name: string;
  basedOn: string | null;
  outline: number | null;
  num: { id: string; level: number } | null;
  /** Whether a paragraph in it starts a page; null where the style doesn't say. */
  pageBefore: boolean | null;
  /** Its paragraph and run settings, read when a paragraph or run in it is. */
  pPr: XmlNode | undefined;
  rPr: XmlNode | undefined;
  /** A table style's own borders, read once with the styles; its base's are merged per table. */
  borders: TableBorders;
};
type Level = { format: string; text: string; start: number; indent?: ListIndent };

/** Bold and italic as a style or a run sets them: on, off, or, where absent, as before. */
type Emphasis = { bold?: boolean; italic?: boolean };

/** `rPr`'s bold and italic over `into`: each one it sets, on or off, replaces the one before. */
function setEmphasis(into: Emphasis, rPr: XmlNode | undefined) {
  const bold = child(rPr, "w:b");
  if (bold) into.bold = isOn(bold);
  const italic = child(rPr, "w:i");
  if (italic) into.italic = isOn(italic);
}

/** Each line kind a file may give, as the one drawn; a map, so no other name finds anything. */
const LINES = new Map<string, Border["line"]>([
  ["none", "none"],
  ["nil", "none"],
  ["single", "solid"],
  ["thick", "solid"],
  ["double", "double"],
  ["triple", "double"],
  ["thinThickSmallGap", "double"],
  ["thickThinSmallGap", "double"],
  ["dotted", "dotted"],
  ["dashed", "dashed"],
  ["dashSmallGap", "dashed"],
  ["dotDash", "dashed"],
  ["dotDotDash", "dashed"],
]);

/** A border of the file: its kind (solid for one not named here), its width within 12 points. */
function borderOf(node: XmlNode | undefined): Border | undefined {
  if (!node) return undefined;
  const line = LINES.get(node.attrs["w:val"] ?? "") ?? "solid";
  if (line === "none") return { line, width: 0 };
  // Eighths of a point, at most 96 (12 points); half a point where it gives none.
  const eighths = intIn(node.attrs["w:sz"], 0, 96);
  return { line, width: eighths === null ? 0.5 : eighths / 8 };
}

/** Each border `borders` gives over `into`, by side: `start` and `end` as `left` and `right`. */
function setBorders(into: TableBorders, borders: XmlNode | undefined) {
  if (!borders) return;
  for (const [side, names] of [
    ["top", ["w:top"]],
    ["bottom", ["w:bottom"]],
    ["left", ["w:left", "w:start"]],
    ["right", ["w:right", "w:end"]],
    ["insideH", ["w:insideH"]],
    ["insideV", ["w:insideV"]],
  ] as const) {
    const border = borderOf(names.map((name) => child(borders, name)).find(Boolean));
    if (border) into[side] = border;
  }
}

/** The last segment of a relationship's type: `image`, `styles`, `hyperlink`… */
const relKind = (type: string) => type.slice(type.lastIndexOf("/") + 1);

const directoryOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/** A relationship's target, from the part it is named in, as a key of the zip (never a path). */
export function resolveTarget(from: string, target: string): string {
  const parts = (target.startsWith("/") ? target.slice(1) : directoryOf(from) + target).split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "..") out.pop();
    else if (part !== "." && part !== "") out.push(part);
  }
  return out.join("/");
}

/**
 * An address the reader may open (`http:` or `https:`) or show as text (`mailto:`),
 * never one that carries a user name or password, which a click would hand to the system.
 */
export function safeHref(target: string): string | null {
  const trimmed = target.trim();
  // No control character or space anywhere in it.
  for (let at = 0; at < trimmed.length; at += 1) {
    const code = trimmed.charCodeAt(at);
    if (code <= 0x20 || code === 0x7f || /\s/.test(trimmed[at]!)) return null;
  }
  try {
    const url = new URL(trimmed);
    if (url.username !== "" || url.password !== "") return null;
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** A refused address can be its own label, even across styled runs or a page break. */
function maskLinkLogin(target: string, label: Inline[], cut: boolean) {
  const match = /^([a-z][a-z\d+.-]*:\/\/)([^/?#]+)@/i.exec(target.trim());
  if (!match) return;
  const runs = label.filter((piece) => piece.kind === "text");
  const words = runs.map((run) => run.text).join("");
  const scheme = match[1]!.toLowerCase();
  const login = match[2]! + "@";
  const nextLogin = (from: number) => {
    for (let i = words.indexOf("://", from); i >= 0; i = words.indexOf("://", i + 3)) {
      const start = i + 3;
      if (
        start < scheme.length ||
        words.slice(start - scheme.length, start).toLowerCase() !== scheme
      )
        continue;
      if (words.startsWith(login, start)) return start;
      // The character limit may have cut the last address before its @.
      if (cut && start + login.length > words.length && login.startsWith(words.slice(start)))
        return start;
    }
    return -1;
  };
  let at = nextLogin(0);
  if (at < 0) return;
  // Keep each run on its own page and in its own style. Only the run where a login starts
  // gets the ellipsis, even when the rest of the login is in the next run.
  let offset = 0;
  for (const run of runs) {
    const end = offset + run.text.length;
    let keep = offset;
    let text = "";
    while (at >= 0 && at < end) {
      if (at >= offset) text += words.slice(keep, at) + "…";
      keep = at + match[2]!.length;
      if (keep > end) break;
      at = nextLogin(keep);
    }
    run.text = text + words.slice(keep, end);
    offset = end;
  }
}

/** Whether a wrapper's content holds a `name` element or another wrapper as a child of its own. */
const holds = (content: XmlNode, name: string) =>
  elements(content).some(
    (each) => each.name === name || each.name === "w:sdt" || each.name === "w:customXml",
  );

/**
 * The `name` children of `node`, those inside its content controls and custom XML too, as Word
 * shows them: a table's rows, a row's cells, put in `out`. Nested at most `MAX_DOCX_NESTING` deep.
 * A wrapper deeper than that isn't opened: when its own children hold a `name` element or another
 * wrapper, the walk stops there and returns false, `out` keeping what came before it; one whose
 * children hold neither shows nothing, and the walk goes on past it.
 */
function within(node: XmlNode, name: string, out: XmlNode[], depth = 0): boolean {
  for (const each of elements(node)) {
    let inner: XmlNode | undefined;
    if (each.name === name) out.push(each);
    else if (each.name === "w:sdt") inner = child(each, "w:sdtContent");
    else if (each.name === "w:customXml") inner = each;
    if (!inner) continue;
    if (depth < MAX_DOCX_NESTING ? !within(inner, name, out, depth + 1) : holds(inner, name))
      return false;
  }
  return true;
}

const isOn = (node: XmlNode | undefined) =>
  node !== undefined && !["0", "false", "off"].includes(node.attrs["w:val"] ?? "true");

function marksOf(rPr: XmlNode | undefined): Marks {
  const marks: Marks = {};
  if (!rPr) return marks;
  if (isOn(child(rPr, "w:b"))) marks.bold = true;
  if (isOn(child(rPr, "w:i"))) marks.italic = true;
  const highlight = child(rPr, "w:highlight")?.attrs["w:val"];
  if (highlight && highlight !== "none") marks.highlight = true;
  const u = child(rPr, "w:u");
  if (u && u.attrs["w:val"] !== "none") marks.underline = true;
  if (isOn(child(rPr, "w:strike")) || isOn(child(rPr, "w:dstrike"))) marks.strike = true;
  const align = child(rPr, "w:vertAlign")?.attrs["w:val"];
  if (align === "superscript") marks.sup = true;
  if (align === "subscript") marks.sub = true;
  return marks;
}

/** The first element named `name` at any depth under `node`. */
function find(node: XmlNode, name: string): XmlNode | undefined {
  for (const each of node.children) {
    if (typeof each === "string") continue;
    if (each.name === name) return each;
    const deeper = find(each, name);
    if (deeper) return deeper;
  }
  return undefined;
}

const ROMAN: Array<[number, string]> = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

/**
 * A whole number the file gives, written as digits with at most a minus, within `min` and `max`;
 * null for anything else (`1e400`, `1.5`, `-3` where levels start at 0, `12px`). No number from a
 * file is used before it passes here.
 */
export function intIn(value: string | undefined, min: number, max: number): number | null {
  if (value === undefined || !/^-?\d{1,10}$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

/** The highest number a list level starts at, as Word allows it. */
const MAX_LIST_START = 32_767;
/** The widest a picture is drawn from the size its document gives, in CSS pixels. */
const MAX_PICTURE_WIDTH = 4_096;

/** The most a length of the file is, in twentieths of a point: Word's largest page side, 22 in. */
const MAX_TWIPS = 31_680;

/** A length of the file in twentieths of a point, as points; null outside `min` to `max`. */
function points(value: string | undefined, min: number, max = MAX_TWIPS): number | null {
  const twips = intIn(value, min, max);
  return twips === null ? null : twips / 20;
}

/** Each alignment a file may give, as the one drawn; a map, so no other name finds anything. */
const ALIGN = new Map<string, NonNullable<Look["align"]>>([
  ["left", "start"],
  ["start", "start"],
  ["center", "center"],
  ["right", "end"],
  ["end", "end"],
  ["both", "justify"],
  ["distribute", "justify"],
  ["thaiDistribute", "justify"],
  ["lowKashida", "justify"],
  ["mediumKashida", "justify"],
  ["highKashida", "justify"],
]);

/** `pPr`'s alignment, spacing and indents over `look`: each one it sets replaces the one before. */
function setParagraph(look: Look, pPr: XmlNode | undefined) {
  if (!pPr) return;
  const align = ALIGN.get(child(pPr, "w:jc")?.attrs["w:val"] ?? "");
  if (align) look.align = align;
  const spacing = child(pPr, "w:spacing");
  if (spacing) {
    const before = points(spacing.attrs["w:before"], 0);
    if (before !== null) look.before = before;
    const after = points(spacing.attrs["w:after"], 0);
    if (after !== null) look.after = after;
    const rule = spacing.attrs["w:lineRule"] ?? "auto";
    const line = intIn(spacing.attrs["w:line"], 1, MAX_TWIPS);
    // A multiple is counted in 240ths of a line, an exact or least height in twips.
    if (line !== null && rule === "auto") look.line = { rule: "multiple", value: line / 240 };
    else if (line !== null && (rule === "exact" || rule === "atLeast"))
      look.line = { rule, value: line / 20 };
  }
  const ind = child(pPr, "w:ind");
  if (ind) setIndents(look, ind);
}

function setIndents(look: Look, ind: XmlNode) {
  const start = points(ind.attrs["w:start"] ?? ind.attrs["w:left"], -MAX_TWIPS);
  if (start !== null) look.start = start;
  const end = points(ind.attrs["w:end"] ?? ind.attrs["w:right"], -MAX_TWIPS);
  if (end !== null) look.end = end;
  // A hanging indent wins over a first line's, as in Word.
  const hanging = points(ind.attrs["w:hanging"], 0);
  const first = points(ind.attrs["w:firstLine"], 0);
  if (hanging !== null) look.first = hanging === 0 ? 0 : -hanging;
  else if (first !== null) look.first = first;
}

/** The theme's two fonts, as the families they are drawn in. */
type ThemeFamilies = { major: Family | null; minor: Family | null };

/** What every paragraph's look starts from: the document's defaults, its default style, its theme. */
type Looks = {
  pPr: XmlNode | undefined;
  rPr: XmlNode | undefined;
  style: string | null;
  theme: ThemeFamilies;
};

/** `rPr`'s size and family over `look`, when it sets them. */
function setRun(
  look: { size?: number; family?: Family },
  rPr: XmlNode | undefined,
  theme: ThemeFamilies,
) {
  if (!rPr) return;
  // Half-points, from 1 to 1638 points.
  const half = intIn(child(rPr, "w:sz")?.attrs["w:val"], 2, 3276);
  if (half !== null) look.size = half / 2;
  const fonts = child(rPr, "w:rFonts");
  if (fonts) {
    const themed = fonts.attrs["w:asciiTheme"] ?? fonts.attrs["w:hAnsiTheme"];
    const named = fonts.attrs["w:ascii"] ?? fonts.attrs["w:hAnsi"];
    const family = themed
      ? themed.startsWith("major")
        ? theme.major
        : themed.startsWith("minor")
          ? theme.minor
          : null
      : named !== undefined
        ? familyOf(named)
        : null;
    if (family) look.family = family;
  }
}

const MONO =
  /mono|code|courier|consol|menlo|monaco|lucida console|typewriter|andale|inconsolata|fixedsys/;
const SANS =
  /sans|arial|helvetica|calibri|aptos|verdana|tahoma|segoe|trebuchet|gothic|futura|roboto|\blato\b|montserrat|\binter\b|avenir|candara|corbel|ubuntu|poppins|nunito|raleway|frutiger|myriad|univers|optima|geneva|grotesk|grotesque|oswald|lucida grande|system-ui|sf pro|san francisco/;

/**
 * The local family a font of the file is drawn in: mono or sans for a font known as one, serif for
 * every other, known or not. Only this choice is kept; the name is never drawn or loaded.
 */
export function familyOf(name: string): Family {
  const lower = name.slice(0, 64).toLowerCase();
  if (MONO.test(lower)) return "mono";
  // A serif by name ("Noto Serif", "Roboto Slab"), but not "Sans Serif".
  if (lower.includes("slab") || (lower.includes("serif") && !lower.includes("sans")))
    return "serif";
  if (SANS.test(lower)) return "sans";
  return "serif";
}

/** A US Letter page with inch margins: Word's, where a section doesn't say. */
const LETTER: PageLayout = { width: 612, height: 792, top: 72, right: 72, bottom: 72, left: 72 };

/** A section's page, from its `sectPr`: Letter for what it doesn't give, or gives out of bounds. */
export function layoutOf(sectPr: XmlNode | undefined): PageLayout {
  const size = child(sectPr, "w:pgSz");
  const width = points(size?.attrs["w:w"], 1440) ?? LETTER.width;
  const height = points(size?.attrs["w:h"], 1440) ?? LETTER.height;
  const margins = child(sectPr, "w:pgMar");
  // A negative top or bottom margin is one text may not move past: the same room.
  const margin = (name: string, fallback: number) => {
    const at = points(margins?.attrs[name], -MAX_TWIPS);
    return at === null ? fallback : Math.abs(at);
  };
  let [top, right, bottom, left] = [
    margin("w:top", LETTER.top),
    margin("w:right", LETTER.right),
    margin("w:bottom", LETTER.bottom),
    margin("w:left", LETTER.left),
  ];
  // Margins that leave less than an inch of the page are not drawn as given.
  if (left + right > width - 72) [left, right] = [Math.min(72, width / 8), Math.min(72, width / 8)];
  if (top + bottom > height - 72)
    [top, bottom] = [Math.min(72, height / 8), Math.min(72, height / 8)];
  return { width, height, top, right, bottom, left };
}

/** Whether a section starts on a new page; one that runs on (`continuous`, `nextColumn`) doesn't. */
const startsPage = (sectPr: XmlNode | undefined) => {
  const type = child(sectPr, "w:type")?.attrs["w:val"];
  return type !== "continuous" && type !== "nextColumn";
};

/** A list number in its level's format; a number no count gives is written as digits. */
export function formatNumber(n: number, format: string): string {
  if (!Number.isSafeInteger(n) || n < 0) return String(n);
  switch (format) {
    case "decimalZero":
      return n < 10 ? `0${n}` : String(n);
    case "lowerLetter":
    case "upperLetter": {
      let letters = "";
      for (let rest = n; rest > 0; rest = Math.floor((rest - 1) / 26))
        letters = String.fromCharCode(97 + ((rest - 1) % 26)) + letters;
      return format === "upperLetter" ? letters.toUpperCase() : letters;
    }
    case "lowerRoman":
    case "upperRoman": {
      if (n <= 0 || n >= 4000) return String(n);
      let roman = "";
      let rest = n;
      for (const [value, digits] of ROMAN) for (; rest >= value; rest -= value) roman += digits;
      return format === "upperRoman" ? roman.toUpperCase() : roman;
    }
    default:
      return String(n);
  }
}

const BULLETS = ["•", "◦", "▪"];

/** Reads one document's tree, counting against its bounds as it goes. */
class Builder {
  readonly comments = new Comments();
  blocks = 0;
  cells = 0;
  chars = 0;
  cut = false;
  left = new Set<Left>();
  pictureTargets: string[] = [];
  noteOrder: Array<{ kind: "footnote" | "endnote"; id: string }> = [];
  private noteNumbers = new Map<string, number>();
  /**
   * Open fields, innermost last: in their code or their result, the marks of the run they begin
   * in, and a page field's result.
   */
  private fields: Array<{
    state: "code" | "result";
    code: string;
    marks: Marks;
    page?: true;
    /** A form's tick or choice, and the characters read before it: shown if no result adds any. */
    choice: string;
    from: number;
  }> = [];
  private inCode = 0;
  /** Reading a header or footer: a page number's or count's field is matched there. */
  private inFrame = false;
  /** The page field whose stored result is being read. */
  private pageField: Extract<Inline, { kind: "page-field" }> | null = null;
  /** Each list definition's counts: every list made from one goes on from the last. */
  private counters = new Map<readonly Level[], Array<number | undefined>>();
  /** The lists met so far: one that says where it starts does so at its first item only. */
  private met = new Set<string>();
  /** Reading the body's own blocks: not a table's, a note's or a comment's. */
  inBody = false;
  /** Each section's settings that ended in the body so far, in order. */
  readonly sectPrs: XmlNode[] = [];
  /** The new page each section ended in the body gives, by the section it starts. */
  readonly sectionPages = new Map<Block, number>();
  /** Nothing drawn yet since the document's start or its last new page. */
  private pageTop = true;
  /** The new page a section ended in the body gives, while nothing has come after it. */
  private topSection: Block | null = null;
  /**
   * A paragraph's own new page that came where only a section's had just begun, by the page it
   * stands in for: one of the two is kept, as the section starts a page or runs on (`read`).
   */
  readonly standIns = new Map<Block, Block>();
  /** The pieces of a paragraph that start where Word last broke a page. */
  private readonly rendered = new Set<Inline[]>();
  /** The bold and italic the paragraph being read sets for its runs, from its styles. */
  private emphasis: Emphasis = {};
  /** The paragraph before, in the same body, cell or note: for contextual spacing. */
  private previous: { style: string; look: Look; contextual: boolean } | null = null;

  private part: string;
  private rels: Map<string, Rel>;
  private readonly styles: Map<string, Style>;
  private readonly levels: (numId: string) => Level[] | null;
  private readonly starts: (numId: string, level: number) => number | null;
  private readonly look: Looks;

  constructor(
    part: string,
    rels: Map<string, Rel>,
    styles: Map<string, Style>,
    levels: (numId: string) => Level[] | null,
    starts: (numId: string, level: number) => number | null,
    look: Looks,
  ) {
    this.part = part;
    this.rels = rels;
    this.styles = styles;
    this.levels = levels;
    this.starts = starts;
    this.look = look;
  }

  /** Each note, header or footer starts with its own relationships and no open field. */
  readPart(part: string, rels: Map<string, Rel>) {
    this.part = part;
    this.rels = rels;
    this.previous = null;
    this.fields = [];
    this.inCode = 0;
  }

  /** A header's or footer's blocks, from its part, with no field left open from another part. */
  frame(root: XmlNode, part: string, rels: Map<string, Rel>): Block[] {
    this.readPart(part, rels);
    this.inFrame = true;
    try {
      return this.blocksOf(root, 1);
    } finally {
      this.inFrame = false;
      this.pageField = null;
    }
  }

  /** Room for one more block; the one whose text met a bound still shows its first part. */
  private block(): boolean {
    if (this.blocks >= MAX_DOCX_BLOCKS) {
      this.cut = true;
      return false;
    }
    this.blocks += 1;
    return true;
  }

  /** The blocks of a body, a cell, a note or a content control. */
  blocksOf(container: XmlNode, depth: number): Block[] {
    const out: Block[] = [];
    if (depth > MAX_DOCX_NESTING) {
      this.cut = true;
      return out;
    }
    // The list being filled while paragraphs keep being its items.
    let list: { block: ListBlock; numId: string } | null = null;
    const add = (block: Block) => {
      out.push(block);
      list = null;
      this.pageTop = block.kind === "page";
      // A section's page added again by the content control around its paragraph is still it.
      this.topSection = this.sectionPages.has(block) ? block : null;
    };
    for (const node of elements(container)) {
      if (this.cut) break;
      switch (node.name) {
        case "w:commentRangeStart":
        case "w:commentRangeEnd":
          this.comments.boundary(node);
          break;
        case "w:p": {
          for (const piece of this.paragraph(node)) {
            if (piece.kind === "item") {
              if (!this.block()) break;
              const item: ListItem = {
                label: piece.label,
                content: piece.content,
                lists: [],
                ...(piece.look ? { look: piece.look } : {}),
                ...(piece.indent ? { indent: piece.indent } : {}),
                // Only an item's first part is an item: it may run on to the next page.
                ...(piece.continues ? { continues: true as const } : {}),
              };
              if (!list || list.numId !== piece.numId) {
                const block: ListBlock = { kind: "list", ordered: piece.ordered, items: [] };
                out.push(block);
                list = { block, numId: piece.numId };
              }
              place(list.block, piece.level, item, piece.ordered);
              this.pageTop = false;
              this.topSection = null;
            } else if (piece.kind === "empty") {
              // An empty paragraph is room in Word; it ends no list.
            } else if (this.block()) add(piece);
          }
          // The body's section ends with this paragraph: the next starts a page unless it runs on.
          const sectPr = this.inBody ? child(child(node, "w:pPr"), "w:sectPr") : undefined;
          if (sectPr && !this.cut) {
            this.sectPrs.push(sectPr);
            const page: Block = { kind: "page", section: this.sectPrs.length };
            if (this.block()) {
              add(page);
              this.sectionPages.set(page, this.sectPrs.length);
              this.topSection = page;
            }
          }
          break;
        }
        case "w:tbl":
          if (this.block()) add(this.table(node, depth + 1));
          break;
        case "w:sdt": {
          const content = child(node, "w:sdtContent");
          if (content) for (const each of this.blocksOf(content, depth + 1)) add(each);
          break;
        }
        case "w:customXml":
        case "w:ins":
        case "w:moveTo":
          if (node.name !== "w:customXml") this.left.add("changes");
          for (const each of this.blocksOf(node, depth + 1)) add(each);
          break;
        case "w:del":
        case "w:moveFrom":
          this.left.add("changes");
          break;
        case "mc:AlternateContent": {
          const choice = child(node, "mc:Choice");
          if (choice) for (const each of this.blocksOf(choice, depth + 1)) add(each);
          break;
        }
        case "w:altChunk":
          this.left.add("objects");
          break;
        case "m:oMathPara":
          this.left.add("equations");
          break;
      }
    }
    return out;
  }

  private table(node: XmlNode, depth: number): Block {
    // A table's cells are not the body: a section never ends in one.
    const inBody = this.inBody;
    this.inBody = false;
    // A cell's paragraphs are neighbours of each other only.
    this.previous = null;
    try {
      const table = this.rows(node, depth);
      // Its borders: its style's, base first, then its own, where any gives one. Each style's own
      // were read once, with the styles.
      const tblPr = child(node, "w:tblPr");
      const borders: TableBorders = {};
      for (const style of this.style(child(tblPr, "w:tblStyle")?.attrs["w:val"]).reverse())
        Object.assign(borders, style.borders);
      setBorders(borders, child(tblPr, "w:tblBorders"));
      return Object.keys(borders).length ? { ...table, borders } : table;
    } finally {
      this.inBody = inBody;
      this.previous = null;
    }
  }

  private rows(node: XmlNode, depth: number): Extract<Block, { kind: "table" }> {
    const rows: Row[] = [];
    // Rows and cells wrapped past the bound aren't read: those before them are, then it is cut.
    const trs: XmlNode[] = [];
    const whole = within(node, "w:tr", trs);
    for (const tr of trs) {
      if (this.cut) break;
      const trPr = child(tr, "w:trPr");
      // A row deleted by a tracked change is read as accepted: gone.
      if (child(trPr, "w:del") !== undefined) {
        this.left.add("changes");
        continue;
      }
      const header = child(trPr, "w:tblHeader") !== undefined;
      const cells: Cell[] = [];
      const tcs: XmlNode[] = [];
      const wholeRow = within(tr, "w:tc", tcs);
      for (const tc of tcs) {
        // Cut inside a cell before this one (a table in it, its text): the row ends at that cell.
        if (this.cut) break;
        if (this.cells >= MAX_DOCX_CELLS) {
          this.cut = true;
          break;
        }
        this.cells += 1;
        const pr = child(tc, "w:tcPr");
        if (child(pr, "w:cellDel") !== undefined) {
          this.left.add("changes");
          continue;
        }
        const span = intIn(child(pr, "w:gridSpan")?.attrs["w:val"], 1, 64) ?? 1;
        const merge = child(pr, "w:vMerge");
        // A cell merged into the one above it shows nothing of its own.
        const continued = merge !== undefined && merge.attrs["w:val"] !== "restart";
        this.previous = null;
        const own: TableBorders = {};
        setBorders(own, child(pr, "w:tcBorders"));
        const { insideH: _h, insideV: _v, ...borders } = own;
        void _h;
        void _v;
        cells.push({
          span,
          blocks: continued ? [] : this.blocksOf(tc, depth),
          ...(Object.keys(borders).length ? { borders } : {}),
        });
      }
      rows.push({ header, cells });
      if (!wholeRow) this.cut = true;
    }
    if (!whole) this.cut = true;
    return { kind: "table", rows };
  }

  private style(id: string | undefined): Style[] {
    const chain: Style[] = [];
    for (let at = id; at && chain.length < 16;) {
      const style = this.styles.get(at);
      if (!style) break;
      chain.push(style);
      at = style.basedOn ?? undefined;
    }
    return chain;
  }

  /** A paragraph: a heading, a paragraph or a list item, split where it breaks to a new page. */
  private paragraph(p: XmlNode): Array<
    | Block
    | { kind: "empty" }
    | ({
        kind: "item";
        numId: string;
        level: number;
        label: string;
        ordered: boolean;
        content: Inline[];
        indent?: ListIndent;
      } & Split)
  > {
    const pPr = child(p, "w:pPr");
    const styleId = child(pPr, "w:pStyle")?.attrs["w:val"];
    const chain = this.style(styleId);
    // Set as the file sets it: its defaults, then its style's (the document's default style where
    // it names none), base first, then its own.
    const look: Look = {};
    setParagraph(look, this.look.pPr);
    setRun(look, this.look.rPr, this.look.theme);
    const looks = styleId === undefined ? this.style(this.look.style ?? undefined) : chain;
    const emphasis: Emphasis = {};
    setEmphasis(emphasis, this.look.rPr);
    for (const style of [...looks].reverse()) {
      setParagraph(look, style.pPr);
      setRun(look, style.rPr, this.look.theme);
      setEmphasis(emphasis, style.rPr);
    }
    this.emphasis = emphasis;
    setParagraph(look, pPr);
    // Contextual spacing: no space between it and a neighbour of its own style, on its side.
    const toggle =
      child(pPr, "w:contextualSpacing") ??
      looks.map((style) => child(style.pPr, "w:contextualSpacing")).find(Boolean) ??
      child(this.look.pPr, "w:contextualSpacing");
    const contextual = isOn(toggle);
    const style = styleId ?? this.look.style ?? "";
    const previous = this.previous;
    if (previous?.style === style) {
      if (previous.contextual) delete previous.look.after;
      if (contextual) delete look.before;
    }
    this.previous = { style, look, contextual };
    const set = Object.keys(look).length ? { look } : {};
    let heading: number | null = null;
    let title = false;
    for (const style of chain) {
      const named = /^heading ([1-9])$/i.exec(style.name);
      if (named) heading ??= Number(named[1]);
      else if (style.name.toLowerCase() === "title" && heading === null) {
        heading = 1;
        title = true;
      }
      if (style.outline !== null) heading ??= style.outline + 1;
    }
    const outline = child(pPr, "w:outlineLvl")?.attrs["w:val"];
    const outlineLevel = intIn(outline, 0, 8);
    if (outlineLevel !== null) heading = outlineLevel + 1;
    const numPr = child(pPr, "w:numPr");
    let num = numPr
      ? {
          id: child(numPr, "w:numId")?.attrs["w:val"] ?? "",
          level: intIn(child(numPr, "w:ilvl")?.attrs["w:val"] ?? "0", 0, 8) ?? 0,
        }
      : (chain.find((style) => style.num)?.num ?? null);
    if (num && (num.id === "0" || num.id === "")) num = null;

    const pieces: Inline[][] = [[]];
    this.inlines(p, {}, pieces);
    // A paragraph deleted or moved away by a tracked change is read as accepted: gone, and its
    // number with it.
    const mark = child(pPr, "w:rPr");
    if (
      (child(mark, "w:del") ?? child(mark, "w:moveFrom")) &&
      pieces.length === 1 &&
      pieces[0]!.every((each) => each.kind === "text" && each.text.trim() === "")
    )
      return [];
    const label = num ? this.label(num.id, Math.min(8, num.level)) : null;
    // A list's number is text drawn too: counted against the document's characters.
    if (label) label.text = this.charge(label.text);

    const out: ReturnType<Builder["paragraph"]> = [];
    // A paragraph set to start a page starts one, after what came before it: by its own setting,
    // else its style's, nearest first. Each page is charged once, where it is added
    // (`blocksOf`).
    const direct = child(pPr, "w:pageBreakBefore");
    const before = direct
      ? isOn(direct)
      : (chain.find((style) => style.pageBefore !== null)?.pageBefore ?? false);
    // A page this paragraph starts: not again where a page has just begun. Where only a section's
    // page has, it stands in for that one, which is left out if the section runs on.
    let top = this.pageTop;
    let section = this.topSection;
    const startPage = (always: boolean) => {
      const page: Block = { kind: "page", section: this.sectPrs.length };
      if (always || !top) out.push(page);
      else if (section) {
        out.push(page);
        this.standIns.set(page, section);
      } else return;
      top = true;
      section = null;
    };
    if (before && this.blocks > 0) startPage(false);
    const filled = pieces.map((content) =>
      content.some((each) => each.kind !== "text" || each.text.trim() !== ""),
    );
    // An empty paragraph is a blank line, at the size its paragraph mark gives. Its look is the
    // paragraph's own, so the next paragraph's contextual spacing still reaches it.
    if (pieces.length === 1 && !filled[0]) {
      setRun(look, child(pPr, "w:rPr"), this.look.theme);
      out.push({ kind: "paragraph", content: [], ...(Object.keys(look).length ? { look } : {}) });
      return out;
    }
    // The first and last parts with words: the number and the paragraph's ends belong to them.
    const first = filled.indexOf(true);
    const last = filled.lastIndexOf(true);
    pieces.forEach((content, index) => {
      // A page break always starts a page; where Word broke a page that has just begun (after a
      // break, a section, a paragraph set to start one), no other.
      if (index > 0) startPage(!this.rendered.has(content));
      if (!filled[index]) {
        out.push({ kind: "empty" });
        return;
      }
      top = false;
      section = null;
      // A part of a paragraph a page splits: before the new page, after it, or both.
      const split = {
        ...set,
        ...(index < last ? { continues: true as const } : {}),
        ...(index > first ? { continued: true as const } : {}),
      };
      if (heading !== null) {
        const level = Math.min(6, heading) as 1 | 2 | 3 | 4 | 5 | 6;
        const prefix: Inline[] =
          label?.text && index === first
            ? [{ kind: "text", text: `${label.text} `, marks: {} }]
            : [];
        out.push({
          kind: "heading",
          level,
          content: [...prefix, ...content],
          ...(title ? { title: true as const } : {}),
          ...split,
        });
      } else if (num && label && index === first)
        out.push({
          kind: "item",
          numId: num.id,
          level: Math.min(8, num.level),
          label: label.text,
          ordered: label.ordered,
          content,
          ...split,
          ...this.indentOf(pPr, look, label.indent),
        });
      else out.push({ kind: "paragraph", content, ...split });
    });
    return out;
  }

  /**
   * A list item's indent: the paragraph's own, where it sets one, over its numbering level's; none
   * where neither does, and the item sits as a list's always has.
   */
  private indentOf(
    pPr: XmlNode | undefined,
    look: Look,
    level: ListIndent | undefined,
  ): { indent?: ListIndent } {
    const ind = child(pPr, "w:ind");
    if (!ind) return level ? { indent: level } : {};
    // The level supplies each omitted value, even when the paragraph style also sets it.
    const position: Look = level ? { start: level.start, first: -level.hanging } : look;
    if (level) setIndents(position, ind);
    if (position.start === undefined) return {};
    return { indent: { start: position.start, hanging: Math.max(0, -(position.first ?? 0)) } };
  }

  /** The number a list item shows, counted as Word counts it, and whether its list is ordered. */
  private label(
    numId: string,
    level: number,
  ): { text: string; ordered: boolean; indent?: ListIndent } | null {
    const levels = this.levels(numId);
    if (!levels) return null;
    const counts = this.counters.get(levels) ?? [];
    this.counters.set(levels, counts);
    if (!this.met.has(numId)) {
      this.met.add(numId);
      for (let at = 0; at < 9; at += 1) if (this.starts(numId, at) !== null) counts[at] = undefined;
    }
    const startOf = (at: number) => this.starts(numId, at) ?? levels[at]?.start ?? 1;
    counts[level] = (counts[level] ?? startOf(level) - 1) + 1;
    for (let deeper = level + 1; deeper < 9; deeper += 1) counts[deeper] = undefined;
    const own = levels[level] ?? { format: "decimal", text: `%${level + 1}.`, start: 1 };
    const indent = own.indent ? { indent: own.indent } : {};
    if (own.format === "bullet") return { text: BULLETS[level % 3]!, ordered: false, ...indent };
    if (own.format === "none") return { text: "", ordered: false, ...indent };
    const text = own.text.replace(/%([1-9])/g, (_, which: string) => {
      const at = Number(which) - 1;
      return formatNumber(counts[at] ?? startOf(at), levels[at]?.format ?? "decimal");
    });
    return { text, ordered: true, ...indent };
  }

  /** `text`, counted against the document's characters: its first part when it meets the bound. */
  private charge(text: string): string {
    if (this.cut || text === "") return this.cut ? "" : text;
    if (this.chars + text.length > MAX_DOCX_CHARS) {
      this.cut = true;
      text = text.slice(0, MAX_DOCX_CHARS - this.chars);
    }
    this.chars += text.length;
    return text;
  }

  private text(text: string, marks: Marks, pieces: Inline[][]) {
    if (this.cut || text === "") return;
    let shown = text;
    if (this.chars + text.length > MAX_DOCX_CHARS) {
      shown = text.slice(0, MAX_DOCX_CHARS - this.chars);
      this.cut = true;
    }
    this.chars += shown.length;
    if (this.pageField) {
      // The number is drawn as its stored result's first words are.
      if (this.pageField.text === "") this.pageField.marks = marks;
      this.pageField.text += shown;
      return;
    }
    const here = pieces[pieces.length - 1]!;
    const last = here[here.length - 1];
    // Runs of the same marks are one run of text.
    if (!this.comments.split && last?.kind === "text" && sameMarks(last.marks, marks))
      last.text += shown;
    else {
      const own = { ...marks };
      this.comments.track(own);
      here.push({ kind: "text", text: shown, marks: own });
    }
  }

  /** The inline content of a paragraph or a link, into `pieces` (a new piece at each page break). */
  private inlines(node: XmlNode, marks: Marks, pieces: Inline[][]) {
    for (const each of elements(node)) {
      if (this.cut) return;
      switch (each.name) {
        case "w:r":
          this.run(each, pieces);
          break;
        case "w:hyperlink": {
          const rel = this.rels.get(each.attrs["r:id"] ?? "");
          let href = rel?.external ? safeHref(rel.target) : null;
          const inner: Inline[][] = [[]];
          this.inlines(each, marks, inner);
          const label = inner.flat();
          if (!href && rel?.external) maskLinkLogin(rel.target, label, this.cut);
          // Like Markdown, show an email address once, even across runs or pages.
          if (href?.startsWith("mailto:")) {
            const address = href.slice("mailto:".length);
            const words = label
              .map((piece) => (piece.kind === "text" ? piece.text : ""))
              .join("")
              .replace(/^mailto:/i, "");
            if (label.length > 0 && address && address !== words) {
              this.text(` (${address})`, {}, inner);
            }
            href = null;
          }
          // A comment opens from a button. Never put that control inside a link.
          const safe = !label.some((piece) => piece.kind === "comment" || piece.kind === "link");
          // A link a page splits is a link on each part, as its paragraph is.
          inner.forEach((content, at) => {
            if (at > 0) {
              const next: Inline[] = [];
              if (this.rendered.has(content)) this.rendered.add(next);
              pieces.push(next);
            }
            if (content.length)
              pieces[pieces.length - 1]!.push({ kind: "link", href: safe ? href : null, content });
          });
          break;
        }
        case "w:ins":
        case "w:moveTo":
          this.left.add("changes");
          this.inlines(each, marks, pieces);
          break;
        case "w:del":
        case "w:moveFrom":
          this.left.add("changes");
          break;
        case "w:sdt": {
          const content = child(each, "w:sdtContent");
          if (content) this.inlines(content, marks, pieces);
          break;
        }
        case "w:fldSimple": {
          // Inside another field's code it is part of that field's instruction: nothing of it shows.
          const field = this.framePageField(each.attrs["w:instr"] ?? "");
          if (field) {
            const first = child(each, "w:r");
            this.pageField = {
              kind: "page-field",
              field,
              text: "",
              marks: first ? this.runMarks(first) : {},
            };
            pieces[pieces.length - 1]!.push(this.pageField);
          }
          this.inlines(each, marks, pieces);
          if (field) this.pageField = null;
          break;
        }
        case "w:smartTag":
        case "w:customXml":
        case "w:dir":
        case "w:bdo":
          this.inlines(each, marks, pieces);
          break;
        case "w:commentRangeStart":
        case "w:commentRangeEnd":
          this.comments.boundary(each);
          break;
        case "m:oMath":
        case "m:oMathPara":
          this.left.add("equations");
          break;
        case "mc:AlternateContent": {
          const choice = child(each, "mc:Choice");
          if (choice) this.inlines(choice, marks, pieces);
          break;
        }
      }
    }
  }

  private run(r: XmlNode, pieces: Inline[][]) {
    // Hidden text is hidden in Word too.
    if (isOn(child(child(r, "w:rPr"), "w:vanish"))) return;
    this.runContent(r, this.runMarks(r), pieces);
  }

  /**
   * A run's marks, with its size and family: its character style's, base first, then its own. Its
   * bold and italic: its paragraph's styles', then its character style's, then its own.
   */
  private runMarks(r: XmlNode): Marks {
    const rPr = child(r, "w:rPr");
    const own: { size?: number; family?: Family } = {};
    const emphasis: Emphasis = { ...this.emphasis };
    for (const style of this.style(child(rPr, "w:rStyle")?.attrs["w:val"]).reverse()) {
      setRun(own, style.rPr, this.look.theme);
      setEmphasis(emphasis, style.rPr);
    }
    setRun(own, rPr, this.look.theme);
    setEmphasis(emphasis, rPr);
    const { bold: _bold, italic: _italic, ...marks } = marksOf(rPr);
    void _bold;
    void _italic;
    return {
      ...marks,
      ...(emphasis.bold ? { bold: true as const } : {}),
      ...(emphasis.italic ? { italic: true as const } : {}),
      ...own,
    };
  }

  /**
   * The page field a header's or footer's field of `code` is, where it shows: never inside another
   * field's code, whose instruction it is part of, nor inside another page field's result.
   */
  private framePageField(code: string): PageField | null {
    return this.inFrame && this.inCode === 0 && !this.pageField ? pageFieldOf(code) : null;
  }

  private runContent(r: XmlNode, marks: Marks, pieces: Inline[][]) {
    const here = () => pieces[pieces.length - 1]!;
    for (const each of elements(r)) {
      if (this.cut) return;
      if (each.name === "w:fldChar") {
        const type = each.attrs["w:fldCharType"];
        // Open fields kept as a stack, with a count of those still in their code: no search.
        const open = this.fields.at(-1);
        if (type === "begin") {
          const choice = this.inCode === 0 ? formChoice(child(each, "w:ffData")) : "";
          this.fields.push({ state: "code", code: "", marks, choice, from: this.chars });
          this.inCode += 1;
        } else if (type === "separate" && open?.state === "code") {
          open.state = "result";
          this.inCode -= 1;
          // A header's or footer's page number or count: its stored result is kept to stand in
          // where the sheets aren't known.
          const field = this.framePageField(open.code);
          if (field) {
            open.page = true;
            this.pageField = { kind: "page-field", field, text: "", marks };
            here().push(this.pageField);
          }
        } else if (type === "end" && open) {
          this.fields.pop();
          if (open.state === "code") {
            this.inCode -= 1;
            // One written with no result of its own (no separator): a page field with nothing
            // stored, which still shows the sheet's number or count where those are known.
            const field = this.framePageField(open.code);
            if (field) here().push({ kind: "page-field", field, text: "", marks: open.marks });
          }
          if (open.page) this.pageField = null;
          if (this.chars === open.from) this.text(open.choice, open.marks, pieces);
        }
        continue;
      }
      // A field's code is never run, and read only in a header or footer, a few characters of it,
      // to know a page number or count. Only the result the file stored shows.
      if (this.inCode > 0) {
        const open = this.fields.at(-1);
        if (each.name === "w:instrText" && this.inFrame && open?.state === "code")
          open.code = (open.code + textOf(each)).slice(0, MAX_FIELD_CODE);
        continue;
      }
      switch (each.name) {
        case "w:t":
          this.text(textOf(each), marks, pieces);
          break;
        case "w:tab":
          this.text("\t", marks, pieces);
          break;
        case "w:noBreakHyphen":
          this.text("‑", marks, pieces);
          break;
        case "w:sym": {
          const symbol = symbolOf(each.attrs["w:font"] ?? "", each.attrs["w:char"] ?? "");
          if (symbol === null) this.left.add("symbols");
          this.text(symbol ?? "\uFFFD", marks, pieces);
          break;
        }
        // The words a reading guide (furigana) stands over; the guide itself is left out.
        case "w:ruby": {
          const base = child(each, "w:rubyBase");
          if (base) this.inlines(base, marks, pieces);
          break;
        }
        // Where Word last broke the page: a new page in the body's own text, nowhere else.
        case "w:lastRenderedPageBreak":
          if (this.inBody) {
            const next: Inline[] = [];
            this.rendered.add(next);
            pieces.push(next);
          }
          break;
        case "w:br":
          if (each.attrs["w:type"] === "page") pieces.push([]);
          else here().push({ kind: "break" });
          break;
        case "w:cr":
          here().push({ kind: "break" });
          break;
        case "w:drawing":
          this.drawing(each, pieces);
          break;
        case "w:pict":
          this.vml(each, pieces);
          break;
        case "w:object":
          this.left.add("objects");
          break;
        case "w:footnoteReference":
        case "w:endnoteReference": {
          const kind = each.name === "w:footnoteReference" ? "footnote" : "endnote";
          const id = each.attrs["w:id"] ?? "";
          const key = `${kind}:${id}`;
          let number = this.noteNumbers.get(key);
          if (number === undefined) {
            number = this.noteNumbers.size + 1;
            this.noteNumbers.set(key, number);
            this.noteOrder.push({ kind, id });
          }
          here().push({ kind: "note", number });
          break;
        }
        case "w:commentReference": {
          const ref = this.comments.reference(each);
          if (ref) here().push(ref);
          break;
        }
        case "mc:AlternateContent": {
          const choice = child(each, "mc:Choice");
          // Word writes an emoji as a character of a font, and the emoji itself as the fallback.
          const taken = child(choice, "?:symEx") ? child(each, "mc:Fallback") : choice;
          if (taken) this.runContent(taken, marks, pieces);
          break;
        }
      }
    }
  }

  private picture(
    relId: string | undefined,
    alt: string,
    width: number | null,
    pieces: Inline[][],
  ) {
    const rel = this.rels.get(relId ?? "");
    if (!rel || rel.external || relKind(rel.type) !== "image") {
      this.left.add("linked-pictures");
      return;
    }
    if (this.pictureTargets.length >= MAX_DOCX_PICTURES) {
      this.cut = true;
      return;
    }
    this.pictureTargets.push(resolveTarget(this.part, rel.target));
    pieces[pieces.length - 1]!.push({
      kind: "picture",
      picture: this.pictureTargets.length - 1,
      alt,
      width,
    });
  }

  private drawing(node: XmlNode, pieces: Inline[][]) {
    const docPr = find(node, "wp:docPr");
    const alt = (docPr?.attrs.descr || docPr?.attrs.title || "").slice(0, 500);
    const cx = intIn(find(node, "wp:extent")?.attrs.cx, 1, MAX_PICTURE_WIDTH * 9525);
    const width = cx === null ? null : Math.max(1, Math.round(cx / 9525));
    const graphic = find(node, "a:graphicData");
    if (graphic && find(graphic, "pic:pic")) {
      const blip = find(graphic, "a:blip");
      if (blip?.attrs["r:embed"]) this.picture(blip.attrs["r:embed"], alt, width, pieces);
      else this.left.add("linked-pictures");
    } else if (graphic && find(graphic, "c:chart")) this.left.add("charts");
    else if (graphic && find(graphic, "dgm:relIds")) this.left.add("diagrams");
    else if (graphic && find(graphic, "wps:txbx")) this.left.add("text-boxes");
    else this.left.add("shapes");
  }

  private vml(node: XmlNode, pieces: Inline[][]) {
    if (find(node, "v:textbox")) this.left.add("text-boxes");
    else {
      const image = find(node, "v:imagedata");
      if (image?.attrs["r:id"])
        this.picture(image.attrs["r:id"], image.attrs["o:title"] ?? "", null, pieces);
      else this.left.add("shapes");
    }
  }
}

/** The most of a field's code read: enough to tell a page field from every other field. */
const MAX_FIELD_CODE = 64;

/**
 * The page field a field's code is: a page number's (`PAGE`, `PAGE \* Arabic`, never `PAGEREF`)
 * or the count of pages' (`NUMPAGES`); null for every other, which shows its stored result.
 */
function pageFieldOf(code: string): PageField | null {
  const name = /^\s*(PAGE|NUMPAGES)(?:\s|\\|$)/i.exec(code)?.[1]?.toUpperCase();
  return name === "PAGE" ? "page" : name === "NUMPAGES" ? "pages" : null;
}

/** What a form's check box or list shows, from its field's data; nothing for any other field. */
function formChoice(data: XmlNode | undefined): string {
  const box = child(data, "w:checkBox");
  if (box) return isOn(child(box, "w:checked") ?? child(box, "w:default")) ? "☒" : "☐";
  const list = child(data, "w:ddList");
  if (!list) return "";
  const entries = elements(list, "w:listEntry");
  const at = (name: string) =>
    intIn(child(list, name)?.attrs["w:val"] ?? "", 0, entries.length - 1);
  return entries[at("w:result") ?? at("w:default") ?? 0]?.attrs["w:val"] ?? "";
}

const sameMarks = (a: Marks, b: Marks) =>
  a.bold === b.bold &&
  a.italic === b.italic &&
  a.underline === b.underline &&
  a.strike === b.strike &&
  a.sup === b.sup &&
  a.sub === b.sub &&
  a.highlight === b.highlight &&
  a.size === b.size &&
  a.family === b.family;

const textOf = (node: XmlNode): string =>
  node.children.map((each) => (typeof each === "string" ? each : "")).join("");

/** `item` into `list` at `level`, under the last item of each level above it. */
function place(list: ListBlock, level: number, item: ListItem, ordered: boolean) {
  let into = list;
  for (let at = 0; at < level; at += 1) {
    const last = into.items[into.items.length - 1];
    if (!last) break;
    let sub = last.lists[last.lists.length - 1];
    if (!sub) {
      sub = { kind: "list", ordered, items: [] };
      last.lists.push(sub);
    }
    into = sub;
  }
  into.items.push(item);
}

async function partOf(zip: Zip, name: string): Promise<XmlNode | null> {
  const bytes = await zip.read(name);
  if (!bytes) return null;
  const text = xmlText(bytes);
  if (text === null) throw new DocxUnreadable("not text");
  return parseXml(text);
}

async function relsOf(zip: Zip, part: string): Promise<Map<string, Rel>> {
  const name = `${directoryOf(part)}_rels/${part.slice(part.lastIndexOf("/") + 1)}.rels`;
  const root = await partOf(zip, name);
  const rels = new Map<string, Rel>();
  for (const rel of root ? elements(root, "pr:Relationship") : [])
    rels.set(rel.attrs.Id ?? "", {
      type: rel.attrs.Type ?? "",
      target: rel.attrs.Target ?? "",
      external: rel.attrs.TargetMode === "External",
    });
  return rels;
}

/** The document in `bytes`, read; throws `DocxUnreadable` when it can't be read at all. */
export async function readDocx(bytes: Uint8Array): Promise<DocxDocument> {
  try {
    return await read(bytes);
  } catch (error) {
    throw error instanceof DocxUnreadable ? error : new DocxUnreadable(String(error));
  }
}

async function read(bytes: Uint8Array): Promise<DocxDocument> {
  const zip = openZip(bytes);
  const top = await relsOf(zip, "");
  const main = [...top.values()].find(
    (rel) => relKind(rel.type) === "officeDocument" && !rel.external,
  );
  const part = main ? resolveTarget("", main.target) : "word/document.xml";
  const document = await partOf(zip, part);
  const body = document && child(document, "w:body");
  if (!body) throw new DocxUnreadable("no body");
  const rels = await relsOf(zip, part);
  const named = (kind: string) => {
    const rel = [...rels.values()].find((each) => relKind(each.type) === kind && !each.external);
    return rel ? resolveTarget(part, rel.target) : null;
  };
  const load = async (kind: string) => {
    const name = named(kind);
    return name ? partOf(zip, name) : null;
  };

  const styles = new Map<string, Style>();
  const styleRoot = (await load("styles")) ?? emptyNode;
  let defaultStyle: string | null = null;
  for (const style of elements(styleRoot, "w:style")) {
    const isDefault = ["1", "true", "on"].includes(style.attrs["w:default"] ?? "");
    if (style.attrs["w:type"] === "paragraph" && isDefault)
      defaultStyle ??= style.attrs["w:styleId"] ?? null;
    const pPr = child(style, "w:pPr");
    const numPr = child(pPr, "w:numPr");
    const outline = child(pPr, "w:outlineLvl")?.attrs["w:val"];
    const pageBefore = child(pPr, "w:pageBreakBefore");
    const borders: TableBorders = {};
    setBorders(borders, child(child(style, "w:tblPr"), "w:tblBorders"));
    styles.set(style.attrs["w:styleId"] ?? "", {
      pPr,
      rPr: child(style, "w:rPr"),
      borders,
      pageBefore: pageBefore ? isOn(pageBefore) : null,
      name: child(style, "w:name")?.attrs["w:val"] ?? "",
      basedOn: child(style, "w:basedOn")?.attrs["w:val"] ?? null,
      outline: intIn(outline, 0, 8),
      num: numPr
        ? {
            id: child(numPr, "w:numId")?.attrs["w:val"] ?? "",
            level: intIn(child(numPr, "w:ilvl")?.attrs["w:val"] ?? "0", 0, 8) ?? 0,
          }
        : null,
    });
  }

  const numbering = (await load("numbering")) ?? emptyNode;
  const abstracts = new Map<string, Level[]>();
  for (const abstract of elements(numbering, "w:abstractNum")) {
    const levels: Level[] = [];
    for (const lvl of elements(abstract, "w:lvl")) {
      const at = intIn(lvl.attrs["w:ilvl"], 0, 8);
      if (at === null) continue;
      levels[at] = {
        format: child(lvl, "w:numFmt")?.attrs["w:val"] ?? "decimal",
        text: (child(lvl, "w:lvlText")?.attrs["w:val"] ?? "").slice(0, 40),
        start: intIn(child(lvl, "w:start")?.attrs["w:val"] ?? "1", 0, MAX_LIST_START) ?? 1,
        ...levelIndent(child(child(lvl, "w:pPr"), "w:ind")),
      };
    }
    abstracts.set(abstract.attrs["w:abstractNumId"] ?? "", levels);
  }
  const nums = new Map<string, { levels: Level[]; starts: Map<number, number> }>();
  for (const num of elements(numbering, "w:num")) {
    const levels = abstracts.get(child(num, "w:abstractNumId")?.attrs["w:val"] ?? "");
    if (!levels) continue;
    const starts = new Map<number, number>();
    for (const override of elements(num, "w:lvlOverride")) {
      const level = intIn(override.attrs["w:ilvl"], 0, 8);
      const start = intIn(child(override, "w:startOverride")?.attrs["w:val"], 0, MAX_LIST_START);
      if (level !== null && start !== null) starts.set(level, start);
    }
    nums.set(num.attrs["w:numId"] ?? "", { levels, starts });
  }

  const defaults = child(styleRoot, "w:docDefaults");
  const builder = new Builder(
    part,
    rels,
    styles,
    (numId) => nums.get(numId)?.levels ?? null,
    (numId, level) => nums.get(numId)?.starts.get(level) ?? null,
    {
      pPr: child(child(defaults, "w:pPrDefault"), "w:pPr"),
      rPr: child(child(defaults, "w:rPrDefault"), "w:rPr"),
      style: defaultStyle,
      theme: themeFamilies(await load("theme").catch(() => null)),
    },
  );
  builder.inBody = true;
  const walked = builder.blocksOf(body, 0);
  builder.inBody = false;
  builder.comments.finish();
  // The last section's settings are the body's own. A section that runs on gives no new page.
  const sectPrs = [...builder.sectPrs, child(body, "w:sectPr")];
  const starts = (page: Block) => startsPage(sectPrs[builder.sectionPages.get(page) ?? -1]);
  const blocks = walked.filter((block) => {
    if (builder.sectionPages.has(block)) return starts(block);
    // A paragraph's own page where a section's had begun: kept only if the section runs on.
    const standsFor = builder.standIns.get(block);
    return standsFor === undefined || !starts(standsFor);
  });

  // Notes, numbered in the order the text first refers to them. Each note part has relationships
  // of its own: a note's pictures and links are looked up there, never in the main part's.
  const notes: Array<{ number: number; blocks: Block[] }> = [];
  for (const kind of ["footnote", "endnote"] as const) {
    const wanted = builder.noteOrder.flatMap((each, index) =>
      each.kind === kind ? [{ id: each.id, number: index + 1 }] : [],
    );
    const name = named(`${kind}s`);
    if (!wanted.length || !name) continue;
    const root = await partOf(zip, name);
    if (!root) continue;
    // Each note found by its id once, not by a search per reference.
    const byId = new Map<string, XmlNode>();
    for (const note of elements(root, `w:${kind}`))
      if (!byId.has(note.attrs["w:id"] ?? "")) byId.set(note.attrs["w:id"] ?? "", note);
    const noteRels = await relsOf(zip, name);
    for (const { id, number } of wanted) {
      const note = byId.get(id);
      if (!note) continue;
      builder.readPart(name, noteRels);
      notes.push({ number, blocks: builder.blocksOf(note, 1) });
    }
  }
  notes.sort((a, b) => a.number - b.number);

  const sections = sectPrs.map(layoutOf);
  const { frames, parts } = await framesOf(zip, part, rels, sectPrs, sections, builder);
  // A missing, invalid or oversized optional part must not hide the document itself.
  const settings = await load("settings").catch(() => null);
  const evenAndOdd = isOn(child(settings ?? undefined, "w:evenAndOddHeaders"));

  // The pictures inside the file, each only as a type a picture is drawn as, within its bound.
  const pictures: DocxDocument["pictures"] = [];
  // Each entry read once, however often the text shows it: every read is charged to the budget.
  const read = new Map<string, DocxPicture | null>();
  for (const target of builder.pictureTargets) {
    let picture = read.get(target);
    if (picture === undefined) {
      picture = null;
      try {
        const data = await zip.read(target, MAX_PICTURE_BYTES);
        const type = data && pictureTypeOf(data);
        // Check the header before either the preview or the Library cover decodes the picture.
        if (data && type && isReducedPictureArea(pictureDimensions(type, data)))
          picture = { type, bytes: data };
      } catch {
        // Past its bound, or not what it says: not drawn.
      }
      read.set(target, picture);
    }
    if (!picture) builder.left.add("other-pictures");
    pictures.push(picture);
  }

  const comments = builder.comments;
  if (comments.wanted) {
    // A missing, invalid or oversized optional part must not hide the document itself.
    comments.resolve(await load("comments").catch(() => null), builder);
  }
  if (comments.omitted) builder.left.add(comments.count ? "some-comments" : "comments");
  const macros =
    zip.has("word/vbaProject.bin") ||
    [...rels.values()].some((rel) => relKind(rel.type) === "vbaProject");
  if (macros) builder.left.add("macros");

  return {
    blocks,
    notes,
    ...(comments.count ? { comments: comments.count } : {}),
    pictures,
    left: LEFT_ORDER.filter((each) => builder.left.has(each)),
    cut: builder.cut,
    sections,
    ...(parts.length
      ? { frames, parts, ...(evenAndOdd ? { evenAndOdd: true as const } : {}) }
      : {}),
  };
}

/** Where a header or footer sits from its page's edge, in points, when a section doesn't say. */
const FRAME_DISTANCE = 36;

/** The kinds of page a header or footer is for; a map, so no other name finds anything. */
const FRAME_KINDS = new Map<string, keyof Frames>([
  ["default", "default"],
  ["first", "first"],
  ["even", "even"],
]);

/**
 * Each section's headers and footers, and the parts they draw, each part read once, in the same
 * kinds as the body. A kind of page a section names no part for draws the section before's; one
 * it names a part for draws that part, or nothing where the part shows nothing, is kept outside
 * the file or can't be read.
 */
async function framesOf(
  zip: Zip,
  main: string,
  rels: Map<string, Rel>,
  sectPrs: Array<XmlNode | undefined>,
  sections: PageLayout[],
  builder: Builder,
): Promise<{ frames: SectionFrames[]; parts: Block[][] }> {
  const parts: Block[][] = [];
  const numbers = new Map<string, number | null>();
  const partFor = async (id: string | undefined): Promise<number | null> => {
    const rel = rels.get(id ?? "");
    if (!rel || rel.external) return null;
    const name = resolveTarget(main, rel.target);
    let number = numbers.get(name);
    if (number === undefined) {
      number = null;
      const root = builder.cut ? null : await partOf(zip, name).catch(() => null);
      if (root && shows(root)) {
        const own = await relsOf(zip, name).catch(() => new Map<string, Rel>());
        const blocks = builder.frame(root, name, own);
        if (blocks.length) number = parts.push(blocks) - 1;
      }
      numbers.set(name, number);
    }
    return number;
  };
  const frames: SectionFrames[] = [];
  let headers: Frames = {};
  let footers: Frames = {};
  for (const [index, sectPr] of sectPrs.entries()) {
    headers = { ...headers };
    footers = { ...footers };
    for (const [into, reference] of [
      [headers, "w:headerReference"],
      [footers, "w:footerReference"],
    ] as const)
      for (const each of sectPr ? elements(sectPr, reference) : []) {
        const kind = FRAME_KINDS.get(each.attrs["w:type"] ?? "default");
        if (!kind) continue;
        const number = await partFor(each.attrs["r:id"]);
        if (number === null) delete into[kind];
        else into[kind] = number;
      }
    const margins = child(sectPr, "w:pgMar");
    const half = sections[index]!.height / 2;
    const distance = (name: string) => {
      const at = points(margins?.attrs[name], 0);
      return at === null || at > half ? FRAME_DISTANCE : at;
    };
    frames.push({
      header: distance("w:header"),
      footer: distance("w:footer"),
      headers,
      footers,
      ...(isOn(child(sectPr, "w:titlePg")) ? { titlePage: true as const } : {}),
    });
  }
  return { frames, parts };
}

/** What a header or footer draws when it has any: words, a picture, a field (a page number). */
const SHOWS = new Set(["w:drawing", "w:pict", "w:object", "w:fldSimple", "w:fldChar", "w:sym"]);

/** Whether a header's or footer's part draws anything at all. */
function shows(node: XmlNode): boolean {
  for (const each of elements(node)) {
    if (SHOWS.has(each.name)) return true;
    if (each.name === "w:t" && textOf(each).trim() !== "") return true;
    if (shows(each)) return true;
  }
  return false;
}

/** A numbering level's indent: its text's start and its number's hanging, where it gives a start. */
function levelIndent(ind: XmlNode | undefined): { indent?: ListIndent } {
  const start = points(ind?.attrs["w:start"] ?? ind?.attrs["w:left"], -MAX_TWIPS);
  if (start === null) return {};
  return { indent: { start, hanging: points(ind?.attrs["w:hanging"], 0) ?? 0 } };
}

/** The families of a theme's heading (major) and body (minor) fonts, from its Latin typefaces. */
function themeFamilies(theme: XmlNode | null): ThemeFamilies {
  const scheme = child(child(theme ?? undefined, "a:themeElements"), "a:fontScheme");
  const family = (name: string) => {
    const typeface = child(child(scheme, name), "a:latin")?.attrs.typeface;
    return typeface ? familyOf(typeface) : null;
  };
  return { major: family("a:majorFont"), minor: family("a:minorFont") };
}

const emptyNode: XmlNode = { name: "", attrs: {}, children: [] };

const LEFT_ORDER: Left[] = [
  "changes",
  "comments",
  "some-comments",
  "text-boxes",
  "shapes",
  "charts",
  "diagrams",
  "equations",
  "objects",
  "linked-pictures",
  "other-pictures",
  "symbols",
  "macros",
];
