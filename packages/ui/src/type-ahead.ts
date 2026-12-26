// The first letters typed in an open menu, as in a system's own list: letters typed one straight
// after another are one word, and the same letter again goes on to the next row it fits.
import { foldChar } from "./search/match.ts";

/** Letters no further apart than this are one word. */
const PAUSE_MS = 1000;

/** What was typed so far, and when its last letter came. */
export type Typed = { text: string; at: number };

/** A key that types something, pressed with nothing held that makes a command of it. */
export const isTyped = (
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">,
): boolean => [...event.key].length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey;

/** `key` typed at `at`: on the same word, or on a new one. Null for a space that starts one. */
export function typedOn(was: Typed | null, key: string, at: number): Typed | null {
  const goesOn = was !== null && at - was.at <= PAUSE_MS;
  if (!goesOn && key === " ") return null;
  return { text: goesOn ? was.text + key : key, at };
}

/**
 * The row `text` goes to from the row at `from` (-1 for none), or -1: case and accents aside, and
 * past what stands before a name's first letter or digit, such as an emoji.
 */
export function typedRow(names: readonly string[], from: number, text: string): number {
  const word = [...foldChar(text)];
  // One letter, once or again, goes on from this row; a word stays on a row it still fits.
  const again = word.every((letter) => letter === word[0]);
  const sought = again ? (word[0] ?? "") : word.join("");
  // A key that types only an accent leaves no word.
  if (!sought) return -1;
  const start = again ? from + 1 : Math.max(from, 0);
  for (let step = 0; step < names.length; step += 1) {
    const at = (start + step) % names.length;
    if (foldChar(names[at]!.replace(/^[^\p{L}\p{N}]+/u, "")).startsWith(sought)) return at;
  }
  return -1;
}
