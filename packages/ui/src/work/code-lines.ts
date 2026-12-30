/** Keep large blocks plain, even while only their first lines are visible. */
export const MAX_HIGHLIGHT_CHARS = 262_144;
const CODE_CUT_LINES = 15;

/** Each block drawn with its end behind Show all, by its `pre`: its whole text, and what shows it. */
export const cutBlocks = new WeakMap<Element, { text: string; showAll: () => void }>();

/** A last newline ends the last line. */
export function linesOf(text: string): string[] {
  return text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
}

/** Count hidden lines for Show all without splitting or highlighting them. */
export function codeExcerpt(text: string, expanded: boolean) {
  if (expanded) return { source: text, foldedCount: null };
  let count = 1;
  let end = 0;
  for (let i = text.indexOf("\n"); i >= 0 && i < text.length - 1; i = text.indexOf("\n", i + 1)) {
    // Include the newline so a blank last row survives linesOf.
    if (count === CODE_CUT_LINES) end = i + 1;
    count++;
  }
  return end
    ? { source: text.slice(0, end), foldedCount: count }
    : { source: text, foldedCount: null };
}
