// What a card's code blocks and Raw panel say, and how much of a long block shows before
// "Show all" (conversation.md, 8.6 and 9), apart from the components that draw them, so the
// desktop's cards and the iPhone's say the same words within the same bounds.

import { CLOCK_HOURS } from "@clawtrate/core";

/** The words of Raw, its code blocks and its copy buttons. */
export const RAW_WORDS = {
  /** The tabs of an opened action, and the tab list's name. */
  readable: "Readable",
  raw: "Raw",
  views: "Detail view",
  /** The panel's name. */
  region: "What the gateway sent",
  loading: "Loading what the gateway sent…",
  failed: "Couldn't load what the gateway sent.",
  tryAgain: "Try again",
  running: "No result yet. This call is still running.",
  tool: "Tool",
  arguments: "Arguments",
  result: "Result",
  error: "Error",
  timing: "Timing",
  identifiers: "Identifiers",
  exitCode: "Exit code",
  /** A time or a duration the gateway did not report. */
  notReported: "not reported",
  notCopied: "Couldn't copy.",
  notCopiedSelected: "Couldn't copy. The text is selected.",
} as const;

/** Raw's region, loading and failed words: on the engine, the machine named (`on`). */
export const rawPlace = (on?: string) =>
  on === undefined
    ? { region: RAW_WORDS.region, loading: RAW_WORDS.loading, failed: RAW_WORDS.failed }
    : {
        region: `What ${on} sent`,
        loading: `Loading what ${on} sent…`,
        failed: `Couldn't load what ${on} sent.`,
      };

/** A label as a copy button names it: "Folder" reads "folder", and "Mac" or a computer's name keeps its spelling. */
export const copyWhat = (label: string) => label.charAt(0).toLowerCase() + label.slice(1);

/** What a copy says once the clipboard took it: "Copied arguments", or its note for a cut text. */
export const copiedWords = (what: string, note?: string) =>
  note ? `Copied ${note}` : `Copied ${what}`;

/** Whole lines a long block shows before "Show all". */
export const CLIP_LINES = 8;

/** A block's lines, as "Show all" counts them: a final line break starts no line. */
export function countLines(text: string): number {
  return text.replace(/\n$/, "").split("\n").length;
}

/** Under a long block: "Show all 96 lines", and "Show fewer" once all of it shows. */
export const moreWords = (all: boolean, lines: number) =>
  all ? "Show fewer" : `Show all ${lines} lines`;

/**
 * The line under a block the gateway cut: with the size received when what was received is
 * plain text ("text"), and without it for a structured result ("structured").
 */
export function truncatedWords(kind: "text" | "structured", text: string): string {
  return kind === "text"
    ? `Truncated by the gateway. ${text.length.toLocaleString("en-US")} characters were received; the rest was not sent.`
    : "Truncated by the gateway. The rest was not sent.";
}

/** Past this depth a value is shown as received, unindented: indenting it would only add spaces. */
export const MAX_INDENT_DEPTH = 64;
/** Past this length once indented, a value is shown unindented: indenting can multiply its size. */
export const MAX_INDENTED_CHARS = 256 * 1024;

/**
 * How deep a compact JSON text nests, and how long `JSON.stringify(value, null, 2)` of it would
 * be, read from the text alone, so an indented copy too long to show is never built.
 */
function indentedSize(compact: string): { depth: number; chars: number } {
  let depth = 0;
  let deepest = 0;
  let chars = compact.length;
  let quoted = false;
  for (let i = 0; i < compact.length; i += 1) {
    const ch = compact[i];
    if (quoted) {
      if (ch === "\\") i += 1;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === "[" || ch === "{") {
      depth += 1;
      deepest = Math.max(deepest, depth);
      // A non-empty container puts each member, and its own end, on a line of its own.
      const next = compact[i + 1];
      if (next !== "]" && next !== "}") chars += 1 + 2 * depth + 1 + 2 * (depth - 1);
    } else if (ch === "]" || ch === "}") depth -= 1;
    else if (ch === ",") chars += 1 + 2 * depth;
    else if (ch === ":") chars += 1;
  }
  return { depth: deepest, chars };
}

/**
 * A value as Raw shows it: a string as it is, anything else as formatted JSON, unindented when it
 * nests deeper than `MAX_INDENT_DEPTH` or would pass `MAX_INDENTED_CHARS` indented.
 */
export function formatJson(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    const compact = JSON.stringify(value);
    if (compact === undefined) return String(value);
    const size = indentedSize(compact);
    if (size.depth > MAX_INDENT_DEPTH || size.chars > MAX_INDENTED_CHARS) return compact;
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** A time for Timing and the cards, "5:25:41 PM", or "not reported". */
export function timeOf(at: number | null): string {
  return at === null
    ? RAW_WORDS.notReported
    : new Date(at).toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
        ...CLOCK_HOURS,
      });
}

export function tookOf(start: number | null, end: number | null): string {
  if (start === null || end === null || end < start) return RAW_WORDS.notReported;
  return `${((end - start) / 1000).toFixed(1)} s`;
}
