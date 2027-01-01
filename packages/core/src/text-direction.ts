/** Hebrew, Arabic, Syriac, Thaana, N'Ko and their presentation forms. */
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u;
/** Enough of a paragraph to tell; a long one is read again with every word that arrives. */
const READ_CHARS = 400;

/**
 * Whether a paragraph is read from right to left: its first letter is, as Unicode has it, or most
 * of its letters are, as in an Arabic sentence that begins with an English name.
 */
export function readsRightToLeft(text: string): boolean {
  const letters = text.slice(0, READ_CHARS).match(/\p{L}/gu) ?? [];
  const turned = letters.filter((letter) => RIGHT_TO_LEFT.test(letter));
  return turned.length > 0 && (turned[0] === letters[0] || turned.length * 2 > letters.length);
}
