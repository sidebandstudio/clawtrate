// The page's side of the second copy the desktop app keeps of unsent messages (#6853;
// apps/desktop/src/main/unsent-words.ts). Every change counts one up, in the page's storage and in
// the copy. At a start the higher count is the later: a storage that Chromium emptied, or an old one
// that came back after a session without it, takes the messages from the copy, before anything is
// drawn. A message sent since is in neither.
import {
  isCopiedDraft,
  type DraftChange,
  type DraftCopy,
  type DraftCopyHost,
} from "@clawtrate/core";
import { useSyncExternalStore } from "react";

const COUNT = "clawtrate.draft-count";
const countHere = (): number | null => {
  const text = localStorage.getItem(COUNT);
  return text !== null && /^\d+$/.test(text) ? Number(text) : null;
};
const draftsHere = (): [string, string][] =>
  Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at) ?? "")
    .filter(isCopiedDraft)
    .map((name) => [name, localStorage.getItem(name) ?? ""]);

/** Gives the storage what the copy has later than it. False when the storage's own stands. */
function takeFrom(copy: DraftCopy): boolean {
  const [count, here] = [countHere(), draftsHere()];
  // Written by a version of the app that counts nothing: its words stay, and the copy's join them.
  const uncounted = count === null && here.length > 0;
  if (count !== null && count >= copy.count) return false;
  const names = new Set(copy.drafts.map(([name]) => name));
  // Taken away first: a full storage has room for them once, not twice.
  if (!uncounted) for (const [name] of here) if (!names.has(name)) localStorage.removeItem(name);
  for (const [name, value] of copy.drafts)
    if (!uncounted || localStorage.getItem(name) === null) localStorage.setItem(name, value);
  localStorage.setItem(COUNT, String(copy.count + (uncounted ? 1 : 0)));
  return !uncounted;
}

export function draftCopy(host: DraftCopyHost) {
  let follows = false;
  let step: { changes: DraftChange[]; atOnce: boolean } | null = null;
  const tell = () => {
    const { changes, atOnce } = step!;
    step = null;
    host.draftsChanged(changes, atOnce);
  };
  return {
    /** Before the page reads a draft. Whatever goes wrong here, the app starts as it would without. */
    async start(): Promise<void> {
      try {
        const { copy, full } = await host.draftCopy();
        const taken = copy !== null && takeFrom(copy);
        // Before anything can change one: from here on each change is told.
        follows = true;
        if (!taken) {
          const count = countHere() ?? 0;
          host.draftsAre({ drafts: draftsHere(), count });
          localStorage.setItem(COUNT, String(count));
        }
        host.onDraftsFull(draftsFull);
        draftsFull(full);
      } catch {
        // No storage, or a host that doesn't answer.
      }
    },
    /** The storage's entry `name` was `was` and is `value` now. */
    changed(name: string, was: string | null, value: string | null, atOnce: boolean): void {
      if (!follows || was === value) return;
      // Another window of the app counts in the same place.
      const count = (countHere() ?? 0) + 1;
      try {
        localStorage.setItem(COUNT, String(count));
      } catch {
        // Full: the copy alone counts on, and is the later one.
      }
      if (step === null) {
        step = { changes: [], atOnce: false };
        // Once what the page does now is through: a draft that moves is taken away first.
        void Promise.resolve().then(tell);
      }
      step.changes.push({ name, value, count });
      step.atOnce ||= atOnce;
    },
  };
}

let isFull = false;
const readers = new Set<() => void>();
/** Whether this computer's disk has no room for what is typed. */
export function draftsFull(full: boolean): void {
  isFull = full;
  for (const read of [...readers]) read();
}
const follow = (read: () => void) => {
  readers.add(read);
  return () => void readers.delete(read);
};
const readFull = () => isFull;
export const useDraftsFull = (): boolean => useSyncExternalStore(follow, readFull, readFull);
