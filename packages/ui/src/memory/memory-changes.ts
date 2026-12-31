// That this window changed a bot's memory or the person's profile, wherever it was pressed (#6687): the
// open Memory page and the chat's open Remembered rows read again.

import { useSyncExternalStore } from "react";

// The phone can have pages open on several computers at once.
const windowScope: object = {};
const changes = new WeakMap<object, number>();
const count = (scope: object) => changes.get(scope) ?? 0;
const listeners = new Set<() => void>();

export function noteMemoryChanged(scope = windowScope): void {
  changes.set(scope, count(scope) + 1);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How often it changed: another number is a reason to read again. */
export function useMemoryChanges(scope = windowScope): number {
  const snapshot = () => count(scope);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
