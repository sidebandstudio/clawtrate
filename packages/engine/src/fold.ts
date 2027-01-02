// How words are compared when somebody looks for something by them: names, messages and files, in the
// engine and in the app alike (#7326).

import { fold } from "@clawtrate/core";

export { fold };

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
