// The Calendar tab (automation.md section 4, F-197): a day, three days or a week, in the viewer's
// own time. A strip of the week's days, each with a dot for what it holds, then each day's list:
// the runs the engine recorded as due that day, each with how it went and opening that run, and
// the times to come from each routine's next run on, computed from its schedule. A routine that
// runs more than four times a day is one row on each coming day it runs; its recorded runs are
// still listed. A day from today on can start a routine that runs once on it.

import { SignInButton } from "../setup/SignInButton.tsx";
import {
  CLOCK_HOURS,
  type Bot,
  type CalendarRuns,
  type Routine,
  type RoutineRun,
} from "@clawtrate/core";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateSelector } from "../bridge.tsx";
import { Note } from "../bots/parts.tsx";
import { awayWait } from "../bots/works-on-words.ts";
import { focusUnmoved } from "../chat-focus.ts";
import { haptic } from "../haptics.ts";
import { BackIcon, ChevronIcon, PlusIcon } from "../icons.tsx";
import { useAway } from "./away.ts";
import { STARTED_BY_HAND, outcomeOf, useHere } from "./History.tsx";
import { runRevision, runTask, TURN_ENDED } from "./runHistory.ts";
import { useKeyedRead } from "./read.ts";
import {
  frequent,
  hasOccurrence,
  occurrences,
  ownerOf,
  runKey,
  scheduleWords,
  viewerZone,
  wallMinutes,
} from "./schedule.ts";
import { waitingSince } from "./words.ts";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type Chip = {
  key: string;
  routine: Routine;
  at: number;
  /** What ran then, as the engine recorded it. */
  run?: RoutineRun;
  running: boolean;
  /** Due then, and waiting for its bot's folder since. */
  waits?: true;
  /** Left out by hand. */
  skipped?: true;
};

function startOfDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function addDays(ms: number, days: number): number {
  const date = new Date(ms);
  date.setDate(date.getDate() + days);
  // A day whose midnight the clocks skip starts at 1:00, and the day after it at midnight again.
  return startOfDay(date.getTime());
}

/** Nine on this calendar day, then the next local hour, at most its last whole minute. */
function suggest(day: number, now: number): Date | null {
  const at = new Date(day);
  at.setHours(9, 0, 0, 0);
  if (at.getTime() > now) return at;
  const last = addDays(day, 1) - 60_000;
  if (last <= now) return null;
  at.setHours(new Date(now).getHours() + 1);
  return new Date(Math.min(at.getTime(), last));
}

/** "Today", else the day's whole name. */
const dayName = (ms: number, now: number) =>
  startOfDay(ms) === startOfDay(now) ? "Today" : DAY_NAMES[new Date(ms).getDay()]!;
const fullDate = (ms: number) =>
  new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(ms);
/** "December 2026", or "Dec – Jan 2027" for dates across two months. */
function monthsOf(from: number, last: number): string {
  const month = (ms: number) =>
    new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(ms);
  const a = new Date(from);
  const b = new Date(last);
  if (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()) return month(from);
  const short = (ms: number, year: boolean) =>
    new Intl.DateTimeFormat("en-US", {
      month: "short",
      ...(year ? { year: "numeric" } : {}),
    }).format(ms);
  return `${a.getFullYear() === b.getFullYear() ? short(from, false) : month(from)} – ${short(last, true)}`;
}
/** Monday of the week `ms` is in. */
const weekOf = (ms: number) => addDays(startOfDay(ms), -((new Date(ms).getDay() + 6) % 7));
const dateName = (ms: number) =>
  new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(ms);
/** "Thu Nov 19": a day's list and every chip and band in it are named by it. */
const dayLabel = (ms: number) =>
  new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" })
    .format(ms)
    .replace(",", "");
const timeName = (ms: number) =>
  new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", ...CLOCK_HOURS }).format(
    ms,
  );

/** A top-of-the-hour cron schedule may start up to 5 minutes late, which the gateway does on purpose. */
const mayStagger = (routine: Routine) =>
  routine.schedule.kind === "cron" && /^0\s/u.test(routine.schedule.expr ?? "");

export type CalendarDays = 1 | 3 | 7;

const SPANS: Array<[CalendarDays, string]> = [
  [1, "Day"],
  [3, "3 days"],
  [7, "Week"],
];

/** Day, 3 days and Week: one radio group with one tab stop, as the arrows move and choose. */
function SpanSwitch({
  days,
  onDays,
}: {
  days: CalendarDays;
  onDays: (days: CalendarDays) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (event: KeyboardEvent) => {
    const at = SPANS.findIndex(([each]) => each === days);
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    const unmoved = focusUnmoved();
    onDays(SPANS[(at + step + SPANS.length) % SPANS.length]![0]);
    requestAnimationFrame(() => {
      if (unmoved()) ref.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    });
  };
  return (
    <div className="r-seg" role="radiogroup" aria-label="Show" ref={ref} onKeyDown={onKey}>
      {SPANS.map(([each, label]) => (
        <button
          key={each}
          type="button"
          role="radio"
          aria-checked={each === days}
          tabIndex={each === days ? 0 : -1}
          onClick={() => onDays(each)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function Calendar({
  scope,
  routines,
  botId,
  bots,
  days,
  onDays,
  now,
  onOpen,
  onOpenPage,
  onOpenRun,
  onAdd,
}: {
  /** The connection and bot in view, null while hidden or offline. */
  scope: string | null;
  routines: Routine[];
  /** One bot's routines only: their runs are read from that bot's whole list. */
  botId: string | null;
  bots: Bot[];
  days: CalendarDays;
  onDays: (days: CalendarDays) => void;
  now: number;
  /** A time to come or a band: its routine. */
  onOpen: (id: string) => void;
  /** A skipped run: its routine's page, where Undo is. */
  onOpenPage: (id: string) => void;
  /** A recorded run: that run, never its routine's editor. */
  onOpenRun: (run: RoutineRun) => void;
  /** With admin access: a new routine that runs once on the day, from today on. */
  onAdd: ((wall: Date) => void) | null;
}) {
  // The day the view is about: the first of three, or the one day, or any day of its week.
  const [cursor, setCursor] = useState(() => startOfDay(now));
  const start = days === 7 ? weekOf(cursor) : cursor;
  const columns = Array.from({ length: days }, (_, index) => addDays(start, index));
  const end = addDays(start, days);
  // The strip: three days' own, else the week of the day.
  const strip =
    days === 3 ? columns : Array.from({ length: 7 }, (_, index) => addDays(weekOf(cursor), index));
  const from = strip[0]!;
  const to = addDays(strip.at(-1)!, 1);
  const bridge = useBridge();
  const here = useHere();
  const engine = here.engine === true;
  const accounts = useClawtrateSelector((state) => state.accounts);
  const workMachines = useClawtrateSelector((state) => state.workMachines);
  const away = useAway();
  const listedNow = useClawtrateSelector((state) => state.routines.routines);
  const tasks = {
    bots: useClawtrateSelector((state) => state.bots),
    tasksByBot: useClawtrateSelector((state) => state.tasksByBot),
    discovery: useClawtrateSelector((state) => state.discovery),
  };
  const range = scope && `${scope}:${from}:${to}`;
  const [recorded, retry] = useKeyedRead(range, () =>
    bridge.invoke({ type: "readCalendarRuns", from, to, ...(botId === null ? {} : { botId }) }),
  );
  const byId = useMemo(() => new Map(routines.map((each) => [each.id, each])), [routines]);
  const [last, setLast] = useState({
    range,
    byId,
    read: null as CalendarRuns | null,
    asked: new Set<string>(),
  });
  const read =
    recorded.status === "ready" ? recorded.value : last.range === range ? last.read : null;
  // Read from another list than the one shown, which changed meanwhile: not every run is here until
  // the list is read again, and with it these runs.
  const stale =
    read !== null &&
    (read.ids.length !== routines.length || routines.some((each) => !read.ids.includes(each.id)));
  useEffect(() => {
    if (stale && recorded.status === "ready") void bridge.invoke({ type: "refreshRoutines" });
  }, [bridge, stale, recorded.status, read]);
  const complete = read !== null && !read.partial && !stale;
  const viewer = viewerZone();
  const gridRef = useRef<HTMLDivElement>(null);

  const chips: Chip[] = [];
  const asked = new Set<string>();
  const ended = new Set<string>();
  for (const run of read?.runs ?? []) {
    const routine = byId.get(run.jobId);
    if (!routine) continue;
    const key = runKey(run.jobId, run.runId, run.runAt);
    const latest = run.runAt === routine.lastRunAt;
    if (latest && ((run.turn && run.turn !== "running") || run.status === "error"))
      ended.add(run.jobId);
    // The shell updates tasks before the routine list. Follow the task only if the list
    // doesn't follow this turn, as for a bot beyond its limit. A skip can keep the last turn.
    if (engine && run.turn === "running") {
      const listed = listedNow.find((each) => each.id === run.jobId);
      const followed =
        listed?.lastTurn === "running" &&
        (listed.lastRunAt === run.runAt || listed.lastStatus === "skipped");
      const status = followed ? undefined : runTask(tasks, run)?.status;
      if (status && TURN_ENDED.has(status)) {
        if (latest && recorded.status === "loading") ended.add(run.jobId);
        asked.add(`${key}:${status}`);
      } else if (
        (status === "waiting" && !run.waiting) ||
        (status === "running" && (run.waitsOn || (run.waiting && !run.waitingSessionKey)))
      ) {
        asked.add(`${key}:${status}`);
      }
    }
    // At the time it was due; still the run the engine decided on, by its id or when it fired.
    const at = run.dueAt ?? run.runAt;
    chips.push({ key, routine, at, run, running: false });
  }
  const behind = [...asked].some((key) => !last.asked.has(key));
  const changed =
    last.byId.size !== byId.size ||
    routines.some((each) => {
      const was = last.byId.get(each.id);
      if (!was || was.lastRunAt !== each.lastRunAt || was.runningAt !== each.runningAt) return true;
      // A task may have already prompted the read by the time its bot's list catches up.
      if (was.lastTurn === "running" && each.lastTurn !== "running" && ended.has(each.id))
        return false;
      return runRevision(was) !== runRevision(each);
    });
  if (
    last.range !== range ||
    last.read !== read ||
    changed ||
    behind ||
    last.asked.size !== asked.size
  ) {
    if (range && range === last.range && (changed || behind)) retry();
    setLast({ range, read, byId, asked });
  }
  // A time drawn with what ran then isn't drawn again as running, waiting or to come.
  const drawn = new Set(chips.map((chip) => `${chip.routine.id}:${chip.at}`));
  const add = (chip: Chip) => {
    const key = `${chip.routine.id}:${chip.at}`;
    if (drawn.has(key)) return;
    drawn.add(key);
    chips.push(chip);
  };
  // The engine may still have this time ahead of it, even after Undo on a fast device.
  // Only the recorded time can precede the viewer's clock. Projections still start at now.
  const pending = (routine: Routine, start: number, end: number) => {
    const due = routine.nextRunAt;
    if (
      !routine.enabled ||
      due === null ||
      due === routine.skipAt ||
      due < start ||
      due >= end ||
      due >= now ||
      drawn.has(`${routine.id}:${due}`)
    )
      return null;
    return due;
  };
  for (const routine of routines) {
    if (routine.runningAt !== null && routine.runningAt >= from && routine.runningAt < to)
      add({
        key: runKey(routine.id, null, routine.runningAt),
        routine,
        at: routine.runningAt,
        running: true,
      });
    const { skipAt } = routine;
    if (skipAt !== undefined && skipAt >= from && skipAt < to)
      add({
        key: `skip:${routine.id}:${skipAt}`,
        routine,
        at: skipAt,
        running: false,
        skipped: true,
      });
    if (frequent(routine)) continue;
    const due = pending(routine, from, to);
    if (due !== null) {
      const waits = waitingSince(routine, ownerOf(bots, routine.botId), now) !== null;
      if (engine || waits)
        add({
          key: `next:${routine.id}:${due}`,
          routine,
          at: due,
          running: false,
          ...(waits && { waits: true }),
        });
    }
    for (const at of occurrences(routine, Math.max(from, now), to, engine))
      add({ key: `next:${routine.id}:${at}`, routine, at, running: false });
  }
  chips.sort((a, b) => a.at - b.at || a.routine.name.localeCompare(b.routine.name));
  const chipsOn = (day: number) =>
    chips.filter((chip) => chip.at >= day && chip.at < addDays(day, 1));
  // A band only on a day it still runs.
  const bandsOn = (day: number) => {
    const end = addDays(day, 1);
    return routines.filter(
      (each) =>
        frequent(each) &&
        ((engine && pending(each, day, end) !== null) ||
          (end > now && hasOccurrence(each, Math.max(day, now), end, engine))),
    );
  };
  const headId = useId();

  const move = (by: number) => {
    setCursor((current) => addDays(current, by));
    haptic("align");
  };
  // Left and Right: the row closest in time on the nearest earlier or later day that has one.
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const chip = (event.target as HTMLElement).closest<HTMLElement>("[data-minute]");
    const lists = [...(gridRef.current?.querySelectorAll<HTMLElement>(".r-cal-day") ?? [])];
    const day = chip ? lists.findIndex((list) => list.contains(chip)) : -1;
    if (!chip || day < 0) return;
    event.preventDefault();
    const minute = Number(chip.dataset.minute);
    const step = event.key === "ArrowLeft" ? -1 : 1;
    for (let other = day + step; other >= 0 && other < lists.length; other += step) {
      const candidates = [...lists[other]!.querySelectorAll<HTMLElement>("[data-minute]")];
      if (candidates.length === 0) continue;
      const closest = candidates.reduce((best, each) =>
        Math.abs(Number(each.dataset.minute) - minute) <
        Math.abs(Number(best.dataset.minute) - minute)
          ? each
          : best,
      );
      closest.focus();
      return;
    }
  };
  const step = days === 1 ? "day" : `${days} days`;
  const today = startOfDay(now);

  return (
    <div className="r-calendar" data-testid="calendar" data-days={days}>
      <div className="r-period">
        <h2 className="r-cal-range" role="status" data-testid="calendar-range">
          {monthsOf(start, addDays(end, -1))}
        </h2>
        <SpanSwitch days={days} onDays={onDays} />
        <div className="r-step">
          <button
            type="button"
            className="icon-button"
            aria-label={days === 1 ? "Previous day" : `Previous ${step}`}
            onClick={() => move(-days)}
          >
            <BackIcon />
          </button>
          <button type="button" className="button r-today" onClick={() => setCursor(today)}>
            Today
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={days === 1 ? "Next day" : `Next ${step}`}
            onClick={() => move(days)}
          >
            <ChevronIcon />
          </button>
        </div>
      </div>
      {recorded.status === "error" ? (
        <Note tone="warn" testId="calendar-error">
          <p>
            <strong>Couldn&apos;t load the runs on these days.</strong> {recorded.error}
          </p>
          <button type="button" className="button" data-size="sm" onClick={retry}>
            Try again
          </button>
        </Note>
      ) : (
        read !== null &&
        !complete && (
          <Note testId="calendar-partial">
            <p>
              <strong>Some runs on these days aren&apos;t shown.</strong>
            </p>
          </Note>
        )
      )}
      <div className="r-week" data-trio={days === 3 || undefined}>
        {strip.map((day) => {
          const ids = new Set(chipsOn(day).map(({ routine }) => routine.id));
          for (const routine of bandsOn(day)) ids.add(routine.id);
          const count = ids.size;
          return (
            <button
              type="button"
              key={day}
              aria-current={day === today ? "date" : undefined}
              aria-pressed={days === 1 && day === cursor}
              aria-label={`${fullDate(day)}, ${count} ${count === 1 ? "routine" : "routines"}`}
              onClick={() => {
                setCursor(day);
                onDays(1);
                haptic("align");
              }}
            >
              <span>{DAY_NAMES[new Date(day).getDay()]!.slice(0, 3)}</span>
              <strong>{new Date(day).getDate()}</strong>
              <small aria-hidden="true">
                {Array.from({ length: Math.min(4, count) }, (_, index) => (
                  <i key={index} />
                ))}
              </small>
            </button>
          );
        })}
      </div>
      <div
        ref={gridRef}
        className="r-cal"
        role="group"
        aria-label="Routines by day"
        onKeyDown={onKey}
      >
        {columns.map((day, dayIndex) => {
          const mine = chipsOn(day);
          const bands = bandsOn(day);
          const label = dayLabel(day);
          const empty = mine.length === 0 && bands.length === 0;
          return (
            <section key={day} className="r-agenda-day">
              <div className="r-dayhead">
                <h3 id={`${headId}-${dayIndex}`} className="r-cal-dayhead">
                  {dayName(day, now)} <span>{dateName(day)}</span>
                </h3>
                {onAdd && suggest(day, now) && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`New routine on ${fullDate(day)}`}
                    title="New routine on this day"
                    onClick={() => {
                      // A press can arrive after the last minute, including after sleep.
                      const wall = suggest(day, Date.now());
                      if (wall) onAdd(wall);
                    }}
                  >
                    <PlusIcon />
                  </button>
                )}
              </div>
              <ul
                className="r-cal-day"
                aria-labelledby={`${headId}-${dayIndex}`}
                data-testid="calendar-day"
              >
                {empty && complete && <li className="r-free">Nothing scheduled.</li>}
                {bands.map((routine) => {
                  const bot = ownerOf(bots, routine.botId);
                  const words = `${scheduleWords(routine.schedule).text} · ${routine.name}`;
                  return (
                    <li key={`band:${routine.id}`}>
                      <button
                        type="button"
                        className="r-event r-cal-band"
                        aria-label={`${words}, ${label}`}
                        onClick={() => onOpen(routine.id)}
                      >
                        <span className="r-event-time" aria-hidden="true" />
                        <Avatar bot={bot} />
                        {/* No time of its own: how often it runs, under its name. */}
                        <span className="r-event-text">
                          <strong>{routine.name}</strong>
                          <small>
                            {scheduleWords(routine.schedule).text} · {bot.name}
                          </small>
                        </span>
                        <ChevronIcon />
                      </button>
                    </li>
                  );
                })}
                {mine.map((chip) => {
                  const bot = ownerOf(bots, chip.routine.botId);
                  const { run } = chip;
                  const outcome =
                    run &&
                    outcomeOf(
                      run,
                      awayWait(workMachines, run),
                      null,
                      here,
                      workMachines,
                      { accounts, botId: chip.routine.botId, workMachines },
                      away[run.missed ?? "unknown"],
                    );
                  const went =
                    outcome && `${run.manual ? `${STARTED_BY_HAND} · ` : ""}${outcome.text}`;
                  const time = timeName(chip.at);
                  const waits = chip.waits ? `, waits for ${bot.name}'s folder` : "";
                  const state = went
                    ? `, ${went}`
                    : chip.running
                      ? ", running"
                      : chip.skipped
                        ? ", Skipped"
                        : "";
                  const later =
                    !run && !chip.running && !chip.skipped && mayStagger(chip.routine)
                      ? ", may start up to 5 minutes later"
                      : "";
                  return (
                    <li key={chip.key}>
                      <button
                        type="button"
                        className="r-event r-occ"
                        data-testid="occurrence"
                        data-past={run !== undefined || undefined}
                        data-waits={chip.waits}
                        data-skipped={chip.skipped}
                        data-minute={wallMinutes(chip.at, viewer)}
                        aria-label={`${chip.routine.name}, ${bot.name}, ${label} ${time}${state}${waits}`}
                        title={went || chip.skipped ? `${time}${state}` : `${time}${later}${waits}`}
                        onClick={() =>
                          run
                            ? onOpenRun(run)
                            : (chip.skipped ? onOpenPage : onOpen)(chip.routine.id)
                        }
                      >
                        <time className="r-event-time" dateTime={new Date(chip.at).toISOString()}>
                          {chip.running && (
                            <span className="glyph" data-state="working" aria-hidden="true" />
                          )}
                          {time}
                        </time>
                        <Avatar bot={bot} />
                        {outcome ? (
                          // How it went goes under its name, whole, at every width.
                          <span className="r-event-text">
                            <strong>{chip.routine.name}</strong>
                            <small data-tone={outcome.tone}>
                              {/* In its own tone: only how it went is red. */}
                              {run?.manual && <span className="r-faint">{STARTED_BY_HAND} · </span>}
                              {outcome.text}
                            </small>
                          </span>
                        ) : (
                          <>
                            <strong>{chip.routine.name}</strong>
                            <small>
                              {chip.skipped ? "Skipped" : chip.waits ? "Not run yet" : bot.name}
                            </small>
                          </>
                        )}
                        <ChevronIcon />
                      </button>
                      {run?.signIn && <SignInButton subscription={run.signIn} />}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
