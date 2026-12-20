// The name the machine gave in its last hello, kept in the phone's settings beside the session the
// Keychain holds, by that session's device id: a relaunch names the machine before its hello. It is
// no secret, and the Keychain's item stays as it is.

import type { ReadsStore } from "./reads.ts";

const KEY = "clawtrate.engine.machine";

/** The name kept for the session `id`, or null: none kept, or kept for another session. */
export function keptMachine(store: Pick<ReadsStore, "get">, id: string): string | null {
  try {
    const kept = JSON.parse(store.get(`${KEY}.${id}`) ?? store.get(KEY) ?? "") as {
      id?: unknown;
      name?: unknown;
    };
    return kept.id === id && typeof kept.name === "string" && kept.name !== "" ? kept.name : null;
  } catch {
    return null;
  }
}

/** Keeps `name` for the session `id`; null lets go of what is kept. */
export function keepMachine(store: Pick<ReadsStore, "set">, id: string, name: string | null) {
  store.set(`${KEY}.${id}`, name === null ? "" : JSON.stringify({ id, name }));
}
