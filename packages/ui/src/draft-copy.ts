// The page's side of the second copy the desktop app keeps of unsent messages (#6853) and themes
// (#6863; apps/desktop/src/main/unsent-words.ts). The page's storage is always right, unless it is another
// storage than the one the copy is of: Chromium emptied it, or brought an old one back after a
// session without it. Both have the same id for that, and nothing else of them is compared.
import {
  copiedDraftOf,
  isCopied,
  isThemeEntry,
  type DraftChange,
  type DraftCopy,
  type DraftCopyHost,
} from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { copiedEntries, fingerprint, followEntryCopy, keepEntry } from "./apps/entry-copy.ts";
import { isPageDraft } from "./bots/page-drafts.ts";
import { sayWhy } from "./draft-why.ts";
import { undoJoins } from "./kept-drafts.ts";

/** Over words from the copy: something may have been changed or sent after it was written. */
export const OLDER_COPY = {
  title: "This may be an older copy.",
  reason: "Clawtrate brought it back after a problem on this device. Check it before you send it.",
};

const ID = "clawtrate.draft-copy-id";
const copiedHere = (): [string, string][] =>
  Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at) ?? "")
    .filter(isCopied)
    .map((name) => [name, localStorage.getItem(name) ?? ""]);

/** Whether the draft `key` is a chat's own, whose message box can say something of it. */
export const isChat = (key: string) => /^engine:[^|]+\|[^|]+$/.test(key) && !isPageDraft(key);

const keepId = (id: string) => {
  try {
    localStorage.setItem(ID, id);
  } catch {
    // No room: with no id what it has stands.
  }
};

/**
 * Puts the copy's drafts and themes in place of the storage's own that `goes` names, with its id.
 * False, and none, if they don't fit.
 */
function take({ id, drafts }: DraftCopy, goes: (name: string) => boolean): boolean {
  const empty = () => {
    for (const [name] of copiedHere()) if (goes(name)) localStorage.removeItem(name);
    localStorage.removeItem(ID);
  };
  empty();
  try {
    for (const [name, value] of drafts) localStorage.setItem(name, value);
    localStorage.setItem(ID, id);
    return true;
  } catch {
    empty();
    return false;
  }
}

export function draftCopy(host: DraftCopyHost) {
  let follows = false;
  let step: { changes: DraftChange[]; atOnce: boolean } | null = null;
  const tell = () => {
    const { changes, atOnce } = step!;
    step = null;
    host.draftsChanged(changes, atOnce);
  };
  const send = (entry: DraftChange, atOnce: boolean) => {
    if (step === null) {
      step = { changes: [], atOnce: false };
      // Once what the page does now is through: a draft that moves is taken away first.
      void Promise.resolve().then(tell);
    }
    step.changes.push(entry);
    step.atOnce ||= atOnce;
  };
  return {
    /** Before the page reads a draft or a theme. Whatever goes wrong here, the app starts as it would without. */
    async start(): Promise<void> {
      let older: string[] = [];
      try {
        const copy = await host.draftCopy();
        // A disk-only entry is independent of the browser's storage id. Don't let one
        // that still doesn't fit prevent the return of the other drafts.
        const only = new Map(copy?.only);
        const extra = copy?.drafts.filter(([name]) => only.has(name)) ?? [];
        if (copy && extra.length) copy.drafts = copy.drafts.filter(([name]) => !only.has(name));
        const id = localStorage.getItem(ID);
        const isOther = copy !== null && id !== copy.id;
        // Drafts with no id were typed since: a storage that was emptied has none. So with themes.
        const stands = [true, false].filter(
          (themes) => id === null && copiedHere().some(([name]) => isThemeEntry(name) === themes),
        );
        // A copy from a version that kept no themes in it leaves the storage's.
        const hasThemes = copy?.drafts.some(([name]) => isThemeEntry(name)) === true;
        const goes = (name: string) =>
          !stands.includes(isThemeEntry(name)) && (hasThemes || !isThemeEntry(name));
        let drafts = copy?.drafts.filter(([name]) => goes(name)) ?? [];
        let taken = isOther && stands.length < 2 && take({ id: copy.id, drafts }, goes);
        let leftThemes = false;
        if (isOther && !taken && drafts.some(([name]) => isThemeEntry(name))) {
          // A large theme must not stop smaller message drafts from coming back.
          drafts = drafts.filter(([name]) => !isThemeEntry(name));
          taken = drafts.length > 0 && take({ id: copy.id, drafts }, (name) => !isThemeEntry(name));
          leftThemes = taken;
        }
        if (taken) older = drafts.flatMap(([name]) => copiedDraftOf(name) ?? []);
        undoJoins();
        const kept = new Map(copiedHere());
        const waiting: NonNullable<DraftCopy["only"]> = [];
        for (const [name, value] of extra) {
          const receipt = only.get(name)!;
          const saved = kept.get(name) ?? null;
          // Don't undo another window's discard or replace a newer refusal.
          if (
            saved === null
              ? !isOther && receipt.prior !== undefined
              : receipt.prior !== fingerprint(saved)
          )
            continue;
          kept.set(name, value);
          try {
            localStorage.setItem(name, value);
          } catch {
            keepEntry(name, value, saved, receipt.token);
            waiting.push([name, saved === null ? { token: receipt.token } : receipt]);
          }
        }
        host.onDraftCopyState((state) => {
          copiedEntries(state.copied ?? []);
          sayFull(state.full);
          // Only once the copy has it: one that can't be written is never of another storage.
          if (state.id !== null) keepId(state.id);
        });
        host.draftsAre({
          // The emptied storage may come back, with the id it had: this one gets another.
          id: taken && id === null ? null : localStorage.getItem(ID),
          drafts: [...kept],
          ...(waiting.length && { only: waiting }),
          // Nobody has seen all of it.
          aside: isOther && (!taken || leftThemes || stands.length > 0),
        });
        followEntryCopy((entry) => send(entry, true));
      } catch {
        // No storage or no room in it, or a host that doesn't answer.
        undoJoins();
      }
      follows = true;
      for (const key of new Set(older)) if (isChat(key)) sayWhy(key, OLDER_COPY);
    },
    /** The storage's entry `name` was `was` and is `value` now. */
    changed(name: string, was: string | null, value: string | null, atOnce: boolean): void {
      if (!follows || was === value) return;
      send({ name, value }, atOnce);
    },
  };
}

let isFull = false;
const readers = new Set<() => void>();
/** Whether this computer's disk has no room for what is typed. */
export function sayFull(full: boolean): void {
  if (full === isFull) return;
  isFull = full;
  for (const read of [...readers]) read();
}
const listen = (read: () => void) => {
  readers.add(read);
  return () => void readers.delete(read);
};
const read = () => isFull;
export const useDraftsFull = (): boolean => useSyncExternalStore(listen, read, read);
