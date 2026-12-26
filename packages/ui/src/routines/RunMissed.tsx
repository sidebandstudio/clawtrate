// Run now on the line of a routine's missed run, or of one its bot's plan was used up for, in its
// chat (`RunNow.tsx`). It stands on the newest of those lines alone, until the routine has run
// since, and only for who may run it.
import type { MissedRun } from "@clawtrate/core";
import type { ReactNode } from "react";
import { useCardEnv } from "../cards/context.tsx";
import { RunNow } from "./RunNow.tsx";
import { runsMissed } from "./runnable.ts";

export { runsMissed } from "./runnable.ts";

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
