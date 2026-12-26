// When Run now is offered where a run of a routine is told of, on the Mac and on iPhone, and the
// chat the run it started is in. No React and no DOM: the iPhone app imports it too.
import type { ConnectionState, MissedRun, Routine, Task, Transcript } from "@clawtrate/core";

export function canManage(connection: ConnectionState): boolean {
  return connection.status === "connected" && connection.canManage;
}

export const running = (routine: Routine) =>
  routine.runningAt !== null || routine.lastTurn === "running";

/** The routine `routineId`, when it is there, may be run from here, and doesn't run now. */
export function runnable(
  routineId: string,
  routines: readonly Routine[],
  connection: ConnectionState,
): Routine | null {
  const routine = routines.find((each) => each.id === routineId);
  if (!routine || routine.cantReword || !canManage(connection)) return null;
  return running(routine) ? null : routine;
}

/** The routine a failed run that began at `at` offers to run: until it has run since. */
export function failedRunOffer(
  routineId: string,
  at: number,
  routines: readonly Routine[],
  connection: ConnectionState,
): Routine | null {
  const routine = runnable(routineId, routines, connection);
  // A run skipped since did nothing the failed one was for.
  const ranSince = routine?.lastStatus !== "skipped" && (routine?.lastRunAt ?? 0) > at;
  return ranSince ? null : routine;
}

/** The routine `line` offers to run, or null: gone, another person's, run since, or a later line. */
export function runsMissed(
  line: MissedRun,
  { taskKey, items }: { taskKey: string; items: Transcript["items"] },
  routines: readonly Routine[],
  /** Its bot's chats. */
  tasks: readonly Task[],
  connection: ConnectionState,
): Routine | null {
  const routine = runnable(line.routineId, routines, connection);
  // Its last run is still one of those, of either kind: a run skipped for a used-up plan after a
  // missed one leaves no line of its own. Not one skipped at a limit after it ran.
  if (routine?.lastStatus !== "skipped") return null;
  if (routine.lastSkip !== "missed" && routine.lastSkip !== "plan-out") return null;
  const newest = items.findLast((item) => item.missedRun?.routineId === line.routineId);
  if (newest?.missedRun !== line) return null;
  // A chat one of its later runs made holds the later line, if that was missed too.
  const later = tasks.some(
    ({ key, routine: made }) =>
      key !== taskKey && made?.id === line.routineId && made.at > (line.dueAt ?? 0),
  );
  return later ? null : routine;
}

/** The chat of a run Run now started: the routine's own, or one of its bot's `chats` not there before. */
export function startedChat(
  routine: Routine,
  chats: readonly Task[],
  before: ReadonlySet<string>,
): string | undefined {
  return (
    routine.sharedSessionKey ??
    chats.find((each) => each.routine?.id === routine.id && !before.has(each.key))?.key
  );
}
