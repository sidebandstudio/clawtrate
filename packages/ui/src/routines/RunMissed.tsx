// Run now on the line of a routine's missed run, or of one its bot's plan was used up for, in its
// chat (`RunNow.tsx`). It stands on the newest of those lines alone, until the routine has run
// since, and only for who may run it.
import type { ConnectionState, MissedRun, Routine, Task, Transcript } from "@clawtrate/core";
import type { ReactNode } from "react";
import { useCardEnv } from "../cards/context.tsx";
import { RunNow } from "./RunNow.tsx";
import { runnable } from "./runnable.ts";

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

export function RunMissed({
  line,
  announce,
  children,
}: {
  line: MissedRun;
  announce: (text: string) => void;
  /** The line's words. */
  children: ReactNode;
}) {
  const { transcript, taskKey, connected, openTask } = useCardEnv();
  return (
    <RunNow
      routineId={line.routineId}
      offers={(routines, connection, tasks) =>
        runsMissed(line, { taskKey, items: transcript.items }, routines, tasks, connection)
      }
      announce={announce}
      taskKey={taskKey}
      connected={connected}
      onOpenTask={openTask ?? undefined}
      look="line"
    >
      {({ button, under }) => (
        <>
          <p className="event-line engine-line" data-side="center" data-testid="engine-line">
            {children}
            {button}
          </p>
          {under}
        </>
      )}
    </RunNow>
  );
}
