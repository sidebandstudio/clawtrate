// What a person typed on a page of a bot's Settings and hasn't saved (#4228): its Knowledge page, a
// memory being written, a new skill and a skill being changed in Settings › Skills. It is a draft
// like a message's, kept by the same code in the same place (`writeDraft`), by engine and bot, and
// for as long: until it is saved, emptied or cancelled, or the bot is deleted here. The page draws
// the draft from here, so one saved after its page closed is gone when the page is back, and one
// refused is still there.

import type { ConnectionState } from "@clawtrate/core";
import { useCallback, useEffect, useSyncExternalStore } from "react";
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
function fits(key: string, words: string): boolean {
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
      all += value.length;
      if (LONG.test(name)) long += typedLength(name, value);
    }
  } catch {
    // Storage may be unavailable: `writeDraft` finds that too.
  }
  return long <= LONG_CHARS && all <= HALF_CHARS;
}

// Keep the exact copy read or last written here. Parsing can reorder fields or leave some out.
const kept = new Map<string, { draft: unknown; stored: string }>();
const readers = new Set<() => void>();
const keyOf = (scope: string | null, botId: string, page: Page) =>
  `${scope ?? ""}|${page}:${botId}`;

function draftAt<T>(key: string, kind: DraftKind<T>): T {
  const here = kept.get(key);
  if (here) return here.draft as T;
  const stored = readDraft(key);
  let draft: T | null = null;
  try {
    const value: unknown = JSON.parse(stored || "null");
    if (typeof value === "object" && value !== null)
      draft = kind.parse(value as Record<string, unknown>);
  } catch {
    // Not a draft this page wrote.
  }
  kept.set(key, { draft: draft ?? kind.blank, stored: draft === null ? "" : stored });
  return draft ?? kind.blank;
}

/** What is kept of a draft in the browser's storage: nothing for one not typed. */
const wordsOf = <T>(kind: DraftKind<T>, draft: T) => {
  const stored = kind.stored ? kind.stored(draft) : draft;
  return stored !== null && kind.typed(stored) ? JSON.stringify(stored) : "";
};

function keep<T>(key: string, kind: DraftKind<T>, draft: T): void {
  const here = { draft, stored: kept.get(key)?.stored ?? "" };
  kept.set(key, here);
  const words = wordsOf(kind, draft);
  if (!words || !fits(key, words)) {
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
  for (const read of [...readers]) read();
}

/**
 * The page's draft, and its change: made from the draft as it is then, also after the page closed.
 * The third: this window's memory alone has what was typed (`NOT_KEPT`).
 */
export function usePageDraft<T>(
  kind: DraftKind<T>,
  connection: ConnectionState,
  botId: string,
): [T, (next: (was: T) => T) => void, boolean] {
  const key = keyOf(draftScopeOf(connection), botId, kind.page);
  const read = () => draftAt(key, kind);
  const draft = useSyncExternalStore(watch, read, read);
  const isUnkept = useSyncExternalStore(
    watch,
    () => unkeptDrafts().has(key),
    () => false,
  );
  const change = useCallback(
    (next: (was: T) => T) => {
      const was = draftAt(key, kind);
      const now = next(was);
      if (now !== was) keep(key, kind, now);
    },
    [key, kind],
  );
  // With nothing typed, the page opens next time as it does the first.
  useEffect(
    () => () => {
      if (!kind.typed(draftAt(key, kind))) kept.delete(key);
    },
    [key, kind],
  );
  return [draft, change, isUnkept];
}

/** What was typed under one name goes on under another, unless something is typed there already. */
export function movePageDraft<T>(
  kind: DraftKind<T>,
  connection: ConnectionState,
  from: string,
  to: string,
): void {
  const [here, there] = [from, to].map((each) =>
    keyOf(draftScopeOf(connection), each, kind.page),
  ) as [string, string];
  const [was, other] = [draftAt(here, kind), draftAt(there, kind)];
  if (!kind.typed(was) || kind.typed(other)) return;
  keep(there, kind, was);
  keep(here, kind, kind.blank);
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
  return [readDraft(key), keptDraft(key)].some((words) => {
    if (!words) return false;
    try {
      const value: unknown = JSON.parse(words);
      if (typeof value !== "object" || value === null) return false;
      const draft = kind.parse(value as Record<string, unknown>);
      return draft !== null && kind.typed(draft);
    } catch {
      return false;
    }
  });
}

/** Drops the change typed over a bot's own skill that was removed: a later one may have its name. */
export function forgetSkillEdit(engineId: string | null, botId: string, skill: string): void {
  const at = `engine:${engineId}|skill-edit:${botId}/${skill}`;
  dropDrafts((key) => key === at);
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
