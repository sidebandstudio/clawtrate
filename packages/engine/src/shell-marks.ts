// A mark for each chat of the list an app holds, so an app that connects again is sent only what
// it doesn't hold. The engine keeps none of them: the app says them back.
import { hash } from "node:crypto";
import { MARK_CHARS } from "./wire/frames.ts";

/** Another one once anything in the chat's row of the list reads otherwise. */
export const markOf = (row: string): string =>
  hash("sha256", row, "base64url").slice(0, MARK_CHARS);

export const marksIn = (holds: string): string[] =>
  Array.from({ length: holds.length / MARK_CHARS }, (_, n) =>
    holds.slice(n * MARK_CHARS, (n + 1) * MARK_CHARS),
  );

/**
 * The places in the list, of `marks`, that an app which holds the chats of `holds` has to be sent,
 * and the places in its own of those that are gone or changed. Undefined when the chats that stay
 * have another order there: then it is sent all of them.
 */
export function sinceHeld(
  marks: readonly string[],
  holds: string,
): { at: number[]; lost: number[] } | undefined {
  const left = new Map(marksIn(holds).map((mark, n) => [mark, n]));
  const at: number[] = [];
  let last = -1;
  for (const [place, mark] of marks.entries()) {
    const was = left.get(mark);
    if (was === undefined) {
      at.push(place);
      continue;
    }
    if (was < last) return undefined;
    last = was;
    left.delete(mark);
  }
  return { at, lost: [...left.values()] };
}
