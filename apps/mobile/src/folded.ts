// The bots whose tasks the list beside a chat keeps folded (F-695), kept in the phone's settings
// under the gateway's identity, as Home's own arrangement is (`arrangements.ts`): a bot's id names
// another bot on another gateway. It is no credential.

import type { ReadsStore } from "./reads.ts";

export const FOLDED_KEY = "clawtrate.folded";

export type FoldedBots = Readonly<Record<string, readonly string[]>>;

export function loadFolded(store: Pick<ReadsStore, "get">): FoldedBots {
  try {
    const kept: unknown = JSON.parse(store.get(FOLDED_KEY) ?? "{}");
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
): FoldedBots {
  const here = all[gatewayId] ?? [];
  const next = here.includes(botId) ? here.filter((id) => id !== botId) : [...here, botId];
  const { [gatewayId]: _, ...rest } = all;
  const after = next.length > 0 ? { ...rest, [gatewayId]: next } : rest;
  store.set(FOLDED_KEY, JSON.stringify(after));
  return after;
}

/** Lets go of what is kept for a gateway this phone forgets. */
export function forgetFolded(store: ReadsStore, gatewayId: string): void {
  const all = loadFolded(store);
  if (!(gatewayId in all)) return;
  const { [gatewayId]: _, ...rest } = all;
  store.set(FOLDED_KEY, JSON.stringify(rest));
}
