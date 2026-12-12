// A file a bot handed over, opened in the Work pane (work-pane.md, section 13):
// what kind of body its bytes get, the words for its type, and the sentences
// for what can't be shown. Everything here decides from the gateway's facts and
// the bytes it sent; nothing in a file is run.

import {
  isDrawnPicture,
  pictureTypeOf,
  MAX_CHAT_FILE_BYTES,
  MAX_DRAWN_PAGE_BYTES,
  MAX_JSON_NESTING,
  MAX_MARKDOWN_NESTING,
  MAX_PDF_PAGES,
  MAX_PREVIEW_CHARS,
  MAX_PREVIEW_LINES,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  toBase64,
  type ChatFile,
} from "@clawtrate/core";
import { formatSize } from "./files-format.ts";
import type { Table } from "./table.ts";

/** What the pane draws for a file's bytes. */
export type ArtifactBody =
  | "pdf"
  | "markdown"
  | "html"
  | "code"
  /** A CSV or TSV file: a table, with Source beside it. */
  | "table"
  /** JSON that parses: laid out and coloured, with Source beside it. */
  | "json"
  /** An SVG: drawn as a picture through an `<img>`, with Source beside it. */
  | "svg"
  | "picture"
  /** A Word document (`.docx`, `.docm`) that is a zip: read into a tree of plain kinds (F-650). */
  | "docx"
  /** A spreadsheet (`.xlsx`, `.xlsm`) that is a zip: its sheets as tables (F-651). */
  | "xlsx"
  /** A presentation (`.pptx`, `.pptm`) that is a zip: its slides, drawn (F-652). */
  | "pptx"
  | "audio"
  | "video"
  /** Anything else, and anything this device can't draw: its facts and Download. */
  | "none";

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

/** Extensions read as code, with the highlighter's name for each language. */
const CODE: Record<string, string> = {
  bash: "bash",
  c: "c",
  cc: "cpp",
  cpp: "cpp",
  cs: "csharp",
  css: "css",
  diff: "diff",
  go: "go",
  graphql: "graphql",
  h: "c",
  hpp: "cpp",
  ini: "ini",
  java: "java",
  js: "javascript",
  cjs: "javascript",
  mjs: "javascript",
  jsx: "javascript",
  json: "json",
  kt: "kotlin",
  less: "less",
  lua: "lua",
  makefile: "makefile",
  patch: "diff",
  php: "php",
  pl: "perl",
  py: "python",
  r: "r",
  rb: "ruby",
  rs: "rust",
  scss: "scss",
  sh: "bash",
  sql: "sql",
  swift: "swift",
  toml: "ini",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  vb: "vbnet",
  xml: "xml",
  svg: "xml",
  yaml: "yaml",
  yml: "yaml",
  zsh: "bash",
  html: "xml",
  htm: "xml",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
};

/** Extensions that are text with no language to colour. */
const PLAIN = new Set(["txt", "log", "csv", "tsv", "text", "conf", "cfg", "env", "rst", "adoc"]);

/** Media types that are text, beside `text/*`. */
const TEXT_TYPES = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/javascript",
  "application/x-javascript",
  "application/ecmascript",
  "application/typescript",
  "application/x-sh",
  "application/x-yaml",
  "application/yaml",
  "application/toml",
  "application/sql",
  "application/graphql",
  "application/x-httpd-php",
]);

/**
 * Whether a text is an SVG document: past a byte-order mark, spaces, an XML declaration,
 * comments and a doctype, its first element is `<svg`.
 */
export function looksLikeSvg(text: string): boolean {
  const head = text.slice(0, 4096).replace(/^\uFEFF/, "");
  const prolog = /^(?:\s+|<\?xml[^>]*\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)*/i.exec(head)?.[0] ?? "";
  return /^<svg[\s/>]/i.test(head.slice(prolog.length));
}

/** The types a Word document is served as: the document, and the one with macros. */
const WORD_TYPES = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-word.document.macroenabled.12",
]);

/** A zip starts with its first entry's local header. */
const looksLikeZip = (bytes: Uint8Array) =>
  bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

/** A PDF starts with `%PDF-` within its first kilobyte. */
export function looksLikePdf(bytes: Uint8Array): boolean {
  const head = String.fromCharCode(...bytes.subarray(0, 1024));
  return head.includes("%PDF-");
}

/** The bytes as text, strictly UTF-8 and without NUL characters; null when they aren't text. */
export function textOf(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  return text.includes("\u0000") ? null : text;
}

/** What a file is, as the row's words and the reader's body both decide it. */
export type Kind =
  | "pdf"
  | "markdown"
  | "html"
  | "word"
  | "sheet"
  | "deck"
  | "zip"
  | "csv"
  | "tsv"
  | "json"
  | "svg"
  | "picture"
  | "audio"
  | "video"
  | "text"
  | "code"
  | "other";

/**
 * Media types that say nothing of what a file is: hosts send them for anything. `text/plain` says
 * only that it is text and `application/zip` only that it is a zip, so a name that says more (a
 * script, a report, a Word document) decides for them too (`kindOf`).
 */
export const GENERIC_TYPES = new Set([
  "application/octet-stream",
  "binary/octet-stream",
  "application/binary",
  "application/unknown",
  "application/x-download",
  "application/force-download",
]);

const PICTURE_NAMES = new Set(["avif", "bmp", "gif", "heic", "heif", "jpeg", "jpg", "png", "webp"]);
const AUDIO_NAMES = new Set(["aac", "flac", "m4a", "mp3", "oga", "ogg", "opus", "wav", "weba"]);
const VIDEO_NAMES = new Set(["m4v", "mkv", "mov", "mp4", "ogv", "webm"]);

/** What the name alone says a file is. */
function kindOfName(name: string): Kind {
  const ext = extensionOf(name);
  if (ext === "pdf") return "pdf";
  if (["md", "markdown", "mdx"].includes(ext)) return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "docx" || ext === "docm") return "word";
  if (ext === "xlsx" || ext === "xlsm") return "sheet";
  if (ext === "pptx" || ext === "pptm") return "deck";
  if (ext === "zip") return "zip";
  if (ext === "csv") return "csv";
  if (ext === "tsv") return "tsv";
  if (ext === "json") return "json";
  if (ext === "svg") return "svg";
  if (PICTURE_NAMES.has(ext)) return "picture";
  if (AUDIO_NAMES.has(ext)) return "audio";
  if (VIDEO_NAMES.has(ext)) return "video";
  if (PLAIN.has(ext)) return "text";
  if (Object.hasOwn(CODE, ext) || name.toLowerCase() === "makefile") return "code";
  return "other";
}

/** What a specific media type says a file is; null for one this app has no word for. */
function kindOfType(type: string): Kind | null {
  if (type === "application/pdf") return "pdf";
  if (type === "text/markdown" || type === "text/x-markdown") return "markdown";
  if (type === "text/html" || type === "application/xhtml+xml") return "html";
  if (WORD_TYPES.has(type)) return "word";
  if (SHEET_TYPES.has(type)) return "sheet";
  if (DECK_TYPES.has(type)) return "deck";
  if (type === "application/zip" || type === "application/x-zip-compressed") return "zip";
  if (type === "text/csv") return "csv";
  if (type === "text/tab-separated-values") return "tsv";
  if (type === "application/json" || type.endsWith("+json")) return "json";
  if (type === "image/svg+xml") return "svg";
  // Any other XML document (a feed, a map, a manifest) is its source.
  if (type.endsWith("+xml")) return "code";
  if (type.startsWith("image/")) return "picture";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  if (type === "text/plain") return "text";
  if (type.startsWith("text/") || TEXT_TYPES.has(type)) return "code";
  return null;
}

/** The kinds a name may make of a `text/plain` file, and of an `application/zip` one. */
const TEXT_NAMED = new Set<Kind>(["markdown", "html", "csv", "tsv", "json", "svg", "code"]);
/** The kinds a name may make of a file whose specific type this app has no word for. */
const UNWORDED_NAMED = new Set<Kind>([...TEXT_NAMED, "text"]);
const ZIP_NAMED = new Set<Kind>(["word", "sheet", "deck"]);

/** The types a spreadsheet is served as: the workbook, and the one with macros. */
const SHEET_TYPES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel.sheet.macroenabled.12",
]);

/** The types a presentation is served as: the deck, and the one with macros. */
const DECK_TYPES = new Set([
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-powerpoint.presentation.macroenabled.12",
]);

/**
 * What a file is, from the type the gateway served it as and its name. A specific media type wins
 * over the name (`export.pdf` served as `application/zip` is a zip); the name decides when the type
 * is missing or generic (`GENERIC_TYPES`), when `text/plain` names a file the name says more of
 * (a script, a report), when `application/zip` names a Word document or a spreadsheet, and when a
 * specific type this app has no word for (`application/x-python`, `application/vnd.ms-excel`)
 * names a file the name says is text or code. Any other type with no word is `other`.
 */
export function kindOf(name: string, mimeType: string | null): Kind {
  const type = mimeType?.toLowerCase().split(";")[0]!.trim() || null;
  const byName = kindOfName(name);
  if (type === null || GENERIC_TYPES.has(type)) return byName;
  const byType = kindOfType(type);
  if (byType === "text" && TEXT_NAMED.has(byName)) return byName;
  if (byType === "zip" && ZIP_NAMED.has(byName)) return byName;
  if (byType === null && UNWORDED_NAMED.has(byName)) return byName;
  return byType ?? "other";
}

/**
 * Whether a file is named as text the reader compares (F-638): Markdown, code or plain text; not
 * a table, JSON, a page or an SVG, which are drawn as what they are.
 */
export function comparableName(name: string, mimeType: string | null): boolean {
  const kind = kindOf(name, mimeType);
  return kind === "markdown" || kind === "text" || kind === "code";
}

/**
 * What the pane draws, from the file's name, the type the gateway served it as (else the type
 * its message gave) and its bytes. A name or type is never enough by itself: a PDF must start as
 * one, a picture as its type does, and text must be UTF-8. A file named as nothing in particular
 * whose bytes are text is shown as text. It is first what the row's words say (`kindOf`), when
 * the bytes are one; when they aren't (a PDF served as a zip, a report served as a PDF), it is
 * what the name says, when the bytes are that, so nothing the name alone opened loses its preview.
 * With no type or a generic one, bytes that are text and none of those are shown as text, except a
 * Word document's, a spreadsheet's or a presentation's: one that isn't a zip has no preview.
 */
export function bodyOf(name: string, mimeType: string | null, bytes: Uint8Array): ArtifactBody {
  // The same type the words read (`kindOf`): lower case, its parameters aside.
  const type = mimeType?.toLowerCase().split(";")[0]!.trim() || null;
  const kind = kindOf(name, type);
  const body = bodyAs(kind, type, bytes);
  const named = kindOfName(name);
  if (body !== "none") return body;
  const byName = named !== kind && named !== "other" ? bodyAs(named, null, bytes) : "none";
  if (byName !== "none") return byName;
  const unknown = type === null || GENERIC_TYPES.has(type);
  const office = kind === "word" || kind === "sheet" || kind === "deck";
  return unknown && !office && textOf(bytes) !== null ? "code" : "none";
}

/** What the pane draws for a file of `kind` served as `type`, from whether its bytes are one. */
function bodyAs(kind: Kind, type: string | null, bytes: Uint8Array): ArtifactBody {
  if (kind === "pdf" && looksLikePdf(bytes)) return "pdf";
  if (kind === "word") return looksLikeZip(bytes) ? "docx" : "none";
  if (kind === "sheet") return looksLikeZip(bytes) ? "xlsx" : "none";
  if (kind === "deck") return looksLikeZip(bytes) ? "pptx" : "none";
  // An SVG is a picture made of text: drawn only when its bytes are an SVG document.
  if (kind === "svg") {
    const text = textOf(bytes);
    if (text !== null && looksLikeSvg(text)) return "svg";
    if (type === "image/svg+xml") return "none";
  }
  if (kind === "picture") {
    // Drawn only as the type its bytes are, whatever type it came as: a PNG served as a JPEG is
    // drawn as the PNG it is.
    const declared = type?.startsWith("image/") && isDrawnPicture(type, bytes) ? type : null;
    const drawn = declared ?? pictureTypeOf(bytes);
    return drawn && isDrawnPicture(drawn, bytes) ? "picture" : "none";
  }
  // A recording or a video by its type plays; by its name alone, only when its bytes are one.
  if (kind === "audio" || kind === "video")
    return type?.startsWith(`${kind}/`) || looksLikeMedia(bytes) ? kind : "none";
  // Text of any kind, or a file its name and type say nothing of, shown as text when it is text.
  const unknown = kind === "other" && (type === null || GENERIC_TYPES.has(type));
  if ((TEXT_KINDS.has(kind) || unknown) && textOf(bytes) !== null) {
    if (kind === "markdown") return "markdown";
    if (kind === "html") return "html";
    if (kind === "csv" || kind === "tsv") return "table";
    if (kind === "json") return "json";
    return "code";
  }
  return "none";
}

/**
 * Whether bytes start as a recording or a video does: an MP3's tag or frame, AAC's frame, a WAV
 * or AVI, an Ogg, a FLAC, an MP4 or QuickTime box, a Matroska or WebM file.
 */
export function looksLikeMedia(bytes: Uint8Array): boolean {
  const at = (offset: number, text: string) =>
    [...text].every((char, index) => bytes[offset + index] === char.charCodeAt(0));
  if (at(0, "ID3") || at(0, "OggS") || at(0, "fLaC") || at(0, "RIFF")) return true;
  // An MPEG audio frame (MP3, AAC's ADTS): eleven set bits.
  if (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0) return true;
  if (["ftyp", "moov", "mdat", "free", "wide"].some((box) => at(4, box))) return true;
  return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
}

/** Kinds whose bytes, when they are text, are shown as text. */
const TEXT_KINDS = new Set<Kind>(["markdown", "html", "csv", "tsv", "json", "svg", "text", "code"]);

/**
 * The delimiter of a file the pane draws as a table: from the same decision as its words and its
 * body (`kindOf`, the type's parameters aside), else from its name, as `bodyOf` falls back to it.
 */
export function delimiterOf(name: string, mimeType: string | null): "," | "\t" {
  const kind = kindOf(name, mimeType);
  const table = kind === "csv" || kind === "tsv" ? kind : kindOfName(name);
  return table === "tsv" ? "\t" : ",";
}

/**
 * The address a picture, a recording or a video is drawn or played from: a `data:` address made
 * from bytes this app holds, so nothing is fetched to show it. A type that isn't a plain media
 * type is never written into it.
 */
export function bytesAddress(mimeType: string | null, bytes: Uint8Array): string {
  const type =
    mimeType && /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/.test(mimeType)
      ? mimeType.toLowerCase()
      : "application/octet-stream";
  return `data:${type};base64,${toBase64(bytes)}`;
}

/** The part of a text the pane draws, and what was left out of it. */
export type Preview = {
  text: string;
  /** Null when the preview is the whole text. */
  cut: { by: "lines" | "chars"; shown: number; total: number } | null;
};

/**
 * The first part of `text` the pane may draw: at most `MAX_PREVIEW_LINES` lines and
 * `MAX_PREVIEW_CHARS` characters, cut before any Markdown is parsed or any line is built. A line
 * ends at `\r\n`, `\r` or `\n`, and a last line end ends the last line; the part drawn has its
 * line ends as `\n`, so the code view numbers the lines the file has. The part a table is read
 * from (`crlf` "kept") keeps each `\r\n`, so a quoted cell copies with the line ends the file
 * gave it (#1514); a `\r` alone is still `\n` there, since a cell draws it as no break at all.
 */
export function previewOf(text: string, crlf: "as-lf" | "kept" = "as-lf"): Preview {
  let lines = 0;
  let lineCut: number | null = null;
  const ends = /\r\n|\r|\n/g;
  for (let end = ends.exec(text); end !== null; end = ends.exec(text)) {
    const after = end.index + end[0].length;
    if (after === text.length) break;
    lines += 1;
    if (lines === MAX_PREVIEW_LINES) lineCut = after;
  }
  lines += 1;
  let end = text.length;
  let cut: Preview["cut"] = null;
  if (lineCut !== null && lines > MAX_PREVIEW_LINES) {
    end = lineCut;
    cut = { by: "lines", shown: MAX_PREVIEW_LINES, total: lines };
  }
  if (end > MAX_PREVIEW_CHARS) {
    end = MAX_PREVIEW_CHARS;
    // Never half a character: a pair of UTF-16 units stays whole or goes whole.
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    cut = { by: "chars", shown: end, total: text.length };
  }
  const part = cut ? text.slice(0, end) : text;
  return { text: part.replace(crlf === "kept" ? /\r(?!\n)/g : /\r\n?/g, "\n"), cut };
}

/** Whitespace, or a line's start or end (`undefined`), as CommonMark's flanking rules read it. */
const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);
const isPunct = (char: string | undefined) => char !== undefined && /[\p{P}\p{S}]/u.test(char);

// A link's destination and title, a link reference definition, an autolink and an HTML tag are
// never text, so nothing in them opens emphasis. Each is matched only in a form CommonMark reads
// the same way, within one line, with no escapes and no `|` (a table cell's end), so nothing
// skipped is text. A destination is never empty here, so the spaces before it and those before its
// title can be shared out between them only one way, and a failed match backtracks in linear time.
const DESTINATION = String.raw`(?:<[^<>\\|]*>|(?:[^\x00-\x20\x7f()<>\\|]|\([^\x00-\x20\x7f()<>\\|]*\))+)(?:[ \t]+(?:"[^"\\|]*"|'[^'\\|]*'))?[ \t]*`;
const LINK_END = new RegExp(String.raw`\]\([ \t]*(?:${DESTINATION})?\)`, "y");
const DEFINITION = new RegExp(String.raw`^\[(?![\s^])[^[\]\\|]{1,999}\]:[ \t]*${DESTINATION}$`);
const VALUE = String.raw`(?:[^\s"'=<>\`|]+|'[^'|]*'|"[^"|]*")`;
const TAG = String.raw`[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][\w.:-]*(?:[ \t]*=[ \t]*${VALUE})?)*[ \t]*\/?|\/[A-Za-z][A-Za-z0-9-]*[ \t]*`;
const ANGLE = new RegExp(
  String.raw`<(?:[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\x00-\x20\x7f<>|]*|${TAG})>`,
  "y",
);
// A table's delimiter row right after its header's prefix, with a `|` somewhere: without one the
// parser reads a heading underline. Outer pipes are optional, as in the header and the rows, but
// a `-` and a space start a list item instead.
const DELIMITER_ROW =
  /(?=[^\r\n]*\|)(?!-[ \t])(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*(?=[\r\n]|$)/y;
// A `|` not escaped, which ends a table's cell.
const PIPE = /(?:^|[^\\])(?:\\\\)*\|/;
// CommonMark's first five kinds of HTML block, as a line that opens one and doesn't close it, and
// what closes it on a later line. A blank line doesn't, so the parser can read a table's lines as
// HTML and those after its end as text.
const HTML_BLOCKS = (
  [
    [String.raw`<(?:script|pre|style|textarea)(?:[\s>]|$)`, "</(?:script|pre|style|textarea)>"],
    ["<!--", "-->"],
    [String.raw`<\?`, String.raw`\?>`],
    ["<![A-Za-z]", ">"],
    [String.raw`<!\[CDATA\[`, "]]>"],
  ] as const
).map(([start, end]) => [new RegExp(`^${start}(?!.*${end})`, "i"), new RegExp(end, "i")] as const);

/**
 * Whether `header`, a line after `prefix` with a `|` not escaped, heads a table: the line at `next`
 * has the same prefix and then a delimiter row of as many cells.
 */
function headsTable(text: string, header: string, prefix: string, next: number): boolean {
  DELIMITER_ROW.lastIndex = next + prefix.length;
  const delimiter = text.startsWith(prefix, next) && DELIMITER_ROW.exec(text);
  if (!delimiter) return false;
  // The parser ends a cell at each `|` not escaped; a first or last one ends no cell where only
  // spaces stand before or after it.
  const cells = header.replace(/\\[^]/g, "").split("|");
  const outer = Number(!cells[0]!.trim()) + Number(!cells.at(-1)!.trim());
  return cells.length - outer === delimiter[0].match(/-+/g)!.length;
}

/**
 * How deep a Markdown text nests at its deepest point: the quotation and list markers at a line's
 * start, one level each, and its indent before the first of them, a level for every two columns;
 * and on top of them, the emphasis and strikethrough delimiters (`*`, `_`, `~`) open in the
 * paragraph so far, or the table cell, one level each, read with CommonMark's flanking rules,
 * outside code, link destinations, autolinks and HTML tags. Counted only up to just past
 * `MAX_MARKDOWN_NESTING`, so a line of thousands of markers or delimiters costs no more.
 */
export function nestingOf(text: string): number {
  let deepest = 0;
  // Delimiters open in the paragraph, by character. A paragraph ends at a blank line, a fence, a
  // heading or a list item; lazy lines are ignored, which can only count fewer than there are.
  const open = { "*": 0, _: 0, "~": 0 };
  // Whether the paragraph has a line of text yet, after which no definition starts.
  let paragraph = false;
  // Whether code, a destination, an autolink or a tag may still be skipped. Past a `](` not read as
  // a link, a code span not closed in its cell's part of the line, or a `<` that may start HTML but
  // is no tag on its line, the parser can read on as one of them where this doesn't: so the rest of
  // the paragraph, or of the table cell, is read as text that only opens, and each looks along a
  // line for a closing run that isn't there at most once.
  let skips = true;
  // The prefix of the table the line is in, or null. The parser reads each of a table's cells as a
  // text of its own, so nothing open in one is open in the next.
  let table: string | null = null;
  // The prefix of the paragraph's first line, or null past a footnote's start. A line with another
  // prefix, or after a footnote's start, may be a lazy line, which never heads a table.
  let container: string | null = null;
  // What closes the HTML block a line may have opened, inside which no table starts.
  let html: RegExp | null = null;
  const newCell = () => {
    open["*"] = open._ = open["~"] = 0;
    skips = true;
  };
  const endParagraph = () => {
    newCell();
    paragraph = false;
    table = null;
  };
  // The run that opened the fenced block the line is in, or "".
  let fence = "";
  let at = 0;
  const ends = /\r\n|\r|\n/g;
  while (at <= text.length) {
    let columns = 0;
    let markers = 0;
    let listed = false;
    let index = at;
    for (;;) {
      const char = text[index];
      // Only the indent before the first marker is a level; spaces between markers are not.
      if (char === " ") columns += markers === 0 ? 1 : 0;
      else if (char === "\t") columns += markers === 0 ? 4 : 0;
      else if (char === ">") markers += 1;
      else if (
        (char === "-" || char === "*" || char === "+") &&
        /[ \t]/.test(text[index + 1] ?? "")
      ) {
        markers += 1;
        listed = true;
      } else if (char !== undefined && char >= "0" && char <= "9") {
        const number = /^\d{1,9}[.)][ \t]/.exec(text.slice(index, index + 12));
        if (!number) break;
        markers += 1;
        listed = true;
        index += number[0].length - 2;
      } else break;
      if (markers + Math.floor(columns / 2) > MAX_MARKDOWN_NESTING) return MAX_MARKDOWN_NESTING + 1;
      index += 1;
    }
    const block = markers + Math.floor(columns / 2);
    deepest = Math.max(deepest, block);
    ends.lastIndex = at;
    const end = ends.exec(text);
    const prefix = text.slice(at, index);
    const line = text.slice(index, end ? end.index : text.length);
    const run = /^(`{3,}|~{3,})/.exec(line)?.[0] ?? "";
    const fenced = fence !== "";
    if (fence) {
      if (run.startsWith(fence) && line.slice(run.length).trim() === "") fence = "";
    } else if (line === "" || (run && !(run[0] === "`" && line.includes("`", run.length)))) {
      endParagraph();
      fence = run;
    } else if ((listed || !paragraph) && DEFINITION.test(line)) {
      endParagraph();
    } else {
      const heading = /^#{1,6}([ \t]|$)/.test(line);
      // A table's rows have its prefix and a `|`; any other line ends it. The parser reads on
      // through a line without one, unless it starts another block: ending the table there only
      // counts more.
      const row = table !== null && prefix === table && PIPE.test(line);
      if (heading || listed || (table !== null && !row)) endParagraph();
      if (
        table === null &&
        !listed &&
        PIPE.test(line) &&
        !line.startsWith("[^") &&
        html === null &&
        (!paragraph || container === prefix) &&
        end !== null &&
        headsTable(text, line, prefix, end.index + end[0].length)
      ) {
        endParagraph();
        table = prefix;
      }
      if (line.startsWith("[^")) container = null;
      else if (!paragraph) container = prefix;
      paragraph = true;
      if (table !== null) newCell();
      // A `[` since the line's last `]`, `<`, `>` or `|`, so a `](` after it closes a link.
      let bracket = false;
      for (let i = 0; i < line.length;) {
        const char = line[i]!;
        if (char === "\\") {
          i += 2;
          continue;
        }
        if (char === "[" || char === "]" || char === "<" || char === ">" || char === "|") {
          if (char === "|" && table !== null) newCell();
          const skip = skips && (char === "<" ? ANGLE : char === "]" && bracket && LINK_END);
          // A footnote call is no link.
          bracket = char === "[" && line[i + 1] !== "^";
          if (skip) skip.lastIndex = i;
          if (skip && skip.test(line)) {
            i = skip.lastIndex;
            continue;
          }
          const html = char === "<" && /[A-Za-z/!?]/.test(line[i + 1] ?? "");
          if (html || (char === "]" && line[i + 1] === "(")) skips = false;
          i += 1;
          continue;
        }
        if (char !== "`" && char !== "*" && char !== "_" && char !== "~") {
          i += 1;
          continue;
        }
        let after = i + 1;
        while (line[after] === char) after += 1;
        const length = after - i;
        if (char === "`") {
          if (skips) {
            // A run as long closes it, unless a `|` not escaped comes first, where a table's cell
            // ends; outside a table that only counts more.
            const closing = new RegExp(
              String.raw`(?<!\`)\`{${length}}(?!\`)|(?<!\\)(?:\\\\)*\|`,
              "g",
            );
            closing.lastIndex = after;
            const found = closing.exec(line);
            if (found?.[0][0] === "`") {
              i = found.index + length;
              continue;
            }
            skips = false;
          }
          i = after;
          continue;
        }
        const before = line[i - 1];
        const next = line[after];
        const left = !isSpace(next) && (!isPunct(next) || isSpace(before) || isPunct(before));
        const right = !isSpace(before) && (!isPunct(before) || isSpace(next) || isPunct(next));
        // An underscore inside a word neither opens nor closes; GFM strikes with one or two tildes.
        const opens =
          char === "_"
            ? left && (!right || isPunct(before))
            : left && (char !== "~" || length <= 2);
        const closes =
          char === "_" ? right && (!left || isPunct(next)) : right && (char !== "~" || length <= 2);
        // Where the parser may read this as code, a destination or HTML, it closes nothing, so it
        // can't close a delimiter the parser keeps open.
        const shut = closes && skips ? Math.min(open[char], length) : 0;
        open[char] += (opens ? length - shut : 0) - shut;
        const depth = block + open["*"] + open._ + open["~"];
        if (depth > MAX_MARKDOWN_NESTING) return MAX_MARKDOWN_NESTING + 1;
        deepest = Math.max(deepest, depth);
        i = after;
      }
      if (heading) endParagraph();
    }
    if (!fenced) {
      if (html?.test(line)) html = null;
      else if (line[0] === "<")
        html ??= HTML_BLOCKS.find(([opens]) => opens.test(line))?.[1] ?? null;
    }
    if (end === null) break;
    at = end.index + end[0].length;
  }
  return deepest;
}

/** The highlighter's language for a file shown as code, or null for plain text. */
export function languageOf(name: string, mimeType: string | null): string | null {
  const ext = extensionOf(name);
  if (Object.hasOwn(CODE, ext)) return CODE[ext]!;
  if (name.toLowerCase() === "makefile") return "makefile";
  switch (mimeType?.toLowerCase()) {
    case "application/json":
      return "json";
    case "text/html":
    case "application/xml":
    case "text/xml":
      return "xml";
    case "text/css":
      return "css";
    case "text/javascript":
    case "application/javascript":
      return "javascript";
    case "text/markdown":
      return "markdown";
    default:
      return null;
  }
}

/**
 * The type in words, as a file's row, the pane's meta line and its facts say it: "PDF",
 * "Markdown", "Picture"…; a kind with no word of its own is its extension in capitals with "file"
 * ("BIN file"), and with none, "File". A media type is never shown as it is.
 */
export function typeWords(name: string, mimeType: string | null): string {
  const ext = extensionOf(name);
  switch (kindOf(name, mimeType)) {
    case "pdf":
      return "PDF";
    case "markdown":
      return "Markdown";
    case "html":
      return "HTML";
    case "word":
      return "Word document";
    case "sheet":
      return "Spreadsheet";
    case "deck":
      return "Presentation";
    case "zip":
      return "ZIP archive";
    case "csv":
      return "CSV";
    case "tsv":
      return "TSV";
    case "json":
      return "JSON";
    case "svg":
    case "picture":
      return "Picture";
    case "audio":
      return "Recording";
    case "video":
      return "Video";
    case "text":
      return "Text";
    case "code":
      return "Code";
    case "other":
      return /^[a-z0-9]{1,8}$/.test(ext) ? `${ext.toUpperCase()} file` : "File";
  }
}

/** "PDF · 412 KB": the type in words and the size, when the gateway gave one. */
export function metaLine(file: Pick<ChatFile, "name" | "mimeType" | "sizeBytes">): string {
  return [typeWords(file.name, file.mimeType), formatSize(file.sizeBytes) || null]
    .filter(Boolean)
    .join(" · ");
}

const LIMIT = formatSize(MAX_CHAT_FILE_BYTES);

/** Words for each state the pane can't show a preview in (section 13, F-307). */
export const ARTIFACT_WORDS = {
  loading: (name: string) => `Loading ${name}…`,
  failed: (name: string) => `Couldn't open ${name}.`,
  unsupported:
    "The gateway lists this item, but not its content, so it can't be opened or downloaded here.",
  notHandedOver:
    "The gateway didn't hand this file over, so it can't be opened or downloaded here.",
  elsewhere: (host: string) =>
    `This file is at ${host}, outside the gateway. Opening it leaves the app, and it may have changed since it was sent.`,
  noPreview: "There's no preview for this kind of file.",
  /** Over what Clawtrate reads for a viewer: the size the gateway gave, when it gave one. */
  tooLarge: (name: string, size: number | null) =>
    `${name} is ${size === null ? `larger than ${LIMIT}` : formatSize(size)}. Clawtrate opens and saves files a bot hands over up to ${LIMIT}, Clawtrate's limit, so it can't be shown or downloaded here.`,
  /** Behind a page's "i" in the pane: what is not done with it, and where its links are. */
  html: "Clawtrate draws this page without running its scripts, and its links don't open from here. Source shows their addresses.",
  /** A page whose styles spent the cleaning's work (`MAX_PAGE_CLEAN_WORK`): not drawn. */
  pageTooMuchWork:
    "This page's styles are past what Clawtrate cleans before drawing a page, so it isn't drawn here.",
  /** A page over what a frame draws: Source still shows it. */
  pageTooLarge: (name: string, size: number) =>
    `${name} is ${formatSize(size)}. Clawtrate draws pages up to ${formatSize(MAX_DRAWN_PAGE_BYTES)}; Source shows it as code.`,
  /** A text preview cut at its bound: one sentence naming it. */
  textCut: (cut: NonNullable<Preview["cut"]>) =>
    `This preview shows the first ${count(cut.shown)} of ${count(cut.total)} ${cut.by === "lines" ? "lines" : "characters"}, the most it shows; Download and Copy give the whole file.`,
  /** PDF pages whose text was longer than is laid over a page to select. */
  pdfTextCut: (pages: readonly number[]) =>
    pages.length === 1
      ? `Page ${pages[0]} has more text than Clawtrate lays over a page, so only its first part can be selected.`
      : `Pages ${listed(pages)} have more text than Clawtrate lays over a page, so only the first part of each can be selected.`,
  /** A selection in a PDF longer than the text it may hold across pages: what copying gives. */
  pdfSelectionCut: (from: number, to: number) =>
    from === to
      ? `This selection is too long to keep whole, so copying gives only what is on page ${from}.`
      : `This selection is too long to keep whole, so copying gives only what is on pages ${from} to ${to}.`,
  /** A PDF with more pages than the pane draws. */
  pagesCut: (total: number) =>
    `This preview shows the first ${count(MAX_PDF_PAGES)} of ${count(total)} pages, the most it shows; Download gives the whole file.`,
  /** Markdown nested deeper than the preview renders: shown as its source. */
  markdownNesting: `This file is shown as its source: it nests deeper than ${MAX_MARKDOWN_NESTING} levels, more than the preview draws.`,
  /** JSON nested deeper than it is laid out: shown as its source. */
  jsonNesting: `This file is shown as its source: it nests deeper than ${MAX_JSON_NESTING} levels, more than the preview lays out.`,
  /**
   * A table cut at its bounds, or read from a text cut before it was read. `copies` is whether
   * Copy gives the whole file too: a table file's text does, a spreadsheet has none to give.
   */
  tableCut: (table: Table, textCut: Preview["cut"], copies = true): string | null => {
    // A text cut before it was read holds more rows than were read, however many those are.
    // Rows are counted under the heading, as the count beside "Filter rows" counts them.
    const under = (records: number) => count(Math.max(records - 1, 0));
    const rows =
      textCut !== null
        ? `${under(Math.min(table.totalRows, MAX_TABLE_ROWS))} rows`
        : table.totalRows > MAX_TABLE_ROWS
          ? `${under(MAX_TABLE_ROWS)} of ${under(table.totalRows)} rows`
          : null;
    const columns =
      table.widest > MAX_TABLE_COLUMNS
        ? `${count(MAX_TABLE_COLUMNS)} of ${count(table.widest)} columns`
        : null;
    if (rows === null && columns === null) return null;
    return `This preview shows the first ${[rows, columns].filter(Boolean).join(" and ")}, the most it shows; ${copies ? "Download and Copy give" : "Download gives"} the whole file.`;
  },
  /** Markdown the renderer couldn't draw: shown as its source, inside the reader. */
  markdownFailed: "This file is shown as its source: its preview couldn't be drawn.",
  /** An address elsewhere that carries a user name or a password: its host as text, no link. */
  elsewhereNoLink: (host: string) => `This file is at ${host}, outside the gateway.`,
} as const;

const count = (value: number) => value.toLocaleString("en-US");

/** "3, 7 and 12". */
const listed = (pages: readonly number[]) =>
  pages.length < 2
    ? String(pages[0] ?? "")
    : `${pages.slice(0, -1).join(", ")} and ${pages.at(-1)}`;

/**
 * A file's own digest: FNV-1a over its bytes, with its length. A changed file is another content
 * even at the same length, so a reading place kept for one is never used for the other (F-634).
 */
export function contentDigest(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < bytes.length; at += 1) {
    hash ^= bytes[at]!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${bytes.length}:${hash.toString(16)}`;
}
