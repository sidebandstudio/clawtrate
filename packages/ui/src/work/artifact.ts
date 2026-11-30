// A file a bot handed over, opened in the Work pane (work-pane.md, section 13):
// what kind of body its bytes get, the words for its type, and the sentences
// for what can't be shown. Everything here decides from the gateway's facts and
// the bytes it sent; nothing in a file is run.

import {
  isDrawnPicture,
  MAX_CHAT_FILE_BYTES,
  MAX_PDF_PAGES,
  MAX_PREVIEW_CHARS,
  MAX_PREVIEW_LINES,
  type ChatFile,
} from "@clawtrate/core";
import { formatSize } from "./files-format.ts";

/** What the pane draws for a file's bytes. */
export type ArtifactBody =
  | "pdf"
  | "markdown"
  | "html"
  | "code"
  | "picture"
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

const isMarkdownName = (name: string, mimeType: string | null) =>
  mimeType === "text/markdown" || ["md", "markdown", "mdx"].includes(extensionOf(name));
const isHtmlName = (name: string, mimeType: string | null) =>
  mimeType === "text/html" || ["html", "htm"].includes(extensionOf(name));

/** Named as text by its media type or its extension. */
function namedAsText(name: string, mimeType: string | null): boolean {
  const ext = extensionOf(name);
  return (
    (mimeType !== null && (mimeType.startsWith("text/") || TEXT_TYPES.has(mimeType))) ||
    ext in CODE ||
    PLAIN.has(ext)
  );
}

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

/**
 * What the pane draws, from the file's name, the type the gateway served it as (else the type
 * its message gave) and its bytes. A name or type is never enough by itself: a PDF must start as
 * one, a picture as its type does, and text must be UTF-8. A file named as nothing in particular
 * whose bytes are text is shown as text.
 */
export function bodyOf(name: string, mimeType: string | null, bytes: Uint8Array): ArtifactBody {
  const type = mimeType?.toLowerCase() ?? null;
  if ((type === "application/pdf" || extensionOf(name) === "pdf") && looksLikePdf(bytes))
    return "pdf";
  if (type?.startsWith("image/")) return type && isDrawnPicture(type, bytes) ? "picture" : "none";
  if (type?.startsWith("audio/")) return "audio";
  if (type?.startsWith("video/")) return "video";
  const named = namedAsText(name, type);
  const unknown = type === null || type === "application/octet-stream";
  if ((named || unknown) && textOf(bytes) !== null) {
    if (isMarkdownName(name, type)) return "markdown";
    if (isHtmlName(name, type)) return "html";
    return "code";
  }
  return "none";
}

/** The part of a text the pane draws, and what was left out of it. */
export type Preview = {
  text: string;
  /** Null when the preview is the whole text. */
  cut: { by: "lines" | "chars"; shown: number; total: number } | null;
};

/**
 * The first part of `text` the pane may draw: at most `MAX_PREVIEW_LINES` lines and
 * `MAX_PREVIEW_CHARS` characters, cut before any Markdown is parsed or any line is built. Lines
 * are counted as the code view counts them: a last newline ends the last line.
 */
export function previewOf(text: string): Preview {
  let end = text.length;
  let lines = 0;
  let at = 0;
  let lineCut: number | null = null;
  for (;;) {
    const newline = text.indexOf("\n", at);
    if (newline === -1 || newline === text.length - 1) {
      lines += 1;
      break;
    }
    lines += 1;
    if (lines === MAX_PREVIEW_LINES) lineCut = newline + 1;
    at = newline + 1;
  }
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
  return { text: cut ? text.slice(0, end) : text, cut };
}

/** The highlighter's language for a file shown as code, or null for plain text. */
export function languageOf(name: string, mimeType: string | null): string | null {
  const ext = extensionOf(name);
  if (ext in CODE) return CODE[ext]!;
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

/** The type in words, as a file card and the pane's meta line say it: "PDF", "Markdown", "File". */
export function typeWords(name: string, mimeType: string | null): string {
  const type = mimeType?.toLowerCase() ?? null;
  const ext = extensionOf(name);
  if (type === "application/pdf" || ext === "pdf") return "PDF";
  if (isMarkdownName(name, type)) return "Markdown";
  if (isHtmlName(name, type)) return "HTML";
  if (type === "application/zip" || ext === "zip") return "ZIP archive";
  if (type === "text/csv" || ext === "csv") return "CSV";
  if (type === "application/json" || ext === "json") return "JSON";
  if (type?.startsWith("image/")) return "Picture";
  if (type?.startsWith("audio/")) return "Recording";
  if (type?.startsWith("video/")) return "Video";
  if (type === "text/plain" || PLAIN.has(ext)) return "Text";
  if (ext in CODE || (type !== null && TEXT_TYPES.has(type))) return "Code";
  return "File";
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
  html: "This page is shown as its source.",
  /** A text preview cut at its bound: one sentence naming it. */
  textCut: (cut: NonNullable<Preview["cut"]>) =>
    `This preview shows the first ${count(cut.shown)} of ${count(cut.total)} ${cut.by === "lines" ? "lines" : "characters"}, the most it shows; Download and Copy give the whole file.`,
  /** A PDF with more pages than the pane draws. */
  pagesCut: (total: number) =>
    `This preview shows the first ${count(MAX_PDF_PAGES)} of ${count(total)} pages, the most it shows; Download gives the whole file.`,
  /** An address elsewhere that carries a user name or a password: its host as text, no link. */
  elsewhereNoLink: (host: string) => `This file is at ${host}, outside the gateway.`,
} as const;

const count = (value: number) => value.toLocaleString("en-US");
