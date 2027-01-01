// The messages that came back to a box (#5864) stand in it in the order they were pressed, whichever
// came back first, and what was typed since comes after them.
import { carry, onCarried, onDropped } from "./kept-drafts.ts";

type Part = { at: number; text: string; paragraph?: boolean };

/** By draft key, those its words began with as the last one came back. */
const front = new Map<string, readonly Part[]>();
const gap = (part: Part) => (part.paragraph ? "\n\n" : "\n");
const whole = (parts: readonly Part[], followed = false) =>
  parts.map((part, i) => part.text + (followed || i + 1 < parts.length ? gap(part) : "")).join("");

/** The returned messages still at the front, and any words typed after them. */
function splitBox(key: string, box: string) {
  const stood = front.get(key) ?? [];
  const words = whole(stood);
  const prefix = whole(stood, true);
  const there = words !== "" && (box === words || box.startsWith(prefix)) ? stood : [];
  const typed = there.length > 0 ? box.slice(prefix.length) : box;
  return { there, typed };
}

/** Where a return goes after earlier messages, ahead of any later typing. */
export function earlierReturns(key: string, at: number, box: string): number {
  const { there } = splitBox(key, box);
  return whole(there.filter((part) => part.at <= at)).length;
}

/**
 * The words `box` of the draft `key` with the message pressed `at` back in them, and `from` where it
 * goes in. One whose words were changed since counts as typed.
 */
export function cameBack(key: string, back: Part, box: string): { text: string; from: number } {
  const { there, typed } = splitBox(key, box);
  const before = there.filter(({ at }) => at <= back.at);
  const parts = [...before, back, ...there.slice(before.length)];
  front.set(key, parts);
  return {
    text: typed.trim() === "" ? whole(parts) : whole(parts, true) + typed,
    from: Math.min(whole(before, true).length, box.length),
  };
}

/** The draft `key` is as it was at the press `at`, with what was typed into it since. */
export function asPressed(key: string, at: number, text: string, paragraph = false): void {
  front.set(key, [{ at, text, paragraph }]);
}

/** By draft key, when each file, link, chip or quote that came back to it was pressed. */
const pressedAt = new Map<string, Map<string, number>>();
/**
 * `back`, what a message pressed `at` held, among `there` in the draft `key`: after what an earlier
 * one brought back, before the rest. As its words go in (`cameBack`).
 */
export function inOrder<T>(
  key: string,
  at: number,
  back: readonly T[],
  there: readonly T[],
  idOf: (each: T) => string,
): T[] {
  const known = pressedAt.get(key) ?? new Map<string, number>();
  pressedAt.set(key, known);
  const later = there.findIndex((each) => (known.get(idOf(each)) ?? Infinity) > at);
  const from = later < 0 ? there.length : later;
  for (const each of back) known.set(idOf(each), at);
  return [...there.slice(0, from), ...back, ...there.slice(from)];
}

onCarried((from, to) => {
  for (const kept of [front, pressedAt]) carry<unknown>(kept, from, to);
});
onDropped((which) => {
  for (const kept of [front, pressedAt])
    for (const key of [...kept.keys()]) if (which(key)) kept.delete(key);
});
