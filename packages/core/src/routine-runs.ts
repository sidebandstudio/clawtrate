// A routine's runs under their bot (#3011): each run's task stands under one row for its routine,
// told by the engine's record (`Task.routine`), never by a title. A gateway, and an engine from
// before it, name no routine: their tasks are listed one by one, as they were.

import type { Task } from "./types.ts";

/** When something other than a routine's run last happened in the task; null for never. */
export const activityOf = (task: Pick<Task, "activityAt" | "updatedAt">): number | null =>
  task.activityAt === undefined ? task.updatedAt : task.activityAt;

/** Listed under its routine's row. A run the person pinned stands with their pinned tasks. */
export const underRoutine = (task: Pick<Task, "routine" | "pinned">): boolean =>
  task.routine !== undefined && task.pinned !== true;

/** A routine's row: its runs still in the list, newest first. */
export type RoutineGroup = { id: string; name: string; deleted: boolean; runs: Task[] };

/** One row for each routine with a run among a bot's tasks, in the order of their latest runs. */
export function routinesUnder(tasks: readonly Task[]): RoutineGroup[] {
  const runs = tasks.filter(underRoutine).sort((a, b) => b.routine!.at - a.routine!.at);
  const rows = new Map<string, RoutineGroup>();
  for (const run of runs) {
    const { id, name, deleted } = run.routine!;
    const row = rows.get(id);
    if (row) row.runs.push(run);
    else rows.set(id, { id, name, deleted: deleted === true, runs: [run] });
  }
  return [...rows.values()];
}

const failed = (status: Task["status"]): boolean =>
  status === "failed" || status === "blocked" || status === "done-with-failures";

/**
 * The runs that failed before a later run of the same routine went well: each keeps its own mark,
 * and marks neither its routine's row nor its bot. A task of the person's is never among them, nor
 * a run they wrote in, whose failure can be their own message's.
 */
export function pastFailures(tasks: readonly Task[]): ReadonlySet<string> {
  const wentWell = new Map<string, number>();
  for (const { routine, status } of tasks)
    if (routine && status === "done")
      wentWell.set(routine.id, Math.max(routine.at, wentWell.get(routine.id) ?? 0));
  return new Set(
    tasks
      .filter(
        (task) =>
          task.routine &&
          failed(task.status) &&
          activityOf(task) === null &&
          task.routine.at < (wentWell.get(task.routine.id) ?? 0),
      )
      .map((task) => task.key),
  );
}
