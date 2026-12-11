// The Routines view (automation.md sections 3 to 7): every routine on the
// gateway by bot, or one bot's; the calendar; a routine's page with its runs;
// and a run's conversation. It takes the conversation's place in the main
// pane. With admin access a routine is created and changed in the editor, and
// paused, run and deleted from its row and its page (sections 9 and 10);
// without it nothing that writes is offered, and the access bar at the foot
// says how to ask for admin.

import { BRING_WORDS } from "../import/words.ts";
import { GetHelpButton } from "../GetHelp.tsx";
import {
  botIdFromSessionKey,
  mainTaskKey,
  type Bot,
  type CheckInsState,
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
import { AdminBar, GrantedBar, useAnnouncer, useGranted } from "../bots/parts.tsx";
import {
  canAdmin,
  DeleteRoutine,
  GatewayHooks,
  routineEntries,
  RoutineSwitch,
  RunNoteLine,
  TimeZoneLine,
  useRoutineActions,
  type RoutineActions,
} from "./Actions.tsx";
import { ADMIN_NEED, Editor, type EditorTarget } from "./Editor.tsx";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useEngineMachine } from "../bridge.tsx";
import { useCheckInsSection } from "../check-ins/CheckIns.tsx";
import { summary } from "../check-ins/words.ts";
import { BackIcon, ChevronIcon, ClockIcon, MoreIcon, PlusIcon } from "../icons.tsx";
import { Markdown } from "../Markdown.tsx";
import { Note } from "../bots/parts.tsx";
import { Calendar } from "./Calendar.tsx";
import { useKeyedRead, type Read } from "./read.ts";
import { shownStamp } from "../stamp.ts";
import {
  ownerOf,
  routineZone,
  runKey,
  runOutcome,
  ENGINE_RUN,
  scheduleWords,
  triggerWords,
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
import { atStart, engineMachine } from "../format.ts";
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

function lastWords(
  routine: Routine,
  now: number,
  engine: boolean,
): { text: string; failed: boolean } {
  if (routine.lastRunAt === null) return { text: "No runs yet", failed: false };
  const day = when(routine.lastRunAt, now, zoneOf(routine)).replace(/ \d+:\d+\s[AP]M$/u, "");
  const outcome =
    routine.lastStatus === "error"
      ? "failed"
      : routine.lastStatus === "skipped"
        ? "skipped"
        : engine
          ? ENGINE_RUN[routine.lastTurn ?? "started"].toLowerCase()
          : "succeeded";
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
function RowLine({
  routine,
  now,
  engine,
  bot,
}: {
  routine: Routine;
  now: number;
  engine: boolean;
  bot: string;
}) {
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
  const last = lastWords(routine, now, engine);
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

function rowLabel(routine: Routine, bot: string, now: number, engine: boolean): string {
  const schedule = rowSchedule(routine);
  if (routine.runningAt !== null) return `${routine.name}, ${bot}, running`;
  const made = madeWords(routine, bot);
  const by = made === null ? "" : `, made by ${bot}`;
  if (!routine.enabled) return `${routine.name}, ${bot}, paused, ${schedule}${by}`;
  const next =
    routine.nextRunAt === null ? "" : `, next run ${when(routine.nextRunAt, now, zoneOf(routine))}`;
  return `${routine.name}, ${bot}, ${schedule}${next}, ${lastWords(routine, now, engine).text.toLowerCase()}${by}`;
}

function Mark({ routine }: { routine: Routine }) {
  if (routine.runningAt !== null)
    return <span className="glyph" data-state="working" aria-hidden="true" />;
  if (routine.enabled && routine.lastStatus === "error")
    return <span className="glyph" data-state="failed" aria-hidden="true" />;
  return null;
}

function List({
  routines,
  bots,
  bot,
  now,
  checkIns,
  onOpen,
  admin,
  actions,
  onMenu,
  announce,
  create,
  engine,
}: {
  routines: Routine[];
  bots: Bot[];
  bot: string | null;
  now: number;
  checkIns: CheckInsState | undefined;
  onOpen: (id: string) => void;
  admin: boolean;
  actions: RoutineActions;
  onMenu: (routine: Routine, at: { x: number; y: number }) => void;
  announce: (text: string) => void;
  /** "New routine", with admin: in the empty state and under one bot's routines. */
  create: ((botId: string | null) => void) | null;
  /** On the engine a run says it started, not how it ended. */
  engine: boolean;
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
            {/* In the list across bots each group head says the bot's check-ins; with one
                bot chosen the block above already does. A bot the client does not hold is
                named by id, and its check-ins are not known here; nor are any bot's until
                they have been read. */}
            {bot === null &&
              checkIns?.status === "ready" &&
              checkIns.model === "heartbeat" &&
              checkIns.readBotIds?.includes(each.id) &&
              bots.some((held) => held.id === each.id) && (
                <span className="ci-summary" data-testid="check-in-summary">
                  {summary(checkIns?.jobs.find((job) => job.botId === each.id))}
                </span>
              )}
          </div>
          <ul className="r-rows" aria-label={each.name}>
            {rows.map((routine) => (
              <li key={routine.id}>
                <div
                  className="r-row"
                  data-paused={!routine.enabled || undefined}
                  data-testid="routine-row"
                  data-routine={routine.id}
                >
                  <button
                    type="button"
                    className="r-row-main"
                    aria-label={rowLabel(routine, each.name, now, engine)}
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
                      <RowLine routine={routine} now={now} engine={engine} bot={each.name} />
                    </span>
                    {/* The row opens the routine's page (rule 10). */}
                    <ChevronIcon className="icon r-chevron r-row-chevron" />
                  </button>
                  {admin && <RoutineSwitch routine={routine} actions={actions} />}
                </div>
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

/** Every bot with a routine, in the gateway's order, then any the client does not hold, named by id. */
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
  gateway: string,
  target: number,
  routine: Routine | undefined,
  listed: boolean,
  announce: (text: string, still: () => boolean) => void,
): [Read<RoutineRuns>, () => void, OlderRuns] {
  const bridge = useBridge();
  const id = routine?.id ?? null;
  const [first, retry] = useKeyedRead(
    // A new host target (a restarted host) reads the first page again, which drops older pages.
    id === null
      ? null
      : `${gateway}:${target}:${id}:${routine?.lastRunAt ?? ""}:${routine?.runningAt ?? ""}:${routine?.lastTurn ?? ""}`,
    () => bridge.invoke({ type: "readRoutineRuns", id: id!, offset: 0 }),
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
  const load = () => {
    const shown = current?.shown ?? after;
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
    current ? { status: "ready", value: current.shown } : first,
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

function runsIn(routine: Routine, bot: string): string {
  if (routine.target === "isolated") return "A new conversation each time";
  if (routine.target === "main") return `${bot}'s main conversation`;
  return "The conversation it was made in";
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

function resultsWords(routine: Routine): string {
  if (routine.delivery === "none") return "Kept with the run";
  if (routine.deliveryChannel) return `Sent to ${routine.deliveryChannel}`;
  if (routine.delivery === "webhook") return "Posted to a webhook the gateway names";
  return "Announced to the gateway's channels";
}

function Instruction({ routine, bot }: { routine: Routine; bot: string }) {
  if (routine.payload === "agentTurn") return <p className="r-instruction">{routine.text}</p>;
  // On both OpenClaw versions the bot gets the reminder in a turn of its own and may answer it
  // (docs/decisions.md, "What a reminder does").
  if (routine.payload === "systemEvent")
    return (
      <>
        <p className="r-hint">
          {bot} gets this reminder in its main conversation, uses its model, and may answer there:
        </p>
        <p className="r-instruction">{routine.text}</p>
      </>
    );
  return (
    <>
      <p className="r-hint">Runs a command on the gateway, not a bot:</p>
      <p className="r-instruction r-mono">{routine.text}</p>
    </>
  );
}

function Page({
  routine,
  runs,
  onRetry,
  older,
  bot,
  now,
  onRun,
  hooks,
  engine,
  oneTask,
}: {
  routine: Routine;
  runs: Read<RoutineRuns>;
  onRetry: () => void;
  older: OlderRuns;
  bot: Bot;
  now: number;
  onRun: (run: RoutineRun) => void;
  /** With admin: the gateway's hook address, under Triggers (F-349). */
  hooks: ReactNode;
  /** On the engine: no webhooks, no delivery, and no gateway keeping runs for a time. */
  engine: boolean;
  /** On the engine, where a routine that runs in one task runs (`OneTask`). */
  oneTask: ReactNode;
}) {
  // On the engine, the machine the routine runs on, named where the gateway was.
  const on = useEngineMachine();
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
  const nextZone = nextRunZoneWords(routine, now, on);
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
        ) : (
          `Runs ${schedule.written ? `on "${schedule.text}"` : schedule.text[0]!.toLowerCase() + schedule.text.slice(1)}.`
        )}
      </p>
      <section className="r-section">
        <h3>Instruction</h3>
        <Instruction routine={routine} bot={bot.name} />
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
                  {routine.schedule.kind === "cron" && (
                    <small>{engine ? "in cron format" : "in the gateway's cron format"}</small>
                  )}
                </>
              ) : (
                scheduleWords(routine.schedule).text
              )}
            </dd>
          </div>
          {routine.schedule.kind !== "every" && routine.schedule.kind !== "other" && (
            <div>
              <dt>Time zone</dt>
              <dd>
                {tz ? (
                  <>
                    {zoneCity(tz)}
                    <small>{tz}</small>
                  </>
                ) : (
                  "The gateway's own time zone"
                )}
              </dd>
            </div>
          )}
          <div>
            <dt>Next run</dt>
            <dd data-testid="routine-next">
              {nextRunWords(routine, now)}
              {nextZone && <small>{nextZone}</small>}
            </dd>
          </div>
          {routine.gated && (
            <div>
              <dt>Starts</dt>
              <dd>As the gateway decides, from a check or spacing set on it</dd>
            </div>
          )}
          {!engine && (
            <>
              <div>
                <dt>Runs in</dt>
                <dd>{runsIn(routine, bot.name)}</dd>
              </div>
              <div>
                <dt>Results</dt>
                <dd>{resultsWords(routine)}</dd>
              </div>
              <div>
                <dt>Triggers</dt>
                <dd>
                  {triggerWords(routine, on)}
                  <small>This gateway&apos;s webhooks start a bot directly, not a routine.</small>
                  {hooks}
                </dd>
              </div>
            </>
          )}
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
              const outcome = runOutcome(run, engine);
              const at = when(run.runAt, now, viewer);
              return (
                <li key={runKey(run.jobId, run.runId, run.runAt)}>
                  <button
                    type="button"
                    className="r-run"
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
                        data-tone={outcome.mark === "failed" ? "danger" : undefined}
                      >
                        {outcome.text}
                      </span>
                    </span>
                    <ChevronIcon className="icon r-chevron" />
                  </button>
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
        {!engine && (
          <p className="r-foot-note">
            The list starts with up to 20 runs that finished most recently. By default the gateway
            keeps 7 days of runs, and each run&apos;s conversation for 24 hours; it can be set to
            keep them longer.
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
  bot,
  mainKey,
  onOpenTask,
  engine,
}: {
  gateway: string;
  routine: Routine;
  run: RoutineRun;
  bot: Bot;
  mainKey: string;
  onOpenTask: (botId: string, key: string) => void;
  /**
   * On the engine a run that sent its message is read in its task, whichever task that is; one that
   * did not shows the engine's reason.
   */
  engine: boolean;
}) {
  const bridge = useBridge();
  const on = useEngineMachine();
  // The run's own session says it was an agent turn, whatever the routine was edited to since.
  const isolated = engine || run.sessionKey?.includes(`:cron:${run.jobId}:run:`) === true;
  const unsent = engine && run.status !== "ok";
  // A recorded session outranks what the routine runs now: an edit to a command
  // later does not take an earlier run's conversation away.
  const command = routine.payload === "other" && run.sessionKey === null;
  // The run's recorded session is the only evidence of the conversation it used: the
  // gateway writes a job's updatedAtMs as its last run's end, so no timestamp can
  // bound an edit, and the routine's current target may not be the one it ran with.
  const session = command || isolated || run.sessionKey === null ? null : run.sessionKey;
  const shared = session !== null;
  const main = session === mainKey;
  const conversation = main
    ? `${bot.name}'s main conversation`
    : session
      ? `the shared conversation (${session})`
      : "a shared conversation";
  const [read, retry] = useKeyedRead(
    command || shared || unsent || run.sessionKey === null
      ? null
      : `${gateway}:${routine.id}:${run.runId ?? run.runAt}`,
    () =>
      bridge.invoke({
        type: "readRunConversation",
        id: routine.id,
        runId: run.runId,
        runAt: run.runAt,
        sessionKey: run.sessionKey,
      }),
  );
  const outcome = runOutcome(run, engine);
  const facts = [
    run.provider && run.model ? `${run.provider}/${run.model}` : run.model,
    run.inputTokens !== null && run.outputTokens !== null
      ? `${run.inputTokens} in, ${run.outputTokens} out tokens`
      : null,
  ].filter(Boolean);
  // A run with no summary returned nothing the gateway kept: its status is in the foot, not
  // offered as its result (#847).
  const summaryLine = (label: string) => (
    <p data-testid="run-summary">
      {run.summary === null
        ? `${on === undefined ? "The gateway" : atStart(on)} recorded nothing this run returned.`
        : `${label} ${run.summary}`}
    </p>
  );
  const returned = summaryLine("What the run returned:");
  return (
    <div className="r-convo" data-testid="run-view">
      {unsent ? (
        <Note testId="run-not-kept">
          <p>
            <strong>{run.status === "error" ? "Failed" : "Skipped"}</strong>
          </p>
          {run.error !== null && <p data-testid="run-summary">{run.error}</p>}
        </Note>
      ) : command || shared ? (
        <Note testId="run-not-kept">
          <p>
            {command ? (
              <>
                <strong>A command runs on the gateway, not a bot,</strong> so this run has no
                conversation.
              </>
            ) : (
              <>
                <strong>This run happened in {conversation}.</strong> Its turn is there among the
                others; the gateway doesn&apos;t keep it apart.
              </>
            )}
          </p>
          {returned}
          {session && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => onOpenTask(botIdFromSessionKey(session) ?? bot.id, session)}
            >
              {main ? `Open ${conversation}` : "Open conversation"}
            </button>
          )}
        </Note>
      ) : run.sessionKey === null ? (
        <Note testId="run-not-kept">
          <p>
            <strong>Clawtrate can&apos;t confirm which conversation this run used.</strong> The
            gateway recorded no session for it, and the routine may have been edited since it ran.
          </p>
          {/* A reminder's run on OpenClaw 2026.10.6 records the reminder's own text here, not the
              bot's answer (docs/decisions.md, "What a reminder does"). */}
          {summaryLine("What the gateway recorded:")}
        </Note>
      ) : read.status === "loading" ? (
        <p className="r-hint">Loading this run…</p>
      ) : read.status === "error" ? (
        <Retry text="Couldn't load this run." error={read.error} onRetry={retry} />
      ) : read.value.status === "kept" ? (
        <>
          <div className="r-sched" data-testid="scheduled-message">
            <div className="r-sched-head">
              <ClockIcon />{" "}
              {engine
                ? "The routine's message, as it was sent"
                : "Scheduled message, as the gateway recorded it"}
            </div>
            <p>{read.value.message}</p>
            {read.value.messageCut && (
              <p className="r-hint" data-testid="scheduled-message-cut">
                The rest of this message is longer than Clawtrate shows.
              </p>
            )}
          </div>
          {read.value.items.map((item) =>
            item.blocks.map((block, index) =>
              block.kind === "text" && item.role === "assistant" ? (
                <div key={`${item.id}:${index}`} className="bubble r-bubble" data-role="assistant">
                  <Markdown text={block.text} />
                </div>
              ) : block.kind === "tool-call" ? (
                <p key={`${item.id}:${index}`} className="r-step">
                  Used {block.name}
                  {block.result?.isError ? ", which failed" : ""}
                </p>
              ) : null,
            ),
          )}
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
            ) : engine ? (
              <strong>This run has no conversation to show.</strong>
            ) : (
              <>
                <strong>Clawtrate can&apos;t show this run&apos;s conversation.</strong> The gateway
                returned none for it. By default it keeps a run&apos;s conversation for 24 hours, so
                an older one may have been removed.
              </>
            )}
          </p>
          {returned}
        </Note>
      )}
      <div className="r-run-foot">
        {!engine && "This run has finished. "}A run can&apos;t be answered; to change what it does,
        edit the routine.{" "}
        {!unsent && (
          <span data-tone={outcome.mark === "failed" ? "danger" : undefined}>{outcome.text}</span>
        )}
        {facts.length > 0 && <span className="r-run-facts">{facts.join(" · ")}</span>}
        {/* A failed run's Get help (#1649, F-654): the routine's bot, and its recorded outcome. */}
        {outcome.mark === "failed" && (
          <span className="r-run-help">
            <GetHelpButton subject={{ botId: routine.botId, routine: routine.id }} />
          </span>
        )}
      </div>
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
  nav,
  onNav,
  onClose,
  onOpenTask,
  narrow,
  phone,
}: {
  state: ClawtrateState;
  info: HostInfo;
  nav: RoutinesNav;
  onNav: (nav: RoutinesNav) => void;
  onClose: () => void;
  onOpenTask: (botId: string, key: string) => void;
  /** Below 800 px: the header has less room. */
  narrow: boolean;
  /** One pane: the view switch offers List and Day, and Back goes to the bots. */
  phone: boolean;
}) {
  const now = useNow();
  const bridge = useBridge();
  const { routines: store, bots } = state;
  const engine = state.connection.engine === true;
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
    gateway,
    state.connection.target,
    running ? undefined : shown?.routine,
    !nav.run,
    announce,
  );
  const match =
    named !== null && runs.status === "ready"
      ? runs.value.runs.find((each) => each.runAt === named)
      : undefined;
  useEffect(() => {
    if (match) onNav({ ...nav, run: match });
  }, [match, nav, onNav]);
  const run = isRun(nav.run) ? nav.run : undefined;
  const deleted =
    shown !== null &&
    !routine &&
    (store.removed?.id === nav.routine ||
      (store.status === "loaded" &&
        (store.omitted === 0 || (botRead.status === "ready" && botRead.value.omitted === 0))));
  const ranOnce =
    deleted && store.removed?.id === nav.routine && store.removed.ranOnce ? store.removed : null;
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
  // The chosen bot's check-ins (automation.md section 13) above its routines,
  // in list mode only: the hook reads on entering and mounts the dialog, and
  // its draft lives here for as long as the block does.
  const chosen =
    nav.bot !== null && !shown && mode === "list"
      ? (bots.find((each) => each.id === nav.bot) ?? null)
      : null;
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
  // Read in the list across bots too: its group heads say each bot's check-ins.
  const checkInsSection = useCheckInsSection({
    active: !shown && mode === "list",
    checkIns: state.checkIns,
    bots: chosen ? [chosen] : bots,
    connection: state.connection,
    info,
    announce,
    toNav: null,
  });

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
            data-variant={phone ? undefined : "primary"}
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
              {ranOnce ? (
                <>
                  <strong>This routine ran once, and the gateway removed it.</strong>
                  {ranOnce.runAt !== null &&
                    ` Its run succeeded ${when(ranOnce.runAt, now, viewerZone())}.`}{" "}
                  The gateway keeps nothing more of it, so once you leave this page it isn&apos;t
                  shown again.
                </>
              ) : (
                <>
                  <strong>This routine was deleted.</strong> It won&apos;t run again.
                </>
              )}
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
                bot={shown.bot}
                mainKey={
                  state.tasksByBot[shown.bot.id]?.find((task) => task.isMain)?.key ??
                  mainTaskKey(shown.bot.id)
                }
                onOpenTask={onOpenTask}
                engine={engine}
              />
            ) : running ? (
              <p className="r-hint" role="status" data-testid="run-starting">
                Running…
              </p>
            ) : runs.status === "error" ? (
              <Retry text="Couldn't load this run." error={runs.error} onRetry={retryRuns} />
            ) : runs.status === "ready" && !match ? (
              <p className="r-hint" data-testid="run-gone">
                {engine
                  ? "This run isn't among the latest 20 runs for this routine now."
                  : "This run isn't among the 20 the gateway lists for this routine now."}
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
                bot={shown.bot}
                now={now}
                onRun={(each) => onNav({ ...nav, run: each })}
                hooks={
                  live && admin ? <GatewayHooks gatewayUrl={state.connection.gatewayUrl} /> : null
                }
                engine={engine}
                oneTask={
                  engine &&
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
            {store.schedulerOn === false && (
              <Note tone="warn" testId="scheduler-off">
                <p>
                  <strong>The gateway&apos;s scheduler is off.</strong> Routines don&apos;t run on
                  their schedule until it is turned on.
                </p>
              </Note>
            )}
            {store.omitted > 0 && (
              <Note testId="routines-omitted">
                <p>
                  <strong>{omittedWords(store.omitted, engineMachine(state.connection))}</strong>{" "}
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
              <>
                {/* The engine's check-ins are its routines: no check-ins of a bot's own above them. */}
                {chosen && !engine && (
                  <section
                    className="r-checkins"
                    data-testid="routines-check-ins"
                    aria-labelledby="r-check-ins-title"
                  >
                    <h2 id="r-check-ins-title">Check-ins</h2>
                    {checkInsSection.body}
                  </section>
                )}
                <List
                  routines={listed}
                  bots={bots}
                  bot={nav.bot}
                  now={now}
                  checkIns={state.checkIns}
                  onOpen={(id) => onNav({ ...nav, routine: id, run: null })}
                  admin={admin}
                  actions={actions}
                  onMenu={(routine, at) => setMenu({ routine, ...at })}
                  announce={announce}
                  create={admin ? (botId) => edit({ mode: "new", botId }) : null}
                  engine={engine}
                />
              </>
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
            {engine && state.connection.scopes.includes("owner") && store.status === "loaded" && (
              <p className="r-foot-note" data-testid="routines-local">
                Routines on {state.connection.computer ?? "this computer"} run only while Clawtrate
                is open.
              </p>
            )}
          </>
        )}
      </div>
      {granted ? (
        <div className="r-foot">
          <GrantedBar />
        </div>
      ) : (
        !admin && (
          <div className="r-foot">
            <AdminBar connection={state.connection} info={info} need={ADMIN_NEED} />
          </div>
        )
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
