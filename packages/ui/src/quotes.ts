// The passages a person chose with "Ask about this" and hasn't sent yet (#1370): kept in this
// window's memory, per gateway and task, as a draft's words are, and shown and sent only there.
// The gateway is named by its identity, not its address, so another gateway at the same address
// never sees them; a reconnect to the same gateway finds them where they were, and while no
// gateway has named itself there are none to show or send.

import { MAX_QUOTED_DRAFTS, MAX_QUOTES, splitQuotes, type Quote } from "@clawtrate/core";
import { useCallback, useSyncExternalStore } from "react";

/** Where a passage belongs: the gateway, by its identity, and the task. */
export type QuotePlace = { gatewayId: string | null; taskKey: string };
export type HeldQuote = Quote & { id: string };

const NONE: readonly HeldQuote[] = [];
/** At most `MAX_QUOTED_DRAFTS` places, each with at most `MAX_QUOTES` passages. */
const held = new Map<string, readonly HeldQuote[]>();
/** The composers and the shell, while they are shown. */
const listeners = new Set<(added: QuotePlace | null) => void>();
let made = 0;

const keyOf = (place: QuotePlace) =>
  place.gatewayId ? `${place.gatewayId}\n${place.taskKey}` : null;

function store(place: QuotePlace, quotes: readonly HeldQuote[], added: boolean): void {
  const key = keyOf(place)!;
  held.delete(key);
  if (quotes.length > 0) held.set(key, quotes);
  // Past the bound, the place left alone longest goes.
  while (held.size > MAX_QUOTED_DRAFTS) held.delete(held.keys().next().value!);
  for (const listener of [...listeners]) listener(added ? place : null);
}

/** The passages waiting in `place`, oldest first. */
export const quotesAt = (place: QuotePlace): readonly HeldQuote[] => {
  const key = keyOf(place);
  return (key && held.get(key)) || NONE;
};

/**
 * Add a passage to `place`: "added", "full" when it already holds `MAX_QUOTES`, or "nowhere" while
 * the gateway hasn't named itself.
 */
export function addQuote(place: QuotePlace, quote: Quote): "added" | "full" | "nowhere" {
  if (!keyOf(place)) return "nowhere";
  const now = quotesAt(place);
  if (now.length >= MAX_QUOTES) return "full";
  made += 1;
  store(place, [...now, { ...quote, id: `quote-${made}` }], true);
  return "added";
}

export function removeQuote(place: QuotePlace, id: string): void {
  const now = quotesAt(place);
  if (now.some((each) => each.id === id))
    store(
      place,
      now.filter((each) => each.id !== id),
      false,
    );
}

/** Take every passage in `place` to send it: none are left there. */
export function takeQuotes(place: QuotePlace): readonly HeldQuote[] {
  const now = quotesAt(place);
  if (now.length > 0) store(place, NONE, false);
  return now;
}

/**
 * A send that didn't go: its passages come back in front of any added since, every one of them.
 * That alone can take a place past `MAX_QUOTES`, to twice it at most (one message's, and one more
 * message's added while it was on its way); the composer then says how many to remove to send.
 */
export function putQuotesBack(place: QuotePlace, quotes: readonly HeldQuote[]): void {
  if (!keyOf(place) || quotes.length === 0) return;
  const back = [...quotes, ...quotesAt(place).filter((each) => !quotes.includes(each))];
  store(place, back.slice(0, 2 * MAX_QUOTES), false);
}

/**
 * A sent message brought back to be written again (Up in an empty field, or Edit on a held
 * message): its words for the field, a command it began with on their first line, and its passages,
 * which go back as chips (`bringBack`), never as text.
 */
export function recalled(text: string): { words: string; quotes: Quote[] } {
  const { command, quotes, words } = splitQuotes(text);
  if (quotes.length === 0) return { words: text, quotes: [] };
  // The command keeps its own line, so the message sent again is the same message.
  return { words: [command, words.trim()].filter(Boolean).join("\n"), quotes };
}

/** A recalled message's passages, back in `place` ahead of any there, as a failed send's are. */
export function bringBack(place: QuotePlace, quotes: readonly Quote[]): void {
  putQuotesBack(
    place,
    quotes.map((quote) => {
      made += 1;
      return { ...quote, id: `quote-${made}` };
    }),
  );
}

/** Told of every change; `added` is the place a passage was just added to. */
export function onQuotes(listener: (added: QuotePlace | null) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The passages waiting in `place`, drawn again whenever they change. */
export function useQuotes(place: QuotePlace): readonly HeldQuote[] {
  const { gatewayId, taskKey } = place;
  const read = useCallback(() => quotesAt({ gatewayId, taskKey }), [gatewayId, taskKey]);
  return useSyncExternalStore(onQuotes, read, read);
}
