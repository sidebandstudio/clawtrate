// File names a gateway or a bot gives, made safe to show and to offer for saving.

import { utf8Length } from "./encoding.ts";

/** The longest file name shown or offered for saving, in UTF-8 bytes: what macOS, Linux and Windows file systems all take. */
export const MAX_FILE_NAME_BYTES = 255;

/**
 * Why a file's name is refused, or undefined for one kept as it is. It is a name only: it never
 * holds a separator, a control or format character, a line or paragraph separator, or a name a
 * folder has of its own.
 */
export function nameRefusal(name: unknown): string | undefined {
  if (typeof name !== "string" || name.trim() === "") return "A file needs a name.";
  if (utf8Length(name) > MAX_FILE_NAME_BYTES) return "That file's name is too long.";
  if (/[/\\:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) || name === "." || name === "..") {
    return "That file's name has a character a name can't have.";
  }
  return undefined;
}

/** As much of `text` as fits in `bytes` UTF-8 bytes, cut between characters. */
function fitBytes(text: string, bytes: number): string {
  let out = "";
  let used = 0;
  for (const char of text) {
    const size = utf8Length(char);
    if (used + size > bytes) break;
    out += char;
    used += size;
  }
  return out;
}

/** Control, format and separator characters and lone surrogates: never part of a name. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/**
 * The most characters of a name a gateway gave that are read: a longer one is cut to this many
 * first, then read, so no step runs over more.
 */
export const MAX_RAW_FILE_NAME_CHARS = 8_192;

/** Schemes read as links whatever their slashes (`https:host/…` included), as the URL standard does. */
const RECOGNISED = "|http|https|ftp|ws|wss|file|";

/** The scheme `text` starts with, lower-cased (`https`, `s3`, `c`), or null. */
function schemeOf(text: string): string | null {
  const colon = text.indexOf(":");
  if (colon < 1 || colon > 32) return null;
  const scheme = text.slice(0, colon);
  return /^[a-z][a-z\d+.-]*$/i.test(scheme) ? scheme.toLowerCase() : null;
}

/** How a name is read: the cases of `cleanFileName`, in its order. */
function shapeOf(text: string): "network" | "drive" | "link" | "plain" {
  if (text.startsWith("\\\\")) return "network";
  const scheme = schemeOf(text);
  if (scheme?.length === 1) return "drive";
  if (scheme && RECOGNISED.includes(`|${scheme}|`)) return "link";
  const after = scheme ? text[scheme.length + 1] : undefined;
  if (after === "/" || after === "\\") return "link";
  if (text.startsWith("//")) return "link";
  return "plain";
}

/** The last segment of a path, split on `/` and `\`. */
const lastSegment = (path: string) => path.split(/[/\\]/).at(-1) ?? "";

/**
 * A link's file name, as the URL standard parses the link: "" when it doesn't parse, names no file,
 * or names an address. An embedded link, in its path or in what its last segment decodes to,
 * gives its own file name, read once more the same way, or "".
 */
function linkFileName(link: string, nested: boolean): string {
  let url: URL;
  try {
    url = link.startsWith("//") ? new URL(link, "https://link.invalid") : new URL(link);
  } catch {
    return "";
  }
  const segments = url.pathname.split(/[/\\]/);
  // An embedded link in the path, found while the whole path is there: its own file name, or none.
  for (let at = 0; at < segments.length - 1; at += 1) {
    if (!segments[at]!.endsWith(":")) continue;
    const embedded = segments.slice(at).join("/");
    if (shapeOf(embedded) === "link") return nested ? "" : linkFileName(embedded, true);
  }
  const raw = segments.at(-1) ?? "";
  if (!raw) return "";
  // A user part before a host (`user:pass@host`), written as it is in the path: an address.
  const at = raw.indexOf("@");
  const colon = raw.indexOf(":");
  if (at > 0 && colon >= 0 && colon < at) return "";
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // Kept as it came.
  }
  // What decoding gives, read by the same test: a link gives its own file name, or none.
  if (decoded !== raw && shapeOf(decoded) === "link")
    return nested ? "" : linkFileName(decoded, true);
  return /[/\\]/.test(decoded) ? raw : decoded;
}

/**
 * A file name a gateway gave, safe to show and to offer for saving. Its first
 * `MAX_RAW_FILE_NAME_CHARS` characters are read, with control, format (zero-width,
 * direction, soft hyphen, tag) and separator characters and lone surrogates taken out,
 * and then by the first of these that fits:
 *
 * (a) A network path (`\\server\share\budget#final.pdf`): its last segment, split on `\`
 *     and `/`, as it is: `budget#final.pdf`.
 * (b) A drive path, a one-letter scheme (`C:\notes\plan.txt`, `C:/notes/plan.txt`,
 *     `C:plan.txt`): its last segment the same way: `plan.txt`, `plan.txt`, `C:plan.txt`.
 * (c) A link with a recognised scheme (`http`, `https`, `ftp`, `ws`, `wss`, `file`, any
 *     letter case), with any slashes or none (`https:host/a.pdf?t=x`): parsed.
 * (d) Another scheme of two or more characters, `:` and a `/` or `\` (`s3://bucket/a.txt`):
 *     parsed.
 * (e) A leading `//` (`//host/a.txt`): parsed.
 * (f) Any other name: its last segment, split on `/` and `\`, as it is (`what? notes.txt`,
 *     `notes: draft.txt`, a name with an at sign, `trail%20report.pdf` keep every character).
 *
 * Parsed, (c) to (e) give an embedded link's own file name, or "File" when it has none;
 * else the path's last segment, decoded unless that makes a `/` or `\` (`Report%3A%20drafts.pdf`
 * gives `Report: drafts.pdf`); "File" when the link doesn't parse, its last segment is
 * empty, or that segment is a user part before a host. Never the host, a user part, a query
 * or a fragment. At most `MAX_FILE_NAME_BYTES` UTF-8 bytes, cut between characters with its
 * extension kept, so the name shown is the name saved; "File" when nothing is left.
 */
export function cleanFileName(raw: unknown): string {
  const text = (typeof raw === "string" ? raw.slice(0, MAX_RAW_FILE_NAME_CHARS) : "")
    .replace(HIDDEN, "")
    .trim();
  const last = shapeOf(text) === "link" ? linkFileName(text, false) : lastSegment(text);
  const name = last.replace(HIDDEN, "").trim().replace(/^\.+$/, "");
  return name ? fitFileName(name) : "File";
}

/** A name's extension with its dot (".tar.gz" is one), or "" when it has none that short. */
function extensionOf(name: string): string {
  const packed = /(?<=.)\.tar\.[a-z0-9]{1,5}$/i.exec(name);
  if (packed) return packed[0];
  const dot = name.lastIndexOf(".");
  return dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
}

/**
 * The name a file takes where `name` is taken: "report 2.pdf", then "report 3.pdf". Within
 * `MAX_FILE_NAME_BYTES`, what is before the number cut to make room for it.
 */
export function numberedFileName(name: string, number: number): string {
  const extension = extensionOf(name);
  const end = ` ${number}${extension}`;
  const stem = name.slice(0, name.length - extension.length);
  return `${fitBytes(stem, MAX_FILE_NAME_BYTES - utf8Length(end))}${end}`;
}

/**
 * A name of at most `MAX_FILE_NAME_BYTES` UTF-8 bytes: a longer one is cut between characters,
 * ends in "…", and keeps its extension.
 */
export function fitFileName(name: string): string {
  if (utf8Length(name) <= MAX_FILE_NAME_BYTES) return name;
  const extension = extensionOf(name);
  const room = MAX_FILE_NAME_BYTES - utf8Length("…") - utf8Length(extension);
  return `${fitBytes(name.slice(0, name.length - extension.length), room)}…${extension}`;
}
