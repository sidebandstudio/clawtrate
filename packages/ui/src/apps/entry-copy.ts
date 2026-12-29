// Entries that didn't fit in browser storage. The desktop keeps them in the same file as
// drafts, marked so a restart takes them even when the browser kept all its own entries.
import {
  isStoredAppWrite,
  randomId,
  sha256Hex,
  utf8Bytes,
  type DraftChange,
} from "@clawtrate/core";
import type { Kept } from "../kept-drafts.ts";

type Entry = { value: string; saved: string | null; token: string };
export const fingerprint = (value: string) => sha256Hex(utf8Bytes(value));
const entries = new Map<string, Entry>();
let copied = new Set<string>();
let change: ((entry: DraftChange) => void) | undefined;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

export function onEntryCopy(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function atRisk(prefix = ""): number {
  let count = 0;
  for (const [name, { token }] of entries)
    if (name.startsWith(prefix) && !copied.has(token)) count++;
  return count;
}

function changed() {
  if (!atRisk()) {
    clearTimeout(timer);
    timer = undefined;
  } else timer ??= setTimeout(retry, 5_000);
  for (const listener of listeners) listener();
}

// The disk retries on its own. Whichever has room first ends the wait.
function retry() {
  timer = undefined;
  for (const [name, { value, token, saved }] of entries) {
    if (copied.has(token)) continue;
    try {
      // Page notes also load this module on devices without browser storage.
      const { localStorage } = globalThis as { localStorage?: Kept };
      if (!localStorage) break;
      if (localStorage.getItem(name) !== saved) {
        dropEntry(name);
        continue;
      }
      localStorage.setItem(name, value);
      entries.delete(name);
    } catch {
      // Still full.
    }
  }
  changed();
}

export function followEntryCopy(send: (entry: DraftChange) => void) {
  change = send;
}

export function copiedEntries(tokens: string[]) {
  copied = new Set(tokens);
  if (entries.size) changed();
}

export const extraEntries = () => entries.entries();
export const extraEntry = (name: string) => entries.get(name);

export function keepEntry(name: string, value: string, saved: string | null, token = randomId()) {
  if (entries.get(name)?.value === value) return;
  entries.set(name, { value, saved, token });
  changed();
  if (isStoredAppWrite(name))
    change?.({
      name,
      value,
      only: { token, ...(saved !== null && { prior: fingerprint(saved) }) },
    });
}

export function dropEntry(name: string, removed = true) {
  if (!entries.delete(name)) return;
  if (removed) change?.({ name, value: null });
  changed();
}
