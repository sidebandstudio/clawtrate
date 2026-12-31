// How words are compared when somebody looks for something by them: names, messages and files, in the
// engine and in the app alike (#7326). Without case and without accents, so "cafe" finds "Café", and
// an é written as one character finds one written as a letter and its accent, as a Mac's file names
// can have it. Only accents go: what makes another letter in its script stays, such as the mark that
// tells が from か, or a vowel sign. Quotes and dashes are compared as a keyboard has them (#8909).

import { typedMarks } from "@clawtrate/core";

/** An accent on its own, as Latin, Greek and Cyrillic letters have them. */
const ACCENTS = /[\u0300-\u036f]/g;
/**
 * A character that can hold an accent, or be written as two. Most messages have none, whatever
 * dashes, quotes and pictures they have, and are only made lower case.
 */
const MAY_CHANGE = /[\u00c0-\u1fff\u212a\u212b]|\u3099|\u309a/;

export function fold(written: string): string {
  const text = typedMarks(written);
  const plain = MAY_CHANGE.test(text)
    ? text.normalize("NFD").replace(ACCENTS, "").normalize("NFC")
    : text;
  // Whole-string lowercasing can turn Σ into ς at the end of a word. Keep σ in every position.
  if (!plain.includes("Σ")) return plain.toLowerCase();
  let folded = "";
  for (const char of plain) folded += char.toLowerCase();
  return folded;
}
