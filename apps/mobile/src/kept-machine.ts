// The name the machine gave in its last hello, kept in the phone's settings beside the session the
// Keychain holds, by that session's device id: a relaunch names the machine before its hello. With
// it, whether that engine runs only while Clawtrate is open there: it is named so while it is away
// too. Neither is a secret, and the Keychain's item stays as it is.

import type { ReadsStore } from "./reads.ts";

const KEY = "clawtrate.engine.machine";

function kept(store: Pick<ReadsStore, "get">, id: string) {
  try {
    const { name, withApp, ...of } = JSON.parse(
      store.get(`${KEY}.${id}`) ?? store.get(KEY) ?? "",
    ) as { id?: unknown; name?: unknown; withApp?: unknown };
    return of.id === id && typeof name === "string" && name !== ""
      ? { name, withApp: withApp === true }
      : null;
  } catch {
    return null;
  }
}

/** The name kept for the session `id`, or null: none kept, or kept for another session. */
export const keptMachine = (store: Pick<ReadsStore, "get">, id: string): string | null =>
  kept(store, id)?.name ?? null;

/** Whether the session `id` is on an engine that runs only while Clawtrate is open there. */
export const keptWithApp = (store: Pick<ReadsStore, "get">, id: string): boolean =>
  kept(store, id)?.withApp === true;

/** Keeps `name` for the session `id`, and `withApp`; null lets go of what is kept. */
export function keepMachine(
  store: Pick<ReadsStore, "set">,
  id: string,
  name: string | null,
  withApp = false,
) {
  store.set(
    `${KEY}.${id}`,
    name === null ? "" : JSON.stringify({ id, name, ...(withApp && { withApp }) }),
  );
}
