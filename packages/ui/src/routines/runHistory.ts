import type { ClawtrateState, RoutineRun, RoutineRuns } from "@clawtrate/core";
import { useState } from "react";
import { runKey } from "./schedule.ts";

export function runTask(state: ClawtrateState, run: RoutineRun) {
  if (!run.sessionKey || state.discovery.status !== "ready") return undefined;
  for (const bot of state.bots) {
    const task = state.tasksByBot[bot.id]?.find((task) => task.key === run.sessionKey);
    if (task) return task;
  }
  return undefined;
}

const TURN_ENDED: ReadonlySet<string> = new Set(["done", "failed", "stopped"]);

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
