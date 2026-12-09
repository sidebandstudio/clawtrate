// Text that comes from an agent's program, made fit to keep and show: it is data, never
// instructions, so each text is made one line and cut. This file imports nothing: the engine's
// wire takes its pattern for what is not one line from here.

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The characters of `text` as a person sees them: an accented letter or a joined emoji is one. */
export const graphemes = (text: string): string[] =>
  Array.from(GRAPHEMES.segment(text), (part) => part.segment);

/**
 * What breaks a line or hides itself: control and format characters (the joiner inside an emoji
 * aside) and line and paragraph separators. A name a bot or a source gives that goes into a line
 * holds none. The wire takes it from here.
 */
export const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}]|(?!\u200d)\p{Cf}/u;

const BREAKS = new RegExp(NOT_ONE_LINE.source, "gu");

/**
 * Every text taken from a program, made one line and cut: to `max` characters as a person sees
 * them, then to as many code points, since one character can hold any number of marks. Empty when
 * nothing of it is left.
 */
export function cleanText(value: string, max: number): string {
  const line = value.replace(BREAKS, " ").replace(/\s+/gu, " ").trim();
  const seen = graphemes(line).slice(0, max).join("");
  return [...seen].slice(0, max).join("").trim();
}
