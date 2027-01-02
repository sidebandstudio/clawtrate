// The Routines view (automation.md sections 3 to 7): three tabs, Schedule (every routine on the
// engine, or one bot's, by when it runs next, and templates to start from), Calendar and History
// (every routine's runs, newest first); a routine's page with its runs; and a run's conversation.
// It takes the conversation's place in the main pane. With admin access a routine is created and
// changed in the editor, and paused, run, copied and deleted from its row and its page (sections
// 9 and 10); without it nothing that writes is offered.

import { SetUpButton } from "../setup/SetUpButton.tsx";
import { SignInButton } from "../setup/SignInButton.tsx";
import { BRING_WORDS } from "../import/words.ts";
import { GetHelpButton } from "../help-context.tsx";
import type { RoutinesMode, RoutinesNav } from "./nav.ts";
export { ROUTINES_HOME, type RoutinesMode, type RoutinesNav } from "./nav.ts";
import {
  botMainConversationKey,
  gatewayStamp,
  listedBots,
  type Bot,
  type ClawtrateState,
  type Routine,
  type RoutineRun,
  type RoutineRemove,
  type RoutineRestore,
  type RoutineRuns,
  type Task,
  MAX_SHOWN_RUNS,
  withOlderRuns,
} from "@clawtrate/core";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { allAbout, Menu, type MenuEntry } from "../Menu.tsx";
import { Select, useAnnouncer } from "../bots/parts.tsx";
import {
  DeleteRoutine,
  routineEntries,
  RunAtLimit,
  RunNoteLine,
  SwitchNoteLine,
  useRoutineActions,
  type RoutineActions,
} from "./Actions.tsx";
import { Editor, type EditorTarget } from "./Editor.tsx";
import { useNowUntil } from "../bots/UsedUp.tsx";
import { useMinuteClock } from "../cards/context.tsx";
import { focusUnmoved } from "../chat-focus.ts";
import { Avatar } from "../Avatar.tsx";
import { awayLine } from "../background-engine.ts";
import { awayWait } from "../bots/works-on-words.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import {
  BackIcon,
  ChevronIcon,
  ClockIcon,
  CopyIcon,
  EditIcon,
  MoreIcon,
  PlusIcon,
  TrashIcon,
} from "../icons.tsx";
import { BotFiles } from "../BotFiles.tsx";
import { editorEntry, nameOf } from "../others-chat-words.ts";
import { Pictures } from "../Pictures.tsx";
import { WorkLinksContext, type WorkLinks } from "../work/links.tsx";
import { Markdown } from "../Markdown.tsx";
import { Note } from "../bots/parts.tsx";
import { CopiedRow, copiedRoutines } from "../CopiedCard.tsx";
import { Calendar } from "./Calendar.tsx";
import { WaitingChat } from "./WaitingChat.tsx";
import { draftOf, MAX_NAME_CHARS, newDraft, onceAt } from "./draft.ts";
import { useAway } from "./away.ts";
import { STARTED_BY_HAND, History } from "./History.tsx";
import { overWords } from "./over-words.ts";
import { RECOVERY, timePassed } from "./recovery-words.ts";
import { RunNow } from "./RunNow.tsx";
import { useRunReview } from "./RunReview.tsx";
import { failedReason, runFailure } from "./run-reason.ts";
import {
  canManage,
  deletesAtOnce,
  failedRunOffer,
  localRunsLine,
  skipCommand,
  skipLabel,
} from "./runnable.ts";
import { ScheduleList, Templates } from "./Schedule.tsx";
import { heldNotes, TeamRecovery, useTeamCheck } from "./TeamRecovery.tsx";
import { templateDraft, type RoutineTemplate } from "./templates.ts";
import { runRevision, runTask, runTime, useRunRefresh } from "./runHistory.ts";
import { OldRuns } from "./OldRuns.tsx";
import { useKeyedRead, type Read } from "./read.ts";
import { useRoutineFiles } from "./useRoutineFiles.ts";
import { useReadRun, type Reading } from "./readRun.ts";
import { UnreadRunsLine, useUnreadRuns } from "./UnreadRuns.tsx";
import { screenStamp, shownStamp, type ShownStamp } from "../stamp.ts";
import {
  lastCutOff,
  otherZone,
  ownerOf,
  routineZone,
  runKey,
  runOutcome,
  scheduleWords,
  viewerZone,
  when,
  zoneCity,
} from "./schedule.ts";
import {
  CAME_OFF,
  deleteGuard,
  folderWaitWords,
  isOver,
  nextRunWords,
  nextRunZoneWords,
  omittedWords,
  ofBot,
  PAUSED,
  ROUTINE_SAID,
  fileLabel,
  ROUTINE_FILES,
  ROUTINES_EMPTY,
  RUN_CHATS,
  runTimeWords,
  skipMenuTime,
  skippedTime,
  scheduleLine,
  teamHold,
  teamHoldWords,
  UNDO,
  waitingSince,
  zoneOf,
} from "./words.ts";
import { homeInside, namesHomes } from "../computer-title.ts";
import { atStart, machineName } from "../format.ts";
import { haptic } from "../haptics.ts";
import { RailNoticeLine, useActionRunner } from "../RailActions.tsx";
import { notSentDelete, restoreNote } from "./refusals.ts";
import "./routines.css";

// The version a menu opened on. Older engines have no revision, and even on a newer one
// a first run can give the routine a chat without changing the edit revision.
function menuVersion(row: Routine) {
  return JSON.stringify([
    ...[row.id, row.change, row.updatedAt, row.botId, row.name, row.text, row.textCut],
    ...[row.schedule, row.enabled, row.pausedReason, row.payload, row.target, row.sharedSessionKey],
    ...[
      row.fileIds,
      row.lostFiles,
      row.delivery,
      row.deliveryChannel,
      row.purpose,
      row.reads,
      row.deliver,
    ],
    ...[row.cantReword, row.whose, row.lastRunAt],
  ]);
}

const isRun = (run: RoutinesNav["run"]): run is RoutineRun => run !== null && "jobId" in run;

const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** On the engine, a routine its own bot made says so; a person's or an import's says nothing. */
const madeWords = (routine: Routine, bot: string) =>
  routine.madeBy === "bot" ? `Made by ${bot}` : null;

// A chat can update behind Routines on every word. Keep loaded rows until their own data
// changes, but handle presses with the current selection, permissions and editor.
const CalendarTab = memo(Calendar);
const HistoryTab = memo(History);
function useRowPress<T>(press: (value: T) => void) {
  const latest = useRef(press);
  useLayoutEffect(() => {
    latest.current = press;
  }, [press]);
  return useCallback((value: T) => latest.current(value), []);
}

/** The view's tab: Schedule, one of Calendar's spans, or History. */
const isCalendar = (mode: RoutinesMode): mode is "day" | "3day" | "week" =>
  mode === "day" || mode === "3day" || mode === "week";
const SPAN_DAYS = { day: 1, "3day": 3, week: 7 } as const;
const SPAN_MODE = { 1: "day", 3: "3day", 7: "week" } as const;

/** A play mark for Run now in a row's menu. */
const RunIcon = () => (
  <svg
    className="icon"
    aria-hidden="true"
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
  >
    <path d="M5 4c0-1.3 1-1.7 2-1l9 6q1 .9 0 2l-9 6c-1 .7-2 .3-2-1Z" />
  </svg>
);

function OpenChat({
  onClick,
  waiting,
  label = "Open chat",
}: {
  onClick: () => void;
  waiting?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      data-variant={waiting ? "primary" : undefined}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

/** Every bot with a routine, in the engine's order, then any the client does not hold, named by id. */
function owners(bots: Bot[], routines: Routine[]): Bot[] {
  const known = new Set(bots.map((each) => each.id));
  const absent = [...new Set(routines.map((each) => each.botId))].filter((id) => !known.has(id));
  return [...bots, ...absent.map((id) => ownerOf(bots, id))];
}

/** Older pages of a routine's runs, read on request under the first. */
type OlderRuns = { reading: boolean; error: string | null; load: () => void };

/**
 * A routine's runs, for one gateway: the first page read again whenever its
 * last run or running state changes (the `cron` event's `started` and
 * `finished` move those), and older pages under it on request. An answer for
 * another routine or revision is never shown, and a new first page starts the
 * list over from it.
 */
function useRuns(
  state: ClawtrateState,
  routine: Routine | undefined,
  listed: boolean,
  announce: (text: string, still: () => boolean) => void,
): [Read<RoutineRuns>, () => void, OlderRuns] {
  const bridge = useBridge();
  const id = routine?.id ?? null;
  const { gatewayUrl, target, engine } = state.connection;
  // A new host target (a restarted host) reads the first page again, which drops older pages.
  const readKey =
    id === null
      ? null
      : `${gatewayUrl ?? ""}:${target}:${id}:${routine?.lastRunAt ?? ""}:${routine?.runningAt ?? ""}:${routine?.lastTurn ?? ""}:${routine?.waitsOn ?? ""}:${routine?.runsToCome ?? ""}:${routine?.waitingSessionKey ?? ""}`;
  const [first, retry] = useKeyedRead(readKey, () =>
    bridge.invoke({ type: "readRoutineRuns", id: id!, offset: 0 }),
  );
  // Older pages hold only under the first page they were read after.
  const [older, setOlder] = useState<{
    after: RoutineRuns;
    shown: RoutineRuns;
    reading: boolean;
    error: string | null;
  } | null>(null);
  const after = first.status === "ready" ? first.value : null;
  // The history whose run list is on screen now, for an answer that comes after the person moved on.
  const shownAfter = useRef(listed ? after : null);
  useEffect(() => {
    shownAfter.current = listed ? after : null;
  }, [after, listed]);
  const current = older !== null && older.after === after ? older : null;
  const shown = current?.shown ?? after;
  // When lastTurn tracks the running turn, its own change already refreshes the page.
  const previous = useRunRefresh(
    engine && routine?.lastTurn !== "running" ? state : undefined,
    readKey,
    shown,
    retry,
  );
  const history = shown ?? (first.status === "loading" ? previous : null);
  const load = () => {
    if (after === null || shown === null || shown.nextOffset === null || current?.reading) return;
    setOlder({ after, shown, reading: true, error: null });
    const settle = (next: Partial<NonNullable<typeof older>>) =>
      setOlder((now) => (now?.after === after ? { ...now, reading: false, ...next } : now));
    bridge.invoke({ type: "readRoutineRuns", id: id!, offset: shown.nextOffset }).then(
      (page) => settle({ shown: withOlderRuns(shown, page), error: null }),
      (error: unknown) => {
        settle({ error: error instanceof Error ? error.message : String(error) });
        // Checked again in the announcer's frame, which a run opened meanwhile comes before.
        const here = () => shownAfter.current === after;
        if (here()) announce("Couldn't load older runs.", here);
      },
    );
  };
  return [
    history ? { status: "ready", value: history } : first,
    retry,
    { reading: current?.reading ?? false, error: current?.error ?? null, load },
  ];
}

function Retry({
  text,
  error,
  onRetry,
  buttonRef,
}: {
  text: string;
  error: string;
  onRetry: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <p className="r-hint" data-testid="read-error">
      {text} {error}{" "}
      <button type="button" className="button" data-size="sm" onClick={onRetry} ref={buttonRef}>
        Try again
      </button>
    </p>
  );
}

/**
 * On the engine, where a routine that runs in one task runs: that task, which opens, while it is
 * listed; before its first run, or once it is archived or gone, a line.
 */
function OneTask({
  routine,
  tasks,
  onOpenTask,
}: {
  routine: Routine;
  tasks: Task[];
  onOpenTask: (botId: string, key: string) => void;
}) {
  const key = routine.sharedSessionKey;
  const task = key === undefined ? undefined : tasks.find((each) => each.key === key);
  if (task === undefined)
    return (
      <p className="r-hint" data-testid="routine-task">
        {key === undefined ? "Runs in one task, made at its first run." : "Runs in one task."}
      </p>
    );
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      data-testid="routine-task"
      onClick={() => onOpenTask(routine.botId, task.key)}
    >
      Runs in &ldquo;{task.title}&rdquo;
    </button>
  );
}

/** Only a run that started a turn has a chat. Never substitute an older task for a missing one. */
function NewTasks({
  routine,
  botName,
  runs,
  tasks,
  onOpenTask,
}: {
  routine: Routine;
  botName: string | undefined;
  runs: RoutineRun[];
  tasks: Task[];
  onOpenTask: (botId: string, key: string) => void;
}) {
  const key = runs.find((run) => run.turnId !== undefined)?.sessionKey;
  const where = routine.whose
    ? ` for ${nameOf(routine.whose)}`
    : !routine.cantReword && botName
      ? ` under ${botName}`
      : "";
  return (
    <>
      <p className="r-hint r-next-answer" data-testid="routine-next-answer">
        {`The next answer will be in a new task${where}.`}
      </p>
      {key && tasks.some((task) => task.key === key) && (
        <button
          type="button"
          className="button r-latest-chat"
          data-size="sm"
          onClick={() => onOpenTask(routine.botId, key)}
        >
          Open latest chat
        </button>
      )}
    </>
  );
}

function Page({
  routine,
  runs,
  onRetry,
  older,
  now,
  onRun,
  onOpenTask,
  on,
  answers,
  skipRun,
  folderWait,
  held,
  unread,
  oldRuns,
  runsRef,
  onChooseFile,
}: {
  routine: Routine;
  runs: Read<RoutineRuns>;
  onRetry: () => void;
  older: OlderRuns;
  now: number;
  onRun: (run: RoutineRun) => void;
  onOpenTask: (botId: string, key: string) => void;
  /** The machine the routine runs on. */
  on: string;
  /** Where the routine's answers appear (`OneTask`, `NewTasks`). */
  answers: ReactNode;
  skipRun: ReactNode;
  /** While it waits for its bot's folder: what that says, with the way to the bot's chat. */
  folderWait: ReactNode;
  /** While the engine holds it for its bot team's chat: why, with the way to that chat. */
  held: ReactNode;
  /** That nobody opened its last runs, with what to do about it (`UnreadRunsLine`). */
  unread: ReactNode;
  /** What settles the chats of its old runs, and the heading it hands focus to (`OldRuns`). */
  oldRuns: ReactNode;
  runsRef: RefObject<HTMLHeadingElement | null>;
  /** Opens the editor to choose a file that is gone; absent where this person can't. */
  onChooseFile?: (() => void) | undefined;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const olderRef = useRef<HTMLButtonElement>(null);
  // Whether "Load older runs" had focus as it went away, read before it goes: after, focus is on
  // the page, as it is when the person clicks somewhere empty.
  const olderHadFocus = useRef(false);
  const holdOlder = useCallback((node: HTMLButtonElement) => {
    olderRef.current = node;
    return () => {
      olderHadFocus.current = document.activeElement === node;
      olderRef.current = null;
    };
  }, []);
  const retryRef = useRef<HTMLButtonElement>(null);
  // The run count when the person asked for an older page.
  const focusFrom = useRef<number | null>(null);
  const count = runs.status === "ready" ? runs.value.runs.length : 0;
  // A finished load moves focus only if the person left it on the load's button: to Try again, to
  // the first run it added, or to the last run when a last page with nothing new removes the button.
  useEffect(() => {
    const from = focusFrom.current;
    if (older.reading || from === null) return;
    focusFrom.current = null;
    const held =
      olderRef.current !== null
        ? document.activeElement === olderRef.current
        : olderHadFocus.current;
    if (!held) return;
    const rows = listRef.current?.querySelectorAll<HTMLElement>("[data-run-at]");
    if (older.error !== null) retryRef.current?.focus();
    else if (count > from) rows?.[from]?.focus();
    else if (olderRef.current === null) rows?.[count - 1]?.focus();
  }, [older.reading, older.error, count]);
  const tz = routineZone(routine.schedule);
  const schedule = scheduleLine(routine, on);
  const viewer = viewerZone();
  const away = useAway();
  const { connection, workMachines, accounts } = useClawtrateState();
  const models = { accounts, botId: routine.botId, workMachines };
  // Once its runs are read: what the last one's row under Runs gives as the reason.
  const failed =
    runs.status === "ready"
      ? runs.value.runs.find((run) => run.runAt === routine.lastRunAt && run.status === "error")
      : undefined;
  const whyFailed = failed && failedReason(failed, connection, workMachines, models);
  const own = useRoutineFiles(routine, connection);
  const lost =
    own.status === "ready"
      ? own.files.filter((file) => file.lost).length
      : (routine.lostFiles ?? 0);
  const over = isOver(routine, now);
  const nextZone = routine.schedule.kind === "at" ? null : nextRunZoneWords(routine, now, on);
  const { skipAt } = routine;
  const skipping = routine.skipAction === "undo";
  const skipZone = skipAt === undefined ? null : nextRunZoneWords(routine, now, on, skipAt);
  return (
    <>
      {folderWait ?? held ?? (
        <p className="r-state" role="status" data-testid="routine-state">
          {lost > 0 ? (
            <>
              <span className="glyph" data-state="failed" aria-hidden="true" />
              {own.status === "ready"
                ? ROUTINE_FILES.lost(own.files)
                : ROUTINE_FILES.someLost(lost)}
              {onChooseFile && (
                <button type="button" className="button" data-size="sm" onClick={onChooseFile}>
                  Choose again
                </button>
              )}
            </>
          ) : routine.runningAt !== null ? (
            <>
              <span className="glyph" data-state="working" aria-hidden="true" />
              Running since {when(routine.runningAt, now, viewer)}
            </>
          ) : !routine.enabled && !over ? (
            routine.pausedReason === "imported" ? (
              routine.movedHere ? (
                CAME_OFF
              ) : (
                BRING_WORDS.routinePaused(routine.importedFrom)
              )
            ) : (
              PAUSED
            )
          ) : lastCutOff(routine) ? (
            <>
              <span className="glyph" data-state="stopped" aria-hidden="true" />
              The computer disconnected during the last run.
            </>
          ) : routine.lastStatus === "error" ? (
            <>
              <span className="glyph" data-state="failed" aria-hidden="true" />
              The last run failed.{whyFailed && ` ${whyFailed}`}
              {failed && <SetUpButton botId={routine.botId} run={failed} />}
            </>
          ) : over ? (
            overWords(routine, now, awayWait(workMachines, routine), away)
          ) : routine.schedule.kind === "at" ? (
            "Runs once."
          ) : (
            `Runs ${schedule.written ? `on "${schedule.text}"` : schedule.text[0]!.toLowerCase() + schedule.text.slice(1)}.`
          )}
        </p>
      )}
      {unread}
      <section className="r-section">
        <h3>Instruction</h3>
        <p className="r-instruction">{routine.text}</p>
      </section>
      <section className="r-section">
        <h3>When to run</h3>
        <dl className="facts" data-testid="routine-facts">
          <div>
            <dt>Schedule</dt>
            <dd>
              {schedule.written ? (
                <>
                  <code className="r-mono">{scheduleWords(routine.schedule).text}</code>
                  {routine.schedule.kind === "cron" && <small>in cron format</small>}
                </>
              ) : (
                scheduleWords(routine.schedule).text
              )}
            </dd>
          </div>
          {routine.schedule.kind !== "every" && routine.schedule.kind !== "other" && tz && (
            <div>
              <dt>Time zone</dt>
              <dd>{zoneCity(tz)}</dd>
            </div>
          )}
          {skipAt !== undefined && (
            <div key={skipping ? "action" : "skipped"} className="r-next">
              <dt>{skipping ? "Skipping" : "Skipped"}</dt>
              <dd>
                <span>
                  {runTimeWords(routine, skipAt, now)}
                  {skipZone && <small>{skipZone}</small>}
                </span>
                {skipping && skipRun}
              </dd>
            </div>
          )}
          {!folderWait && (
            <div
              key={skipping ? "following" : "action"}
              className={skipRun || skipAt !== undefined ? "r-next" : undefined}
            >
              <dt>Next run</dt>
              <dd>
                <span data-testid="routine-next" aria-live="polite">
                  {nextRunWords(routine, now)}
                  {nextZone && <small>{nextZone}</small>}
                </span>
                {!skipping && skipRun}
              </dd>
            </div>
          )}
          {own.status !== "none" && (lost === 0 || own.status === "error") && (
            <div>
              <dt>Files</dt>
              <dd data-testid="routine-files">
                {own.status === "ready" ? (
                  own.files.map((file) => fileLabel(file, own.files)).join(", ")
                ) : own.status === "loading" ? (
                  ROUTINE_FILES.loading
                ) : (
                  <Retry text={ROUTINE_FILES.unread} error={own.error} onRetry={own.retry} />
                )}
              </dd>
            </div>
          )}
        </dl>
        {answers}
      </section>
      <section className="r-section" aria-labelledby="r-runs">
        <h3 id="r-runs" ref={runsRef} tabIndex={-1}>
          Runs
        </h3>
        {runs.status === "loading" ? (
          <p className="r-hint">Loading runs…</p>
        ) : runs.status === "error" ? (
          <Retry text="Couldn't load runs." error={runs.error} onRetry={onRetry} />
        ) : runs.value.runs.length === 0 && routine.runningAt === null ? (
          <p className="r-hint" data-testid="no-runs">
            {routine.enabled && routine.nextRunAt !== null && !folderWait
              ? `No runs yet. The first is due ${[when(routine.nextRunAt, now, zoneOf(routine)), otherZone(routine)].filter(Boolean).join(" ")}.`
              : "No runs yet."}
          </p>
        ) : (
          <ul ref={listRef} className="r-rows" aria-label="Runs" data-testid="run-list">
            {routine.runningAt !== null && (
              <li>
                <div className="r-run" data-testid="run-row" data-running="true">
                  <span className="r-row-mark">
                    <span className="glyph" data-state="working" aria-hidden="true" />
                  </span>
                  <span className="r-run-text">
                    <span className="r-run-when">{when(routine.runningAt, now, viewer)}</span>
                    <span className="r-run-how">Running…</span>
                  </span>
                </div>
              </li>
            )}
            {runs.value.runs.map((run) => {
              const outcome = run.waiting
                ? { text: "Waiting for you", mark: "waiting" }
                : runOutcome(
                    run,
                    true,
                    awayWait(workMachines, run),
                    awayLine(connection, run.missed),
                    runFailure(run, connection, workMachines, models)?.reason,
                  );
              const { text: at } = runTime(run, (ms) => when(ms, now, viewer));
              return (
                <li
                  key={runKey(run.jobId, run.runId, run.runAt)}
                  className={run.waiting ? "r-row" : undefined}
                >
                  <button
                    type="button"
                    className={run.waiting ? "r-row-main" : "r-run"}
                    data-testid="run-row"
                    data-run-at={run.runAt}
                    aria-label={`${at}${run.manual ? `, ${STARTED_BY_HAND}` : ""}, ${outcome.text}`}
                    onClick={() => onRun(run)}
                  >
                    <span className="r-row-mark">
                      {outcome.mark && (
                        <span className="glyph" data-state={outcome.mark} aria-hidden="true" />
                      )}
                    </span>
                    <span className="r-run-text">
                      <span className="r-run-when">
                        {capital(at)}
                        {run.manual && <span className="r-faint"> · {STARTED_BY_HAND}</span>}
                      </span>
                      <span
                        className="r-run-how"
                        data-tone={
                          run.waiting ? "warn" : outcome.mark === "failed" ? "danger" : undefined
                        }
                      >
                        {outcome.text}
                      </span>
                    </span>
                    <ChevronIcon className="icon r-chevron" />
                  </button>
                  {run.signIn && <SignInButton subscription={run.signIn} />}
                  {run.waiting && run.sessionKey && (
                    <WaitingChat
                      botId={run.waitingSessionKey ? null : routine.botId}
                      taskKey={run.waitingSessionKey ?? run.sessionKey}
                      onOpenTask={onOpenTask}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {runs.status === "ready" &&
          (older.error !== null ? (
            <Retry
              text="Couldn't load older runs."
              error={older.error}
              buttonRef={retryRef}
              onRetry={() => {
                focusFrom.current = count;
                // Try again goes away as the read starts; focus moves to the button that replaces it.
                flushSync(older.load);
                olderRef.current?.focus();
              }}
            />
          ) : (
            runs.value.nextOffset !== null && (
              <button
                type="button"
                className="button r-older"
                data-size="sm"
                aria-busy={older.reading}
                // Not disabled, which would drop focus while it reads; load ignores a second click.
                aria-disabled={older.reading || undefined}
                ref={holdOlder}
                onClick={() => {
                  focusFrom.current = count;
                  older.load();
                }}
              >
                {older.reading ? "Loading older runs…" : "Load older runs"}
              </button>
            )
          ))}
        {runs.status === "ready" && runs.value.runs.length >= MAX_SHOWN_RUNS && (
          <p className="r-hint">
            Clawtrate shows at most {MAX_SHOWN_RUNS.toLocaleString("en-US")} of a routine&apos;s
            runs.
          </p>
        )}
        {oldRuns}
      </section>
    </>
  );
}

function RunView({
  gateway,
  routine,
  run,
  runs,
  on,
  connected,
  reading,
  taskStatus,
  announce,
  onOpenTask,
  workLinks,
}: {
  gateway: string;
  routine: Routine;
  run: RoutineRun;
  /** The routine's runs, this one among them. */
  runs: Read<RoutineRuns>;
  /** The machine the routine runs on. */
  on: string;
  connected: boolean;
  reading: Reading;
  taskStatus: Task["status"] | undefined;
  announce: (text: string) => void;
  onOpenTask: (botId: string, key: string) => void;
  workLinks: WorkLinks | undefined;
}) {
  const bridge = useBridge();
  // A run that sent its message is read in its task, whichever task that is; one that did not
  // shows the engine's reason.
  const unsent = run.status !== "ok";
  const key = run.sessionKey;
  const readIt = () =>
    bridge.invoke({
      type: "readRunConversation",
      id: routine.id,
      runId: run.runId,
      runAt: run.runAt,
      sessionKey: run.sessionKey,
    });
  const [first, retry] = useKeyedRead(
    unsent || key === null
      ? null
      : `${gateway}:${routine.id}:${run.runId ?? run.runAt}:${run.turn}:${taskStatus}`,
    readIt,
  );
  const task = runTask(useClawtrateState(), run);
  const chatState =
    key === null ? null : { key, mark: task?.unreadMarker ?? null, unread: !!task?.unread };
  const read = useReadRun(chatState, first, readIt, connected, reading);
  const direct = read.status === "ready" && read.value.status === "kept" && read.value.waiting;
  const helper = !direct && run.turn === "running" && run.waiting && run.waitingSessionKey;
  const waiting = direct || !!helper;
  const chat = key !== null && (
    <OpenChat waiting={!!waiting} onClick={() => onOpenTask(routine.botId, key)} />
  );
  const { connection, workMachines, accounts } = useClawtrateState();
  const failure = runFailure(run, connection, workMachines, {
    accounts,
    botId: routine.botId,
    workMachines,
  });
  const missed = awayLine(connection, run.missed);
  const outcome = runOutcome(run, true, awayWait(workMachines, run), missed, failure?.reason);
  const facts = [
    run.provider && run.model ? `${run.provider}/${run.model}` : run.model,
    run.inputTokens !== null && run.outputTokens !== null
      ? `${run.inputTokens} in, ${run.outputTokens} out tokens`
      : null,
  ].filter(Boolean);
  // A run with no summary returned nothing that was kept: its status is in the foot, not offered
  // as its result (#847).
  const summaryLine = (label: string) => (
    <p data-testid="run-summary">
      {run.summary === null
        ? `${atStart(on)} recorded nothing this run returned.`
        : `${label} ${run.summary}`}
    </p>
  );
  const returned = summaryLine("What the run returned:");
  return (
    <div className="r-convo" data-testid="run-view">
      {waiting && (
        <div className="r-run-status" role="status">
          <strong>Waiting for you</strong>
          {helper ? <WaitingChat botId={null} taskKey={helper} onOpenTask={onOpenTask} /> : chat}
        </div>
      )}
      {unsent ? (
        <Note testId="run-not-kept">
          <p>
            <strong>
              {run.status === "error" ? "Failed" : run.skip === "missed" ? "Didn't run" : "Skipped"}
            </strong>
          </p>
          {run.skip === "missed" ? (
            <p data-testid="run-summary">{capital(missed)}.</p>
          ) : failure ? (
            <>
              {failure.reason !== null && <p data-testid="run-summary">{failure.reason}</p>}
              {failure.details !== null && (
                <details className="b-disclosure" data-testid="run-details">
                  <summary>
                    <ChevronIcon />
                    Details
                  </summary>
                  <p className="b-disclosure-body">{failure.details}</p>
                </details>
              )}
            </>
          ) : (
            run.error !== null && <p data-testid="run-summary">{run.error}</p>
          )}
          {run.signIn && <SignInButton subscription={run.signIn} />}
          <SetUpButton botId={routine.botId} run={run} />
          {outcome.mark === "failed" ? (
            <RunNow
              routineId={routine.id}
              offers={(routines, connection) =>
                failedRunOffer(routine.id, run.runAt, routines, connection)
              }
              announce={announce}
              taskKey={key}
              connected={connected}
              onOpenTask={onOpenTask}
              look="plain"
              runs={runs}
            >
              {({ button, under }) => (
                <div className="b-actions">
                  {button}
                  {key !== null && (
                    <OpenChat
                      label={RUN_CHATS.failed}
                      onClick={() => onOpenTask(routine.botId, key)}
                    />
                  )}
                  <GetHelpButton
                    quiet={false}
                    subject={{
                      botId: routine.botId,
                      routine: routine.id,
                      ...(key !== null &&
                        run.turnId !== undefined && { run: { key, runId: run.turnId } }),
                    }}
                  />
                  {under}
                </div>
              )}
            </RunNow>
          ) : (
            <div className="b-actions">{chat}</div>
          )}
        </Note>
      ) : key === null ? (
        <Note testId="run-not-kept">
          <p>
            <strong>{atStart(on)} recorded no task for this run,</strong> so its conversation
            can&apos;t be shown.
          </p>
          {returned}
        </Note>
      ) : read.status === "loading" ? (
        <p className="r-hint">Loading this run…</p>
      ) : read.status === "error" ? (
        <Retry text="Couldn't load this run." error={read.error} onRetry={retry} />
      ) : read.value.status === "kept" ? (
        <>
          <div className="r-sched" data-testid="scheduled-message">
            <div className="r-sched-head">
              <ClockIcon /> The routine&apos;s message, as it was sent
            </div>
            <p>{read.value.message}</p>
            {read.value.messageCut && (
              <p className="r-hint" data-testid="scheduled-message-cut">
                The rest of this message is longer than Clawtrate shows.
              </p>
            )}
          </div>
          {read.value.actions?.map((action, index) => (
            <p key={index} className="r-step">
              {action}
            </p>
          ))}
          <WorkLinksContext.Provider
            value={
              workLinks
                ? {
                    ...workLinks,
                    openArtifact: (request) => {
                      onOpenTask(routine.botId, key);
                      workLinks.openArtifact?.(request);
                    },
                  }
                : null
            }
          >
            {read.value.items.map((item) => (
              <Fragment key={item.id}>
                {item.blocks.map((block, index) =>
                  block.kind === "text" && item.role === "assistant" && block.text.trim() ? (
                    <div key={index} className="msg" data-role="assistant">
                      <div className="bubble">
                        <Markdown text={block.text} reply />
                      </div>
                    </div>
                  ) : block.kind === "tool-call" ? (
                    <p key={index} className="r-step">
                      Used {block.name}
                      {block.result?.isError ? ", which failed" : ""}
                    </p>
                  ) : null,
                )}
                {item.pictures && <Pictures taskKey={key} pictures={item.pictures} />}
                {item.files && (
                  <BotFiles taskKey={key} files={item.files} sentAt={item.timestamp} />
                )}
              </Fragment>
            ))}
          </WorkLinksContext.Provider>
          {read.value.omitted > 0 && (
            <p className="r-hint">{read.value.omitted} later messages are not shown here.</p>
          )}
        </>
      ) : (
        <Note testId="run-not-kept">
          <p>
            {read.value.reason === "too-long" ? (
              <>
                <strong>This run&apos;s conversation is longer than Clawtrate reads.</strong> Its
                start, the scheduled message, is further back than the pages read here.
              </>
            ) : (
              <strong>This run has no conversation to show.</strong>
            )}
          </p>
          {returned}
        </Note>
      )}
      {!waiting && !unsent && (
        <div className="r-run-foot">
          <div className="r-run-status">
            <strong>{outcome.text}</strong>
            {chat}
          </div>
          {facts.length > 0 && <span className="r-run-facts">{facts.join(" · ")}</span>}
        </div>
      )}
    </div>
  );
}

export function RoutinesView({
  state,
  owner,
  nav,
  onNav,
  onClose,
  onOpenTask,
  workLinks,
  narrow,
  phone,
  openBot = null,
  openChat = null,
  reading,
  onUnsaved,
}: {
  state: ClawtrateState;
  /** The verified id of the engine or gateway these routines are on; null until it is known. */
  owner: string | null;
  nav: RoutinesNav;
  onNav: (nav: RoutinesNav) => void;
  onClose: () => void;
  onOpenTask: (botId: string, key: string) => void;
  workLinks?: WorkLinks;
  /** Below 800 px: the header has less room. */
  narrow: boolean;
  /** One pane: the view switch offers List and Day, and Back goes to the bots. */
  phone: boolean;
  /** The bot open beside Routines, which a new routine starts on when no bot is chosen here. */
  openBot?: string | null;
  /** That bot's open chat, whose files a routine's instructions may name. */
  openChat?: Task | null;
  /** How the window reads chats, for a run read here. */
  reading: Reading;
  /** Told whether the open editor holds changes that aren't saved. */
  onUnsaved?: (unsaved: boolean) => void;
}) {
  const bridge = useBridge();
  const { routines: store, bots } = state;
  // The machine the routines run on.
  const on = machineName(state.connection);
  // The sidebar lists bots of every computer; these routines are of the one connected.
  const homes = namesHomes(state.botHomes) ? state.botHomes! : [];
  const shownHome = homes.length > 1 && homes.find((each) => each.current);
  const gateway = state.connection.gatewayUrl ?? "";
  const [announcer, announce] = useAnnouncer();
  // Kept fewer routines than the gateway has: one bot's are read from the gateway when chosen.
  const calendar = isCalendar(nav.mode) && nav.routine === null;
  const scope = `${JSON.stringify([state.botHomeId, gateway, shownStamp(state.connection)])}:${nav.bot ?? ""}`;
  const visible = reading.shown && state.connection.status === "connected";
  const needsBotList = store.omitted > 0 && nav.bot !== null;
  const [botList, retryBot] = useKeyedRead(
    needsBotList && (!calendar || visible) ? `${scope}:${store.revision}:${store.omitted}` : null,
    () => bridge.invoke({ type: "readBotRoutines", botId: nav.bot! }),
  );
  // Refreshing a bot's list mustn't unmount its calendar and lose the day in view.
  const [previous, setPrevious] = useState<{ scope: string; read: typeof botList } | null>(null);
  if (calendar && botList.status === "ready" && previous?.read !== botList)
    setPrevious({ scope, read: botList });
  const botRead =
    calendar && botList.status === "loading" && previous?.scope === scope ? previous.read : botList;

  const fromBot = store.omitted > 0 && botRead.status === "ready" ? botRead.value.routines : [];
  const listedRoutine = nav.routine
    ? [...store.routines, ...fromBot].find((each) => each.id === nav.routine)
    : undefined;
  // The selected routine can fall outside both the shared and per-bot lists.
  // Only the named read can resolve that page, even after a list refresh.
  const direct =
    nav.routine &&
    !listedRoutine &&
    visible &&
    state.connection.engine &&
    owner !== null &&
    owner === state.connection.gatewayId &&
    store.removed?.id !== nav.routine;
  // A pending or failed refresh retires the old Skip or Undo until the bot answers.
  const pendingBot = needsBotList && botRead.status !== "ready" ? botRead : null;
  const [byId, retryId] = useKeyedRead(
    direct && !pendingBot
      ? JSON.stringify([scope, state.connection.hello, nav.routine, store.revision])
      : null,
    () =>
      bridge.invoke({
        type: "readRoutine",
        id: nav.routine!,
        stamp: gatewayStamp(state.connection),
      }),
    bridge,
  );
  const detail = pendingBot ?? byId;
  const retryDetail = pendingBot ? retryBot : retryId;
  const exact = detail.status === "ready" ? detail.value : null;
  const routine =
    listedRoutine ??
    (exact && exact.id === nav.routine && (!nav.bot || exact.botId === nav.bot)
      ? exact
      : undefined);
  const clock = useMinuteClock();
  const now = useNowUntil([
    // Tick on the minute so Calendar drops today's plus as soon as 23:59 starts.
    Math.floor(clock / 60_000) * 60_000 + 60_000,
    routine?.nextRunAt,
    ...store.routines.map((each) => each.skipAt),
    ...fromBot.map((each) => each.skipAt),
  ]);
  const bot = routine ? ownerOf(bots, routine.botId) : undefined;
  // A rail row names its run by when it started; once the routine's runs have it, it is bound.
  const named = nav.run !== null && !isRun(nav.run) ? nav.run.runAt : null;
  // A routine removed while its page is open keeps its last values on screen.
  const [kept, setKept] = useState<{ routine: Routine; bot: Bot } | null>(null);
  if (routine && bot && (kept?.routine !== routine || kept.bot.id !== bot.id))
    setKept({ routine, bot });
  const shown =
    routine && bot
      ? { routine, bot }
      : nav.routine && kept?.routine.id === nav.routine
        ? kept
        : null;
  const running = named !== null && named === routine?.runningAt;
  // A rail row's run still in progress is not among the runs yet: they are read once it finishes.
  const [runs, retryRuns, older] = useRuns(
    state,
    running ? undefined : shown?.routine,
    !nav.run,
    announce,
  );
  const selected = isRun(nav.run) ? nav.run : undefined;
  const match =
    nav.run && runs.status === "ready"
      ? runs.value.runs.find(
          (each) => each.runAt === nav.run?.runAt && (!selected || each.runId === selected.runId),
        )
      : undefined;
  useEffect(() => {
    if (match && !selected) onNav({ ...nav, run: match });
  }, [match, nav, onNav, selected]);
  const run = selected && (match ?? selected);
  const runLabel = nav.run && runTime(run ?? nav.run, (ms) => when(ms, now, viewerZone())).text;
  // Said only from the routines' own engine, connected to it: its removal of the routine, or a
  // complete read of its list. A reconnect or another machine's list never says it.
  const fromOwner =
    owner !== null &&
    state.connection.status === "connected" &&
    state.connection.gatewayId === owner;
  const deletedNow =
    shown !== null &&
    !routine &&
    fromOwner &&
    (store.removed?.id === nav.routine ||
      (direct
        ? detail.status === "ready" && detail.value === null
        : store.status === "loaded" &&
          (store.omitted === 0 || (botRead.status === "ready" && botRead.value.omitted === 0))));
  // A deletion its own engine already said, held for this routine on this page while a
  // gateway's identity is being read again after a reconnect: the note stays and nothing that
  // writes comes back. Nothing learnt while the identity is unknown says or ends one; it ends on
  // leaving this routine, on a remount (another machine), or when its own engine lists it again.
  const [established, setEstablished] = useState<string | null>(null);
  if (deletedNow && established !== nav.routine) setEstablished(nav.routine);
  else if (established !== null && (established !== nav.routine || (fromOwner && routine)))
    setEstablished(null);
  const deleted =
    deletedNow || (shown !== null && established !== null && established === nav.routine);
  const mode = nav.mode;
  // The span Calendar opens on: the one last shown, else three days on a phone and a week here.
  const [span, setSpan] = useState<"day" | "3day" | "week">(phone ? "3day" : "week");
  if (isCalendar(mode) && mode !== span) setSpan(mode);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const place = `${nav.routine ?? ""}:${nav.run === null ? "" : "run"}`;
  const waiting = useRef<{ place: string; unmoved: () => boolean } | null>(null);
  const loading = nav.routine !== null && !shown;
  useEffect(() => {
    if (waiting.current?.place !== place || waiting.current.unmoved()) headingRef.current?.focus();
    waiting.current = loading ? { place, unmoved: focusUnmoved() } : null;
  }, [place, loading]);
  const back = shown
    ? () => onNav(nav.run ? { ...nav, run: null } : { ...nav, routine: null, run: null })
    : onClose;
  const backLabel = shown
    ? nav.run
      ? `Back to ${shown.routine.name}, all runs`
      : "Back to routines"
    : phone
      ? "Back to bots"
      : "Back to conversation";
  const forBot = botRead.status === "ready" ? botRead.value.routines : undefined;
  const listed = useMemo(() => {
    if (nav.bot === null) return store.routines;
    if (store.omitted > 0) return forBot ?? [];
    return store.routines.filter((each) => each.botId === nav.bot);
  }, [store.routines, store.omitted, nav.bot, forBot]);
  const count = listed.length;
  const refresh = () => void bridge.invoke({ type: "refreshRoutines" });
  const stale = store.status === "error" && store.routines.length > 0 && (
    <Note tone="warn" testId="routines-stale">
      <p>
        <strong>Couldn&apos;t refresh routines.</strong> {store.error} What is shown may be out of
        date.
      </p>
      <button type="button" className="button" data-size="sm" onClick={refresh}>
        Try again
      </button>
    </Note>
  );
  const botOptions = owners(bots, [...store.routines, ...fromBot]);
  // A filtered bot that leaves the gateway's list and has no remaining routines clears the filter.
  // Over a capped list, only the bot's own read can say it has none.
  const filteredBotMissing =
    nav.bot !== null &&
    store.status === "loaded" &&
    (store.omitted === 0 || botRead.status === "ready") &&
    !botOptions.some((each) => each.id === nav.bot);
  // Until then the filtered bot keeps its option, so the picker shows the filter it applies.
  if (nav.bot !== null && !botOptions.some((each) => each.id === nav.bot))
    botOptions.push(ownerOf(bots, nav.bot));
  useEffect(() => {
    if (filteredBotMissing) onNav({ ...nav, bot: null });
  }, [filteredBotMissing, nav, onNav]);
  // Every way into a write passes here: below admin nothing opens.
  const admin = canManage(state.connection);
  const noneRun = copiedRoutines(state);
  const localRuns = localRunsLine(state);
  // A pause, a resume or a delete is said in the view's notice, with Undo, as Settle is.
  const notices = useActionRunner(announce);
  const runsRef = useRef<HTMLHeadingElement>(null);
  const actions = useRoutineActions(
    announce,
    store.routines,
    store.listedOn,
    shownStamp(state.connection),
    notices.tell,
  );
  const unread = useUnreadRuns(state.connection, admin, store.listedOn, notices.tell);
  // What is on screen now, for a reply that lands after the person moved on or reconnected.
  const latest = useRef({ nav, listedOn: store.listedOn, connection: state.connection });
  latest.current = { nav, listedOn: store.listedOn, connection: state.connection };
  const botOf = (routine: Routine) => ownerOf(bots, routine.botId).name;
  const titled = (routine: Routine) => ofBot(routine.name, botOf(routine));
  /** Leaves a deleted routine's page, only if the view still shows it. */
  const leaveDeleted = (id: string) => {
    const now = latest.current.nav;
    if (now.routine === id) onNav({ ...now, routine: null, run: null });
  };
  /**
   * A delete with no confirmation, on an engine that keeps the routine for Undo. One changed since
   * the row showed it is kept, and asked about again as it is now.
   */
  const removeNow = async (routine: Routine) => {
    let result: RoutineRemove;
    const shown = shownStamp(state.connection);
    const guard = deleteGuard(state.connection, routine);
    try {
      result = await bridge.invoke({
        type: "removeRoutine",
        id: routine.id,
        ...guard,
        listedOn: store.listedOn,
        stamp: await screenStamp(bridge, shown),
      });
    } catch (failure) {
      const why = failure instanceof Error ? failure.message : String(failure);
      return notices.tell({ tone: "danger", text: `Couldn't delete ${titled(routine)}: ${why}` });
    }
    if (!mounted.current) return;
    if (result.status === "conflict")
      return setDeleting({ routine: result.current, changed: true });
    if (result.status !== "removed")
      return notices.tell({
        tone: "danger",
        text:
          result.status === "unknown"
            ? `Delete ${titled(routine)} not confirmed. ${result.error}`
            : result.status === "not-sent"
              ? `${titled(routine)}: ${notSentDelete(result.reason)}`
              : `Couldn't delete ${titled(routine)}: ${result.error}`,
      });
    haptic("confirm");
    notices.tell({
      tone: "info",
      text: ROUTINE_SAID.deleted(routine.name, botOf(routine)),
      action: {
        label: UNDO,
        undo: true,
        onSelect: () => void restore(routine, shown, result.change),
      },
    });
    leaveDeleted(routine.id);
  };
  /**
   * Undo of a delete: the engine puts it back as it was, with its runs, within the hour, unless it
   * was put back and deleted again since (`ifChange`, the delete this Undo is for). It goes to the
   * engine the delete was on (`shown`), with the list shown now. One that wasn't sent can be tried
   * again, there; on another engine it is said, and not offered again.
   */
  const restore = async (routine: Routine, shown: ShownStamp, ifChange?: string) => {
    const now = latest.current;
    const elsewhere =
      now.connection.target !== shown.target ||
      (shown.gatewayId !== null && now.connection.gatewayId !== shown.gatewayId);
    let result: RoutineRestore | null = null;
    let note: string | null;
    if (elsewhere)
      note = restoreNote(routine.name, botOf(routine), { status: "not-sent", reason: "gateway" });
    else
      try {
        result = await bridge.invoke({
          type: "restoreRoutine",
          id: routine.id,
          ...(ifChange === undefined ? {} : { ifChange }),
          listedOn: now.listedOn,
          stamp: await screenStamp(bridge, shown),
        });
        note = restoreNote(routine.name, botOf(routine), result);
      } catch (failure) {
        note = `Couldn't put back ${titled(routine)}: ${failure instanceof Error ? failure.message : String(failure)}`;
      }
    const again =
      result?.status === "not-sent" && result.reason !== "admin"
        ? {
            action: {
              label: UNDO,
              undo: true,
              onSelect: () => void restore(routine, shown, ifChange),
            },
          }
        : {};
    if (note !== null) return notices.tell({ tone: "danger", text: note, ...again });
    // Put back: the trackpad says so only once the engine has.
    haptic("return");
    announce(ROUTINE_SAID.putBack(routine.name, botOf(routine)));
  };
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [deleting, setDeleting] = useState<{ routine: Routine; changed: boolean } | null>(null);
  const [menu, setMenu] = useState<{
    routine: Routine;
    x: number;
    y: number;
    /** The More button it opened from: focus goes back to it as it closes. */
    trigger?: HTMLElement;
  } | null>(null);
  const edit = (target: EditorTarget) => admin && setEditor(target);
  // On an engine that keeps a deleted routine to put back, Delete goes at once and says so with
  // Undo; anywhere else it asks first, since nothing can bring it back.
  const remove = (routine: Routine) => {
    if (!admin) return;
    if (deletesAtOnce(state.connection)) void removeNow(routine);
    else setDeleting({ routine, changed: false });
  };
  // A row pressed opens the editor; as it closes, focus goes back to that row, wherever its
  // routine is listed now (a new time moves it to another day).
  const pressed = useRef<string | null>(null);
  const backToRow = () => {
    const id = pressed.current;
    pressed.current = null;
    if (id === null) return;
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active !== null && active !== document.body && active.isConnected) return;
      document
        .querySelector<HTMLElement>(`[data-routine="${CSS.escape(id)}"] .r-row-main`)
        ?.focus();
    });
  };
  const closeEditor = () => {
    setEditor(null);
    backToRow();
  };
  /**
   * A routine's row or a day's entry pressed: with admin its editor, as the schedule is changed
   * there; else its page. The page stays one press from the editor, with its runs and the rest.
   */
  const openRoutine = (id: string) => {
    const routine = [...store.routines, ...fromBot].find((each) => each.id === id);
    if (admin && routine) {
      pressed.current = id;
      setEditor({ mode: "edit", routine });
    } else onNav({ ...nav, routine: id, run: null });
  };
  // The delete confirmation holds nothing typed: it closes when admin goes.
  if (!admin && deleting) setDeleting(null);
  // A row's menu and the delete confirmation hold a routine from the list they were
  // opened on; actions send the list now shown. When another connection's list
  // arrives, or the host's target moves (a restarted host can keep the list's number),
  // they close in this render, so an old row never goes out with the new list.
  const listKey = `${store.listedOn}:${state.connection.target}`;
  const [openedOn, setOpenedOn] = useState(listKey);
  if (openedOn !== listKey) {
    setOpenedOn(listKey);
    setMenu(null);
    setDeleting(null);
  }
  const menuRow = menu && listed.find((row) => row.id === menu.routine.id);
  const [review] = useRunReview(
    menu && !menu.routine.cantReword ? menu.routine : null,
    admin,
    state.connection,
    store.listedOn,
    () => true,
  );
  // The engine can have a newer version than the row: only Run now waits then. The rest starts
  // nothing, and Delete asks first (#6427).
  const newer =
    menu !== null &&
    review?.status === "ready" &&
    menuVersion(review.routine) !== menuVersion(menu.routine);
  const live = shown && !deleted ? shown.routine : null;
  const waits = live && shown ? waitingSince(live, shown.bot, now) : null;
  const hold = shown && teamHold(shown.routine);
  // The chat to check, only while it is among the chats this person has here.
  const heldChat =
    live && hold === "team"
      ? state.tasksByBot[live.botId]?.find((each) => each.key === live.sharedSessionKey)
      : undefined;
  const team = useTeamCheck(state, live, now);
  const said = live && heldNotes(live, team.check, actions.notes[live.id], actions.runs[live.id]);
  const { connection } = state;
  // Only the engine's clock can retire Undo. Keep pending skips current in the list as well.
  const recheck =
    fromOwner &&
    connection.routineSkip &&
    store.status === "loaded" &&
    (live?.skipAction ||
      menu?.routine.skipAction ||
      listed.some((job) => job.skipAction === "undo"))
      ? now
      : null;
  useEffect(() => {
    if (recheck !== null) void bridge.invoke({ type: "refreshRoutines" });
  }, [bridge, recheck, live?.id]);
  // An edit elsewhere changes the routine. A tick can move the next time or end Undo without one.
  // Close before paint, while we can still tell whether focus belongs to the menu.
  useLayoutEffect(() => {
    if (!menu) return;
    if (
      menuRow &&
      admin &&
      menuVersion(menuRow) === menuVersion(menu.routine) &&
      (!menu.routine.skipAction ||
        (menuRow.skipAction === menu.routine.skipAction &&
          menuRow.skipAt === menu.routine.skipAt &&
          menuRow.nextRunAt === menu.routine.nextRunAt))
    )
      return;
    if (document.activeElement?.closest(".r-row-menu")) {
      const target = menu.trigger?.isConnected ? menu.trigger : headingRef.current;
      target?.focus();
    }
    setMenu(null);
  }, [menu, menuRow, admin]);
  // The retained page can outlive the bot read that supplied it.
  const choice = fromOwner && routine && !deleted ? skipCommand(state, routine) : null;
  const pendingSkip = !!(choice && actions.skipping[choice.id]);
  // The same button keeps focus when Skip becomes Undo. A Space held across that change, or
  // across another device replacing the skip at the very same time, belongs to the old command.
  const space = useRef(false);
  const command = JSON.stringify(choice);
  useLayoutEffect(() => {
    space.current = false;
  }, [command, pendingSkip]);
  const skipRun = choice && (
    <button
      type="button"
      className="button"
      data-size="sm"
      aria-label={choice.skip ? undefined : skipLabel(choice.skip)}
      aria-disabled={pendingSkip}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.repeat) event.preventDefault();
        if (event.key === " " && !event.repeat) space.current = !pendingSkip;
      }}
      onKeyUp={(event) => {
        if (event.key !== " ") return;
        if (!space.current) event.preventDefault();
        space.current = false;
      }}
      onBlur={() => {
        space.current = false;
      }}
      onClick={() => void actions.setSkip(choice)}
    >
      {choice.skip ? skipLabel(choice.skip) : UNDO}
    </button>
  );
  const openMain = (botId: string) =>
    onOpenTask(botId, botMainConversationKey(botId, state.tasksByBot[botId]));
  // The list is complete for a bot's usual zone only when nothing of the engine's is left out.
  const complete = store.omitted === 0;
  // A new routine is for the bot chosen here; with All bots, the bot that is open, if the rail
  // lists it; else the default bot, else the first.
  const startingBot = () => {
    const listed = listedBots(state);
    return (
      nav.bot ??
      (
        listed.find((each) => each.id === openBot) ??
        listed.find((each) => each.isDefault) ??
        listed[0]
      )?.id
    );
  };
  const startFrom = (template: RoutineTemplate) => {
    const botId = startingBot();
    if (botId)
      edit({
        mode: "new",
        botId,
        from: templateDraft(template, botId, store.routines, now, complete),
        template,
      });
  };
  /** A copy, for the person to change and create: nothing is made until they press Create. */
  const duplicate = (routine: Routine) => {
    const opened = draftOf(routine, now);
    edit({
      mode: "new",
      botId: routine.botId,
      source: { routine: routine.id },
      from: { ...opened, name: `${routine.name} copy`.slice(0, MAX_NAME_CHARS), from: null },
      copyOf: routine,
    });
  };
  /** A new routine that runs once at the local time Calendar suggested. */
  const onDay = (wall: Date) => {
    const botId = startingBot();
    if (!botId) return;
    edit({
      mode: "new",
      botId,
      from: onceAt(newDraft(botId, store.routines, now, complete), wall),
    });
  };
  const addOnDay = useRowPress(onDay);
  const showRoutine = useRowPress(openRoutine);
  const showPage = useRowPress((id: string) => onNav({ ...nav, routine: id, run: null }));
  const showRun = useRowPress((run: RoutineRun) => onNav({ ...nav, routine: run.jobId, run }));
  const showSpan = useRowPress((days: keyof typeof SPAN_MODE) =>
    onNav({ ...nav, mode: SPAN_MODE[days] }),
  );
  const runOwner = useCallback((id: string) => ownerOf(bots, id), [bots]);
  const rowEntries = (routine: Routine): MenuEntry[] => {
    const choice = fromOwner ? skipCommand(state, routine) : null;
    const item = (label: string, icon: ReactNode, act: () => void, tone?: "danger"): MenuEntry => ({
      kind: "item",
      label,
      icon,
      ...(tone ? { tone } : {}),
      onSelect: () => {
        setMenu(null);
        act();
      },
    });
    return [
      item(editorEntry(routine), <EditIcon />, () => edit({ mode: "edit", routine })),
      ...(routine.cantReword
        ? []
        : routine.unconfirmedTeam || teamHold(routine)
          ? [
              item("Runs and details", <ClockIcon />, () =>
                onNav({ ...nav, routine: routine.id, run: null }),
              ),
            ]
          : [
              {
                kind: "item" as const,
                label: routine.enabled ? "Run now" : "Run once now",
                icon: <RunIcon />,
                disabled: review?.status !== "ready" || newer,
                note: newer
                  ? "This routine just changed."
                  : review?.status === "blocked"
                    ? review.why
                    : review?.status === "failed"
                      ? review.error
                      : "Sends its instruction to the bot now, for real.",
                onSelect: () => {
                  if (review?.status !== "ready" || newer) return;
                  setMenu(null);
                  void actions.runNow(routine, false, review.runGuard);
                },
              },
            ]),
      ...(choice
        ? [
            {
              kind: "item" as const,
              label: skipLabel(choice.skip),
              icon: <ClockIcon />,
              note: choice.skip
                ? skipMenuTime(routine, choice.slot, now)
                : `Skipping ${skippedTime(routine, choice.slot, now)}`,
              disabled: !!actions.skipping[routine.id],
              onSelect: () => {
                setMenu(null);
                onNav({ ...nav, routine: routine.id, run: null });
                void actions.setSkip(choice);
              },
            },
          ]
        : []),
      item("Duplicate", <CopyIcon />, () => duplicate(routine)),
      item("Delete routine", <TrashIcon />, () => remove(routine), "danger"),
    ];
  };
  const tabs: Array<[string, RoutinesMode]> = [
    ["Schedule", "list"],
    ["Calendar", span],
    ["History", "history"],
  ];
  const firstEver = admin && store.routines.length === 0 && store.omitted === 0 && nav.bot === null;

  return (
    <main
      className="r-view"
      aria-label="Routines"
      data-r={
        shown ? "list" : isCalendar(mode) ? "calendar" : mode === "history" ? "history" : "list"
      }
      data-narrow={narrow || undefined}
      data-testid="routines-view"
    >
      <header className="r-head">
        <button
          type="button"
          className="icon-button r-back"
          aria-label={backLabel}
          title={backLabel}
          onClick={back}
        >
          <BackIcon />
        </button>
        {shown ? (
          <div className="r-titles">
            <h1 ref={headingRef} tabIndex={-1} title={shown.routine.name}>
              {shown.routine.name}
            </h1>
            <p>
              <Avatar bot={shown.bot} />
              {runLabel
                ? `${shown.bot.name} · ${capital(runLabel)}${run?.manual ? ` · ${STARTED_BY_HAND}` : ""}`
                : (madeWords(shown.routine, shown.bot.name) ?? shown.bot.name)}
            </p>
          </div>
        ) : (
          <h1 ref={headingRef} tabIndex={-1}>
            Routines
            {shownHome && (
              <>
                {" "}
                <span className="r-where">
                  on <bdi>{homeInside(shownHome)}</bdi>
                </span>
              </>
            )}
          </h1>
        )}
        <span className="spacer" />
        {!shown && !direct && admin && store.status === "loaded" && (
          <button
            type="button"
            className="button r-primary r-new"
            data-variant="primary"
            aria-label={
              nav.bot
                ? `New routine for ${bots.find((b) => b.id === nav.bot)?.name ?? nav.bot}`
                : undefined
            }
            data-testid="new-routine"
            onClick={() => {
              // With All bots the bot isn't fixed: one that leaves while the form is open gives
              // way to another, as with no bot open.
              const botId = startingBot();
              edit(
                nav.bot === null && botId
                  ? {
                      mode: "new",
                      botId: null,
                      from: newDraft(botId, store.routines, now, complete),
                    }
                  : { mode: "new", botId: nav.bot },
              );
            }}
          >
            <PlusIcon />
            <span>New routine</span>
          </button>
        )}
        {live && !nav.run && admin && (
          <PageActions
            routine={live}
            actions={actions}
            narrow={narrow}
            held={team.owns}
            over={!live.enabled && timePassed(live.schedule, now)}
            onEdit={() => edit({ mode: "edit", routine: live })}
            onDelete={() => remove(live)}
            removesNow={deletesAtOnce(state.connection)}
          />
        )}
      </header>
      <div className="r-body">
        {notices.notice && (
          <div className="r-notice-band" data-testid="routine-notice-band">
            <RailNoticeLine
              notice={notices.notice}
              dismiss={notices.dismiss}
              onHold={notices.hold}
            />
          </div>
        )}
        {noneRun !== null && <CopiedRow connection={state.connection} line={noneRun} />}
        {deleted && (
          <Note tone="warn" testId="routine-deleted">
            <p role="status">
              <strong>This routine was deleted.</strong> It won&apos;t run again.
            </p>
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => onNav({ ...nav, routine: null, run: null })}
            >
              Back to routines
            </button>
          </Note>
        )}
        {direct && detail.status === "error" && (
          <Retry text="Couldn't refresh this routine." error={detail.error} onRetry={retryDetail} />
        )}
        {shown &&
          !direct &&
          !routine &&
          !deleted &&
          store.omitted > 0 &&
          botRead.status === "error" && (
            <Retry text="Couldn't refresh this routine." error={botRead.error} onRetry={retryBot} />
          )}
        {shown ? (
          nav.run ? (
            run ? (
              <RunView
                key={runKey(run.jobId, run.runId, run.runAt)}
                gateway={gateway}
                routine={shown.routine}
                run={run}
                runs={runs}
                taskStatus={run.turn === "running" ? runTask(state, run)?.status : undefined}
                announce={announce}
                onOpenTask={onOpenTask}
                workLinks={workLinks}
                on={on}
                connected={state.connection.status === "connected"}
                reading={{
                  ...reading,
                  read: (key, mark, through) => {
                    reading.read(key, mark, through);
                    unread.opened(run.jobId);
                  },
                }}
              />
            ) : running ? (
              <p className="r-hint" role="status" data-testid="run-starting">
                Running…
              </p>
            ) : runs.status === "error" ? (
              <Retry text="Couldn't load this run." error={runs.error} onRetry={retryRuns} />
            ) : runs.status === "ready" && !match ? (
              <p className="r-hint" data-testid="run-gone">
                This run isn&apos;t among the latest 20 runs for this routine now.
              </p>
            ) : (
              <p className="r-hint">Loading this run…</p>
            )
          ) : (
            <>
              {stale}
              {live?.skipAction && !routine && (
                <p role="status" className="r-hint" data-testid="routine-times-stale">
                  The times shown for this routine may be out of date.
                </p>
              )}
              {live && <SwitchNoteLine note={said?.note} />}
              {live && (
                <RunNoteLine
                  note={said?.run}
                  routine={live}
                  paused={!live.enabled && !isOver(live, now)}
                />
              )}
              {live && <RunAtLimit key={live.id} routine={live} actions={actions} />}
              {team.failed !== null && (
                <Retry
                  text={RECOVERY.unread}
                  error={team.failed}
                  onRetry={() => {
                    // Its button goes as the read starts.
                    headingRef.current?.focus();
                    team.again();
                  }}
                />
              )}
              <Page
                routine={shown.routine}
                skipRun={skipRun}
                runs={runs}
                onRetry={retryRuns}
                older={older}
                now={now}
                onOpenTask={onOpenTask}
                onRun={(each) => onNav({ ...nav, run: each })}
                on={on}
                runsRef={runsRef}
                onChooseFile={
                  live && admin && !live.cantReword && state.connection.routineFiles
                    ? () => edit({ mode: "edit", routine: live })
                    : undefined
                }
                unread={
                  live && (
                    <UnreadRunsLine
                      key={live.id}
                      routine={live}
                      unread={unread}
                      actions={actions}
                      bot={null}
                      onEdit={() => edit({ mode: "edit", routine: live })}
                      onLeft={() => headingRef.current?.focus()}
                    />
                  )
                }
                oldRuns={
                  live && (
                    <OldRuns
                      key={live.id}
                      routine={live}
                      connection={state.connection}
                      notices={notices}
                      announce={announce}
                      heading={runsRef}
                    />
                  )
                }
                folderWait={
                  waits !== null && shown ? (
                    <div className="r-state r-run-status" role="status" data-testid="routine-state">
                      <span>{folderWaitWords(waits, shown.bot.name)}</span>
                      <OpenChat onClick={() => openMain(shown.routine.botId)} />
                    </div>
                  ) : null
                }
                held={
                  live && team.owns ? (
                    <TeamRecovery
                      key={`held:${live.id}`}
                      {...{ state, routine: live, team, actions, now, onOpenTask }}
                      heading={headingRef}
                    />
                  ) : hold ? (
                    <div
                      className="r-state r-run-status r-held"
                      role="status"
                      data-testid="routine-state"
                    >
                      <span>{teamHoldWords(shown.routine, hold)}</span>
                      {heldChat && (
                        <OpenChat onClick={() => onOpenTask(heldChat.botId, heldChat.key)} />
                      )}
                    </div>
                  ) : null
                }
                answers={
                  // One that is held, or whose team isn't confirmed, runs nowhere: the line above says why.
                  hold || shown.routine.unconfirmedTeam ? null : shown.routine.target ===
                    "other" ? (
                    <OneTask
                      routine={shown.routine}
                      tasks={state.tasksByBot[shown.routine.botId] ?? []}
                      onOpenTask={onOpenTask}
                    />
                  ) : (
                    live?.target === "isolated" &&
                    state.connection.engine && (
                      <NewTasks
                        routine={live}
                        botName={bots.find((bot) => bot.id === live.botId)?.name}
                        runs={runs.status === "ready" ? runs.value.runs : []}
                        tasks={state.tasksByBot[live.botId] ?? []}
                        onOpenTask={onOpenTask}
                      />
                    )
                  )
                }
              />
            </>
          )
        ) : direct ? (
          detail.status === "loading" ? (
            <div className="r-loading" aria-busy="true" aria-label="Loading routine">
              <span className="skeleton r-skeleton" />
            </div>
          ) : detail.status === "ready" ? (
            <Note testId="routine-unavailable">
              <p role="status">This routine is no longer available.</p>
            </Note>
          ) : null
        ) : (
          <>
            {!firstEver && (
              <div className="r-nav">
                <div className="r-tabs" role="group" aria-label="Routine views">
                  {tabs.map(([label, to]) => (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={
                        to === "list" || to === "history" ? mode === to : isCalendar(mode)
                      }
                      onClick={() => onNav({ ...nav, mode: to })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <Select
                  label="Bots"
                  labelShown={false}
                  field={{ className: "r-filter", "data-set": nav.bot !== null || undefined }}
                  value={nav.bot ?? ""}
                  choices={[
                    { value: "", label: "All bots" },
                    ...botOptions.map((each) => ({ value: each.id, label: each.name })),
                  ]}
                  onChoose={(bot) => onNav({ ...nav, bot: bot || null })}
                />
              </div>
            )}
            {store.omitted > 0 && (
              <Note testId="routines-omitted">
                <p>
                  <strong>{omittedWords(store.omitted, on)}</strong>{" "}
                  {nav.bot === null
                    ? "Choose a bot to see all of its routines."
                    : botRead.status === "ready" && botRead.value.omitted === 0
                      ? "All of this bot's are shown."
                      : null}
                </p>
              </Note>
            )}
            {stale}
            {store.status === "error" && store.routines.length === 0 ? (
              <div className="work-empty r-empty" data-testid="routines-error">
                <p className="work-empty-title">Couldn&apos;t load routines.</p>
                <p className="work-empty-text">{store.error}</p>
                <button type="button" className="button" onClick={refresh}>
                  Try again
                </button>
              </div>
            ) : store.status === "idle" ||
              store.status === "loading" ||
              (store.omitted > 0 && nav.bot !== null && botRead.status === "loading") ? (
              <div className="r-loading" aria-busy="true" aria-label="Loading routines">
                <span className="skeleton r-skeleton" />
                <span className="skeleton r-skeleton" />
                <span className="skeleton r-skeleton" />
              </div>
            ) : botRead.status === "error" && store.omitted > 0 && nav.bot !== null ? (
              <Retry
                text="Couldn't load this bot's routines."
                error={botRead.error}
                onRetry={retryBot}
              />
            ) : mode === "history" ? (
              <HistoryTab
                gateway={gateway}
                target={state.connection.target}
                bot={nav.bot}
                revision={store.routines.map(runRevision).join(",")}
                now={now}
                ownerOf={runOwner}
                onOpen={showRun}
              />
            ) : isCalendar(mode) ? (
              <CalendarTab
                scope={visible ? scope : null}
                routines={listed}
                botId={nav.bot}
                bots={bots}
                days={SPAN_DAYS[mode]}
                onDays={showSpan}
                now={now}
                onOpen={showRoutine}
                onOpenPage={showPage}
                onOpenRun={showRun}
                onAdd={admin ? addOnDay : null}
              />
            ) : (
              <>
                {count > 0 ? (
                  <ScheduleList
                    routines={listed}
                    machines={state.workMachines}
                    bot={nav.bot}
                    ownerOf={(id) => ownerOf(bots, id)}
                    now={now}
                    admin={admin}
                    actions={actions}
                    onOpen={openRoutine}
                    onDetails={(id) => onNav({ ...nav, routine: id, run: null })}
                    onOpenTask={onOpenTask}
                    onOpenBot={openMain}
                    unreadLine={(routine) => (
                      <UnreadRunsLine
                        routine={routine}
                        unread={unread}
                        actions={actions}
                        bot={botOf(routine)}
                        onEdit={() => {
                          pressed.current = routine.id;
                          edit({ mode: "edit", routine });
                        }}
                        onLeft={() => {
                          pressed.current = routine.id;
                          backToRow();
                        }}
                      />
                    )}
                    onMenu={(routine, at, trigger) =>
                      setMenu({ routine, ...at, ...(trigger ? { trigger } : {}) })
                    }
                    announce={announce}
                  />
                ) : (
                  !firstEver && (
                    <div className="work-empty r-empty" data-testid="routines-empty">
                      <span className="work-empty-mark">
                        <ClockIcon />
                      </span>
                      {nav.bot !== null ? (
                        <>
                          <p className="work-empty-title">
                            {ownerOf(bots, nav.bot).name} has no routines.
                          </p>
                          <button
                            type="button"
                            className="button"
                            data-size="sm"
                            onClick={() => onNav({ ...nav, bot: null })}
                          >
                            Show all bots
                          </button>
                        </>
                      ) : (
                        <>
                          <p className="work-empty-title">{ROUTINES_EMPTY.title}</p>
                          <p className="work-empty-text">{ROUTINES_EMPTY.body}</p>
                        </>
                      )}
                    </div>
                  )
                )}
                {admin && <Templates first={firstEver} onUse={startFrom} />}
              </>
            )}
            {localRuns && (
              <p className="r-foot-note" data-testid="routines-local">
                {localRuns}
              </p>
            )}
          </>
        )}
      </div>
      {announcer}
      {menu && (
        <Menu
          label={`${menu.routine.name}, ${botOf(menu.routine)}`}
          className="rail-menu r-menu r-row-menu"
          // Kept inside the window: a menu at the last row opens upwards.
          style={{
            left: Math.max(8, Math.min(menu.x, innerWidth - 228)),
            top: Math.max(
              8,
              Math.min(menu.y, innerHeight - 8 - 48 * rowEntries(menu.routine).length),
            ),
          }}
          entries={rowEntries(menu.routine)}
          {...(menu.trigger ? { trigger: menu.trigger } : {})}
          onClose={(refocus) => {
            if (refocus) menu.trigger?.focus();
            setMenu(null);
          }}
        />
      )}
      {editor && (
        <Editor
          state={state}
          target={editor}
          openChat={openChat}
          onOpenTask={onOpenTask}
          onKeepTeam={(routine, proof) => {
            closeEditor();
            void actions.setEnabled(
              routine,
              routine.unconfirmedTeam !== true,
              false,
              undefined,
              proof,
            );
          }}
          onClose={closeEditor}
          {...(onUnsaved ? { onUnsaved } : {})}
          onRecovered={(routine) => {
            pressed.current = null;
            setEditor(null);
            onNav({
              ...nav,
              bot: nav.bot === routine.botId ? nav.bot : null,
              routine: routine.id,
              run: null,
            });
          }}
          onSaved={(routine, created) => {
            setEditor(null);
            haptic("confirm");
            announce(created ? "Routine created" : "Saved");
            if (created) onNav({ ...nav, routine: routine.id, run: null });
            else backToRow();
          }}
          // From the list or the calendar; on the routine's own page it is already there.
          {...(editor.mode === "edit" && !shown
            ? {
                onDetails: () => {
                  pressed.current = null;
                  setEditor(null);
                  onNav({ ...nav, routine: editor.routine.id, run: null });
                },
              }
            : {})}
        />
      )}
      {deleting && (
        <DeleteRoutine
          routine={deleting.routine}
          changed={deleting.changed}
          listedOn={store.listedOn}
          shown={shownStamp(state.connection)}
          onCancel={() => setDeleting(null)}
          onDeleted={(gone, restorable, change) => {
            const shown = shownStamp(state.connection);
            // A reply that comes back once this view is gone (closed, covered, another machine)
            // is said, focused and followed nowhere.
            if (!mounted.current) return;
            haptic("confirm");
            // Undo only where the engine keeps it to put back.
            if (restorable)
              notices.tell({
                tone: "info",
                text: ROUTINE_SAID.deleted(gone.name, botOf(gone)),
                action: {
                  label: UNDO,
                  undo: true,
                  onSelect: () => void restore(gone, shown, change),
                },
              });
            else announce(`Deleted ${gone.name} for ${botOf(gone)}`);
            setDeleting(null);
            leaveDeleted(gone.id);
          }}
        />
      )}
    </main>
  );
}

/** The page's actions (section 6): in full from 800 px, else Run now and More. */
function PageActions({
  routine,
  actions,
  narrow,
  held,
  over,
  onEdit,
  onDelete,
  removesNow,
}: {
  routine: Routine;
  actions: RoutineActions;
  narrow: boolean;
  /** Its page has Resume and Run once now itself, once they work (`TeamRecovery`). */
  held: boolean;
  /** One-time, and its time has passed: there is nothing to resume, held for its team or not. */
  over: boolean;
  onEdit: () => void;
  onDelete: () => void;
  /** Delete goes at once, with Undo after (`ConnectionState.routineRestore`). */
  removesNow: boolean;
}) {
  const [open, setMore] = useState<{ trigger: HTMLElement; routine: Routine } | null>(null);
  if (open && menuVersion(open.routine) !== menuVersion(routine)) setMore(null);
  const more = open?.trigger ?? null;
  const starting = actions.runs[routine.id]?.status === "starting";
  const pending = routine.id in actions.pending;
  return (
    <div className="r-actions" data-testid="routine-actions">
      {!routine.cantReword && !held && (
        <button
          type="button"
          className="button"
          data-size="sm"
          aria-disabled={starting || undefined}
          onClick={() => {
            if (!starting) void actions.runNow(routine);
          }}
        >
          {starting ? "Starting…" : routine.enabled ? "Run now" : "Run once now"}
        </button>
      )}
      {!narrow && (
        <>
          {!held && !over && (
            <button
              type="button"
              className="button"
              data-size="sm"
              aria-disabled={pending || undefined}
              onClick={() => {
                if (!pending) void actions.setEnabled(routine, !routine.enabled);
              }}
            >
              {routine.enabled ? "Pause" : "Resume"}
            </button>
          )}
          <button type="button" className="button" data-size="sm" onClick={onEdit}>
            Edit
          </button>
        </>
      )}
      <button
        type="button"
        className="icon-button"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={more !== null}
        onClick={(event) => setMore(more ? null : { trigger: event.currentTarget, routine })}
      >
        <MoreIcon />
      </button>
      {more && (
        <Menu
          label="More"
          className="rail-menu r-menu"
          style={{
            left: Math.max(8, more.getBoundingClientRect().right - 200),
            top: more.getBoundingClientRect().bottom + 6,
          }}
          trigger={more}
          inPlace="close"
          entries={allAbout(
            routine.id,
            routineEntries(
              routine,
              actions,
              { edit: onEdit, remove: onDelete, removesNow },
              () => setMore(null),
              narrow ? [...(held || over ? [] : ["pause" as const]), "edit", "delete"] : ["delete"],
            ),
          )}
          onClose={(refocus) => {
            if (refocus) more.focus();
            setMore(null);
          }}
        />
      )}
    </div>
  );
}
