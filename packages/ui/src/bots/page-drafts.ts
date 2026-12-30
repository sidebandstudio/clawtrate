// What a person typed on a page of a bot's Settings and hasn't saved (#4228): its Knowledge page, a
// memory being written, a new skill and a skill being changed in Settings › Skills. It is a draft
// like a message's, kept by the same code in the same place (`writeDraft`), by engine and bot, and
// for as long: until it is saved, emptied or cancelled, or the bot is deleted here. The page draws
// the draft from here, so one saved after its page closed is gone when the page is back, and one
// refused is still there.

import { randomId, type ConnectionState } from "@clawtrate/core";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  draftKeys,
  dropDrafts,
  isSecretDraft,
  keepDraftHere,
  letGoTyped,
  onDropped,
  readDraft,
  removeStoredDraft,
  storage,
  keptDraft,
  unkeptDrafts,
  writeDraft,
} from "../kept-drafts.ts";
import { draftScopeOf } from "../legacy-drafts.ts";

const PAGES = ["knowledge", "memory", "about-you", "skill", "shared-skill", "skill-edit"] as const;
type Page = (typeof PAGES)[number];
/** Whether the draft `key` is of a page of Settings, or a note of a deleted bot (`forget-typed.ts`). */
export const isPageDraft = (key: string): boolean =>
  new RegExp(`^[^|]*\\|(?:gone|${PAGES.join("|")}):`).test(key);

/** How one page's draft is kept. */
export type DraftKind<T> = {
  page: Page;
  /** The page with nothing typed. */
  blank: T;
  /** Whether the person typed anything: a draft with nothing typed is let go with its page. */
  typed(draft: T): boolean;
  /** What of a draft is kept in the browser's storage, when that isn't all of it: null for none. */
  stored?(draft: T): T | null;
  /** A kept draft as this page wrote it, or null for anything else. */
  parse(value: Record<string, unknown>): T | null;
};

/** Said beside a text that `usePageDraft` says isn't kept. */
export const NOT_KEPT = "This text can't be kept here. If you quit Clawtrate, it's lost.";
/**
 * The pages whose text can be as long as a file, and how much of it is kept, in characters. The
 * browser keeps about 5 million of everything, message drafts among them, and the desktop app's
 * second copy has all of it or fails (`unsent-words.ts`). So these pages keep a tenth together, as
 * typed, and nothing more once half of the whole is used: what doesn't fit stays in this window's
 * memory.
 */
const LONG = /^clawtrate\.draft\.[^|]*\|(?:knowledge|skill-edit):/;
/** How long the text in `value` is as typed: a skill's change is kept with the text it is over. */
function typedLength(name: string, value: string): number {
  if (!name.includes("|skill-edit:")) return value.length;
  try {
    const { description, text } = JSON.parse(value) as { description: string; text: string };
    return description.length + text.length;
  } catch {
    return value.length;
  }
}
const LONG_CHARS = 512 * 1024;
const HALF_CHARS = 2.5 * 1024 * 1024;
type Source = { key: string; stored: string };
function fits(key: string, words: string, from?: Source): boolean {
  const own = `clawtrate.draft.${key}`;
  if (!LONG.test(own)) return true;
  let long = typedLength(own, words);
  let all = words.length;
  try {
    const store = storage();
    for (let at = 0; at < store.length; at += 1) {
      const name = store.key(at) ?? "";
      if (name === own) continue;
      const value = store.getItem(name) ?? "";
      if (from && name === `clawtrate.draft.${from.key}` && value === from.stored) continue;
      all += value.length;
      if (LONG.test(name)) long += typedLength(name, value);
    }
  } catch {
    // Storage may be unavailable: `writeDraft` finds that too.
  }
  return long <= LONG_CHARS && all <= HALF_CHARS;
}

// Keep the exact copy read or last written here. Parsing can reorder fields or leave some out.
type Copy<T> = Source & { draft: T; from?: Source };
const kept = new Map<string, Copy<unknown>>();
const readers = new Set<() => void>();
const keyOf = (scope: string | null, botId: string, page: Page) =>
  `${scope ?? ""}|${page}:${botId}`;

// A skill's key already has a slash between bot and name.
const copies = (page: string) => [page, ...draftKeys(`${page}//`).sort()];

function parse<T>(kind: DraftKind<T>, stored: string): T | null {
  try {
    const value: unknown = JSON.parse(stored || "null");
    if (typeof value === "object" && value !== null)
      return kind.parse(value as Record<string, unknown>);
  } catch {
    // Not a draft this page wrote.
  }
  return null;
}

function draftAt<T>(page: string, kind: DraftKind<T>): Copy<T> {
  const here = kept.get(page);
  if (here) return here as Copy<T>;
  for (const key of copies(page)) {
    const stored = keptDraft(key);
    const draft = parse(kind, stored);
    if (draft !== null) {
      const copy = { key, draft, stored };
      kept.set(page, copy);
      return copy;
    }
  }
  const empty = { key: page, draft: kind.blank, stored: "" };
  kept.set(page, empty);
  return empty;
}

/** What is kept of a draft in the browser's storage: nothing for one not typed. */
const wordsOf = <T>(kind: DraftKind<T>, draft: T) => {
  const stored = kind.stored ? kind.stored(draft) : draft;
  return stored !== null && kind.typed(stored) ? JSON.stringify(stored) : "";
};

function keep<T>(page: string, kind: DraftKind<T>, draft: T): void {
  const here = { ...draftAt(page, kind), draft };
  const words = wordsOf(kind, draft);
  const current = keptDraft(here.key);
  // Once the two windows diverge, keep editing this copy under its own name.
  if (words && current && current !== here.stored) {
    letGoTyped(here.key);
    here.key = `${page}//${randomId()}`;
    here.stored = "";
  }
  const { key } = here;
  kept.set(page, here);
  if (!words || !fits(key, words, here.from)) {
    // A save, Cancel or a change to a file held only here ends just our stored copy.
    if (here.stored) removeStoredDraft(key, here.stored);
    here.stored = "";
    if (words) keepDraftHere(key, words);
    else letGoTyped(key);
  } else {
    // A draft too long to keep now fits again.
    if (isSecretDraft(key)) letGoTyped(key);
    writeDraft(key, words);
    if (!unkeptDrafts().has(key)) here.stored = words;
  }
  if (here.from && (!words || (here.stored && keptDraft(key) === here.stored))) {
    removeStoredDraft(here.from.key, here.from.stored);
    delete here.from;
  }
  for (const read of [...readers]) read();
}

/**
 * The page's draft, and its change: made from the draft as it is then, also after the page closed.
 * The third: this window's memory alone has what was typed (`NOT_KEPT`).
 * The fourth opens the next draft without saving or discarding this one.
 */
export function usePageDraft<T>(
  kind: DraftKind<T>,
  connection: ConnectionState,
  botId: string,
): [T, (next: (was: T) => T) => void, boolean, (() => boolean) | null] {
  const key = keyOf(draftScopeOf(connection), botId, kind.page);
  const read = () => draftAt(key, kind);
  const here = useSyncExternalStore(watch, read, read);
  const isUnkept = useSyncExternalStore(
    watch,
    () => unkeptDrafts().has(here.key),
    () => false,
  );
  const change = useCallback(
    (next: (was: T) => T) => {
      const was = draftAt(key, kind).draft;
      const now = next(was);
      if (now !== was) keep(key, kind, now);
    },
    [key, kind],
  );
  useEffect(() => {
    // A shared skill may have room for its draft now.
    const copy = draftAt(key, kind);
    if (copy.from) keep(key, kind, copy.draft);
    return () => {
      if (!kind.typed(draftAt(key, kind).draft)) kept.delete(key);
    };
  }, [key, kind]);
  // Only a new copy or a change elsewhere calls for looking through storage again.
  const [other, setOther] = useState<{ from: string; to: string } | null>(null);
  const written = !isUnkept && !!here.stored;
  useEffect(() => {
    if (!written) return;
    const look = () => {
      const keys = copies(key).filter((at) => {
        const stored = keptDraft(at);
        return at === here.key ? stored === kept.get(key)?.stored : parse(kind, stored) !== null;
      });
      const at = keys.indexOf(here.key);
      setOther(
        at >= 0 && keys.length > 1 ? { from: here.key, to: keys[(at + 1) % keys.length]! } : null,
      );
    };
    look();
    const win = (globalThis as { window?: EventTarget }).window;
    const changed = (event: Event & { key?: string | null }) => {
      if (!event.key || event.key.startsWith(`clawtrate.draft.${key}`)) look();
    };
    win?.addEventListener?.("storage", changed);
    return () => win?.removeEventListener?.("storage", changed);
  }, [key, kind, here.key, written]);
  const next = written && other?.from === here.key ? other.to : null;
  const show = () => {
    if (!next || read() !== here || keptDraft(here.key) !== here.stored) return false;
    const stored = keptDraft(next);
    const draft = parse(kind, stored);
    if (draft === null) return false;
    letGoTyped(here.key);
    kept.set(key, { key: next, draft, stored });
    for (const read of [...readers]) read();
    return true;
  };
  return [here.draft, change, isUnkept, next ? show : null];
}

/** A skill's old page goes away when it becomes shared. Every edit goes with it. */
export function movePageDraft<T>(
  kind: DraftKind<T>,
  connection: ConnectionState,
  from: string,
  to: string,
): void {
  const [here, there] = [from, to].map((each) =>
    keyOf(draftScopeOf(connection), each, kind.page),
  ) as [string, string];
  const was = draftAt(here, kind);
  if (!kind.typed(draftAt(there, kind).draft)) kept.delete(there);
  const destination = () =>
    kept.has(there) || keptDraft(there) ? `${there}//${randomId()}` : there;
  const pending = unkeptDrafts().has(was.key);
  let moved: Copy<T> | undefined;
  // Already counted against the size limit. Copy the exact words before letting go of the source.
  for (const source of new Set([was.key, ...copies(here)])) {
    const words = keptDraft(source);
    const draft = parse(kind, words);
    if (draft === null) continue;
    const current = source === was.key && words === was.stored;
    const key = destination();
    writeDraft(key, words);
    if (unkeptDrafts().has(key) && !keptDraft(key)) writeDraft(key, words);
    if (keptDraft(key) !== words) {
      if (!kept.has(there) && (!pending || current)) {
        moved = { key, draft, stored: "", from: { key: source, stored: words } };
        kept.set(there, moved);
        letGoTyped(source);
      } else letGoTyped(key);
      continue;
    }
    letGoTyped(key);
    removeStoredDraft(source, words);
    if (current) moved = { ...was, key };
    if (source !== was.key || !pending) letGoTyped(source);
  }
  if (pending) {
    // Reapply a change held only here over its last stored copy, if that copy moved too.
    kept.set(there, moved ?? { key: destination(), draft: was.draft, stored: "" });
    keep(there, kind, was.draft);
    letGoTyped(was.key);
  }
  kept.delete(here);
  for (const read of [...readers]) read();
}

/** Whether a page's give is out, and how many of its gives were answered, refused ones included. */
type Gives = { out: boolean; answered: number };
const NO_GIVES: Gives = { out: false, answered: 0 };
const gives = new Map<string, Gives>();

/**
 * The gives of a page, also those of the same page before it closed and opened again: the page
 * waits for one still out. The second starts one, and answers what to call once it is answered.
 */
export function usePageGives(
  page: Page,
  connection: ConnectionState,
  botId: string,
): [Gives, () => () => void] {
  const key = keyOf(draftScopeOf(connection), botId, page);
  const now = useSyncExternalStore(watch, () => gives.get(key) ?? NO_GIVES);
  const begin = useCallback(() => {
    const { answered } = gives.get(key) ?? NO_GIVES;
    const set = (next: Gives) => {
      gives.set(key, next);
      for (const read of [...readers]) read();
    };
    set({ out: true, answered });
    return () => set({ out: false, answered: answered + 1 });
  }, [key]);
  return [now, begin];
}

const watch = (read: () => void) => {
  readers.add(read);
  return () => void readers.delete(read);
};

/** Drops what was typed for a deleted bot, so no later bot of its id opens on it. */
export function forgetPageDrafts(engineId: string | null, botId: string): void {
  const scope = draftScopeOf({ engine: true, gatewayId: engineId, gatewayUrl: null });
  // A skill's own page is kept by the bot and the skill's name.
  const own = PAGES.map((page) => keyOf(scope, botId, page));
  dropDrafts((key) => own.some((page) => key === page || key.startsWith(`${page}/`)));
}

/** Check on the press, including words another window kept after the question opened. */
export function hasPageDraft<T>(
  kind: DraftKind<T>,
  connection: ConnectionState,
  botId: string,
): boolean {
  const key = keyOf(draftScopeOf(connection), botId, kind.page);
  return copies(key).some((at) =>
    [readDraft(at), keptDraft(at)].some((words) => {
      const draft = parse(kind, words);
      return draft !== null && kind.typed(draft);
    }),
  );
}

/** Drops the change typed over a bot's own skill that was removed: a later one may have its name. */
export function forgetSkillEdit(engineId: string | null, botId: string, skill: string): void {
  const at = `engine:${engineId}|skill-edit:${botId}/${skill}`;
  dropDrafts((key) => key === at || key.startsWith(`${at}//`));
}

/**
 * Whether the skill read now is another one than the change was begun on, made since under the same
 * name: a change is kept by the name alone. One alike in its text takes the change as well.
 */
export const anotherSkill = (
  began: { made?: string | undefined; revision: string },
  now: { made?: string | undefined; revision: string },
): boolean =>
  began.made !== undefined &&
  now.made !== undefined &&
  now.made !== began.made &&
  now.revision !== began.revision;

/** The bots of `engineId` with something typed on a page of theirs and kept. */
export function botsTypedFor(engineId: string): Set<string> {
  const page = new RegExp(`^[^|]*\\|(?:${PAGES.join("|")}):([^/]+)`);
  const keys = draftKeys(`engine:${engineId}|`);
  return new Set(keys.flatMap((key) => page.exec(key)?.[1] ?? []));
}

onDropped((which) => {
  for (const key of [...kept.keys()]) if (which(key)) kept.delete(key);
  for (const read of [...readers]) read();
});
