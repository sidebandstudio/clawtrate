import { graphemes } from "@clawtrate/agents";

/** A title made from a message is cut to this many characters. */
export const TITLE_MAX_CHARS = 60;
/** The title of a task whose first message has no words. */
export const UNTITLED = "New task";

export { graphemes };

const isSpace = (grapheme: string | undefined): boolean =>
  grapheme !== undefined && /^\s+$/u.test(grapheme);

/**
 * Cuts `text` to `max` characters, the mark included, between whole characters. At the last word
 * boundary when that keeps at least half of `max`; in the word otherwise.
 */
export function cutAtWord(text: string, max: number): string {
  // One more than fits says that it is cut: a long text isn't read to its end for that.
  const chars = graphemes(text, max + 1);
  if (chars.length <= max) return text;
  let end = max - 1;
  if (!isSpace(chars[end])) {
    let space = end - 1;
    while (space > 0 && !isSpace(chars[space])) space--;
    if (space >= max / 2) end = space;
  }
  return `${chars.slice(0, end).join("").trimEnd()}…`;
}

/** A task's name from its first message: its first line with words, trimmed and cut. */
export function titleFrom(text: string): string {
  const line = text
    .split("\n")
    .map((each) => each.trim())
    .find((each) => /[\p{L}\p{N}]/u.test(each));
  return line === undefined ? UNTITLED : cutAtWord(line, TITLE_MAX_CHARS);
}
