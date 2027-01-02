// A file a bot handed over, opened in the Work pane (work-pane.md, section 13):
// what kind of body its bytes get, the words for its type, and the sentences
// for what can't be shown. Everything here decides from the gateway's facts and
// the bytes it sent; nothing in a file is run.

import {
  isDrawnPicture,
  isShownPictureType,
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
import {
  CODE,
  extensionOf,
  GENERIC_TYPES,
  kindOf,
  kindOfName,
  typeWords,
  type Kind,
} from "./file-kind.ts";
import { EXCEL_SEPARATOR, type Table } from "./table.ts";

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

/**
 * Whether a text is an SVG document: past a byte-order mark, spaces, an XML declaration,
 * comments and a doctype, its first element is `<svg`,
 * or one with a namespace's prefix (`<svg:svg`).
 */
export function looksLikeSvg(text: string): boolean {
  // A doctype may carry its own list of entities, in brackets, and a comment may be any length.
  const before = /^(?:<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\]\s*)?>)/i;
  // `trimStart` takes a byte-order mark too.
  let rest = text.trimStart();
  for (let part = before.exec(rest); part; part = before.exec(rest))
    rest = rest.slice(part[0].length).trimStart();
  return /^<(?:[a-z_][\w.-]*:)?svg[\s/>]/i.test(rest);
}

/** A zip starts with its first entry's local header. */
export const looksLikeZip = (bytes: Uint8Array) =>
  bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

/** A PDF starts with `%PDF-` within its first kilobyte. */
export function looksLikePdf(bytes: Uint8Array): boolean {
  const head = String.fromCharCode(...bytes.subarray(0, 1024));
  return head.includes("%PDF-");
}

/** Only plain text and tables may fall back to a different encoding. */
export function textOf(bytes: Uint8Array, kind?: Kind): { text: string; encoding?: string } | null {
  let text: string;
  let encoding: string | undefined;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    if (kind !== "text" && kind !== "csv" && kind !== "tsv") return null;
    const label =
      bytes[0] === 0xff && bytes[1] === 0xfe
        ? "utf-16le"
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? "utf-16be"
          : "windows-1252";
    try {
      text = new TextDecoder(label, { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
    encoding = label === "windows-1252" ? "Windows-1252" : "UTF-16";
  }
  // Any bytes decode as Windows-1252, so a control character there says it is no text. In UTF-8 a
  // log's colours and an old source's page breaks are text.
  if (encoding ? /(?![\t\r\n])\p{Cc}/u.test(text) : text.includes("\u0000")) return null;
  return encoding ? { text, encoding } : { text };
}

const PREVIEWED_PICTURE_NAMES = new Set(["gif", "jpeg", "jpg", "png", "svg", "webp"]);

/**
 * Whether a file is a picture of a kind this app previews (PNG, JPEG, GIF, WebP or SVG): when one
 * fails to draw, the pane says so instead of blaming its kind.
 */
export function isPreviewedPicture(name: string, mimeType: string | null): boolean {
  const type = mimeType?.toLowerCase().split(";")[0]!.trim() || null;
  // `kindOf`, as the pane draws it: the engine serves an `.svg` as `text/plain`.
  if (kindOf(name, type) === "svg" || isShownPictureType(type)) return true;
  if (type !== null && !GENERIC_TYPES.has(type)) return false;
  return PREVIEWED_PICTURE_NAMES.has(extensionOf(name));
}

/** The kind of comparison this file can join, before either file is read. */
export function comparisonKind(name: string, mimeType: string | null) {
  const kind = kindOf(name, mimeType);
  if (kind === "csv" || kind === "tsv") return "table";
  if (kind === "markdown" || kind === "text" || kind === "code") return "text";
  return null;
}

/**
 * What the pane draws, from the file's name, the type the gateway served it as (else the type
 * its message gave) and its bytes. A name or type is never enough by itself: a PDF must start as
 * one, a picture as its type does, and text must decode. A file named as nothing in particular
 * whose bytes are text is shown as text. It is first what the row's words say (`kindOf`), when
 * the bytes are one; when they aren't (a PDF served as a zip, a report served as a PDF), it is
 * what the name says, when the bytes are that, so nothing the name alone opened loses its preview.
 * With no type or a generic one, bytes that are text and none of those are shown as text, except a
 * Word document's, a spreadsheet's or a presentation's: one that isn't a zip has no preview. So is
 * a drawing that isn't one.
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
  return (kind === "svg" || (unknown && !office)) && textOf(bytes) !== null ? "code" : "none";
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
    if (text !== null && looksLikeSvg(text.text)) return "svg";
    if (type === "image/svg+xml") return "none";
  }
  if (kind === "picture") {
    // Drawn only as the type its bytes are, whatever type it came as: a PNG served as a JPEG is
    // drawn as the PNG it is.
    const declared = type?.startsWith("image/") && isDrawnPicture(type, bytes) ? type : null;
    const drawn = declared ?? pictureTypeOf(bytes);
    return drawn && isDrawnPicture(drawn, bytes) ? "picture" : "none";
  }
  // A recording or a video by its type plays; by its name alone, only when its bytes are one, and
  // not a text that begins as one does ("RIFF raff").
  if (kind === "audio" || kind === "video")
    return type?.startsWith(`${kind}/`) || (looksLikeMedia(bytes) && textOf(bytes) === null)
      ? kind
      : "none";
  // Text of any kind, or a file its name and type say nothing of, shown as text when it is text.
  const unknown = kind === "other" && (type === null || GENERIC_TYPES.has(type));
  if ((TEXT_KINDS.has(kind) || unknown) && textOf(bytes, kind) !== null) {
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

/**
 * The type a recording or a video is played as: the one it came as, its parameters aside, or, where
 * that says nothing of it, the one its bytes are.
 */
export function playedType(
  kind: "audio" | "video",
  mimeType: string | null,
  bytes: Uint8Array,
): string {
  const type = mimeType?.toLowerCase().split(";")[0]!.trim() ?? "";
  if (/^(?:audio|video)\//.test(type)) return type;
  const start = String.fromCharCode(...bytes.subarray(0, 4));
  if (start.startsWith("ID3")) return "audio/mpeg";
  if (start === "RIFF") return "audio/wav";
  if (start === "fLaC") return "audio/flac";
  if (start === "OggS") return `${kind}/ogg`;
  if (start === "\x1a\x45\xdf\xa3") return `${kind}/webm`;
  // A bare frame: AAC's has its layer's two bits clear, an MP3's never does.
  if (bytes[0] === 0xff) return ((bytes[1] ?? 0) & 0x06) === 0 ? "audio/aac" : "audio/mpeg";
  return `${kind}/mp4`;
}

/** Kinds whose bytes, when they are text, are shown as text. */
const TEXT_KINDS = new Set<Kind>(["markdown", "html", "csv", "tsv", "json", "svg", "text", "code"]);

/**
 * The delimiter of a file the pane draws as a table: from the same decision as its words and its
 * body (`kindOf`, the type's parameters aside), else from its name, as `bodyOf` falls back to it.
 */
export function delimiterOf(
  name: string,
  mimeType: string | null,
  preview?: Preview,
): "," | ";" | "\t" {
  const kind = kindOf(name, mimeType);
  const table = kind === "csv" || kind === "tsv" ? kind : kindOfName(name);
  if (table === "tsv") return "\t";
  const named = EXCEL_SEPARATOR.exec(preview?.text ?? "")?.[1];
  if (named) return named as "," | ";" | "\t";
  if (!preview?.text.includes(";")) return ",";

  // The preview normalises line ends. A cut can leave its last record incomplete.
  const text = preview.cut || preview.text.endsWith("\n") ? preview.text : preview.text + "\n";
  let quoted = false;
  let commas = 0;
  let semicolons = 0;
  let width = 0;
  let rows = 0;
  const commaCounts = new Set<number>();
  for (const c of text) {
    // A doubled quote switches out and straight back in.
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === ",") commas++;
    if (c === ";") semicolons++;
    if (c !== "\n") continue;
    if (!semicolons || (width && semicolons !== width)) return ",";
    width = semicolons;
    commaCounts.add(commas);
    rows++;
    commas = semicolons = 0;
  }
  const evenCommas = commaCounts.size === 1 && !commaCounts.has(0);
  return rows > 1 && !evenCommas && (!quoted || preview.cut) ? ";" : ",";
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
 * line ends as `\n`, so the code view numbers the lines the file has.
 */
export function previewOf(text: string): Preview {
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
  return { text: (cut ? text.slice(0, end) : text).replace(/\r\n?/g, "\n"), cut };
}

export { nestingOf } from "./markdown-nesting.ts";
export { GENERIC_TYPES, kindOf, typeWords, type Kind } from "./file-kind.ts";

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
    "The gateway lists this item, but not its content, so it can't be opened or saved here.",
  notHandedOver: "The gateway didn't hand this file over, so it can't be opened or saved here.",
  elsewhere: (host: string) =>
    `This file is at ${host}, outside the gateway. Opening it leaves the app, and it may have changed since it was sent.`,
  encoding: (name: string) => `Shown as ${name}.`,
  noPreview: "There's no preview for this kind of file.",
  pictureNotDrawn: "This picture couldn't be drawn.",
  /** A PDF that couldn't be opened, whatever the reason: it may be cut off, locked or not a PDF. */
  pdfNotShown:
    "This PDF can't be shown here. Save it to try in another app, or ask for another copy.",
  /**
   * Over what Clawtrate reads for a viewer: the size the gateway gave, when it gave one. `saves`:
   * the host saves it by its ids, so Save is offered beside the line.
   */
  tooLarge: (name: string, size: number | null, saves = false) => {
    const sized = `${name} is ${size === null ? `larger than ${LIMIT}` : formatSize(size)}`;
    return saves
      ? `${sized}, too big to show here. Save it to open it in another app.`
      : `${sized}. Clawtrate opens and saves files a bot hands over up to ${LIMIT}, Clawtrate's limit, so it can't be shown or saved here.`;
  },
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
    `This preview shows the first ${count(cut.shown)} of ${count(cut.total)} ${cut.by === "lines" ? "lines" : "characters"}, the most it shows; Save and Copy give the whole file.`,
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
    `This preview shows the first ${count(MAX_PDF_PAGES)} of ${count(total)} pages, the most it shows; Save gives the whole file.`,
  /** Markdown nested deeper than the preview renders: shown as its source. */
  markdownNesting: `This file is shown as its source: it nests deeper than ${MAX_MARKDOWN_NESTING} levels, more than the preview draws.`,
  /** JSON nested deeper than it is laid out: shown as its source. */
  jsonNesting: `This file is shown as its source: it nests deeper than ${MAX_JSON_NESTING} levels, more than the preview lays out.`,
  /** JSON longer than is laid out: shown as its source. */
  jsonCut: (cut: NonNullable<Preview["cut"]>) =>
    `This file is shown as its source: it has more than ${count(cut.shown)} ${cut.by === "lines" ? "lines" : "characters"}, which is more than the preview lays out.`,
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
    return `This preview shows the first ${[rows, columns].filter(Boolean).join(" and ")}, the most it shows; ${copies ? "Save and Copy give" : "Save gives"} the whole file.`;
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
