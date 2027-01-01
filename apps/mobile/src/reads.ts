// What this phone read, by gateway. While its connection reads, the gateway never hears its
// reads: the phone keeps them, as the desktop keeps its own on a read-only connection. Each is the
// task's time when it was read, or the time a read passed quiet lines to (`unreadSeenOnPhone`),
// kept under the gateway's identity (`ConnectionState.gatewayId`) on this device, so it holds past
// leaving the chat and past a launch, and a read on one gateway never counts on another whose task
// has the same key. Before the gateway's identity is known, nothing is read or kept. While the
// connection writes, the gateway's marks count (`gatewayOwnsUnread`), and only a task whose mark goes
// once it is opened (`marksUntilRead`) is kept, which the gateway has no word for. What was read
// before counts again if write is lost. Forgetting a gateway lets its
// reads go, and only its own (`createReadsForget`); Disconnect keeps them.

import type { ClawtrateState, Task } from "@clawtrate/core";
import { useCallback, useEffect, useState } from "react";
import { marksUntilRead } from "../../../packages/ui/src/run-state.ts";
import { markSeen, seenAt, type SeenMap } from "../../../packages/ui/src/unread.ts";
import { unreadSeenOnPhone } from "./lists.ts";
import { gatewayOwnsUnread } from "./presentation/access.ts";
import { forgetFolded } from "./folded.ts";

/** Where the reads are kept on this device. */
export const READS_KEY = "clawtrate.reads";
/** Reads kept for each gateway, the latest first: as many tasks as a list holds. */
export const MAX_READS_PER_GATEWAY = 500;
/** The longest gateway identity or task key kept; a longer one isn't read here. */
export const MAX_READ_KEY_CHARS = 1_024;

/** Each gateway's reads, and when they were last used (this device's clock, read only to order). */
export type Reads = Record<string, { usedAt: number; seen: SeenMap }>;

/** A key and value store, as the phone's settings are. */
export type ReadsStore = { get(key: string): string | null; set(key: string, value: string): void };

const fits = (key: string) => key.length > 0 && key.length <= MAX_READ_KEY_CHARS;
const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** At most `MAX_READS_PER_GATEWAY`, the latest kept. */
function bounded(seen: SeenMap): SeenMap {
  const entries: [string, SeenMap[string]][] = [];
  for (const [key, read] of Object.entries(seen)) {
    if (!fits(key)) continue;
    if (isTime(read)) entries.push([key, read]);
    else if (isTime(read?.at) && isTime(read.marker))
      entries.push([key, { at: read.at, marker: read.marker }]);
  }
  if (entries.length <= MAX_READS_PER_GATEWAY) return Object.fromEntries(entries);
  entries.sort((a, b) => seenAt(b[1])! - seenAt(a[1])!);
  return Object.fromEntries(entries.slice(0, MAX_READS_PER_GATEWAY));
}

/** The reads kept on this device, read field by field: anything else in the value is left out. */
export function loadReads(store: ReadsStore, strict = false): Reads {
  let parsed: unknown;
  try {
    parsed = JSON.parse(store.get(READS_KEY) ?? "{}");
  } catch (error) {
    if (strict) throw error;
    return {};
  }
  if (!parsed || typeof parsed !== "object") return {};
  const reads: Reads = {};
  for (const [gatewayId, value] of Object.entries(parsed)) {
    const { usedAt, seen } = (value ?? {}) as { usedAt?: unknown; seen?: unknown };
    if (!fits(gatewayId) || !isTime(usedAt) || !seen || typeof seen !== "object") continue;
    reads[gatewayId] = { usedAt, seen: bounded(seen as SeenMap) };
  }
  return reads;
}

/** What this phone read on the gateway connected now: nothing before its identity is known. */
export function readsOn(reads: Reads, gatewayId: string | null): SeenMap {
  return (gatewayId !== null && reads[gatewayId]?.seen) || {};
}

/** The reads with this gateway's replaced by `seen`; unchanged when it is the same. */
export function withReads(
  reads: Reads,
  gatewayId: string | null,
  seen: SeenMap,
  now: number,
): Reads {
  if (gatewayId === null || !fits(gatewayId) || reads[gatewayId]?.seen === seen) return reads;
  if (!reads[gatewayId] && Object.keys(seen).length === 0) return reads;
  return { ...reads, [gatewayId]: { usedAt: now, seen: bounded(seen) } };
}

/** Whether this phone has read a task on a gateway, as kept on this device. */
export function hasRead(store: ReadsStore, gatewayId: string, key: string): boolean {
  return Object.hasOwn(readsOn(loadReads(store), gatewayId), key);
}

/**
 * A task the chat shows has been read on this gateway, as of its time now. Reading is a use of the
 * gateway, whatever it adds.
 */
export function readTask(reads: Reads, gatewayId: string | null, task: Task, now: number): Reads {
  const kept = gatewayId === null ? undefined : reads[gatewayId];
  const seen = markSeen(readsOn(reads, gatewayId), task);
  if (gatewayId !== null && kept?.seen === seen)
    return kept.usedAt < now ? { ...reads, [gatewayId]: { usedAt: now, seen } } : reads;
  return withReads(reads, gatewayId, seen, now);
}

/**
 * The time the lists pass quiet lines to (`unreadSeenOnPhone`), kept as a read, so it holds after
 * the chat is left and after a launch. Unchanged when they pass nothing. Passing isn't a use of the
 * gateway: its place among the gateways kept stays where it was.
 */
export function keepReached(reads: Reads, state: ClawtrateState): Reads {
  const gatewayId = state.connection.gatewayId;
  const kept = gatewayId === null ? undefined : reads[gatewayId];
  if (!kept || gatewayOwnsUnread(state.connection)) return reads;
  return withReads(reads, gatewayId, unreadSeenOnPhone(state, kept.seen), kept.usedAt);
}

/** The reads without one gateway's. */
export function withoutGateway<T>(reads: Record<string, T>, gatewayId: string): Record<string, T> {
  if (!Object.hasOwn(reads, gatewayId)) return reads;
  const { [gatewayId]: _gone, ...rest } = reads;
  return rest;
}

/** A gateway forgotten (Use another gateway): its reads go from this device and from the lists. */
export type ReadsForget = {
  forget(gatewayId: string): void;
  subscribe(listener: (gatewayId: string) => void): () => void;
};

export function createReadsForget(store: ReadsStore): ReadsForget {
  const listeners = new Set<(gatewayId: string) => void>();
  return {
    forget: (gatewayId) => {
      store.set(READS_KEY, JSON.stringify(withoutGateway(loadReads(store, true), gatewayId)));
      // The bots folded in the list beside a chat are kept in the same settings, by gateway.
      forgetFolded(store, gatewayId);
      for (const listener of listeners) listener(gatewayId);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** Keep the reads on this device. One that can't be kept still counts until the app quits. */
export function saveReads(store: ReadsStore, reads: Reads): void {
  try {
    store.set(READS_KEY, JSON.stringify(reads));
  } catch {
    // Not kept.
  }
}

/** The phone's reads for its lists, and `onRead` for the chat. */
export function usePhoneReads(state: ClawtrateState, store: ReadsStore, forgets?: ReadsForget) {
  const [reads, setReads] = useState<Reads>(() => loadReads(store));
  useEffect(
    () => forgets?.subscribe((gatewayId) => setReads((was) => withoutGateway(was, gatewayId))),
    [forgets],
  );
  const gatewayId = state.connection.gatewayId;
  const own = !gatewayOwnsUnread(state.connection);
  const onRead = useCallback(
    (task: Task) => {
      if (own || marksUntilRead(task))
        setReads((was) => readTask(was, gatewayId, task, Date.now()));
    },
    [gatewayId, own],
  );
  // As soon as the lists pass quiet lines, the time they pass to is a read too.
  const reached = keepReached(reads, state);
  if (reached !== reads) setReads(reached);
  useEffect(() => saveReads(store, reached), [store, reached]);
  return { seen: readsOn(reached, gatewayId), onRead };
}
