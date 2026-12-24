// Run now on the line of a routine's missed run, in its chat: what Run now in Routines does, said
// under the line in the same words, with the way to the chat its run is in. It stands on the line
// of the routine's latest missed run alone, until the routine has run since, and only for who may
// run it.
import type { ConnectionState, MissedRun, Routine, Task, Transcript } from "@clawtrate/core";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useClawtrateState } from "../bridge.tsx";
import { useCardEnv } from "../cards/context.tsx";
import { shownStamp } from "../stamp.ts";
import { canManage, RunAtLimit, RunNoteLine, useRoutineActions } from "./Actions.tsx";

const NO_TASKS: readonly Task[] = [];

const stillMissed = (routine: Routine) =>
  routine.lastStatus === "skipped" && routine.lastSkip === "missed";
const running = (routine: Routine) => routine.runningAt !== null || routine.lastTurn === "running";

/** The routine `line` offers to run, or null: gone, another person's, run since, or a later line. */
export function runsMissed(
  line: MissedRun,
  { taskKey, items }: { taskKey: string; items: Transcript["items"] },
  routines: readonly Routine[],
  /** Its bot's chats. */
  tasks: readonly Task[],
  connection: ConnectionState,
): Routine | null {
  const routine = routines.find((each) => each.id === line.routineId);
  if (!routine || routine.cantReword || !canManage(connection)) return null;
  // Its last run is still a missed one: not one skipped at a limit after it ran, nor one that runs.
  if (!stillMissed(routine) || running(routine)) return null;
  const newest = items.findLast((item) => item.missedRun?.routineId === line.routineId);
  if (newest?.missedRun !== line) return null;
  // A chat one of its later runs made holds the later line, if that was missed too.
  const later = tasks.some(
    ({ key, routine: made }) =>
      key !== taskKey && made?.id === line.routineId && made.at > (line.dueAt ?? 0),
  );
  return later ? null : routine;
}

/** A run its press started, as Routines says it, with the chat it is in when that isn't this one. */
function StartedRun({ routine, chat }: { routine: Routine; chat: string | undefined }) {
  const { openTask, taskKey } = useCardEnv();
  const said = running(routine) ? "Running" : stillMissed(routine) ? "Queued" : null;
  const elsewhere = openTask && chat !== undefined && chat !== taskKey;
  if (!said && !elsewhere) return null;
  return (
    <p className="r-hint r-run-note" data-testid="missed-run-started">
      {said && `${said} ${routine.name}`}
      {elsewhere && (
        <button
          type="button"
          className="button engine-line-run"
          data-size="sm"
          aria-label={`Open chat: ${routine.name}`}
          onClick={() => openTask(routine.botId, chat)}
        >
          Open chat
        </button>
      )}
    </p>
  );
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
  const { routines, tasksByBot, connection } = useClawtrateState();
  const { transcript, taskKey, connected } = useCardEnv();
  const hook = useRoutineActions(
    announce,
    routines.routines,
    routines.listedOn,
    shownStamp(connection),
  );
  const held = routines.routines.find((each) => each.id === line.routineId);
  const tasks = (held && tasksByBot[held.botId]) ?? NO_TASKS;
  const routine = runsMissed(
    line,
    { taskKey, items: transcript.items },
    routines.routines,
    tasks,
    connection,
  );
  // Once a press started a run: the bot's chats from before it, so the run's own is the new one.
  const [started, setStarted] = useState<ReadonlySet<string> | null>(null);
  const actions = {
    ...hook,
    runNow: async (each: Routine, pastWeek?: boolean) => {
      const before = new Set(tasks.map(({ key }) => key));
      const ran = await hook.runNow(each, pastWeek);
      if (ran) setStarted(before);
      return ran;
    },
  };
  const note = actions.runs[line.routineId];
  const run = routine?.enabled ? "Run now" : "Run once now";
  // The button goes as the routine runs: what is said under the line takes the focus from the press.
  const under = useRef<HTMLDivElement>(null);
  const presses = useRef(0);
  const focused = useRef(0);
  useLayoutEffect(() => {
    if (presses.current === focused.current || !under.current) return;
    focused.current = presses.current;
    under.current.focus({ preventScroll: true });
  });
  return (
    <>
      <p className="event-line engine-line" data-side="center" data-testid="engine-line">
        {children}
        {routine && !started && (
          <button
            type="button"
            className="button engine-line-run"
            data-size="sm"
            aria-label={`${run}: ${routine.name}`}
            disabled={!connected || note?.status === "starting"}
            onClick={() => {
              presses.current += 1;
              void actions.runNow(routine);
            }}
          >
            {run}
          </button>
        )}
      </p>
      {held && (note || started) && (
        <div className="engine-line-note" ref={under} tabIndex={-1} data-testid="missed-run-note">
          <RunNoteLine note={note} paused={!held.enabled} />
          <RunAtLimit routine={held} actions={actions} />
          {started && !note && (
            <StartedRun
              routine={held}
              chat={
                held.sharedSessionKey ??
                tasks.find((each) => each.routine?.id === held.id && !started.has(each.key))?.key
              }
            />
          )}
        </div>
      )}
    </>
  );
}
