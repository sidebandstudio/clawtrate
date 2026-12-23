// The passages a person chose with "Ask about this" and hasn't sent yet (#1370): kept in this
// window's memory, per gateway and task, as a draft's words are, and shown and sent only there.
// The gateway is named by its identity, not its address, so another gateway at the same address
// never sees them; a reconnect to the same gateway finds them where they were, and while no
// gateway has named itself there are none to show or send. They go with their task: when it is
// deleted here, and, by the gateway's id of its session, when another task takes its key later.

import {
  MAX_QUOTED_DRAFTS,
  MAX_QUOTES,
  splitQuotes,
  type Quote,
  type ReplyQuote,
} from "@clawtrate/core";
import { useCallback, useSyncExternalStore } from "react";

/**
 * Where a passage belongs: the gateway, by its identity, the task, and the gateway's id of the
 * task's session when its history named one: passages made in one session are never shown or sent
 * in another that has the same key.
 */
export type QuotePlace = {
  gatewayId: string | null;
  taskKey: string;
  sessionId?: string | undefined;
};
type DraftQuote = Quote & { reply?: Pick<ReplyQuote, "at" | "messageId" | "comment"> };
export type HeldQuote = DraftQuote & { id: string };

const NONE: readonly HeldQuote[] = [];
/** At most `MAX_QUOTED_DRAFTS` places, each with its session's id, when known, and its passages. */
const held = new Map<string, { session: string | undefined; quotes: readonly HeldQuote[] }>();
/**
 * Places whose passages are on their way in a send, one send at a time each, or one behind it
 * (`takeQuotes`), with the sends that hold the place. Kept here, not in a composer, so leaving the
 * task and coming back can't start a second while the first is out: what a failed send brings
 * back and what was added meanwhile then never pass twice the bound, or once more for each send
 * behind. Only a send that took passages holds it, and only it ends its own hold.
 */
const sending = new Map<string, Set<object>>();
/** The composers and the shell, while they are shown. */
const listeners = new Set<(added: QuotePlace | null) => void>();
let made = 0;

const keyOf = (place: QuotePlace) =>
  place.gatewayId ? `${place.gatewayId}\n${place.taskKey}` : null;

function store(place: QuotePlace, quotes: readonly HeldQuote[], added: boolean): void {
  const key = keyOf(place)!;
  const before = held.get(key);
  held.delete(key);
  // The session's id once known, kept while the place doesn't name one.
  const session = place.sessionId || (quotes.length > 0 ? before?.session : undefined);
  if (quotes.length > 0) held.set(key, { session, quotes });
  // Past the bound, the place left alone longest goes.
  while (held.size > MAX_QUOTED_DRAFTS) held.delete(held.keys().next().value!);
  for (const listener of [...listeners]) listener(added ? place : null);
}

/**
 * The passages waiting in `place`, oldest first. Passages bound to a session are this place's only
 * once the gateway has confirmed that same session: under another session with the task's key, or
 * while the task's session isn't known yet (its history still on its way), they are kept unseen,
 * and come back when their own session is confirmed.
 */
export const quotesAt = (place: QuotePlace): readonly HeldQuote[] => {
  const key = keyOf(place);
  const entry = key ? held.get(key) : undefined;
  if (!entry || (entry.session && entry.session !== place.sessionId)) return NONE;
  return entry.quotes;
};

/** Passages kept for `place`'s key that belong to a session `place` can't be said to be. */
function keptForAnother(place: QuotePlace): boolean {
  const key = keyOf(place);
  const entry = key ? held.get(key) : undefined;
  return !!entry?.session && entry.session !== place.sessionId;
}

/**
 * The gateway has confirmed the task's session (its history named it): passages kept for the
 * task's key before then become that session's, so a later session with the same key never
 * shows or sends them.
 */
export function bindQuotes(place: QuotePlace): void {
  const key = keyOf(place);
  const entry = key ? held.get(key) : undefined;
  if (entry && !entry.session && place.sessionId) entry.session = place.sessionId;
}

/**
 * The task `taskKey` on gateway `gatewayId` was deleted: its passages go with it, and a send of
 * them still on its way brings nothing back if it fails.
 */
export function dropQuotes(gatewayId: string | null, taskKey: string): void {
  const key = keyOf({ gatewayId, taskKey });
  if (!key) return;
  sending.delete(key);
  if (!held.delete(key)) return;
  for (const listener of [...listeners]) listener(null);
}

/** The places passages wait in. */
export const quotePlaces = (): { gatewayId: string; taskKey: string }[] =>
  [...held.keys()].map((key) => {
    const at = key.indexOf("\n");
    return { gatewayId: key.slice(0, at), taskKey: key.slice(at + 1) };
  });

/** Whether passages wait under `taskKey`, for whichever session: a draft holds them there. */
export const quotesKeptAt = (gatewayId: string | null, taskKey: string): boolean => {
  const key = keyOf({ gatewayId, taskKey });
  return key !== null && held.has(key);
};

/**
 * A draft that follows its conversation to another key (`followDraft`): the passages waiting at
 * `from` go to `to`, for whatever session `to` turns out to be, unless passages wait there already
 * or a send of them is on its way. Nothing is told: a composer reads them at its own key as it draws.
 */
export function moveQuotes(gatewayId: string | null, from: string, to: string): void {
  const fromKey = keyOf({ gatewayId, taskKey: from });
  const toKey = keyOf({ gatewayId, taskKey: to });
  const entry = fromKey ? held.get(fromKey) : undefined;
  if (!toKey || !entry || held.has(toKey) || sending.has(fromKey!)) return;
  held.delete(fromKey!);
  held.set(toKey, { session: undefined, quotes: entry.quotes });
}

/**
 * Add a passage to `place`: "added", "full" when it already holds `MAX_QUOTES`, or "nowhere" while
 * the gateway hasn't named itself.
 */
export function addQuote(place: QuotePlace, quote: DraftQuote): "added" | "full" | "nowhere" {
  // Nor while another session's passages are kept under the key and this one's isn't known yet:
  // they would be written over.
  if (!keyOf(place) || (keptForAnother(place) && !place.sessionId)) return "nowhere";
  const now = quotesAt(place);
  if (now.length >= MAX_QUOTES) return "full";
  made += 1;
  store(place, [...now, { ...quote, id: `quote-${made}` }], true);
  return "added";
}

export function editQuote(place: QuotePlace, id: string, comment: string) {
  store(
    place,
    quotesAt(place).map((q) =>
      q.id === id && q.reply ? { ...q, reply: { ...q.reply, comment } } : q,
    ),
    false,
  );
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

/** A send's passages, and what settles it: once, with whether it went. */
export type QuoteSend = { quotes: readonly HeldQuote[]; settle: (went: boolean) => void };

const NOTHING_TAKEN: QuoteSend = { quotes: NONE, settle: () => {} };

/**
 * Take every passage in `place` to send it: none are left there. Null, and nothing taken, while a
 * send of this place's passages is still on its way, unless this one goes `behind` it, only after
 * it and only if it goes, and so comes back before it. A send with no passages takes nothing and
 * holds nothing, so settling it ends no other send's hold.
 */
export function takeQuotes(place: QuotePlace, behind = false): QuoteSend | null {
  const key = keyOf(place);
  // Bound to the session they go to before they go.
  bindQuotes(place);
  const now = quotesAt(place);
  if (!key || now.length === 0) return NOTHING_TAKEN;
  const owners = sending.get(key) ?? new Set<object>();
  if (owners.size > 0 && !behind) return null;
  const owner = {};
  sending.set(key, owners.add(owner));
  store(place, NONE, false);
  return {
    quotes: now,
    // Once: after it, the place is no longer this send's.
    settle: (went) => {
      if (sending.get(key) !== owners || !owners.delete(owner)) return;
      if (owners.size === 0) sending.delete(key);
      // Didn't go: its passages come back.
      if (!went) putQuotesBack(place, now);
    },
  };
}

/**
 * A send that didn't go: its passages come back in front of any added since, every one of them.
 * That alone can take a place past `MAX_QUOTES`, to twice it at most (one message's, and one more
 * message's added while it was on its way), and once more for each send behind it; the composer
 * then says how many to remove to send.
 */
export function putQuotesBack(place: QuotePlace, quotes: readonly HeldQuote[]): void {
  const key = keyOf(place);
  if (!key || quotes.length === 0) return;
  const entry = held.get(key);
  // Another session with the task's key keeps passages here now: these were its predecessor's,
  // whose task no longer stands, and they are not written over them.
  if (entry?.session && place.sessionId && entry.session !== place.sessionId) return;
  // Whatever is kept here is this session's, seen or not yet: these join it, never replace it.
  const kept = entry?.quotes ?? NONE;
  const back = [...quotes, ...kept.filter((each) => !quotes.includes(each))];
  store(place, back, false);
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
export function bringBack(
  place: QuotePlace,
  work: readonly Quote[],
  replies: readonly ReplyQuote[] = [],
): void {
  const quotes: DraftQuote[] = [
    ...replies.map(({ from, text, cut, ...reply }) => ({
      title: from ?? "Bot",
      text,
      where: null,
      cut: !!cut,
      reply,
    })),
    ...work,
  ];
  putQuotesBack(
    place,
    quotes.map((quote) => {
      made += 1;
      return { ...quote, id: `quote-${made}` };
    }),
  );
}

/** Every passage waiting in this window, in every place. */
export function heldQuoteCount(): number {
  let count = 0;
  for (const entry of held.values()) count += entry.quotes.length;
  return count;
}

/** Told of every change; `added` is the place a passage was just added to. */
export function onQuotes(listener: (added: QuotePlace | null) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The passages waiting in `place`, drawn again whenever they change. */
export function useQuotes(place: QuotePlace): readonly HeldQuote[] {
  const { gatewayId, taskKey, sessionId } = place;
  const read = useCallback(
    () => quotesAt({ gatewayId, taskKey, sessionId }),
    [gatewayId, taskKey, sessionId],
  );
  return useSyncExternalStore(onQuotes, read, read);
}
