// A JSON file a bot handed over, formatted for the Work pane. Only text the pane's preview kept
// whole is formatted: a cut text is never parsed. It is parsed once, to know it is JSON, and then
// laid out from its own characters, two spaces a level, so every number, string and repeated key
// reads exactly as the file wrote it. What the layout builds is held to the text preview's bounds.

import { MAX_JSON_NESTING, MAX_PREVIEW_CHARS, MAX_PREVIEW_LINES } from "@clawtrate/core";
import type { Preview } from "./artifact.ts";

export type JsonLayout =
  /** The layout, cut at the preview's bounds as any text is, and what was left out. */
  | { status: "formatted"; preview: Preview }
  /** Deeper than `MAX_JSON_NESTING`: shown as its source. */
  | { status: "too-deep" };

const isSpace = (code: number) => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;

/**
 * The layout of `preview`'s text, or null when it isn't JSON (or the preview was cut, so it
 * can't be known whole): then it shows as text, and nothing says it is broken.
 */
export function formatJson(preview: Preview): JsonLayout | null {
  if (preview.cut) return null;
  const text = preview.text;
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  const out: string[] = [];
  let kept = 0;
  /** What filled the preview first, when something did. */
  let full: "lines" | "chars" | null = null;
  let lines = 1;
  let chars = 0;
  let depth = 0;
  const emit = (piece: string) => {
    chars += piece.length;
    if (full) return;
    if (kept + piece.length <= MAX_PREVIEW_CHARS) {
      out.push(piece);
      kept += piece.length;
      return;
    }
    let room = MAX_PREVIEW_CHARS - kept;
    // Never half a character: a pair of UTF-16 units stays whole or goes whole.
    const code = piece.charCodeAt(room - 1);
    if (room > 0 && code >= 0xd800 && code <= 0xdbff) room -= 1;
    out.push(piece.slice(0, room));
    kept += room;
    full = "chars";
  };
  const newline = () => {
    lines += 1;
    // The newline that would start the line past the bound is not kept.
    if (lines > MAX_PREVIEW_LINES) full ??= "lines";
    emit(`\n${"  ".repeat(depth)}`);
  };
  let at = 0;
  while (at < text.length) {
    const code = text.charCodeAt(at);
    const char = text[at]!;
    if (isSpace(code)) {
      at += 1;
    } else if (char === '"') {
      let end = at + 1;
      while (text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      emit(text.slice(at, end + 1));
      at = end + 1;
    } else if (char === "{" || char === "[") {
      let next = at + 1;
      while (next < text.length && isSpace(text.charCodeAt(next))) next += 1;
      if (text[next] === (char === "{" ? "}" : "]")) {
        emit(char === "{" ? "{}" : "[]");
        at = next + 1;
        continue;
      }
      depth += 1;
      if (depth > MAX_JSON_NESTING) return { status: "too-deep" };
      emit(char);
      newline();
      at += 1;
    } else if (char === "}" || char === "]") {
      depth -= 1;
      newline();
      emit(char);
      at += 1;
    } else if (char === ",") {
      emit(",");
      newline();
      at += 1;
    } else if (char === ":") {
      emit(": ");
      at += 1;
    } else {
      // A number, true, false or null: up to the next structural character or space.
      let end = at + 1;
      while (end < text.length && !/[\s,:{}[\]"]/.test(text[end]!)) end += 1;
      emit(text.slice(at, end));
      at = end;
    }
  }
  const formatted = out.join("");
  const cut: Preview["cut"] =
    full === "lines"
      ? { by: "lines", shown: MAX_PREVIEW_LINES, total: lines }
      : full === "chars"
        ? { by: "chars", shown: formatted.length, total: chars }
        : null;
  return { status: "formatted", preview: { text: formatted, cut } };
}
