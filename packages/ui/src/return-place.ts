// Where a reader was in a conversation, kept while a search result is shown, and given back by its
// way back (`WayBack`): the message at the reading line and how far its top was from that line, or
// null for the latest message. A transcript drawn now takes it at once; one opened
// afterwards opens there, as a kept view of another machine does (`ConnectionState.saved`).
// What the reader had opened in that message, such as a card or Show all, can come back closed: the
// place is then the text they were at, or the text before it when that is out of sight.

import { TEXT_BLOCKS, turnAtLine } from "./reading-line.ts";

/** A block of a message's text: its words, and how many before it in the message say the same. */
type Block = { words: string; nth: number };
/** Where a message was, by its top's distance from the reading line. */
export type MessagePlace = {
  item: string;
  offset: number;
  /**
   * How tall the message was, and its text from the reading line back to its start, each with how
   * far below the line to put it.
   */
  inside?: { height: number; blocks: (Block & { offset: number })[] };
};
export type ReturnPlace = MessagePlace | null;

/** Where a transcript's reading line is drawn: just under the band at its top. */
export function readingLine(scroller: HTMLElement): number {
  const inner = scroller.firstElementChild;
  const band = inner ? Number.parseFloat(getComputedStyle(inner).paddingTop) || 0 : 0;
  return scroller.getBoundingClientRect().top + band;
}

/** The blocks of text drawn in a message, in order. */
function blocksIn(turn: Element): (Block & { element: Element })[] {
  const said = new Map<string, number>();
  return [...turn.querySelectorAll(TEXT_BLOCKS)]
    .filter((element) => !element.querySelector(TEXT_BLOCKS) && element.checkVisibility())
    .map((element) => {
      const words = element.textContent ?? "";
      const nth = said.get(words) ?? 0;
      said.set(words, nth + 1);
      return { element, words, nth };
    });
}

/**
 * Where the reader of `scroller` is now: null only at the very end, where the chat follows the
 * latest message. Anywhere above it, however near, is a place, given back as it was.
 */
export function placeIn(scroller: HTMLElement): ReturnPlace {
  const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  if (distance < 1) return null;
  const line = readingLine(scroller);
  const turn = turnAtLine(scroller, line);
  if (!turn?.dataset.item) return null;
  const box = turn.getBoundingClientRect();
  const drawn = blocksIn(turn).map(({ element, ...block }) => ({
    ...block,
    box: element.getBoundingClientRect(),
  }));
  // The text at the line, or the next one in view below it. Text before it goes at the line itself.
  const at = drawn.findIndex((block) => block.box.bottom > line + 1);
  const near = drawn[at];
  const inView = near !== undefined && near.box.top - line < scroller.clientHeight;
  const before = drawn.slice(0, at === -1 ? undefined : at).reverse();
  return {
    item: turn.dataset.item,
    offset: box.top - line,
    inside: {
      height: box.height,
      blocks: [
        ...(inView ? [{ words: near.words, nth: near.nth, offset: near.box.top - line }] : []),
        ...before.map(({ words, nth }) => ({ words, nth, offset: 0 })),
      ],
    },
  };
}

/** How far to scroll for the message `turn` to be at `place` from the reading line. */
export function awayFrom(turn: Element, place: MessagePlace, line: number): number {
  const box = turn.getBoundingClientRect();
  if (place.inside && Math.abs(box.height - place.inside.height) > 1) {
    const drawn = blocksIn(turn);
    for (const { words, nth, offset } of place.inside.blocks) {
      const same = drawn.filter((block) => block.words === words);
      const block = same[Math.min(nth, same.length - 1)];
      if (block) return block.element.getBoundingClientRect().top - line - offset;
    }
  }
  return box.top - line - place.offset;
}

type Taker = (key: string, place: ReturnPlace) => boolean;
const takers = new Set<Taker>();
/** One place at most waits, for the conversation it belongs to. */
let waiting: { key: string; place: ReturnPlace } | null = null;

/** A drawn transcript takes a place for its task: true when it did. */
export function onReturn(take: Taker): () => void {
  takers.add(take);
  return () => takers.delete(take);
}

/** Back to `place` in the task `key`: at once where it is drawn, else when it next opens. */
export function returnTo(key: string, place: ReturnPlace): void {
  for (const take of takers) if (take(key, place)) return void (waiting = null);
  waiting = { key, place };
}

/** The place waiting for the task `key`, if one is; read as its transcript first draws. */
export const waitingFor = (key: string): { place: ReturnPlace } | null =>
  waiting?.key === key ? { place: waiting.place } : null;

/** The place waiting for `key` is taken. */
export function tookReturn(key: string): void {
  if (waiting?.key === key) waiting = null;
}

/** The way back from a search result, over its chat: the chat it was opened from, by name. */
export type WayBack = { label: string; go: () => void };
export const WAY_BACK_WORDS = {
  chat: (name: string) => `Back to ${name}`,
  here: "Back to where you were",
} as const;
