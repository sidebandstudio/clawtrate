/** A tool's result is cut to this many characters; a tool that returns JSON fits under it whole. */
export const MAX_TOOL_RESULT_CHARS = 64 * 1024;
/** A character longer than this, as only a run of marks or joined emoji makes, is cut within. */
const LONGEST_CHAR = 1024;

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * A tool's result as its bot gets it: past `MAX_TOOL_RESULT_CHARS`, cut at the last whole character
 * a person sees within them, with a line that says so. Never between the two halves of one code
 * point, in a character longer than `LONGEST_CHAR` too.
 */
export function cutResult(text: string): string {
  const max = MAX_TOOL_RESULT_CHARS;
  if (text.length <= max) return text;
  // Read from the start, as a flag is told only by the flags before it, and past the cut only as
  // far as the code point there, which can belong to the character before it.
  let end = GRAPHEMES.segment(text.slice(0, max + 2)).containing(max)!.index;
  if (max - end > LONGEST_CHAR) end = text.codePointAt(max - 1)! > 0xffff ? max - 1 : max;
  return `${text.slice(0, end)}\n[The rest is left out.]`;
}
