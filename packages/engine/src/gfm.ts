import { gfm as github } from "micromark-extension-gfm";

/** `[from, to]`, both included. */
const PUNCTUATION: readonly [number, number][] = [
  [0x25, 0x25], // %, the one ASCII mark: beside others, "a*.ts, b*.ts" would turn italic
  [0x2014, 0x2014], // dash
  [0x201c, 0x201d], // curly double quotes
  [0x2026, 0x2026], // ellipsis
  [0x3001, 0x3003],
  [0x3008, 0x3011],
  [0x3014, 0x301f],
  [0xff01, 0xff0f],
  [0xff1a, 0xff20],
  [0xff3b, 0xff40],
  [0xff5b, 0xff65],
];

/**
 * Bold and italics where words have no spaces, as in Chinese and Japanese. Markdown closes bold
 * after a punctuation mark only at a space or another mark, so "**「重要」**です" stayed open and took
 * the words after it. The parser lets marks open and close beside the characters listed here.
 */
export const UNSPACED_MARKS = {
  attentionMarkers: {
    null: PUNCTUATION.flatMap(([from, to]) =>
      Array.from({ length: to - from + 1 }, (_, at) => from + at),
    ),
  },
};

/** GitHub's Markdown as every reader of a message reads it: the app, the engine and a quote agree. */
export function gfm(): ReturnType<typeof github> {
  const extension = github();
  const own = extension.attentionMarkers?.null ?? [];
  return {
    ...extension,
    attentionMarkers: { null: [...own, ...UNSPACED_MARKS.attentionMarkers.null] },
  };
}
