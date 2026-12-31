import type { ClawtrateState, Routine, RoutineRun, RoutineRuns } from "@clawtrate/core";
import { useState } from "react";
import { runKey } from "./schedule.ts";

/** A miss has no start time. Its slot belongs to that run, even after a schedule edit. */
export function runTime(
  { skip, dueAt, runAt }: Pick<RoutineRun, "skip" | "dueAt" | "runAt">,
  format: (at: number) => string,
) {
  if (skip !== "missed") return { at: runAt, text: format(runAt) };
  return dueAt === undefined
    ? { at: runAt, text: `noticed ${format(runAt)}` }
    : { at: dueAt, text: `due ${format(dueAt)}` };
}

export const runRevision = (each: Routine) =>
  `${each.id}:${each.lastRunAt}:${each.lastTurn}:${each.waitsOn}:${each.runsToCome}:${each.runningAt}:${each.waitingSessionKey}`;

export function runTask(
  state: Pick<ClawtrateState, "bots" | "tasksByBot" | "discovery">,
  run: RoutineRun,
) {
  if (!run.sessionKey || state.discovery.status !== "ready") return undefined;
  for (const bot of state.bots) {
    const task = state.tasksByBot[bot.id]?.find((task) => task.key === run.sessionKey);
    if (task) return task;
  }
  return undefined;
}

export const TURN_ENDED: ReadonlySet<string> = new Set(["done", "failed", "stopped"]);

// A skipped run hides the previous turn from the routine. Its task still tells us
// when to ask for the outcome. Keep the rows visible and ask only once per run.
export function useRunRefresh(
  state: ClawtrateState | undefined,
  readKey: string | null,
  history: RoutineRuns | null,
  retry: () => void,
) {
  const [refresh, setRefresh] = useState<{
    on: string;
    history: RoutineRuns;
    runs: ReadonlySet<string>;
  } | null>(null);
  if (state && readKey && history) {
    for (const run of history.runs) {
      if (run.turn !== "running") continue;
      const task = runTask(state, run);
      if (!task || !TURN_ENDED.has(task.status)) continue;
      const key = runKey(run.jobId, run.runId, run.runAt);
      if (refresh?.runs.has(key)) continue;
      setRefresh({ on: readKey, history, runs: new Set(refresh?.runs).add(key) });
      retry();
      break;
    }
  }
  return refresh?.on === readKey ? refresh.history : null;
}
