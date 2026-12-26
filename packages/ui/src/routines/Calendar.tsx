// The Calendar tab (automation.md section 4, F-197): a day, three days or a week, in the viewer's
// own time. A strip of the week's days, each with a dot for what it holds, then each day's list:
// the runs the engine recorded that day and the times to come from each routine's next run on,
// computed from its schedule. A routine that runs more than four times a day is one row on each
// coming day it runs; its recorded runs are still listed. A day from today on can start a routine
// that runs once on it.

import type { Bot, Routine } from "@clawtrate/core";
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge } from "../bridge.tsx";
import { Note } from "../bots/parts.tsx";
import { focusUnmoved } from "../chat-focus.ts";
import { haptic } from "../haptics.ts";
import { BackIcon, ChevronIcon, PlusIcon } from "../icons.tsx";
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
  past: boolean;
  failed: boolean;
  running: boolean;
  /** Due then, and waiting for its bot's folder since. */
  waits?: true;
};

function startOfDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function addDays(ms: number, days: number): number {
  const date = new Date(ms);
  date.setDate(date.getDate() + days);
  return date.getTime();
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
  new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(ms);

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
  gateway,
  routines,
  bots,
  days,
  onDays,
  now,
  onOpen,
  onAdd,
}: {
  /** The engine the routines are from: a read for another is never shown. */
  gateway: string;
  routines: Routine[];
  bots: Bot[];
  days: CalendarDays;
  onDays: (days: CalendarDays) => void;
  now: number;
  onOpen: (id: string) => void;
  /** With admin access: a new routine that runs once on the day, from today on. */
  onAdd: ((day: number) => void) | null;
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
  const revision = routines.map((each) => `${each.id}:${each.lastRunAt}`).join(",");
  const bridge = useBridge();
  // Read again for other dates, another engine's routines, or as routines run.
  const [recorded, retry] = useKeyedRead(`${gateway}:${from}:${to}:${revision}`, () =>
    bridge.invoke({ type: "readCalendarRuns", from, to }),
  );
  const byId = useMemo(() => new Map(routines.map((each) => [each.id, each])), [routines]);
  const viewer = viewerZone();
  const gridRef = useRef<HTMLDivElement>(null);

  const chips: Chip[] = [];
  for (const run of recorded.status === "ready" ? recorded.value.runs : []) {
    const routine = byId.get(run.jobId);
    if (!routine) continue;
    chips.push({
      key: runKey(run.jobId, run.runId, run.runAt),
      routine,
      at: run.runAt,
      past: true,
      failed: run.status === "error" || run.completion === "failed",
      running: false,
    });
  }
  for (const routine of routines) {
    if (routine.runningAt !== null && routine.runningAt >= from && routine.runningAt < to)
      chips.push({
        key: runKey(routine.id, null, routine.runningAt),
        routine,
        at: routine.runningAt,
        past: false,
        failed: false,
        running: true,
      });
    const due = routine.nextRunAt;
    if (due !== null && due >= from && due < to)
      if (waitingSince(routine, ownerOf(bots, routine.botId), now) !== null)
        chips.push({
          key: `next:${routine.id}:${due}`,
          routine,
          at: due,
          past: false,
          failed: false,
          running: false,
          waits: true,
        });
    if (frequent(routine)) continue;
    for (const at of occurrences(routine, Math.max(from, now), to))
      chips.push({
        key: `next:${routine.id}:${at}`,
        routine,
        at,
        past: false,
        failed: false,
        running: false,
      });
  }
  chips.sort((a, b) => a.at - b.at || a.routine.name.localeCompare(b.routine.name));
  const chipsOn = (day: number) =>
    chips.filter((chip) => chip.at >= day && chip.at < addDays(day, 1));
  // A band only on a day it still runs: from now on, and on the engine's next run for what is not computed.
  const bandsOn = (day: number) =>
    routines.filter(
      (each) =>
        frequent(each) &&
        addDays(day, 1) > now &&
        hasOccurrence(each, Math.max(day, now), addDays(day, 1)),
    );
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
        recorded.status === "ready" &&
        recorded.value.partial && (
          <Note testId="calendar-partial">
            <p>
              <strong>Some runs on these days aren&apos;t shown.</strong> More ran then than
              Clawtrate reads at once.
            </p>
          </Note>
        )
      )}
      <div className="r-week" data-trio={days === 3 || undefined}>
        {strip.map((day) => {
          const count = chipsOn(day).length + bandsOn(day).length;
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
                {onAdd && day >= today && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`New routine on ${fullDate(day)}`}
                    title="New routine on this day"
                    onClick={() => onAdd(day)}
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
                {empty && <li className="r-free">Nothing scheduled.</li>}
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
                  const waits = chip.waits ? `, waits for ${bot.name}'s folder` : "";
                  const outcome = chip.running
                    ? ", running"
                    : chip.past
                      ? chip.failed
                        ? ", failed"
                        : ", ran"
                      : "";
                  const later =
                    !chip.past && !chip.running && mayStagger(chip.routine)
                      ? ", may start up to 5 minutes later"
                      : "";
                  return (
                    <li key={chip.key}>
                      <button
                        type="button"
                        className="r-event r-occ"
                        data-testid="occurrence"
                        data-past={chip.past || undefined}
                        data-outcome={chip.failed ? "failed" : undefined}
                        data-waits={chip.waits}
                        data-minute={wallMinutes(chip.at, viewer)}
                        aria-label={`${chip.routine.name}, ${bot.name}, ${label} ${timeName(chip.at)}${outcome}${waits}`}
                        title={`${timeName(chip.at)}${later}${waits}`}
                        onClick={() => onOpen(chip.routine.id)}
                      >
                        <time className="r-event-time" dateTime={new Date(chip.at).toISOString()}>
                          {chip.running && (
                            <span className="glyph" data-state="working" aria-hidden="true" />
                          )}
                          {timeName(chip.at)}
                        </time>
                        <Avatar bot={bot} />
                        <strong>{chip.routine.name}</strong>
                        <small>
                          {chip.failed ? (
                            <span data-tone="danger">Failed</span>
                          ) : chip.past ? (
                            "Ran"
                          ) : chip.waits ? (
                            "Not run yet"
                          ) : (
                            bot.name
                          )}
                        </small>
                        <ChevronIcon />
                      </button>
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
