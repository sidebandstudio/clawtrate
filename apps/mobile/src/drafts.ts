// Unsent drafts (F-073): one per task on each gateway, kept while the app runs and, in core's
// store (the Keychain on iPhone), across launches. A draft is gone once it is sent or emptied.
// The kept drafts are one stored item, written again after each change, one write at a time, so
// a later draft is never overwritten by an earlier one.

import type { KeyValueStore } from "@clawtrate/core";

/** The stored item that holds every draft, oldest first. */
export const DRAFTS_KEY = "drafts";
/** Drafts kept at most: past this, the oldest gives way. */
export const MAX_DRAFTS = 50;

export type Drafts = {
  /** The draft for a key (`draftKey`): "" when there is none, or until `ready`. */
  get(key: string): string;
  /** Keep a draft; an empty one is removed. */
  set(key: string, text: string): void;
  /** Settles once the drafts kept from an earlier launch have been read. */
  ready: Promise<void>;
};

/**
 * A draft's key: the gateway by its identity, or by its address until it has named itself, and
 * the task (or `new:<bot>` for a task not created yet).
 */
export function draftKey(
  connection: { gatewayId: string | null; gatewayUrl: string | null },
  task: string,
): string {
  return `${connection.gatewayId ?? connection.gatewayUrl ?? ""}|${task}`;
}

function parse(value: string | null): Array<[string, string]> {
  try {
    const kept: unknown = value === null ? null : JSON.parse(value);
    if (!kept || typeof kept !== "object" || Array.isArray(kept)) return [];
    return Object.entries(kept).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "",
    );
  } catch {
    return [];
  }
}

export function createDrafts(store: KeyValueStore): Drafts {
  const drafts = new Map<string, string>();
  // Written before the kept drafts were read: these win over what was kept, an empty one too.
  const early = new Map<string, string>();
  let read = false;
  let writing = false;
  let again = false;

  const write = () => {
    if (!read || writing) {
      again = true;
      return;
    }
    again = false;
    writing = true;
    const done =
      drafts.size > 0
        ? store.set(DRAFTS_KEY, JSON.stringify(Object.fromEntries(drafts)))
        : store.delete(DRAFTS_KEY);
    // A draft that can't be kept still lives while the app runs.
    void done
      .catch(() => {})
      .finally(() => {
        writing = false;
        if (again) write();
      });
  };

  const put = (key: string, text: string) => {
    drafts.delete(key);
    if (text === "") return;
    drafts.set(key, text);
    while (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
  };

  const ready = store
    .get(DRAFTS_KEY)
    .catch(() => null)
    .then((value) => {
      for (const [key, text] of parse(value)) put(key, text);
      for (const [key, text] of early) put(key, text);
      early.clear();
      read = true;
      if (again) write();
    });

  return {
    get: (key) => drafts.get(key) ?? "",
    set: (key, text) => {
      if ((drafts.get(key) ?? "") === text && read) return;
      if (!read) early.set(key, text);
      put(key, text);
      write();
    },
    ready,
  };
}
