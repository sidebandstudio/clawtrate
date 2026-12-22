// What a chat's proposals of a brief on a schedule (`engineLine` `brief-proposed`) stand at, for the
// card and for Repeat this brief, which offers nothing while a new one stands. Cancel leaves nothing
// in the record: each app keeps the proposals it cancelled while it runs, by engine, so a card
// stays closed when its chat is opened again, and a new proposal comes open.
import type { ClawtrateBridge, EngineLine, TranscriptItem } from "@clawtrate/core";
import { useCallback, useSyncExternalStore } from "react";

export type Proposed = Extract<EngineLine, { kind: "brief-proposed" }>;

const MAX_CANCELLED = 256;
const cancelled = new WeakMap<ClawtrateBridge, Set<string>>();
const listeners = new Set<() => void>();

/** The key a cancel is kept by: the engine's, then the proposal's. */
export const proposalKey = (gatewayId: string | null, line: Proposed) =>
  JSON.stringify([gatewayId, line.proposalId]);

export function cancelProposal(bridge: ClawtrateBridge, key: string) {
  const kept = cancelled.get(bridge) ?? new Set<string>();
  cancelled.set(bridge, kept);
  kept.add(key);
  if (kept.size > MAX_CANCELLED) kept.delete(kept.values().next().value!);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Whether this app cancelled the proposal kept by `key`, drawn again when it does. */
export function useCancelled(bridge: ClawtrateBridge, key: string | null): boolean {
  const read = useCallback(
    () => key !== null && (cancelled.get(bridge)?.has(key) ?? false),
    [bridge, key],
  );
  return useSyncExternalStore(subscribe, read, read);
}

/** The chat's newest proposal: the only one drawn as a card. */
export const newestProposal = (items: readonly TranscriptItem[]): Proposed | undefined => {
  const line = items.findLast((item) => item.engineLine?.kind === "brief-proposed")?.engineLine;
  return line?.kind === "brief-proposed" ? line : undefined;
};

/**
 * Whether a new brief stands proposed in the chat: its newest proposal is one, no press on it was
 * taken, and this app hasn't cancelled it. One turned on leaves a brief routine in the chat, which
 * Repeat this brief shows.
 */
export function useNewProposalStands(
  bridge: ClawtrateBridge,
  gatewayId: string | null,
  items: readonly TranscriptItem[],
): boolean {
  const line = newestProposal(items);
  const fresh = line !== undefined && line.routineId === null && !line.receipt;
  const gone = useCancelled(bridge, fresh ? proposalKey(gatewayId, line) : null);
  return fresh && !gone;
}
