// Run now where a run of a routine is told of: what Run now in Routines does, and under it, in the
// same words, how that went, with the way to the chat the new run is in. Who shows it says when it
// is offered: on a missed run's line (`RunMissed.tsx`), and on a failed run (`failedRunOffer`).
import type { ConnectionState, Routine, Task } from "@clawtrate/core";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useNowUntil } from "../bots/UsedUp.tsx";
import { useClawtrateState } from "../bridge.tsx";
import { shownStamp } from "../stamp.ts";
import { canManage, RunAtLimit, RunNoteLine, useRoutineActions } from "./Actions.tsx";

const NO_TASKS: readonly Task[] = [];

const running = (routine: Routine) => routine.runningAt !== null || routine.lastTurn === "running";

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

/** Before its press: the bot's chats, so the run's own is the new one, and the routine as it was. */
type Started = { chats: ReadonlySet<string>; last: Routine };

/** A run its press started, as Routines says it, with the chat it is in when that isn't this one. */
function StartedRun({
  routine,
  started,
  chat,
  onOpen,
}: {
  routine: Routine;
  started: Started;
  chat: string | undefined;
  onOpen: ((botId: string, key: string) => void) | undefined;
}) {
  const said = running(routine)
    ? "Running"
    : routine.lastRunAt === started.last.lastRunAt && routine.lastStatus === started.last.lastStatus
      ? "Queued"
      : null;
  const elsewhere = onOpen && chat !== undefined;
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
          onClick={() => onOpen(routine.botId, chat)}
        >
          Open chat
        </button>
      )}
    </p>
  );
}

/**
 * The button, null while it isn't offered, the same one where it isn't its card's first choice,
 * and what is said of its press, null before one.
 */
export type RunNowParts = { button: ReactNode; plain: ReactNode; under: ReactNode };

export function RunNow({
  routineId,
  offers,
  announce,
  taskKey,
  connected,
  onOpenTask,
  look,
  children,
}: {
  routineId: string;
  /** The routine this place offers to run now, or null. */
  offers: (
    routines: readonly Routine[],
    connection: ConnectionState,
    /** The routine's bot's chats. */
    tasks: readonly Task[],
  ) => Routine | null;
  announce: (text: string) => void;
  /** The chat this stands in, or is about: it isn't offered to be opened. */
  taskKey: string | null;
  connected: boolean;
  onOpenTask: ((botId: string, key: string) => void) | undefined;
  /** At the end of a line, or a card's first button. */
  look: "line" | "primary" | "plain";
  children: (parts: RunNowParts) => ReactNode;
}) {
  const { routines, tasksByBot, connection, accounts, bots } = useClawtrateState();
  const hook = useRoutineActions(
    announce,
    routines.routines,
    routines.listedOn,
    shownStamp(connection),
  );
  const held = routines.routines.find((each) => each.id === routineId);
  const tasks = (held && tasksByBot[held.botId]) ?? NO_TASKS;
  // While the engine skips its bot's routines for a used-up plan, a run would only fail: the reset
  // brings the button. The plan of a bot that works on another computer is that computer's.
  const elsewhere = bots.find((each) => each.id === held?.botId)?.worksOn !== undefined;
  const binding = elsewhere
    ? undefined
    : accounts.bindings.find((each) => each.botId === held?.botId);
  const out = accounts.accounts.find((each) => each.id === binding?.account)?.out;
  const until = out?.skips ? out.until : null;
  const usedUp = useNowUntil([until]) < (until ?? 0);
  const routine = usedUp ? null : offers(routines.routines, connection, tasks);
  const [started, setStarted] = useState<Started | null>(null);
  const actions = {
    ...hook,
    runNow: async (each: Routine, pastWeek?: boolean) => {
      const before = { chats: new Set(tasks.map(({ key }) => key)), last: each };
      const ran = await hook.runNow(each, pastWeek);
      if (ran) setStarted(before);
      return ran;
    },
  };
  const note = actions.runs[routineId];
  const run = routine?.enabled ? "Run now" : "Run once now";
  // The button goes as the routine runs: what is said under it takes the focus from the press.
  const under = useRef<HTMLDivElement>(null);
  const presses = useRef(0);
  const focused = useRef(0);
  useLayoutEffect(() => {
    if (presses.current === focused.current || !under.current) return;
    focused.current = presses.current;
    under.current.focus({ preventScroll: true });
  });
  const chat =
    started &&
    held &&
    (held.sharedSessionKey ??
      tasks.find((each) => each.routine?.id === held.id && !started.chats.has(each.key))?.key);
  const button = (primary: boolean) =>
    routine &&
    !started && (
      <button
        type="button"
        className={look === "line" ? "button engine-line-run" : "button"}
        data-size="sm"
        data-variant={primary ? "primary" : undefined}
        aria-label={`${run}: ${routine.name}`}
        disabled={!connected || note?.status === "starting"}
        onClick={() => {
          presses.current += 1;
          void actions.runNow(routine);
        }}
      >
        {run}
      </button>
    );
  return children({
    button: button(look === "primary"),
    plain: button(false),
    under: held && (note || started) && (
      <div
        className="engine-line-note"
        data-look={look === "line" ? undefined : "card"}
        ref={under}
        tabIndex={-1}
        data-testid="missed-run-note"
      >
        <RunNoteLine note={note} paused={!held.enabled} />
        <RunAtLimit routine={held} actions={actions} />
        {started && !note && (
          <StartedRun
            routine={held}
            started={started}
            chat={chat === null || chat === taskKey ? undefined : chat}
            onOpen={onOpenTask}
          />
        )}
      </div>
    ),
  });
}
