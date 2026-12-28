// The page's side of the second copy the desktop app keeps of unsent messages (#6853;
// apps/desktop/src/main/unsent-words.ts). Every change counts one up, in the page's storage and in
// the copy. At a start the higher count is the later: an old storage that came back after a session
// without it takes the messages from the copy, before anything is drawn. So does a storage that
// Chromium emptied. What was sent, emptied or deleted must never come back, so in doubt less does.
import {
  copiedDraftOf,
  isCopiedDraft,
  type DraftChange,
  type DraftCopy,
  type DraftCopyHost,
  type DraftCopyState,
} from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { isPageDraft } from "./bots/page-drafts.ts";
import { sayWhy } from "./draft-why.ts";
import { onDropped } from "./kept-drafts.ts";

/** Over words from the copy where nothing is left to show that it is the latest. */
export const OLDER_COPY = {
  title: "This may be an older copy.",
  reason: "Clawtrate brought it back after a problem on this device. Check it before you send it.",
};

const COUNT = "clawtrate.draft-count";
const countHere = (): number | null => {
  const text = localStorage.getItem(COUNT);
  return text !== null && /^\d+$/.test(text) ? Number(text) : null;
};
const draftsHere = (): [string, string][] =>
  Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at) ?? "")
    .filter(isCopiedDraft)
    .map((name) => [name, localStorage.getItem(name) ?? ""]);

/**
 * Gives the storage all of `copy` in place of its own, or nothing: false where not all of it fits.
 * Then only what the storage has just as the copy does stays. Its others are from before something
 * was sent or changed.
 */
function takeAll(copy: DraftCopy): boolean {
  const later = new Map(copy.drafts);
  // Taken away first: a full storage has room for them once, not twice.
  for (const [name, value] of draftsHere())
    if (later.get(name) === value) later.delete(name);
    else localStorage.removeItem(name);
  const given: string[] = [];
  try {
    for (const [name, value] of later) {
      localStorage.setItem(name, value);
      given.push(name);
    }
    localStorage.setItem(COUNT, String(copy.count));
    return true;
  } catch {
    for (const name of given) localStorage.removeItem(name);
    return false;
  }
}

export function draftCopy(host: DraftCopyHost) {
  let follows = false;
  /** The highest count known here. */
  let highest = 0;
  /**
   * The storage is behind the copy: it doesn't have all of it, so it keeps its old count, and the
   * next start takes the copy with what is changed here until then. Until the start knows better.
   */
  let isBehind = true;
  /** What the copy alone has, by name, while the storage is behind. */
  let unseen: string[] = [];
  let step: { changes: DraftChange[]; atOnce: boolean } | null = null;
  const keepCount = (count = highest) => {
    try {
      localStorage.setItem(COUNT, String(count));
    } catch {
      // Full: with no count its drafts stand by themselves, and the copy isn't taken over them.
      localStorage.removeItem(COUNT);
    }
  };
  const tell = () => {
    const { changes, atOnce } = step!;
    step = null;
    host.draftsChanged(changes, atOnce);
  };
  const change = (name: string, value: string | null, atOnce: boolean) => {
    // Another window of the app counts in the same place.
    highest = Math.max(countHere() ?? 0, highest) + 1;
    if (!isBehind) keepCount();
    if (step === null) {
      step = { changes: [], atOnce: false };
      // Once what the page does now is through: a draft that moves is taken away first.
      void Promise.resolve().then(tell);
    }
    step.changes.push({ name, value, count: highest });
    step.atOnce ||= atOnce;
  };
  /** Ends in the copy what it alone has of the drafts `which` picks. */
  const end = (which: (key: string) => boolean) => {
    const gone = unseen.filter((name) => which(copiedDraftOf(name)!));
    unseen = unseen.filter((name) => !gone.includes(name));
    for (const name of gone) change(name, null, true);
  };
  onDropped(end);
  const follow = (state: DraftCopyState) => {
    // Something the person ended is in it for good: the storage stands from now on.
    if (state.stale && isBehind) {
      isBehind = false;
      keepCount();
    }
    sayUnkept(state.full ? "full" : isBehind ? "other" : undefined);
  };
  return {
    /** Before the page reads a draft. Whatever goes wrong here, the app starts as it would without. */
    async start(): Promise<void> {
      let older: string[] = [];
      try {
        const { copy, state } = await host.draftCopy();
        const [count, here] = [countHere(), draftsHere()];
        highest = Math.max(count ?? 0, copy?.count ?? 0);
        // Emptied, it has no count and no draft. Drafts with no count are of a version without one.
        // One that was emptied before a start that had too little room is still at 0.
        const isLost = count === 0 || (count === null && here.length === 0);
        const isLater = copy !== null && (isLost || (count !== null && count < copy.count));
        isBehind = isLater && !takeAll(copy);
        if (isBehind) {
          unseen = copy!.drafts
            .map(([name]) => name)
            .filter((name) => localStorage.getItem(name) === null);
          if (isLost) keepCount(0);
        } else {
          keepCount();
          host.draftsAre({ drafts: draftsHere(), count: highest });
          if (isLater && isLost)
            older = copy.drafts
              .filter(([name]) => !here.some(([had]) => had === name))
              .map(([name]) => copiedDraftOf(name)!)
              .filter((key) => !isPageDraft(key));
        }
        host.onDraftCopyState(follow);
        follow(state);
      } catch {
        // No storage, or a host that doesn't answer.
      }
      // Always: a copy that isn't told of a change would put back what was there before it.
      follows = true;
      for (const key of new Set(older)) sayWhy(key, OLDER_COPY);
    },
    /** The storage's entry `name` was `was` and is `value` now. */
    changed(name: string, was: string | null, value: string | null, atOnce: boolean): void {
      if (!follows || was === value) return;
      // What is done to a draft now is all there is of it.
      end((key) => key === copiedDraftOf(name));
      change(name, value, atOnce);
    },
  };
}

/** Why what is typed won't be kept, as a file's own note says it (`unkeptNote`). */
let why: "full" | "other" | undefined;
const readers = new Set<() => void>();
export function sayUnkept(now: typeof why): void {
  if (now === why) return;
  why = now;
  for (const read of [...readers]) read();
}
const listen = (read: () => void) => {
  readers.add(read);
  return () => void readers.delete(read);
};
const read = () => why;
export const useDraftsUnkept = (): typeof why => useSyncExternalStore(listen, read, read);
