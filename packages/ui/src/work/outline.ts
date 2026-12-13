// The outline of a handed-over Markdown file (F-632): its headings as the reader drew them, in
// the document's order, each with its level, bounded; and which one is at the top of the view.
// A heading is read as text alone, and nothing is made from it: no id, no anchor, no address.

import { MAX_OUTLINE_HEADING_CHARS, MAX_OUTLINE_HEADINGS } from "@clawtrate/core";

/** One heading as the reader drew it: its level (1 to 6) and its text. */
export type DrawnHeading = { level: number; text: string };

/** What the outline lists: the headings within the bound, by their place among those drawn. */
export type Outline = {
  entries: Array<{ at: number; level: number; text: string; indent: number }>;
  /** How many headings have text, the ones past the bound included. */
  total: number;
};

/** Made when a heading is first cut, where the runtime has it: a browser may not. */
let graphemes: Intl.Segmenter | undefined;

/**
 * A heading's text on one line, cut with an ellipsis past `MAX_OUTLINE_HEADING_CHARS` code
 * points. What is kept ends after a whole character a reader sees, within the bound: never between
 * a letter and its accent, inside a joined emoji or a flag, or on a space. A heading whose first
 * character alone is longer than that is an ellipsis alone.
 */
export function headingText(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const chars = [...line];
  if (chars.length <= MAX_OUTLINE_HEADING_CHARS) return line;
  return `${line.slice(0, cutAt(chars))}…`;
}

/** Where a heading past its bound is cut, in UTF-16 units of its text; 0 to keep none of it. */
function cutAt(chars: string[]): number {
  if (typeof Intl.Segmenter !== "function") {
    // Without it, a cut is sure to fall between two characters only between two ASCII ones.
    for (let at = MAX_OUTLINE_HEADING_CHARS - 1; at > 0; at -= 1)
      if (chars[at - 1]! < "\u0080" && chars[at - 1] !== " " && chars[at]! < "\u0080")
        return chars.slice(0, at).join("").length;
    return 0;
  }
  graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const kept = chars.slice(0, MAX_OUTLINE_HEADING_CHARS - 1).join("");
  // Only what is kept and the code point after it are read: that one says whether the cut falls
  // between two characters. A character that ends in a space goes, with any sign joined to it.
  let [before, start, end] = [0, 0, 0];
  for (const { index, segment } of graphemes.segment(kept + chars[MAX_OUTLINE_HEADING_CHARS - 1])) {
    if (index + segment.length > kept.length) break;
    if (!segment.endsWith(" ")) [before, start, end] = [end, index, index + segment.length];
  }
  // A sign before a control character is a character of its own, which the ellipsis would join.
  return [...graphemes.segment(`${kept.slice(start, end)}…`)].length > 1 ? end : before;
}

/**
 * The outline of the headings drawn, or null when it has fewer than two with text: then no
 * control shows. A heading with no text is left out. Each is set in by its level, counted from
 * the highest level the document uses.
 */
export function outlineOf(headings: DrawnHeading[]): Outline | null {
  const named = headings
    .map((heading, at) => ({ at, level: heading.level, text: headingText(heading.text) }))
    .filter((heading) => heading.text !== "");
  if (named.length < 2) return null;
  const listed = named.slice(0, MAX_OUTLINE_HEADINGS);
  const top = Math.min(...listed.map((heading) => heading.level));
  return {
    entries: listed.map((heading) => ({ ...heading, indent: heading.level - top })),
    total: named.length,
  };
}

/** The line under a list cut at the bound; null when every heading is listed. */
export function outlineCut(outline: Outline): string | null {
  return outline.total > outline.entries.length
    ? `First ${outline.entries.length} of ${outline.total.toLocaleString("en-US")} headings`
    : null;
}

/** An entry's name for a screen reader: its text and its level. */
export const entryName = (entry: { text: string; level: number }) =>
  `${entry.text}, level ${entry.level}`;

/**
 * Which listed heading begins the section at the top of the view: the last whose top is at or
 * above `viewTop`, given each heading's top in the same coordinates. Null above the first.
 */
export function currentEntry(tops: number[], viewTop: number): number | null {
  let current: number | null = null;
  tops.forEach((top, index) => {
    if (top <= viewTop + 2) current = index;
  });
  return current;
}

/** Where the list's focus goes for a key: arrows wrap, Home and End go to the ends; null for others. */
export function moveFocus(key: string, at: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowDown":
      return at < 0 ? 0 : (at + 1) % count;
    case "ArrowUp":
      return at < 0 ? count - 1 : (at - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
