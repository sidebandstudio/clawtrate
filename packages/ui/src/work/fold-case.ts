import { typedMarks } from "@clawtrate/core";
import { fold } from "@clawtrate/engine/fold";

/**
 * `written` with letter case ignored and its quotes and dashes as typed, each character folded only
 * when that keeps its length, so an offset in the folded text is the same offset in the text. Σ
 * lowers to ς at a word's end and to σ elsewhere, so ς folds to σ, as Unicode's case folding has
 * it: `Σ` finds the end of `ΟΣ`.
 */
export function foldCase(written: string): string {
  const text = typedMarks(written);
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower.replaceAll("ς", "σ");
  let out = "";
  for (const char of text) {
    const folded = char.toLowerCase();
    out += folded.length === char.length ? folded : char;
  }
  return out.replaceAll("ς", "σ");
}

/**
 * `foldCase` without accents too, as Search compares words, where that keeps a letter's length.
 * shortcut: a letter and its accent written as two characters keep the accent; give back a map of
 * offsets, as `folded` in search/match.ts has, if chats turn out to hold them.
 */
export const foldAccents = (written: string): string =>
  foldCase(written).replace(/[\u00c0-\u1fff]/g, (letter) => {
    const folded = fold(letter);
    return folded.length === 1 ? folded : letter;
  });
