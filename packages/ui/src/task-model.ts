// A task's own model and effort on the desktop (F-044, F-045): the change a person makes in the
// task's Details, the grey line it leaves in the conversation, and the effort each turn asked for.
// The gateway records neither the change nor a turn's effort (`sessions.patch` writes the session
// row only), so the line and the record are this device's own, kept for the app's life, by the
// gateway, connection target, task and session they belong to, each within its bound.

import {
  isFast,
  type FastMode,
  type GatewayStamp,
  type TaskModelPatch,
  type TaskModelTarget,
} from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { levelWord } from "./bots/words.ts";

/** How many changes the app keeps, the oldest giving way: as many as the iPhone keeps. */
export const MAX_MODEL_CHANGES = 128;
/** How many runs' requested efforts the app keeps, the oldest giving way. */
export const MAX_RUN_EFFORTS = 512;

export type ModelChange = {
  id: number;
  /** The order the person made it in, which the line keeps whenever its read came back. */
  made: number;
  target: TaskModelTarget;
  stamp: GatewayStamp;
  /** When the gateway took it: after the turn that was running when it was chosen. */
  at: number;
  /** The line's words. */
  text: string;
};

let changes: readonly ModelChange[] = [];
let made = 0;
/** Runs' requested efforts, by `runEffortKey`, in the order they were recorded. */
const runEfforts = new Map<string, string | null>();
let runEffortsVersion = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const notify = () => {
  for (const listener of listeners) listener();
};
const current = () => changes;

/** A place in the order changes are made: taken when the person chooses. */
export function nextMade(): number {
  return (made += 1);
}

/** Kept in the order the changes were made, not the order their reads came back. */
export function rememberModelChange(change: Omit<ModelChange, "id">): void {
  const id = Math.max(0, ...changes.map((kept) => kept.id)) + 1;
  changes = [...changes, { ...change, id }]
    .sort((a, b) => a.made - b.made)
    .slice(-MAX_MODEL_CHANGES);
  notify();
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

/** Where a run's record belongs: the gateway, the connection target, the task, its session, the run. */
export function runEffortKey(task: TaskModelTarget, stamp: GatewayStamp, runId: string): string {
  return JSON.stringify([stamp.gatewayId, stamp.target, task.key, task.sessionId, runId]);
}

/**
 * The effort a turn asked for, recorded once, when this app first sees the turn under way: the
 * task's own level then, or null for none of its own. Never recorded again, so a later change,
 * from this device or another, never relabels it.
 */
export function recordRunEffort(key: string, effort: string | null): void {
  if (runEfforts.has(key)) return;
  runEfforts.set(key, effort);
  while (runEfforts.size > MAX_RUN_EFFORTS) runEfforts.delete(runEfforts.keys().next().value!);
  runEffortsVersion += 1;
  notify();
}

/** A run's recorded effort: a level, null for none of the task's own, undefined if not recorded. */
export function recordedRunEffort(key: string): string | null | undefined {
  return runEfforts.has(key) ? runEfforts.get(key) : undefined;
}

/** Changes when a run's effort is recorded, so a view reads the records again. */
export function useRunEffortsVersion(): number {
  return useSyncExternalStore(subscribe, () => runEffortsVersion);
}

/** The grey line's words for a change a read of the task's row confirmed. */
export function modelChangeWords(
  patch: TaskModelPatch,
  botName: string,
  previousEffort: string | null,
  effort: string | null,
  /** A turn that was already waiting started before the change could be written. */
  overtaken = false,
  /** The task's fast mode as the read after the change shows it. */
  fast: FastMode | null = null,
): string {
  const next = overtaken
    ? " · a message already waiting ran first, so from the turn after it"
    : " · from the next turn";
  if (patch.fastMode !== undefined) return `Fast mode ${isFast(fast) ? "on" : "off"}${next}`;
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
