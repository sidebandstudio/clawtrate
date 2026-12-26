// What a person typed on a page of a bot's Settings and hasn't saved (#4228): its Knowledge page, a
// memory being written, a new skill and a skill being changed in Settings › Skills. It is a draft
// like a message's, kept by the same code in the same place (`writeDraft`), by engine and bot, and
// for as long: until it is saved, emptied or cancelled, or the bot is deleted here. The page draws
// the draft from here, so one saved after its page closed is gone when the page is back, and one
// refused is still there.

import type { ConnectionState } from "@clawtrate/core";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { draftKeys, dropDrafts, onDropped, readDraft, writeDraft } from "../kept-drafts.ts";
import { draftScopeOf } from "../legacy-drafts.ts";

const PAGES = ["knowledge", "memory", "about-you", "skill", "shared-skill", "skill-edit"] as const;
type Page = (typeof PAGES)[number];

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

const kept = new Map<string, unknown>();
const readers = new Set<() => void>();
const keyOf = (scope: string | null, botId: string, page: Page) =>
  `${scope ?? ""}|${page}:${botId}`;

function draftAt<T>(key: string, kind: DraftKind<T>): T {
  if (kept.has(key)) return kept.get(key) as T;
  let draft: T | null = null;
  try {
    const value: unknown = JSON.parse(readDraft(key) || "null");
    if (typeof value === "object" && value !== null)
      draft = kind.parse(value as Record<string, unknown>);
  } catch {
    // Not a draft this page wrote.
  }
  kept.set(key, draft ?? kind.blank);
  return draft ?? kind.blank;
}

/** What is kept of a draft in the browser's storage: nothing for one not typed. */
const wordsOf = <T>(kind: DraftKind<T>, draft: T) => {
  const stored = kind.stored ? kind.stored(draft) : draft;
  return stored !== null && kind.typed(stored) ? JSON.stringify(stored) : "";
};

function keep<T>(key: string, kind: DraftKind<T>, was: T, draft: T): void {
  kept.set(key, draft);
  const words = wordsOf(kind, draft);
  // What is kept there is let go only for a draft of this window's own: with none, it is another's.
  if (words !== "" || wordsOf(kind, was) !== "") writeDraft(key, words);
  for (const read of [...readers]) read();
}

/** The page's draft, and its change: made from the draft as it is then, also after the page closed. */
export function usePageDraft<T>(
  kind: DraftKind<T>,
  connection: ConnectionState,
  botId: string,
): [T, (next: (was: T) => T) => void] {
  const key = keyOf(draftScopeOf(connection), botId, kind.page);
  const read = () => draftAt(key, kind);
  const draft = useSyncExternalStore(watch, read, read);
  const change = useCallback(
    (next: (was: T) => T) => {
      const was = draftAt(key, kind);
      const now = next(was);
      if (now !== was) keep(key, kind, was, now);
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
  return [draft, change];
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
  keep(there, kind, other, was);
  keep(here, kind, was, kind.blank);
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

/** Drops the change typed over a bot's own skill that was removed: a later one may have its name. */
export function forgetSkillEdit(engineId: string | null, botId: string, skill: string): void {
  const at = `engine:${engineId}|skill-edit:${botId}/${skill}`;
  dropDrafts((key) => key === at);
}

/** A skill's text as read, with what a save of it names: a version, or a bot's file's hash. */
export type SkillRead = {
  revision: string;
  description: string;
  text: string;
  made?: string | undefined;
};
/** What a person typed over a skill's text, and that text as it was when they began. */
export type SkillEdit = { base: SkillRead; description: string; text: string };
/** A change being typed on a skill's page, kept as a new skill is; null while it is only read. */
export const SKILL_EDIT: DraftKind<SkillEdit | null> = {
  page: "skill-edit",
  blank: null,
  typed: (edit) =>
    edit !== null && (edit.text !== edit.base.text || edit.description !== edit.base.description),
  parse: ({ base, description, text }) => {
    const was = (typeof base === "object" && base !== null ? base : {}) as Record<string, unknown>;
    return [was.revision, was.description, was.text, description, text].every(
      (each) => typeof each === "string",
    )
      ? ({ base: was, description, text } as SkillEdit)
      : null;
  },
};

/** A recreated skill can have the same name and text. Its folder says which skill it is. */
export const anotherSkill = (
  began: { made?: string | undefined; revision: string },
  now: { made?: string | undefined; revision: string },
): boolean => began.made !== undefined && now.made !== undefined && now.made !== began.made;

/** Drops the changes typed over skills of `engineId` that aren't there: `there` is asked of each key. */
export function forgetSkillEdits(engineId: string, there: (of: string) => boolean): void {
  const start = `engine:${engineId}|skill-edit:`;
  dropDrafts((key) => key.startsWith(start) && !there(key.slice(start.length)));
}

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
