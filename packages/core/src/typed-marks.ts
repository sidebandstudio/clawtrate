/**
 * Quotes and dashes as a keyboard has them, for comparing words. An iPhone types ’ for ', and a model
 * writes “ ”, – and the hyphen that never breaks a line. One character for one, so places stay.
 */
export const typedMarks = (text: string): string =>
  text.replace(/[\u02bc\u2010-\u2015\u2018-\u201f\u2212]/g, (mark) =>
    "ʼ‘’‚‛".includes(mark) ? "'" : "“”„‟".includes(mark) ? '"' : "-",
  );

/** An accent on its own, as Latin, Greek and Cyrillic letters have them. */
const ACCENTS = /[\u0300-\u036f]/g;
/**
 * A character that can hold an accent, or be written as two. Most messages have none, whatever
 * dashes, quotes and pictures they have, and are only made lower case.
 */
const MAY_CHANGE = /[\u00c0-\u1fff\u212a\u212b]|\u3099|\u309a/;

/**
 * Words as they are looked for. Without case and without accents, so "cafe" finds "Café", and an é
 * written as one character finds one written as a letter and its accent, as a Mac's file names can
 * have it. Only accents go: what makes another letter in its script stays, such as the mark that
 * tells が from か, or a vowel sign. Quotes and dashes are compared as a keyboard has them (#8909).
 */
export function fold(written: string): string {
  const text = typedMarks(written);
  const plain = MAY_CHANGE.test(text)
    ? text.normalize("NFD").replace(ACCENTS, "").normalize("NFC")
    : text;
  // Greek's small sigma has a form of its own at a word's end, ς, which Σ lowers to there. All are σ
  // here, so the fold of a piece of text is the same wherever the piece is.
  return plain.toLowerCase().replaceAll("ς", "σ");
}
