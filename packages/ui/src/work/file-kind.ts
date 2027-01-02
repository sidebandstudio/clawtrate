// What a file is and its type in words, from its name and the media type it came as: a file's
// row, the reader and the iPhone's Task info all say it this way. It imports nothing of the
// reader, so the iPhone app uses it as it is.

import { isShownPictureType, type ChatFile, type SentAttachment } from "@clawtrate/core";

export const extensionOf = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

/** Extensions read as code, with the highlighter's name for each language. */
export const CODE: Record<string, string> = {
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

/** The types a Word document is served as: the document, and the one with macros. */
const WORD_TYPES = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-word.document.macroenabled.12",
]);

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
export function kindOfName(name: string): Kind {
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
  if (
    type === "application/vnd.clawtrate.page" ||
    type === "text/html" ||
    type === "application/xhtml+xml"
  )
    return "html";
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

/** A file you sent, as its row opens it; null for a picture the chat draws, and with no stored copy. */
export function sentDocument(
  { fileId, fileName, mimeType, sizeBytes }: SentAttachment,
  messageId?: string | null,
): ChatFile | null {
  if (!fileId || isShownPictureType(mimeType)) return null;
  return {
    artifactId: fileId,
    name: fileName,
    mimeType,
    sizeBytes,
    ...(messageId && { messageId }),
  };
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
