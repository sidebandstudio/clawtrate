// The messages that came back to a box (#5864) stand in it in the order they were pressed, whichever
// came back first, and what was typed since comes after them.
import { onDropped } from "./kept-drafts.ts";

type Part = { at: number; text: string };

/** By draft key, those its words began with as the last one came back. */
const front = new Map<string, readonly Part[]>();
const whole = (parts: readonly Part[]) => parts.map(({ text }) => text).join("\n");

/**
 * The words `box` of the draft `key` with the message pressed `at` back in them, and `from` where it
 * goes in. One whose words were changed since counts as typed.
 */
export function cameBack(key: string, back: Part, box: string): { text: string; from: number } {
  const stood = front.get(key) ?? [];
  const words = whole(stood);
  const there = words !== "" && `${box}\n`.startsWith(`${words}\n`) ? stood : [];
  const typed = there.length > 0 ? box.slice(words.length + 1) : box;
  const before = there.filter(({ at }) => at <= back.at);
  const parts = [...before, back, ...there.slice(before.length)];
  front.set(key, parts);
  return {
    text: typed.trim() === "" ? whole(parts) : `${whole(parts)}\n${typed}`,
    from: before.length === 0 ? 0 : Math.min(whole(before).length + 1, box.length),
  };
}

/** The draft `key` is as it was at the press `at`, with what was typed into it since. */
export function asPressed(key: string, at: number, text: string): void {
  front.set(key, [{ at, text }]);
}

onDropped((which) => {
  for (const key of [...front.keys()]) if (which(key)) front.delete(key);
});
