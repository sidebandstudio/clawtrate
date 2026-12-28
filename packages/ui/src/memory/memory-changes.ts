// That this window changed a bot's memory or the person's profile, wherever it was pressed (#6687): the
// open Memory page and the chat's open Remembered rows read again.

import { useSyncExternalStore } from "react";

let changes = 0;
const listeners = new Set<() => void>();

export function noteMemoryChanged(): void {
  changes += 1;
  for (const listener of listeners) listener();
}

const count = () => changes;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How often it changed: another number is a reason to read again. */
export const useMemoryChanges = (): number => useSyncExternalStore(subscribe, count, count);
