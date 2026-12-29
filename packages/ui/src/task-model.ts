// A task's own model and effort on the desktop (F-044, F-045): the change a person makes in the
// task's Details, the grey line it leaves in the conversation, and the effort each turn asked for.
// The gateway records neither the change nor a turn's effort (`sessions.patch` writes the session
// row only), so the line and the record are this device's own, kept for the app's life, by the
// gateway, connection target, task and session they belong to, each within its bound.

import {
  fastModeStateWords,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type FastMode,
  type GatewayStamp,
  type ReadStamp,
  type Task,
  type TaskModelPatch,
  type TaskModelTarget,
} from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { EFFORT_LABEL, levelWord } from "./bots/words.ts";

/** The words when the gateway's answer, or a read after it, doesn't show the change. */
export const UNCONFIRMED = "Couldn't confirm the change. Showing what the gateway has.";
/** The same on the engine, the machine named. */
export const unconfirmed = (on?: string) =>
  on === undefined ? UNCONFIRMED : `Couldn't confirm the change. Showing what ${on} has.`;

/** A pane's read stamp: the gateway, the connection's target, and the hello it was read on. */
export type PaneRead = GatewayStamp & { connectedAt: number | null };

/**
 * Where the task's row on screen was read, when that is the live connection: the gateway that
 * named itself, the connection's target and its hello. Null while the rows on screen are kept
 * from before (after a reconnect, until the new list arrives), so nothing is offered then.
 */
export function liveRead(
  read: ReadStamp | null,
  connection: Pick<ConnectionState, "status" | "gatewayId" | "target" | "connectedAt">,
): PaneRead | null {
  if (connection.status !== "connected" || read === null || read.gatewayId === null) return null;
  if (
    read.gatewayId !== connection.gatewayId ||
    read.target !== connection.target ||
    read.connectedAt !== connection.connectedAt
  )
    return null;
  return { gatewayId: read.gatewayId, target: read.target, connectedAt: read.connectedAt };
}

/** How long a save waits for a read of the row that shows its change, after the gateway took it. */
const SNAPSHOT_WAIT_MS = 3_000;

/** Whether a row, of the change's own task and session, shows what a patch set. */
export function shows(
  row: Task | undefined,
  patch: TaskModelPatch,
  target?: TaskModelTarget,
): boolean {
  if (!row) return false;
  if (target && (row.key !== target.key || (row.sessionId ?? null) !== target.sessionId))
    return false;
  if (patch.model !== undefined && (row.modelOverride ?? null) !== patch.model) return false;
  if (patch.thinkingLevel !== undefined && (row.effort ?? null) !== patch.thinkingLevel)
    return false;
  if (patch.fastMode !== undefined && (row.fast?.own ?? null) !== patch.fastMode) return false;
  return true;
}

/**
 * The task's row once a read shows the change (the answer to the command can come before the
 * snapshot that follows it): a row of the same task and session, in rows read on the connection
 * the change was made on. Undefined when none comes within the wait: the change is then not
 * confirmed, and nothing is said of it.
 */
export function rowAfter(
  bridge: Pick<ClawtrateBridge, "getState" | "subscribe">,
  target: TaskModelTarget,
  patch: TaskModelPatch,
  read: PaneRead,
  waitMs = SNAPSHOT_WAIT_MS,
): Promise<Task | undefined> {
  const find = (state: ClawtrateState) => {
    const here = liveRead(state.discovery.tasksRead, state.connection);
    // Rows read on the connection the change was made on, never a later one.
    if (
      here?.gatewayId !== read.gatewayId ||
      here.target !== read.target ||
      here.connectedAt !== read.connectedAt
    )
      return undefined;
    const row = state.tasksByBot[target.botId]?.find((each) => each.key === target.key);
    return shows(row, patch, target) ? row : undefined;
  };
  return new Promise((resolve) => {
    let done = false;
    let unsubscribe = () => {};
    const finish = (row: Task | undefined) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(row);
    };
    const timer = setTimeout(() => finish(undefined), waitMs);
    const now = find(bridge.getState());
    if (now) return finish(now);
    unsubscribe = bridge.subscribe((state) => {
      const row = find(state);
      if (row) finish(row);
    });
  });
}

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

/** Takes from `waiting` the changes made by `until`, in their order; one still ahead holds back none. */
export function changesDue<Change extends { at: number }>(
  waiting: Change[],
  until: number,
): Change[] {
  const due = waiting.filter((change) => change.at <= until);
  if (due.length > 0) waiting.splice(0, Infinity, ...waiting.filter((change) => change.at > until));
  return due;
}

/**
 * Just after the last the engine said of the task, in its time: where the line of a change that
 * didn't go through stands. This device's clock may be off.
 */
export function afterLast(
  state: Pick<ClawtrateState, "tasksByBot" | "transcripts">,
  target: Pick<TaskModelTarget, "key" | "botId">,
): number {
  const row = state.tasksByBot[target.botId]?.find((each) => each.key === target.key);
  const last = state.transcripts[target.key]?.items.findLast((item) => item.timestamp !== null);
  return Math.max(row?.updatedAt ?? 0, last?.timestamp ?? 0) + 1;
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
  if (patch.fastMode !== undefined) return `${fastModeStateWords(fast)}${next}`;
  if (patch.model === null && patch.thinkingLevel)
    return `Back to ${botName}'s own model · ${EFFORT_LABEL} changed to ${levelWord(patch.thinkingLevel)}${next}`;
  // The bot's model alone, its effort kept (the engine's model menu), or both ("Use its own").
  if (patch.model === null)
    return `Back to ${botName}'s own model${patch.thinkingLevel === null ? " and how hard it thinks" : ""}${next}`;
  const effortWord = effort ? levelWord(effort) : `${botName}'s own`;
  if (patch.model !== undefined) {
    const followed = patch.thinkingLevel !== undefined || effort !== previousEffort;
    return `Model changed to ${patch.model}${followed ? `, how hard it thinks to ${effortWord}` : ""}${next}`;
  }
  return `${EFFORT_LABEL} changed to ${effortWord}${next}`;
}

/** Whether a change's answer never came, or no read after it showed it: nobody knows if it took. */
export const unsure = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === "OutcomeUnknownError" || /didn't confirm|^Couldn't confirm/.test(error.message));

/**
 * The grey line of a change that didn't go through, for a person who has left the place it was made
 * in: the chat's messages go on under the old model, so the chat says it. `reason` is the refusal's
 * words as they may be shown.
 */
export function modelChangeFailed(patch: TaskModelPatch, error: unknown, reason: string): string {
  const what =
    patch.fastMode !== undefined
      ? "fast mode"
      : patch.model !== undefined
        ? "the model"
        : "how hard it thinks";
  return unsure(error)
    ? `Couldn't confirm the change to ${what}`
    : `Couldn't change ${what}: ${reason}`;
}

/** The changes kept now (for tests). */
export const keptModelChanges = current;
