// The Routines view (automation.md sections 3 to 7): every routine on the
// engine by bot, or one bot's; the calendar; a routine's page with its runs;
// and a run's conversation. It takes the conversation's place in the main
// pane. With admin access a routine is created and changed in the editor, and
// paused, run and deleted from its row and its page (sections 9 and 10);
// without it nothing that writes is offered.

import { BRING_WORDS } from "../import/words.ts";
import { GetHelpButton } from "../GetHelp.tsx";
import {
  type Bot,
  type ClawtrateState,
  type HostInfo,
  type Routine,
  type RoutineRun,
  type RoutineRuns,
  type Task,
  MAX_SHOWN_RUNS,
  withOlderRuns,
} from "@clawtrate/core";
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
import { Menu, type MenuEntry } from "../Menu.tsx";
import { GrantedBar, useAnnouncer, useGranted } from "../bots/parts.tsx";
import {
  canAdmin,
  DeleteRoutine,
  routineEntries,
  RoutineSwitch,
  RunNoteLine,
  TimeZoneLine,
  useRoutineActions,
  type RoutineActions,
} from "./Actions.tsx";
import { Editor, type EditorTarget } from "./Editor.tsx";
import { Avatar } from "../Avatar.tsx";
import { useBridge } from "../bridge.tsx";
import { BackIcon, ChevronIcon, ClockIcon, MoreIcon, PlusIcon } from "../icons.tsx";
import { BotFiles } from "../BotFiles.tsx";
import { Pictures } from "../Pictures.tsx";
import { WorkLinksContext, type WorkLinks } from "../work/links.tsx";
import { Markdown } from "../Markdown.tsx";
import { Note } from "../bots/parts.tsx";
import { Calendar } from "./Calendar.tsx";
import { runTask, useRunRefresh } from "./runHistory.ts";
import { useKeyedRead, type Read } from "./read.ts";
import { shownStamp } from "../stamp.ts";
import {
  ownerOf,
  routineZone,
  runKey,
  runOutcome,
  ENGINE_RUN,
  scheduleWords,
  viewerZone,
  when,
  zoneCity,
} from "./schedule.ts";
import {
  nextRunWords,
  nextRunZoneWords,
  omittedWords,
  ordered,
  ROUTINES_EMPTY,
  scheduleLine,
  zoneOf,
} from "./words.ts";
import { atStart, machineName } from "../format.ts";
import "./routines.css";

export type RoutinesMode = "list" | "day" | "3day" | "week";

/** Where the view is: its mode and bot, and the routine and run open in it. */
export type RoutinesNav = {
  mode: RoutinesMode;
  bot: string | null;
  routine: string | null;
  /**
   * A run of the open routine: the one chosen on its page, or the one a row in
   * the rail names by its start, until its read finds it and it is bound.
   */
  run: RoutineRun | { runAt: number } | null;
};

const isRun = (run: RoutinesNav["run"]): run is RoutineRun => run !== null && "jobId" in run;

const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

export const ROUTINES_HOME: RoutinesNav = { mode: "list", bot: null, routine: null, run: null };

const MODES: Array<[RoutinesMode, string]> = [
  ["list", "List"],
  ["day", "Day"],
  ["3day", "3 days"],
  ["week", "Week"],
];

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function lastWords(routine: Routine, now: number): { text: string; failed: boolean } {
  if (routine.lastRunAt === null) return { text: "No runs yet", failed: false };
  const day = when(routine.lastRunAt, now, zoneOf(routine)).replace(/ \d+:\d+\s[AP]M$/u, "");
  if (routine.waitingSessionKey && routine.lastStatus === "ok")
    return { text: `Last ${day}`, failed: false };
  const outcome =
    routine.lastStatus === "error"
      ? "failed"
      : routine.lastStatus === "skipped"
        ? "skipped"
        : ENGINE_RUN[routine.lastTurn ?? "started"].toLowerCase();
  return { text: `Last ${day}, ${outcome}`, failed: routine.lastStatus === "error" };
}

/**
 * A row's schedule in plain words; one with no plain form is a custom schedule, and the routine's
 * page shows its expression (rule 18).
 */
function rowSchedule(routine: Routine): string {
  return scheduleWords(routine.schedule).written ? CUSTOM_SCHEDULE : scheduleLine(routine).text;
}
const CUSTOM_SCHEDULE = "Custom schedule";

/** On the engine, a routine its own bot made says so; a person's or an import's says nothing. */
const madeWords = (routine: Routine, bot: string) =>
  routine.madeBy === "bot" ? `Made by ${bot}` : null;

/** Line two of a row: running, paused, or schedule, next and last (section 5), and who made it. */
function RowLine({ routine, now, bot }: { routine: Routine; now: number; bot: string }) {
  const sched = rowSchedule(routine);
  const made = madeWords(routine, bot);
  if (routine.runningAt !== null)
    return (
      <span className="r-row-line">
        Running since {when(routine.runningAt, now, zoneOf(routine)).replace(/^today /u, "")}
      </span>
    );
  if (!routine.enabled)
    return (
      <span className="r-row-line">
        Paused · {sched}
        {made && ` · ${made}`}
      </span>
    );
  const last = lastWords(routine, now);
  return (
    <span className="r-row-line">
      {sched}
      {routine.nextRunAt !== null && ` · Next ${when(routine.nextRunAt, now, zoneOf(routine))}`}
      {" · "}
      {last.failed ? (
        <>
          {last.text.replace(/failed$/u, "")}
          <span data-tone="danger">failed</span>
        </>
      ) : (
        last.text
      )}
      {made && ` · ${made}`}
    </span>
  );
}

function rowLabel(routine: Routine, bot: string, now: number): string {
  const schedule = rowSchedule(routine);
  if (routine.runningAt !== null) return `${routine.name}, ${bot}, running`;
  const made = madeWords(routine, bot);
  const by = made === null ? "" : `, made by ${bot}`;
  const name = `${routine.name}, ${bot}${routine.waitingSessionKey ? ", waiting for you" : ""}`;
  if (!routine.enabled) return `${name}, paused, ${schedule}${by}`;
  const next =
    routine.nextRunAt === null ? "" : `, next run ${when(routine.nextRunAt, now, zoneOf(routine))}`;
  return `${name}, ${schedule}${next}, ${lastWords(routine, now).text.toLowerCase()}${by}`;
}

function Mark({ routine }: { routine: Routine }) {
  if (routine.waitingSessionKey)
    return <span className="glyph" data-state="waiting" aria-hidden="true" />;
  if (routine.runningAt !== null)
    return <span className="glyph" data-state="working" aria-hidden="true" />;
  if (routine.enabled && routine.lastStatus === "error")
    return <span className="glyph" data-state="failed" aria-hidden="true" />;
  return null;
}

function OpenChat({ onClick, waiting }: { onClick: () => void; waiting?: boolean }) {
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      data-variant={waiting ? "primary" : undefined}
      onClick={onClick}
    >
      Open chat
    </button>
  );
}

function List({
  routines,
  bots,
  bot,
  now,
  onOpen,
  onOpenTask,
  admin,
  actions,
  onMenu,
  announce,
  create,
}: {
  routines: Routine[];
  bots: Bot[];
  bot: string | null;
  now: number;
  onOpen: (id: string) => void;
  onOpenTask: (botId: string, key: string) => void;
  admin: boolean;
  actions: RoutineActions;
  onMenu: (routine: Routine, at: { x: number; y: number }) => void;
  announce: (text: string) => void;
  /** "New routine", with admin: in the empty state and under one bot's routines. */
  create: ((botId: string | null) => void) | null;
}) {
  const groups = owners(bots, routines)
    .filter((each) => bot === null || each.id === bot)
    .map((each) => ({ bot: each, rows: ordered(routines.filter((r) => r.botId === each.id)) }))
    .filter((group) => group.rows.length > 0 || bot !== null);
  if (groups.length === 0 || (bot !== null && groups[0]!.rows.length === 0)) {
    const named = bot !== null ? ownerOf(bots, bot) : null;
    return (
      <div className="work-empty r-empty" data-testid="routines-empty">
        <span className="work-empty-mark">
          <ClockIcon />
        </span>
        {named ? (
          <p className="work-empty-title">{named.name} has no routines.</p>
        ) : (
          <>
            <p className="work-empty-title">{ROUTINES_EMPTY.title}</p>
            <p className="work-empty-text">{ROUTINES_EMPTY.body}</p>
          </>
        )}
        {create && (
          <button
            type="button"
            className="button"
            data-variant={named ? undefined : "primary"}
            onClick={() => create(bot)}
          >
            {named ? `New routine for ${named.name}` : "New routine"}
          </button>
        )}
      </div>
    );
  }
  return (
    <>
      {groups.map(({ bot: each, rows }) => (
        <section key={each.id} aria-labelledby={`r-group-${each.id}`}>
          <div className="r-group">
            <Avatar bot={each} />
            <h2 id={`r-group-${each.id}`}>{each.name}</h2>
          </div>
          <ul className="r-rows" aria-label={each.name}>
            {rows.map((routine) => (
              <li key={routine.id} data-testid="routine-row">
                <div
                  className="r-row"
                  data-paused={!routine.enabled || undefined}
                  data-routine={routine.id}
                >
                  <button
                    type="button"
                    className="r-row-main"
                    aria-label={rowLabel(routine, each.name, now)}
                    title={routine.name}
                    onClick={() => onOpen(routine.id)}
                    onContextMenu={(event: MouseEvent) => {
                      event.preventDefault();
                      onMenu(routine, { x: event.clientX, y: event.clientY });
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                        event.preventDefault();
                        const rect = event.currentTarget.getBoundingClientRect();
                        onMenu(routine, { x: rect.left + 48, y: rect.bottom });
                      }
                    }}
                  >
                    <span className="r-row-mark">
                      <Mark routine={routine} />
                    </span>
                    <span className="r-row-text">
                      <span className="r-row-name">{routine.name}</span>
                      <RowLine routine={routine} now={now} bot={each.name} />
                    </span>
                    {/* The row opens the routine's page (rule 10). */}
                    <ChevronIcon className="icon r-chevron r-row-chevron" />
                  </button>
                  {admin && <RoutineSwitch routine={routine} actions={actions} />}
                </div>
                {routine.waitingSessionKey && (
                  <div className="r-row-note r-run-status" role="status">
                    <strong>Waiting for you</strong>
                    <OpenChat
                      waiting
                      onClick={() => onOpenTask(routine.botId, routine.waitingSessionKey!)}
                    />
                  </div>
                )}
                {actions.notes[routine.id] && (
                  <p className="r-row-note" role="alert" data-testid="row-note">
                    {actions.notes[routine.id]}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {bot !== null && (
            <TimeZoneLine
              routines={rows}
              botId={each.id}
              botName={each.name}
              admin={admin}
              announce={announce}
            />
          )}
          {bot !== null && create && (
            <button type="button" className="button r-new-for" onClick={() => create(each.id)}>
              New routine for {each.name}
            </button>
          )}
        </section>
      ))}
    </>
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
      : `${gatewayUrl ?? ""}:${target}:${id}:${routine?.lastRunAt ?? ""}:${routine?.runningAt ?? ""}:${routine?.lastTurn ?? ""}:${routine?.waitingSessionKey ?? ""}`;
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

function Page({
  routine,
  runs,
  onRetry,
  older,
  now,
  onRun,
  onOpenTask,
  on,
  oneTask,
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
  /** Where a routine that runs in one task runs (`OneTask`). */
  oneTask: ReactNode;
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
  const nextZone = routine.schedule.kind === "at" ? null : nextRunZoneWords(routine, now, on);
  return (
    <>
      <p className="r-state" role="status" data-testid="routine-state">
        {routine.runningAt !== null ? (
          <>
            <span className="glyph" data-state="working" aria-hidden="true" />
            Running since {when(routine.runningAt, now, zoneOf(routine))}
          </>
        ) : !routine.enabled ? (
          routine.pausedReason === "imported" ? (
            BRING_WORDS.routinePaused(routine.importedFrom)
          ) : (
            "Paused. It won't run until resumed."
          )
        ) : routine.lastStatus === "error" ? (
          <>
            <span className="glyph" data-state="failed" aria-hidden="true" />
            The last run failed.
          </>
        ) : routine.schedule.kind === "at" ? (
          "Runs once."
        ) : (
          `Runs ${schedule.written ? `on "${schedule.text}"` : schedule.text[0]!.toLowerCase() + schedule.text.slice(1)}.`
        )}
      </p>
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
          <div>
            <dt>Next run</dt>
            <dd data-testid="routine-next">
              {nextRunWords(routine, now)}
              {nextZone && <small>{nextZone}</small>}
            </dd>
          </div>
        </dl>
        {oneTask}
      </section>
      <section className="r-section" aria-labelledby="r-runs">
        <h3 id="r-runs">Runs</h3>
        {runs.status === "loading" ? (
          <p className="r-hint">Loading runs…</p>
        ) : runs.status === "error" ? (
          <Retry text="Couldn't load runs." error={runs.error} onRetry={onRetry} />
        ) : runs.value.runs.length === 0 && routine.runningAt === null ? (
          <p className="r-hint" data-testid="no-runs">
            {routine.enabled && routine.nextRunAt !== null
              ? `No runs yet. The first is due ${when(routine.nextRunAt, now, zoneOf(routine))}.`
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
                : runOutcome(run, true);
              const at = when(run.runAt, now, viewer);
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
                    aria-label={`${at}${run.manual ? ", started by hand" : ""}, ${outcome.text}`}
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
                        {run.manual && <span className="r-faint"> · started by hand</span>}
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
                  {run.waiting && run.sessionKey && (
                    <OpenChat waiting onClick={() => onOpenTask(routine.botId, run.sessionKey!)} />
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
      </section>
    </>
  );
}

function RunView({
  gateway,
  routine,
  run,
  on,
  taskStatus,
  onOpenTask,
  workLinks,
}: {
  gateway: string;
  routine: Routine;
  run: RoutineRun;
  /** The machine the routine runs on. */
  on: string;
  taskStatus: Task["status"] | undefined;
  onOpenTask: (botId: string, key: string) => void;
  workLinks: WorkLinks | undefined;
}) {
  const bridge = useBridge();
  // A run that sent its message is read in its task, whichever task that is; one that did not
  // shows the engine's reason.
  const unsent = run.status !== "ok";
  const key = run.sessionKey;
  const [read, retry] = useKeyedRead(
    unsent || key === null
      ? null
      : `${gateway}:${routine.id}:${run.runId ?? run.runAt}:${run.turn}:${taskStatus}`,
    () =>
      bridge.invoke({
        type: "readRunConversation",
        id: routine.id,
        runId: run.runId,
        runAt: run.runAt,
        sessionKey: run.sessionKey,
      }),
  );
  const waiting = read.status === "ready" && read.value.status === "kept" && read.value.waiting;
  const chat = key !== null && (
    <OpenChat waiting={!!waiting} onClick={() => onOpenTask(routine.botId, key)} />
  );
  const outcome = runOutcome(run, true);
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
          {chat}
        </div>
      )}
      {unsent ? (
        <Note testId="run-not-kept">
          <p>
            <strong>{run.status === "error" ? "Failed" : "Skipped"}</strong>
          </p>
          {run.error !== null && <p data-testid="run-summary">{run.error}</p>}
          <div className="b-actions">
            {chat}
            {outcome.mark === "failed" && (
              <GetHelpButton
                quiet={false}
                subject={{ botId: routine.botId, routine: routine.id }}
              />
            )}
          </div>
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

/** One radio group with one tab stop: arrows move and choose, Home and End go to the ends. */
function ModeSwitch({
  mode,
  modes,
  onMode,
}: {
  mode: RoutinesMode;
  modes: Array<[RoutinesMode, string]>;
  onMode: (mode: RoutinesMode) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (event: KeyboardEvent) => {
    const at = modes.findIndex(([each]) => each === mode);
    const to =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (at + 1) % modes.length
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (at + modes.length - 1) % modes.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? modes.length - 1
              : -1;
    if (to < 0) return;
    event.preventDefault();
    onMode(modes[to]![0]);
    requestAnimationFrame(() =>
      ref.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus(),
    );
  };
  return (
    <div className="r-seg" role="radiogroup" aria-label="Show" ref={ref} onKeyDown={onKey}>
      {modes.map(([each, label]) => (
        <button
          key={each}
          type="button"
          role="radio"
          aria-checked={each === mode}
          tabIndex={each === mode ? 0 : -1}
          onClick={() => onMode(each)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function RoutinesView({
  state,
  info,
  owner,
  nav,
  onNav,
  onClose,
  onOpenTask,
  workLinks,
  narrow,
  phone,
}: {
  state: ClawtrateState;
  info: HostInfo;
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
}) {
  const now = useNow();
  const bridge = useBridge();
  const { routines: store, bots } = state;
  // The machine the routines run on.
  const on = machineName(state.connection);
  const gateway = state.connection.gatewayUrl ?? "";
  const [announcer, announce] = useAnnouncer();
  // Kept fewer routines than the gateway has: one bot's are read from the gateway when chosen.
  const [botRead, retryBot] = useKeyedRead(
    store.omitted > 0 && nav.bot !== null
      ? // A host started again starts at another target (a random one, so a repeat is only very
        // unlikely), so a list read before a host restarted is read again.
        `${gateway}:${state.connection.target}:${nav.bot}:${store.revision}:${store.omitted}`
      : null,
    () => bridge.invoke({ type: "readBotRoutines", botId: nav.bot! }),
  );

  const fromBot = store.omitted > 0 && botRead.status === "ready" ? botRead.value.routines : [];
  const routine = nav.routine
    ? [...store.routines, ...fromBot].find((each) => each.id === nav.routine)
    : undefined;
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
      (store.status === "loaded" &&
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
  const modes = phone ? MODES.slice(0, 2) : MODES;
  const mode = phone && nav.mode !== "list" ? "day" : nav.mode;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const place = `${nav.routine ?? ""}:${nav.run === null ? "" : "run"}`;
  useEffect(() => {
    headingRef.current?.focus();
  }, [place]);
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
  const listed =
    store.omitted > 0 && nav.bot !== null
      ? botRead.status === "ready"
        ? botRead.value.routines
        : []
      : store.routines.filter((each) => nav.bot === null || each.botId === nav.bot);
  const count = listed.length;
  const refresh = () => void bridge.invoke({ type: "refreshRoutines" });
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
  const admin = canAdmin(state.connection, info);
  const granted = useGranted(state.connection);
  const actions = useRoutineActions(
    announce,
    store.routines,
    store.listedOn,
    shownStamp(state.connection),
  );
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [deleting, setDeleting] = useState<Routine | null>(null);
  const [menu, setMenu] = useState<{ routine: Routine; x: number; y: number } | null>(null);
  const edit = (target: EditorTarget) => admin && setEditor(target);
  const remove = (routine: Routine) => admin && setDeleting(routine);
  const closeEditor = () => setEditor(null);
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
  const live = shown && !deleted ? shown.routine : null;
  const rowEntries = (routine: Routine): MenuEntry[] =>
    routineEntries(
      routine,
      actions,
      {
        page: () => onNav({ ...nav, routine: routine.id, run: null }),
        edit: () => edit({ mode: "edit", routine }),
        remove: () => remove(routine),
      },
      () => setMenu(null),
      admin ? undefined : [],
    );

  return (
    <main
      className="r-view"
      aria-label="Routines"
      data-r={!shown && mode !== "list" ? "calendar" : "list"}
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
              {nav.run
                ? `${shown.bot.name} · ${capital(when(nav.run.runAt, now, viewerZone()))}`
                : (madeWords(shown.routine, shown.bot.name) ?? shown.bot.name)}
            </p>
          </div>
        ) : (
          <h1 ref={headingRef} tabIndex={-1}>
            Routines
          </h1>
        )}
        <span className="spacer" />
        {!shown && (
          <ModeSwitch mode={mode} modes={modes} onMode={(next) => onNav({ ...nav, mode: next })} />
        )}
        {!shown && admin && store.status === "loaded" && (
          <button
            type="button"
            className={phone ? "icon-button" : "button"}
            data-variant={
              phone || (mode === "list" && !nav.bot && count === 0) ? undefined : "primary"
            }
            data-size={phone ? undefined : "sm"}
            aria-label={
              phone
                ? nav.bot
                  ? `New routine for ${bots.find((b) => b.id === nav.bot)?.name ?? nav.bot}`
                  : "New routine"
                : undefined
            }
            data-testid="new-routine"
            onClick={() => edit({ mode: "new", botId: nav.bot })}
          >
            {phone ? <PlusIcon /> : "New routine"}
          </button>
        )}
        {live && !nav.run && admin && (
          <PageActions
            routine={live}
            actions={actions}
            narrow={narrow}
            onEdit={() => edit({ mode: "edit", routine: live })}
            onDelete={() => remove(live)}
          />
        )}
      </header>
      <div className="r-body">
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
        {shown && !routine && !deleted && store.omitted > 0 && botRead.status === "error" && (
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
                taskStatus={run.turn === "running" ? runTask(state, run)?.status : undefined}
                onOpenTask={onOpenTask}
                workLinks={workLinks}
                on={on}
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
              {live && <RunNoteLine note={actions.runs[live.id]} paused={!live.enabled} />}
              <Page
                routine={shown.routine}
                runs={runs}
                onRetry={retryRuns}
                older={older}
                now={now}
                onOpenTask={onOpenTask}
                onRun={(each) => onNav({ ...nav, run: each })}
                on={on}
                oneTask={
                  shown.routine.target === "other" && (
                    <OneTask
                      routine={shown.routine}
                      tasks={state.tasksByBot[shown.routine.botId] ?? []}
                      onOpenTask={onOpenTask}
                    />
                  )
                }
              />
            </>
          )
        ) : (
          <>
            <div className="r-toolbar">
              <select
                className="b-select"
                aria-label="Bots"
                value={nav.bot ?? ""}
                onChange={(event) => onNav({ ...nav, bot: event.target.value || null })}
              >
                <option value="">All bots</option>
                {botOptions.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </select>
              {store.status === "loaded" && (
                <span data-testid="routine-count">
                  {count} {count === 1 ? "routine" : "routines"}
                </span>
              )}
            </div>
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
            {store.status === "error" && store.routines.length > 0 && (
              <Note tone="warn" testId="routines-stale">
                <p>
                  <strong>Couldn&apos;t refresh routines.</strong> {store.error} What is shown may
                  be out of date.
                </p>
                <button type="button" className="button" data-size="sm" onClick={refresh}>
                  Try again
                </button>
              </Note>
            )}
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
            ) : mode === "list" ? (
              <List
                routines={listed}
                bots={bots}
                bot={nav.bot}
                now={now}
                onOpenTask={onOpenTask}
                onOpen={(id) => onNav({ ...nav, routine: id, run: null })}
                admin={admin}
                actions={actions}
                onMenu={(routine, at) => setMenu({ routine, ...at })}
                announce={announce}
                create={admin ? (botId) => edit({ mode: "new", botId }) : null}
              />
            ) : (
              <Calendar
                gateway={gateway}
                routines={listed}
                bots={bots}
                days={mode === "day" ? 1 : mode === "3day" ? 3 : 7}
                now={now}
                onOpen={(id) => onNav({ ...nav, routine: id, run: null })}
              />
            )}
            {/* An engine inside this app runs routines only while the app is open. */}
            {state.connection.scopes.includes("owner") && store.status === "loaded" && (
              <p className="r-foot-note" data-testid="routines-local">
                Routines on {state.connection.computer ?? "this computer"} run only while Clawtrate
                is open.
              </p>
            )}
          </>
        )}
      </div>
      {granted && (
        <div className="r-foot">
          <GrantedBar />
        </div>
      )}
      {announcer}
      {menu && (
        <Menu
          label={menu.routine.name}
          className="rail-menu r-menu"
          // Kept inside the window: a menu at the last row opens upwards.
          style={{
            left: Math.max(8, Math.min(menu.x, innerWidth - 228)),
            top: Math.max(
              8,
              Math.min(menu.y, innerHeight - 8 - 40 * rowEntries(menu.routine).length),
            ),
          }}
          entries={rowEntries(menu.routine)}
          onClose={() => setMenu(null)}
        />
      )}
      {editor && (
        <Editor
          state={state}
          info={info}
          target={editor}
          onClose={closeEditor}
          onSaved={(routine, created) => {
            setEditor(null);
            announce(created ? "Routine created" : "Saved");
            if (created) onNav({ ...nav, routine: routine.id, run: null });
          }}
        />
      )}
      {deleting && (
        <DeleteRoutine
          routine={deleting}
          listedOn={store.listedOn}
          shown={shownStamp(state.connection)}
          onCancel={() => setDeleting(null)}
          onDeleted={() => {
            // A reply that comes back once this view is gone (closed, covered, another machine)
            // is said, focused and followed nowhere.
            if (!mounted.current) return;
            announce(`Deleted ${deleting.name}`);
            setDeleting(null);
            onNav({ ...nav, routine: null, run: null });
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
  onEdit,
  onDelete,
}: {
  routine: Routine;
  actions: RoutineActions;
  narrow: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [more, setMore] = useState<HTMLElement | null>(null);
  const starting = actions.runs[routine.id]?.status === "starting";
  const pending = routine.id in actions.pending;
  return (
    <div className="r-actions" data-testid="routine-actions">
      <button
        type="button"
        className="button"
        data-size="sm"
        disabled={starting}
        onClick={() => void actions.runNow(routine)}
      >
        {starting ? "Starting…" : routine.enabled ? "Run now" : "Run once now"}
      </button>
      {!narrow && (
        <>
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={pending}
            onClick={() => void actions.setEnabled(routine, !routine.enabled)}
          >
            {routine.enabled ? "Pause" : "Resume"}
          </button>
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
        onClick={(event) => setMore(more ? null : event.currentTarget)}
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
          entries={routineEntries(
            routine,
            actions,
            { edit: onEdit, remove: onDelete },
            () => setMore(null),
            narrow ? ["pause", "edit", "delete"] : ["delete"],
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
