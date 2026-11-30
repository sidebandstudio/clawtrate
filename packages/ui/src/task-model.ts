// A task's own model and effort on the desktop (F-044, F-045): the change a person makes in the
// task's Details, the grey line it leaves in the conversation, and the effort each turn asked for.
// The gateway records neither the change nor a turn's effort (`sessions.patch` writes the session
// row only), so the line and the record are this device's own, kept for the app's life, by the
// gateway, target, task and session they were made on, at most `MAX_MODEL_CHANGES`.

import { type GatewayStamp, type TaskModelPatch, type TaskModelTarget } from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { levelWord } from "./bots/words.ts";

/** How many changes the app keeps, the oldest giving way: as many as the iPhone keeps. */
export const MAX_MODEL_CHANGES = 128;

export type ModelChange = {
  id: number;
  target: TaskModelTarget;
  stamp: GatewayStamp;
  /** When the gateway took it: after the turn that was running when it was chosen. */
  at: number;
  /** The line's words. */
  text: string;
  /** The task's own effort before it, and after it as read back (null: none of its own). */
  previousEffort: string | null;
  effort: string | null;
};

let changes: readonly ModelChange[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const current = () => changes;

export function rememberModelChange(change: Omit<ModelChange, "id">): void {
  changes = [
    ...changes.slice(-(MAX_MODEL_CHANGES - 1)),
    { ...change, id: (changes.at(-1)?.id ?? 0) + 1 },
  ];
  for (const listener of listeners) listener();
}

/** The changes made on this gateway and target, to this task in this session, oldest first. */
export function changesHere(
  all: readonly ModelChange[],
  task: TaskModelTarget,
  stamp: GatewayStamp,
): ModelChange[] {
  return all.filter(
    (change) =>
      change.target.key === task.key &&
      change.target.botId === task.botId &&
      change.target.sessionId === task.sessionId &&
      change.stamp.target === stamp.target &&
      change.stamp.gatewayId !== null &&
      change.stamp.gatewayId === stamp.gatewayId,
  );
}

export function useModelChanges(): readonly ModelChange[] {
  return useSyncExternalStore(subscribe, current);
}

/**
 * The effort a turn asked for: the task's own level when the turn started. A change made after it
 * started gives the level before it; one made before, the level it left; with none made here, the
 * task's level now. Null when the task asked for none of its own.
 */
export function requestedEffort(
  made: readonly ModelChange[],
  startedAt: number | null,
  now: string | null,
): string | null {
  if (made.length === 0) return now;
  if (startedAt === null) return null;
  const next = made.find((change) => startedAt < change.at);
  if (next) return next.previousEffort;
  return made.at(-1)!.effort;
}

/** The grey line's words for a change the gateway took. */
export function modelChangeWords(
  patch: TaskModelPatch,
  botName: string,
  previousEffort: string | null,
  effort: string | null,
): string {
  const next = " · from the next turn";
  if (patch.model === null) return `Back to ${botName}'s own model and effort${next}`;
  const effortWord = effort ? levelWord(effort) : `${botName}'s own`;
  if (patch.model !== undefined) {
    const followed = patch.thinkingLevel !== undefined || effort !== previousEffort;
    return `Model changed to ${patch.model}${followed ? `, effort to ${effortWord}` : ""}${next}`;
  }
  return `Effort changed to ${effortWord}${next}`;
}

/** The changes kept now (for tests). */
export const keptModelChanges = current;
