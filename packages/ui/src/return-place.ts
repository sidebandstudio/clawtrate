// Where a reader was in a conversation, given back when they open it again in this window (#6476),
// or by the way back from a search result (`WayBack`): the message at the reading line and how far
// its top was from that line, or null for the latest message. A transcript drawn now takes the way
// back's at once; one opened afterwards opens there, as a kept view of another machine does
// (`ConnectionState.saved`).
// What the reader had opened in that message, such as a card or Show all, can come back closed: the
// place is then the text they were at, or the text before it when that is out of sight.

import { caretAt, caretTop, itemIdentity, type Caret } from "./hold-place.ts";
import { blockAtLine, heldCaret, TEXT_BLOCKS, turnAtLine, type HeldCaret } from "./reading-line.ts";

/**
 * A block of a message's text: a number made from its words, never the words themselves, and how
 * many before it in the message have the same.
 */
type Block = { words: number; nth: number };
/** Where a message was, by its top's distance from the reading line. */
export type MessagePlace = {
  item: string;
  offset: number;
  /**
   * How tall and wide the message was, and its text from the reading line back towards its start,
   * each with how far below the line to put it: its top, or that of the line with its character
   * `char` where the reading line went through it.
   */
  inside?: {
    height: number;
    width: number;
    blocks: (Block & { offset: number; char?: number })[];
  };
};
export type ReturnPlace = MessagePlace | null;

/** Where a transcript's reading line is drawn: just under the band at its top. */
export function readingLine(scroller: HTMLElement): number {
  const inner = scroller.firstElementChild;
  const band = inner ? Number.parseFloat(getComputedStyle(inner).paddingTop) || 0 : 0;
  return scroller.getBoundingClientRect().top + band;
}

/** How many blocks of a message's text a place holds at most: those nearest the line. */
const MAX_BLOCKS = 100;

/** FNV-1a: words told apart without keeping them. */
function numbered(words: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < words.length; i++)
    hash = Math.imul(hash ^ words.charCodeAt(i), 0x01000193) >>> 0;
  return hash;
}

/** How many characters of the block's text are before the caret. */
function charsBefore(block: Element, { node, offset }: Caret): number {
  const range = document.createRange();
  range.setStart(block, 0);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** The text position after `chars` characters of the block. */
function caretAfter(block: Element, chars: number): Caret | null {
  const texts = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const { length } = node.textContent!;
    if (chars < length) return { node, offset: chars };
    chars -= length;
  }
  return null;
}

/** The blocks of text drawn in a message, in order. */
function blocksIn(turn: Element): (Block & { element: Element })[] {
  const said = new Map<number, number>();
  return [...turn.querySelectorAll(TEXT_BLOCKS)]
    .filter((element) => !element.querySelector(TEXT_BLOCKS) && element.checkVisibility())
    .map((element) => {
      const words = numbered(element.textContent ?? "");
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
  const drawn = blocksIn(turn).map((block) => ({
    ...block,
    box: block.element.getBoundingClientRect(),
  }));
  // The text at the line, or the next one in view below it. Text before it goes at the line itself.
  const at = drawn.findIndex((block) => block.box.bottom > line + 1);
  const near = drawn[at];
  const inView = near !== undefined && near.box.top - line < scroller.clientHeight;
  const before = drawn
    .slice(0, at === -1 ? undefined : at)
    .slice(-MAX_BLOCKS)
    .reverse();
  return {
    item: turn.dataset.item,
    offset: box.top - line,
    inside: {
      height: box.height,
      width: box.width,
      blocks: [
        ...(inView
          ? [{ words: near.words, nth: near.nth, ...lineIn(near, line, heldCaret(scroller)) }]
          : []),
        ...before.map(({ words, nth }) => ({ words, nth, offset: 0 })),
      ],
    },
  };
}

/** Where the line drawn at the reading line is in its block, and how far its top is from there. */
function lineIn(
  { element, box }: { element: Element; box: DOMRect },
  line: number,
  held: HeldCaret | null,
) {
  const prior = held && element.contains(held.node) ? held : null;
  const caret = prior ?? (box.top < line ? caretAt(box.left + 2, line + 2) : null);
  const top = caret && element.contains(caret.node) ? caretTop(caret) : null;
  return top === null
    ? { offset: box.top - line }
    : { offset: top - line - (prior?.remainder ?? 0), char: charsBefore(element, caret!) };
}

/** The saved character can be mid-line even when this chat reopens at exactly the same width. */
export function returnedCaret(scroller: HTMLElement, place: MessagePlace): HeldCaret | null {
  const first = place.inside?.blocks[0];
  const column = scroller.firstElementChild;
  if (first?.char === undefined || !column) return null;
  const line = readingLine(scroller);
  const block = blockAtLine(column, line);
  if (block?.closest<HTMLElement>("[data-item]")?.dataset.item !== place.item) return null;
  if (numbered(block.textContent ?? "") !== first.words) return null;
  const caret = caretAfter(block, first.char);
  if (!caret) return null;
  const top = caretTop(caret);
  if (top === null) return null;
  const remainder = top - line - first.offset;
  return Math.abs(remainder) < 1 ? { ...caret, remainder } : null;
}

/** How far to scroll for the message `turn` to be at `place` from the reading line. */
export function awayFrom(turn: Element, place: MessagePlace, line: number): number {
  const box = turn.getBoundingClientRect();
  const { inside } = place;
  if (
    inside &&
    (Math.abs(box.height - inside.height) > 1 || Math.abs(box.width - inside.width) > 1)
  ) {
    const drawn = blocksIn(turn);
    for (const { words, nth, offset, char } of inside.blocks) {
      const same = drawn.filter((block) => block.words === words);
      const block = same[Math.min(nth, same.length - 1)];
      if (!block) continue;
      const caret = char === undefined ? null : caretAfter(block.element, char);
      const top = (caret && caretTop(caret)) ?? block.element.getBoundingClientRect().top;
      return top - line - offset;
    }
  }
  return box.top - line - place.offset;
}

/**
 * Where a chat was being read as it was left, null at its end, and a number made from what its
 * reader had seen of it (`activitySignature`).
 */
type LastRead = { place: ReturnPlace; seen: number };
/** How many chats' places this window keeps, the latest left. */
export const MAX_LAST_READ = 50;
/** By engine and task (`chatOn`). In memory only: a new window opens each chat at its end. */
const lastRead = new Map<string, LastRead>();

/** A chat among every engine's: engines can use the same task keys. */
export const chatOn = (scope: string | null, taskKey: string): string =>
  JSON.stringify([scope, taskKey]);

export function keepLastRead(chat: string, place: ReturnPlace, seen: string): void {
  lastRead.delete(chat);
  lastRead.set(chat, { place, seen: numbered(seen) });
  if (lastRead.size > MAX_LAST_READ) lastRead.delete(lastRead.keys().next().value!);
}

export const lastReadOf = (chat: string): LastRead | undefined => lastRead.get(chat);
/** Whether the reader had seen `activity` when they left. */
export const sawThen = (last: LastRead, activity: string): boolean =>
  last.seen === numbered(activity);

/** The chat is opened for something in it, or for its latest message: not where it was left. */
export const forgetLastRead = (chat: string): void => void lastRead.delete(chat);

/** `place` by the id its message has in `items` now, or null when they don't hold it. */
export function placeAmong(
  items: readonly { id: string }[],
  place: MessagePlace,
): MessagePlace | null {
  const item =
    items.find((each) => each.id === place.item) ??
    items.find((each) => itemIdentity(each.id) === itemIdentity(place.item));
  return item ? { ...place, item: item.id } : null;
}

const leaving = new Set<() => void>();
/** `keep` runs as the transcript goes, while it can still be measured. */
export function onLeaving(keep: () => void): () => void {
  leaving.add(keep);
  return () => {
    leaving.delete(keep);
    keep();
  };
}
/** Said before the chat drawn is hidden, not taken down, as when one pane shows the list. */
export function leaveChat(): void {
  for (const keep of leaving) keep();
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
