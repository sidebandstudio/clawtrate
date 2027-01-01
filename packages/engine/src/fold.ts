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
  // Greek's small sigma has a form of its own at a word's end, ς, which Σ lowers to there. All are σ
  // here, so the fold of a piece of text is the same wherever the piece is.
  return plain.toLowerCase().replaceAll("ς", "σ");
}

/** Punctuation around a word, as a sentence has it: "dentist, friday?" is two plain words. */
const AROUND = /^[\s.,;:!?"'()]+|[\s.,;:!?"'()]+$/g;

/** The words of what somebody looks for, folded, when it has more than one. Else none. */
export function wordsIn(query: string): string[] {
  const words = [
    ...new Set(
      fold(query)
        .split(/\s+/)
        .map((word) => word.replace(AROUND, ""))
        .filter(Boolean),
    ),
  ];
  return words.length > 1 ? words : [];
}

/** Whether `text` holds each word of a query of several, in any order and anywhere in it. */
export function holdsWords(text: string, query: string): boolean {
  const words = wordsIn(query);
  if (words.length === 0) return false;
  const folded = fold(text);
  return words.every((word) => folded.includes(word));
}
