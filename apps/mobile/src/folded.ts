// The bots whose tasks the list beside a chat keeps folded (F-695), kept in the phone's settings
// under the gateway's identity, as Home's own arrangement is (`arrangements.ts`): a bot's id names
// another bot on another gateway. It is no credential.

import type { ReadsStore } from "./reads.ts";

export const FOLDED_KEY = "clawtrate.folded";
/** The bots whose chats Home shows under them (F-793), kept the same way. */
export const UNFOLDED_KEY = "clawtrate.home-unfolded";

export type FoldedBots = Readonly<Record<string, readonly string[]>>;

export function loadFolded(store: Pick<ReadsStore, "get">, key = FOLDED_KEY): FoldedBots {
  try {
    const kept: unknown = JSON.parse(store.get(key) ?? "{}");
    if (!kept || typeof kept !== "object" || Array.isArray(kept)) return {};
    return Object.fromEntries(
      Object.entries(kept).filter(
        (entry): entry is [string, string[]] =>
          Array.isArray(entry[1]) && entry[1].every((id) => typeof id === "string"),
      ),
    );
  } catch {
    return {};
  }
}

/** Folds or unfolds `botId` on `gatewayId`, kept before it shows. */
export function toggleFolded(
  store: ReadsStore,
  all: FoldedBots,
  gatewayId: string,
  botId: string,
  key = FOLDED_KEY,
): FoldedBots {
  const here = all[gatewayId] ?? [];
  const next = here.includes(botId) ? here.filter((id) => id !== botId) : [...here, botId];
  const { [gatewayId]: _, ...rest } = all;
  const after = next.length > 0 ? { ...rest, [gatewayId]: next } : rest;
  store.set(key, JSON.stringify(after));
  return after;
}

/** Lets go of what is kept for a gateway this phone forgets. */
export function forgetFolded(store: ReadsStore, gatewayId: string): void {
  for (const key of [FOLDED_KEY, UNFOLDED_KEY]) {
    const all = loadFolded(store, key);
    if (!(gatewayId in all)) continue;
    const { [gatewayId]: _, ...rest } = all;
    store.set(key, JSON.stringify(rest));
  }
}
