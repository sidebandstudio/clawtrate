// Run now where a run of a routine is told of: what Run now in Routines does, and under it, in the
// same words, how that went, with the way to the chat the new run is in. Who shows it says when it
// is offered: on a missed run's line (`RunMissed.tsx`), and on a failed run (`failedRunOffer` in
// `runnable.ts`).
import { SignInButton } from "../setup/SignInButton.tsx";
import type { ConnectionState, Routine, RoutineRun, RoutineRuns, Task } from "@clawtrate/core";
import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useNowUntil } from "../bots/UsedUp.tsx";
import { awayWait } from "../bots/works-on-words.ts";
import { useClawtrateState } from "../bridge.tsx";
import { shownStamp } from "../stamp.ts";
import { RunAtLimit, RunNoteLine, useRoutineActions } from "./Actions.tsx";
import type { Read } from "./read.ts";
import { CHANGED_SINCE } from "./refusals.ts";
import { running } from "./runnable.ts";
import { RunReviewCard, useRunReview } from "./RunReview.tsx";
import { runFailure } from "./run-reason.ts";
import { runOutcome } from "./schedule.ts";
import { WaitingChat } from "./WaitingChat.tsx";
import { isOver, newRunWords, RUN_CHATS } from "./words.ts";

const NO_TASKS: readonly Task[] = [];

/**
 * The run its press started: its id and its chat, where the engine named them, and the routine as it
 * was before.
 */
type Started = { runId: string | null; chat: string | undefined; last: Routine };

/**
 * What a press redrew can stand where the press was: a double click's second is no press of it. A
 * held key never is one (`held-keys.ts`), and the keyboard is moved off the button by its press.
 */
const firstClickOnly = (event: MouseEvent) => {
  if (event.detail <= 1) return;
  event.preventDefault();
  event.stopPropagation();
};

/** Whether the record says how the run ended. */
const ended = (run: RoutineRun) =>
  run.status !== "ok" || (run.turn !== undefined && run.turn !== "running");

/**
 * What the record says of the run `runId`, in the words its row in Runs has, and announced once it
 * ends or waits for the person. Null without that very run's record: another run's is never told as
 * its own. An ending, once read, stays; anything else is told only while its next read is on its way.
 * `helper`: the chat of the bot it asked, while that is what waits for the person.
 */
function useNewRun(
  runs: Read<RoutineRuns> | undefined,
  started: Started | null,
  announce: (text: string) => void,
): { words: string; signIn: string | undefined; helper: string | undefined } | null {
  const { connection, workMachines, accounts } = useClawtrateState();
  const runId = started?.runId ?? null;
  const [last, setLast] = useState<RoutineRun | null>(null);
  const found =
    runId !== null && runs?.status === "ready"
      ? runs.value.runs.find((each) => each.runId === runId)
      : undefined;
  if (found && found !== last) setLast(found);
  const run = found ?? (last && (ended(last) || runs?.status === "loading") ? last : null);
  const words =
    run &&
    newRunWords(
      run.waiting
        ? "Waiting for you"
        : runOutcome(
            run,
            true,
            awayWait(workMachines, run),
            undefined,
            runFailure(
              run,
              connection,
              workMachines,
              started ? { accounts, botId: started.last.botId, workMachines } : undefined,
            )?.reason,
          ).text,
    );
  const told = run && (run.waiting || ended(run)) ? words : null;
  useEffect(() => {
    if (told !== null) announce(told);
  }, [told, announce]);
  return words === null
    ? null
    : { words, signIn: run?.signIn, helper: run?.waiting ? run.waitingSessionKey : undefined };
}

/**
 * A run its press started, as Routines says it, with the chat it is in when that isn't this one, or
 * the one of its helper's that waits for the person, wherever the run is.
 */
function StartedRun({
  routine,
  started,
  recorded,
  chat,
  onPage,
  onOpen,
}: {
  routine: Routine;
  started: Started;
  /** What that run's own record says of it (`useNewRun`). */
  recorded: ReturnType<typeof useNewRun>;
  chat: string | undefined;
  /** On the failed run's page, which has the way to that run's chat too: each says whose it is. */
  onPage: boolean;
  onOpen: ((botId: string, key: string) => void) | undefined;
}) {
  const wait = awayWait(useClawtrateState().workMachines, routine);
  const now = running(routine)
    ? (wait ?? `Running ${routine.name}`)
    : routine.lastRunAt === started.last.lastRunAt && routine.lastStatus === started.last.lastStatus
      ? `Queued ${routine.name}`
      : null;
  const said = recorded?.words ?? now;
  const elsewhere = onOpen && chat !== undefined;
  if (!said && !elsewhere) return null;
  return (
    <p
      className={onPage ? "r-hint r-run-note b-actions" : "r-hint r-run-note"}
      data-testid="missed-run-started"
    >
      {said}
      {recorded?.signIn && <SignInButton subscription={recorded.signIn} />}
      {onOpen && recorded?.helper ? (
        <WaitingChat botId={null} taskKey={recorded.helper} onOpenTask={onOpen} />
      ) : elsewhere ? (
        <button
          type="button"
          className={onPage ? "button" : "button engine-line-run"}
          data-size="sm"
          aria-label={onPage ? undefined : `Open chat: ${routine.name}`}
          onClick={() => onOpen(routine.botId, chat)}
        >
          {onPage ? RUN_CHATS.started : "Open chat"}
        </button>
      ) : null}
    </p>
  );
}

/**
 * The button, null while it isn't offered, the same one where it isn't its card's first choice,
 * and what is said of its press, null before one. At the end of a line, `review` is what the
 * routine says now with the button under it, and the other two are null.
 */
export type RunNowParts = {
  button: ReactNode;
  plain: ReactNode;
  review: ReactNode;
  under: ReactNode;
};

export function RunNow({
  routineId,
  offers,
  announce,
  taskKey,
  connected,
  onOpenTask,
  look,
  runs,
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
  /** At the end of a line, a card's first button, or on a failed run's page. */
  look: "line" | "primary" | "plain";
  /** The routine's runs as this place reads them, to say how the new one went. */
  runs?: Read<RoutineRuns>;
  children: (parts: RunNowParts) => ReactNode;
}) {
  const { routines, tasksByBot, connection, accounts, bots } = useClawtrateState();
  // On a line, the routine as it is now is shown first, and nothing but that runs (`RunReview.tsx`).
  const reviews = look === "line";
  const shown = shownStamp(connection);
  const hook = useRoutineActions(announce, routines.routines, routines.listedOn, shown);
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
  const now = useNowUntil([until]);
  const usedUp = now < (until ?? 0);
  const routine = usedUp ? null : offers(routines.routines, connection, tasks);
  const [started, setStarted] = useState<Started | null>(null);
  const [review, readAgain] = useRunReview(
    reviews && !started && connection.canOperate && !connection.onlyReads ? routine : null,
    connected,
    connection,
    routines.listedOn,
    (fresh) => offers([fresh], connection, tasks) !== null,
  );
  const note = hook.runs[routineId];
  const fresh = review?.status === "ready" ? review : null;
  // The guard its last press sent, and whether that press is on its way or has started a run.
  const [pressed, setPressed] = useState<string | null>(null);
  const sending = useRef(false);
  // The guard of the instruction the person has before them: the first one read, then only one they
  // asked to see. A press uses it up, so nothing runs after it that wasn't reviewed again.
  const [seen, setSeen] = useState<string | null>(null);
  if (seen === null && fresh) setSeen(fresh.runGuard);
  const open =
    fresh?.runGuard === seen || (note?.status === "starting" && fresh?.runGuard === pressed);
  const ready = open ? fresh : null;
  const actions = {
    ...hook,
    runNow: async (each: Routine, pastWeek?: boolean) => {
      if (reviews) {
        if (!ready || sending.current) return null;
        sending.current = true;
        setPressed(ready.runGuard);
        setSeen("");
      }
      const ran = await hook.runNow(each, pastWeek, ready?.runGuard);
      if (ran) setStarted({ runId: ran.runId, chat: ran.sessionKey, last: each });
      else if (reviews) {
        // Nothing runs by itself: what it says now is read, for the person to review.
        sending.current = false;
        readAgain();
      }
      return ran;
    },
  };
  const recorded = useNewRun(runs, started, announce);
  const run = (ready?.routine ?? routine)?.enabled ? "Run now" : "Run once now";
  // The button goes as the routine runs: what is said under it takes the focus from the press.
  const under = useRef<HTMLDivElement>(null);
  const presses = useRef(0);
  const focused = useRef(0);
  useLayoutEffect(() => {
    if (presses.current === focused.current || !under.current) return;
    focused.current = presses.current;
    under.current.focus({ preventScroll: true });
  });
  // Only while it is listed: not before the list has it, nor once it is settled, deleted or closed
  // to this person.
  const chat = tasks.find(({ key }) => key === started?.chat && key !== taskKey)?.key;
  const button = (primary: boolean, offered: Routine | null) =>
    offered &&
    !started && (
      <button
        // Another review's button is another button: a press begun on the last one isn't its press.
        key={ready?.runGuard}
        type="button"
        className="button"
        data-size="sm"
        data-variant={primary ? "primary" : undefined}
        aria-label={`${run}: ${offered.name}`}
        disabled={!connected || note?.status === "starting"}
        onClick={() => {
          presses.current += 1;
          void actions.runNow(offered);
        }}
      >
        {run}
      </button>
    );
  // A weekly limit's Run once anyway stands only under the instruction whose press it refused, once
  // that has been reviewed again.
  const atLimit = !reviews || (ready !== null && ready.runGuard === pressed);
  // Once the new instruction is confirmed, explain this refusal once, next to Review.
  // A different refusal or an unconfirmed run still needs its own explanation.
  const stalePress =
    pressed !== null &&
    fresh !== null &&
    fresh.runGuard !== pressed &&
    note?.status === "failed" &&
    !note.week &&
    note.error === CHANGED_SINCE;
  const said =
    note?.status === "failed" && !atLimit ? { status: "failed" as const, error: note.error } : note;
  const focus = { ref: under, tabIndex: -1, "data-testid": "missed-run-note" };
  const feedback = held && !stalePress && (note || started) && (
    <div
      className="engine-line-note"
      data-look={reviews ? undefined : "card"}
      {...(!reviews && focus)}
    >
      <RunNoteLine note={said} routine={held} paused={!held.enabled && !isOver(held, now)} />
      {atLimit && <RunAtLimit routine={held} actions={actions} />}
      {started && !note && (
        <StartedRun
          routine={held}
          started={started}
          recorded={recorded}
          chat={chat}
          onPage={look === "plain"}
          onOpen={onOpenTask}
        />
      )}
    </div>
  );
  // Keep focus on the same element through a refusal. Tab reaches Review, and a late answer
  // leaves focus alone if the person has already gone back to the composer.
  const notice = reviews && (review || feedback) && (
    <div {...((note || started) && focus)} onClickCapture={firstClickOnly}>
      {review && (
        <RunReviewCard
          review={review}
          now={now}
          tasks={tasks}
          taskKey={taskKey}
          bot={bots.find((each) => each.id === (ready?.routine ?? held)?.botId)?.name ?? "its bot"}
          button={button(true, ready?.routine ?? null)}
          held={
            ready
              ? null
              : stalePress
                ? "refused"
                : [fresh?.runGuard, null].includes(seen || pressed)
                  ? "held"
                  : "changed"
          }
          onReveal={() => {
            if (stalePress) hook.clearRun(routineId);
            if (fresh) setSeen(fresh.runGuard);
          }}
          onAgain={() => {
            setSeen("");
            readAgain();
          }}
        />
      )}
      {feedback}
    </div>
  );
  return children({
    button: reviews ? null : button(look === "primary", routine),
    plain: reviews ? null : button(false, routine),
    review: notice,
    under: reviews ? null : feedback,
  });
}
