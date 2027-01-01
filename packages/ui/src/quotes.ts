// The passages a person chose with "Ask about this" and hasn't sent yet (#1370): kept per gateway and
// task as a draft's words are, in this window's memory and, where the browser allows it, across
// reloads (#1564), and shown and sent only there.
// The gateway is named by its identity, not its address, so another gateway at the same address
// never sees them; a reconnect to the same gateway finds them where they were, and while no
// gateway has named itself there are none to show or send. They go with their task: when it is
// deleted here, and, by the gateway's id of its session, when another task takes its key later.

import {
  MAX_QUOTED_DRAFTS,
  MAX_QUOTES,
  splitQuotes,
  trimTyped,
  type Quote,
  type ReplyQuote,
} from "@clawtrate/core";
import { useCallback, useSyncExternalStore } from "react";
import { inOrder } from "./came-back.ts";
import {
  carry,
  keepWords,
  keptWords,
  letGoTyped,
  onCarried,
  onDropped,
  readDraft,
  removeStoredDraft,
  storage,
  storedNames,
} from "./kept-drafts.ts";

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
export type DraftQuote = Quote & {
  reply?: Pick<ReplyQuote, "at" | "messageId" | "comment" | "tags">;
};
export type HeldQuote = DraftQuote & { id: string };

/** A passage and what was said about it, as words to copy. */
export const quoted = ({ text, reply }: HeldQuote): string =>
  [text.replace(/^/gm, "> "), reply?.comment].filter(Boolean).join("\n\n");

// A comment before Add is separate from the passages a message can send. Two occurrences of
// the same words in a reply, or different selections starting there, can each have a comment.
type Passage = Pick<ReplyQuote, "messageId" | "at" | "text" | "cut">;
function commentKey({ gatewayId, taskKey, sessionId }: QuotePlace, part: Passage) {
  const at = [sessionId, part.messageId, part.at, part.text.length, !!part.cut];
  return gatewayId ? `engine:${gatewayId}|${taskKey}|quote-comment|${JSON.stringify(at)}` : null;
}

export function quoteComment(place: QuotePlace, part: Passage): string {
  const key = commentKey(place, part);
  const words = key && keptWords(key);
  if (!words) return "";
  try {
    const saved = JSON.parse(words) as { text: unknown; comment: unknown };
    return saved.text === part.text && typeof saved.comment === "string" ? saved.comment : "";
  } catch {
    return "";
  }
}

export function keepQuoteComment(place: QuotePlace, part: Passage, comment: string): void {
  const key = commentKey(place, part);
  if (key) keepWords(key, comment && JSON.stringify({ text: part.text, comment }));
}

const NONE: readonly HeldQuote[] = [];
type Held = { session: string | undefined; quotes: readonly HeldQuote[] };
/** At most `MAX_QUOTED_DRAFTS` places, each with its session's id, when known, and its passages. */
const held = new Map<string, Held>();
/** The places whose passages the browser's storage didn't take: a restart ends those. */
const unkept = new Set<string>();
/** The places looked for in the browser's storage: from then on, what this window holds counts. */
const looked = new Set<string>();
/** What tells the passages chosen in this window from those kept by another, or by an earlier one. */
const born = Math.random().toString(36).slice(2, 10);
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

const isPassage = (value: unknown): value is HeldQuote => {
  const { id, title, where, text, cut, reply } = (value ?? {}) as Partial<Record<string, unknown>>;
  const { at, messageId, comment } = (reply ?? {}) as Partial<Record<string, unknown>>;
  return (
    [id, title, text].every((each) => typeof each === "string") &&
    (where === null || typeof where === "string") &&
    typeof cut === "boolean" &&
    (reply === undefined ||
      (typeof at === "number" && typeof messageId === "string" && typeof comment === "string"))
  );
};
/**
 * Passages that followed their conversation to another key while storage had no room to move them:
 * by that key, the one they are still kept under (`moveQuotes`).
 */
const stayed = new Map<string, string>();
/** By the draft's own key (`forgetWords`): a named gateway is an engine by its id. */
const keptAt = (key: string) =>
  `clawtrate.draft-quotes.engine:${(stayed.get(key) ?? key).replace("\n", "|")}`;
function storedAt(key: string): Held {
  try {
    let text = storage().getItem(keptAt(key));
    // Gone from where they stayed: sent, or moved by another window since.
    if (text === null && stayed.delete(key)) text = storage().getItem(keptAt(key));
    const kept = JSON.parse(text ?? "null") as Partial<Held> | null;
    const { session, quotes } = kept ?? {};
    return {
      session: typeof session === "string" ? session : undefined,
      quotes: Array.isArray(quotes) ? quotes.filter(isPassage) : NONE,
    };
  } catch {
    return { session: undefined, quotes: NONE };
  }
}
/**
 * Writes what this window holds at `key` where it held `was`: a passage another window keeps there
 * stays.
 */
function keep(key: string, was: readonly HeldQuote[]): void {
  const now = held.get(key);
  const own = new Set([...was, ...(now?.quotes ?? NONE)].map(({ id }) => id));
  const kept = storedAt(key);
  const quotes = [...kept.quotes.filter(({ id }) => !own.has(id)), ...(now?.quotes ?? [])];
  const session = now?.session ?? kept.session;
  const lost = unkept.delete(key);
  try {
    if (quotes.length > 0) storage().setItem(keptAt(key), JSON.stringify({ session, quotes }));
    else storage().removeItem(keptAt(key));
  } catch {
    // Storage may be full or unavailable; the passages still live for this window.
    if (now) unkept.add(key);
  }
  // After this: a chat may be on its way to being drawn.
  if (unkept.has(key) !== lost) void Promise.resolve().then(() => tell(null));
}
const tell = (added: QuotePlace | null): void => {
  for (const listener of [...listeners]) listener(added);
};
/** Past the bound, the place left alone longest goes: one that can be read again, if there is any. */
function bound(): void {
  while (held.size > MAX_QUOTED_DRAFTS) {
    const key = [...held.keys()].find((each) => !unkept.has(each)) ?? held.keys().next().value!;
    held.delete(key);
    unkept.delete(key);
    looked.delete(key);
  }
}
/** Writes the passages of `place` once more, if storage had no room for them: there may be now. */
export function storeQuotes(place: QuotePlace): void {
  const key = keyOf(place);
  if (key !== null && unkept.has(key)) keep(key, NONE);
}
/** What waits at `key`: what an earlier window left there is read once. */
function entryAt(key: string | null): Held | undefined {
  if (key === null) return undefined;
  if (!looked.has(key)) {
    looked.add(key);
    const kept = storedAt(key);
    if (!held.has(key) && kept.quotes.length > 0) {
      held.set(key, kept);
      bound();
    }
  }
  return held.get(key);
}

const isSame = (one: HeldQuote, other: HeldQuote) => JSON.stringify(one) === JSON.stringify(other);
/**
 * What waits at `key` before it is changed, moved or sent: a passage the browser's storage no longer
 * holds was sent or removed in another window, and goes from this one too. One whose comment was
 * changed there is here as it is there.
 */
function stillAt(key: string | null): Held | undefined {
  const entry = entryAt(key);
  if (key === null || !entry || unkept.has(key)) return entry;
  const kept = new Map(storedAt(key).quotes.map((each) => [each.id, each]));
  const quotes = entry.quotes.flatMap((each) => {
    const there = kept.get(each.id);
    return there === undefined ? [] : [isSame(there, each) ? each : there];
  });
  if (
    quotes.length === entry.quotes.length &&
    quotes.every((each, at) => each === entry.quotes[at])
  )
    return entry;
  if (quotes.length > 0) held.set(key, { ...entry, quotes });
  else held.delete(key);
  tell(null);
  return held.get(key);
}
/** `quotesAt`, as another window left them too. */
const quotesStillAt = (place: QuotePlace): readonly HeldQuote[] => {
  stillAt(keyOf(place));
  return quotesAt(place);
};

function store(place: QuotePlace, quotes: readonly HeldQuote[], added: boolean): void {
  const key = keyOf(place)!;
  const before = entryAt(key);
  held.delete(key);
  // The session's id once known, kept while the place doesn't name one.
  const session = place.sessionId || (quotes.length > 0 ? before?.session : undefined);
  if (quotes.length > 0) held.set(key, { session, quotes });
  keep(key, before?.quotes ?? NONE);
  bound();
  tell(added ? place : null);
}

/**
 * The passages waiting in `place`, oldest first. Passages bound to a session are this place's only
 * once the gateway has confirmed that same session: under another session with the task's key, or
 * while the task's session isn't known yet (its history still on its way), they are kept unseen,
 * and come back when their own session is confirmed.
 */
export const quotesAt = (place: QuotePlace): readonly HeldQuote[] => {
  const entry = entryAt(keyOf(place));
  if (!entry || (entry.session && entry.session !== place.sessionId)) return NONE;
  return entry.quotes;
};

/** Passages kept for `place`'s key that belong to a session `place` can't be said to be. */
function keptForAnother(place: QuotePlace): boolean {
  const entry = entryAt(keyOf(place));
  return !!entry?.session && entry.session !== place.sessionId;
}

/**
 * The gateway has confirmed the task's session (its history named it): passages kept for the
 * task's key before then become that session's, so a later session with the same key never
 * shows or sends them.
 */
export function bindQuotes(place: QuotePlace): void {
  const entry = stillAt(keyOf(place));
  if (!entry || entry.session || !place.sessionId) return;
  entry.session = place.sessionId;
  keep(keyOf(place)!, entry.quotes);
}

/**
 * The task `taskKey` on gateway `gatewayId` was deleted: its passages go with it, and a send of
 * them still on its way brings nothing back if it fails.
 */
export function dropQuotes(gatewayId: string | null, taskKey: string): void {
  const key = keyOf({ gatewayId, taskKey });
  if (!key) return;
  dropAt(key);
}
function dropAt(key: string): void {
  sending.delete(key);
  try {
    storage().removeItem(keptAt(key));
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
  unkept.delete(key);
  if (!held.delete(key)) return;
  tell(null);
}
// With a draft's words, as its task, its bot or its computer goes.
onDropped((which) => {
  for (const key of new Set([...held.keys(), ...sending.keys()]))
    if (which(`engine:${key.replace("\n", "|")}`)) dropAt(key);
});

onCarried((...keys) => {
  const [from, to] = keys.map((key) => key.replace(/^engine:/, "").replace("|", "\n"));
  carry(held, from!, to!);
  for (const each of [unkept, looked])
    if (each.delete(from!)) each.add(to!);
    else each.delete(to!);
});

/** The places of the passages a restart would end: those the browser's storage didn't take. */
export const quotePlaces = (): { gatewayId: string; taskKey: string }[] =>
  [...unkept].map((key) => {
    const at = key.indexOf("\n");
    return { gatewayId: key.slice(0, at), taskKey: key.slice(at + 1) };
  });

/** Each of `quotePlaces` with what waits there, for a host that stores them itself (iPhone). */
export type PlacedQuotes = { gatewayId: string; taskKey: string } & Held;
export const placedQuotes = (): PlacedQuotes[] =>
  quotePlaces().map((place) => ({ ...place, ...held.get(keyOf(place)!)! }));
/** What that host stored of them, back before any chosen since. */
export function putBackQuotes({ gatewayId, taskKey, session, quotes }: PlacedQuotes): void {
  const key = keyOf({ gatewayId, taskKey })!;
  const now = held.get(key);
  const kept = quotes.filter(
    (each) => isPassage(each) && !now?.quotes.some(({ id }) => id === each.id),
  );
  if (kept.length === 0) return;
  held.set(key, { session: now?.session ?? session, quotes: [...kept, ...(now?.quotes ?? [])] });
  looked.add(key);
  unkept.add(key);
  bound();
  tell(null);
}

/** The tasks of `gatewayId` that passages wait in, another window's too. */
export const tasksWithQuotes = (gatewayId: string): string[] => {
  const start = `${gatewayId}\n`;
  const stored = storedNames(keptAt(start)).map((name) => start + name.slice(keptAt(start).length));
  return [...unkept, ...stored]
    .filter((key) => key.startsWith(start) && (unkept.has(key) || storedAt(key).quotes.length > 0))
    .map((key) => key.slice(start.length));
};

/** Whether passages wait under `taskKey`, for whichever session: a draft holds them there. */
export const quotesKeptAt = (gatewayId: string | null, taskKey: string): boolean => {
  const key = keyOf({ gatewayId, taskKey });
  return entryAt(key) !== undefined;
};

export function quoteCopy(gatewayId: string | null, from: string, to: string) {
  const key = keyOf({ gatewayId, taskKey: from });
  if (!key || sending.has(key)) return [];
  const target = `${gatewayId}\n${to}`;
  stayed.delete(target);
  const { quotes } = storedAt(key);
  return quotes.length ? [[keptAt(target), JSON.stringify({ quotes })] as const] : [];
}

/**
 * A draft that follows its conversation to another key (`followDraft`): the passages waiting at
 * `from` go to `to`, after any that wait there, for whatever session `to` turns out to be, unless a
 * send of them is on its way. When storage has no room for that they stay kept at `from`, until the
 * next start. A composer reads them at its own key as it draws.
 */
export function moveQuotes(gatewayId: string | null, from: string, to: string, stay = false): void {
  const fromKey = keyOf({ gatewayId, taskKey: from });
  const toKey = keyOf({ gatewayId, taskKey: to });
  if (!fromKey || !toKey) return;
  const [entry, there] = [stillAt(fromKey), stillAt(toKey)];
  if (!entry || sending.has(fromKey)) return;
  const before = there?.quotes ?? NONE;
  const added = entry.quotes.filter(({ id }) => !before.some((each) => each.id === id));
  held.set(toKey, { session: there?.session, quotes: [...before, ...added] });
  if (stay && !unkept.has(fromKey)) return void stayed.set(toKey, fromKey);
  held.delete(fromKey);
  const [name, kept] = [keptAt(fromKey), unkept.has(fromKey) ? null : storedAt(fromKey)];
  // Taken away first: a full store has room for them once, not twice.
  keep(fromKey, entry.quotes);
  keep(toKey, before);
  if (!unkept.has(toKey) || !kept || before.length > 0) return;
  try {
    storage().setItem(name, JSON.stringify(kept));
    stayed.set(toKey, fromKey);
    unkept.delete(toKey);
  } catch {
    // Not there either: they are this window's alone, and count as such.
  }
}

/**
 * Add a passage to `place`: "added", "full" when it already holds `MAX_QUOTES`, or "nowhere" while
 * the gateway hasn't named itself.
 */
export function addQuote(place: QuotePlace, quote: DraftQuote): "added" | "full" | "nowhere" {
  // Nor while another session's passages are kept under the key and this one's isn't known yet:
  // they would be written over.
  if (!keyOf(place) || (keptForAnother(place) && !place.sessionId)) return "nowhere";
  const now = quotesStillAt(place);
  if (now.length >= MAX_QUOTES) return "full";
  made += 1;
  store(place, [...now, { ...quote, id: `quote-${born}-${made}` }], true);
  if (quote.reply?.comment) {
    const part = { ...quote.reply, text: quote.text, cut: quote.cut };
    const key = commentKey(place, part);
    if (key && quoteComment(place, part) === part.comment) {
      // The comment just added can be this window's copy while a newer one waits on disk.
      const at = `kept/${key}`;
      removeStoredDraft(at, readDraft(at));
      letGoTyped(at);
    }
  }
  return "added";
}

export function editQuote(place: QuotePlace, id: string, comment: string) {
  store(
    place,
    quotesStillAt(place).map((q) =>
      q.id === id && q.reply ? { ...q, reply: { ...q.reply, comment } } : q,
    ),
    false,
  );
}

/** Removes the passage `id` as it was `shown`: with a newer comment from another window it stays. */
export function removeQuote(place: QuotePlace, id: string, shown = quotesAt(place)): void {
  const now = quotesStillAt(place);
  if (now.some((each) => each.id === id && shown.some((was) => isSame(was, each))))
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
 * Take every passage in `place` to send it, as it is shown: none are left there, but one with a
 * newer comment from another window, which is shown next. Null, and nothing taken, while a
 * send of this place's passages is still on its way, unless this one goes `behind` it, only after
 * it and only if it goes, and so comes back before it. A send with no passages takes nothing and
 * holds nothing, so settling it ends no other send's hold. `at`: when it was pressed.
 */
export function takeQuotes(place: QuotePlace, behind = false, at?: number): QuoteSend | null {
  const key = keyOf(place);
  const shown = quotesAt(place);
  // Bound to the session they go to before they go.
  bindQuotes(place);
  const newer: HeldQuote[] = [];
  const now = quotesStillAt(place).map((each) => {
    const was = shown.find(({ id }) => id === each.id);
    if (!was || isSame(was, each)) return each;
    newer.push(each);
    made += 1;
    // Another passage from now on, should it come back.
    return { ...was, id: `quote-${born}-${made}` };
  });
  if (!key || now.length === 0) return NOTHING_TAKEN;
  const owners = sending.get(key) ?? new Set<object>();
  if (owners.size > 0 && !behind) return null;
  const owner = {};
  sending.set(key, owners.add(owner));
  store(place, newer, false);
  return {
    quotes: now,
    // Once: after it, the place is no longer this send's.
    settle: (went) => {
      if (sending.get(key) !== owners || !owners.delete(owner)) return;
      if (owners.size === 0) sending.delete(key);
      // Didn't go: its passages come back.
      if (!went) putQuotesBack(place, now, at);
    },
  };
}

/**
 * A send that didn't go: its passages come back in front of any added since, every one of them.
 * That alone can take a place past `MAX_QUOTES`, to twice it at most (one message's, and one more
 * message's added while it was on its way), and once more for each send behind it; the composer
 * then says how many to remove to send. With `at`, its press, they go after those of a message
 * pressed before it.
 */
export function putQuotesBack(place: QuotePlace, quotes: readonly HeldQuote[], at?: number): void {
  const key = keyOf(place);
  if (!key || quotes.length === 0) return;
  const entry = stillAt(key);
  // Another session with the task's key keeps passages here now: these were its predecessor's,
  // whose task no longer stands, and they are not written over them.
  if (entry?.session && place.sessionId && entry.session !== place.sessionId) return;
  // Whatever is kept here is this session's, seen or not yet: these join it, never replace it.
  const kept = entry?.quotes ?? NONE;
  const others = kept.filter((each) => !quotes.includes(each));
  const back =
    at === undefined ? [...quotes, ...others] : inOrder(key, at, quotes, others, ({ id }) => id);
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
  return { words: [command, trimTyped(words)].filter(Boolean).join("\n"), quotes };
}

/** A recalled message's passages as a draft holds them, those of replies first. */
export function heldAgain(
  work: readonly Quote[],
  replies: readonly ReplyQuote[] = [],
): HeldQuote[] {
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
  return quotes.map((quote) => {
    made += 1;
    return { ...quote, id: `quote-${born}-${made}` };
  });
}

/** Those, back in `place` ahead of any there, as a failed send's are. */
export function bringBack(
  place: QuotePlace,
  work: readonly Quote[],
  replies?: readonly ReplyQuote[],
): void {
  putQuotesBack(place, heldAgain(work, replies));
}

/** Every passage a restart would end, in every place (`quotePlaces`). */
export function heldQuoteCount(): number {
  let count = 0;
  for (const key of unkept) count += held.get(key)?.quotes.length ?? 0;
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
