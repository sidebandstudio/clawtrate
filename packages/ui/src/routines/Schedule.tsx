// The Schedule tab: every routine on the engine, or one bot's, grouped by the day it runs next,
// then the ones with no run left and the paused ones; and the templates a new routine can start
// from. A row opens the routine's page; with admin access it has its switch and its menu.

import { CLOCK_HOURS, type Bot, type Routine, type WorkMachine } from "@clawtrate/core";
import type { MouseEvent, ReactNode } from "react";
import { Avatar } from "../Avatar.tsx";
import { useClawtrateSelector } from "../bridge.tsx";
import { ChevronIcon, ClockIcon, MoreIcon, PlusIcon } from "../icons.tsx";
import { mouseWasLast } from "../kept-focus.ts";
import { machineName } from "../format.ts";
import { RUN_LIMIT_DIDNT_RUN } from "../bots/run-limit-words.ts";
import { requestBotSettings } from "../bots/settings-request.ts";
import { awayWait, WORKS_ON_WORDS } from "../bots/works-on-words.ts";
import { WEEK_LIMIT_WORDS } from "../usage/week-limit-words.ts";
import {
  noteTone,
  RoutineSwitch,
  RunAtLimit,
  TimeZoneLine,
  type RoutineActions,
} from "./Actions.tsx";
import { timePassed } from "./recovery-words.ts";
import { runNoteWords } from "./refusals.ts";
import { AT_A_TIME, draftOf } from "./draft.ts";
import {
  daysFromToday,
  ENGINE_RUN,
  lastCutOff,
  lastFailed,
  scheduleWords,
  viewerZone,
  when,
  zoneCity,
} from "./schedule.ts";
import { TemplateArt } from "./TemplateArt.tsx";
import { WaitingChat } from "./WaitingChat.tsx";
import { ROUTINE_TEMPLATES, type RoutineTemplate } from "./templates.ts";
import {
  folderWaitWords,
  isOver,
  missedWords,
  ordered,
  ownWhen,
  skippedTime,
  TEAM_HOLD,
  teamHold,
  waitingSince,
} from "./words.ts";

/** "Today", "Tomorrow", "Yesterday", else "Wed, Dec 16", in the viewer's zone. */
export function dayHeading(ms: number, now: number): string {
  const tz = viewerZone();
  const days = daysFromToday(ms, now, tz);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(ms);
}

/** "Dec 15", in the viewer's zone. */
export const monthDay = (ms: number) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: viewerZone(),
    month: "short",
    day: "numeric",
  }).format(ms);

/** "6:00 PM" as its time and its half of the day, none on a 24-hour clock, in `tz`. */
function clockParts(ms: number, tz: string): [string, string] {
  const words = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    minute: "2-digit",
    ...CLOCK_HOURS,
  }).format(ms);
  const [time = words, half = ""] = words.split(/\s+/u);
  return [time, half];
}

/** Only a fixed time of day can be shown when the engine gives no next run. */
function scheduledTime(routine: Routine, now: number): [string, string] | null {
  const draft = draftOf(routine, now);
  if (draft.locked || draft.cron || !(AT_A_TIME.has(draft.when) || draft.when === "once"))
    return null;
  const [hour, minute] = draft.time.split(":").map(Number);
  return clockParts(Date.UTC(2000, 0, 1, hour ?? 0, minute ?? 0), "UTC");
}

/** Keep the routine's own clock when paused. Only convert an actual next run to local time. */
function rowClock(routine: Routine, now: number) {
  const viewer = viewerZone();
  const tz = routine.schedule.kind === "cron" ? (routine.schedule.tz ?? viewer) : viewer;
  const zone = tz === viewer ? null : `${zoneCity(tz)} time`;
  const at = routine.enabled ? routine.nextRunAt : null;
  if (at === null) return { time: scheduledTime(routine, now), zone, next: null, local: null };

  const time = clockParts(at, tz);
  const next = when(at, now, tz);
  const here = zone && when(at, now, viewer);
  // The day heading is local. Keep both days in the button's accessible name.
  const local = here && here !== next ? clockParts(at, viewer).join(" ") : null;
  return {
    time,
    zone,
    next: next + (zone ? ` ${zone}` : "") + (local ? `, ${here} your time` : ""),
    local,
  };
}

/** How often it runs, in a few words; one with no plain form is a custom schedule. */
function cadence(routine: Routine, clock?: ReturnType<typeof rowClock>): string {
  const words = scheduleWords(routine.schedule);
  if (words.written) return "Custom schedule";
  // With no next run, the button's name still includes the scheduled time shown on the row.
  if (clock?.time && clock.next === null) return words.text + (clock.zone ? ` ${clock.zone}` : "");
  return words.text.replace(/ at \d{1,2}:\d{2}(?:\s[AP]M)?$/u, "");
}

/** Off, with a time still to come once it is resumed. */
const isPaused = (routine: Routine, now: number) => !routine.enabled && !isOver(routine, now);

/** Its heading: the day of its next run, or Paused, or No next run. */
function groupOf(routine: Routine, now: number): string {
  if (isPaused(routine, now)) return "Paused";
  if (!routine.enabled || routine.nextRunAt === null) return "No next run";
  return dayHeading(routine.nextRunAt, now);
}

/**
 * A daily or weekly report finished today, at the time its turn ended. Without that time, one that
 * started today: it can't have finished on another day.
 */
function doneToday(routine: Routine, now: number): string | null {
  if (
    !routine.enabled ||
    routine.waitingSessionKey ||
    routine.lastRunAt === null ||
    routine.lastStatus !== "ok" ||
    routine.lastTurn !== "done" ||
    routine.schedule.kind !== "cron" ||
    scheduleWords(routine.schedule).written
  )
    return null;
  const day = ownWhen(routine.lastEndedAt ?? routine.lastRunAt, now, routine);
  if (!day.startsWith("today ")) return null;
  return routine.lastEndedAt == null ? "Done today" : `Done ${day}`;
}

function limitSkip(routine: Routine): string | null {
  if (!routine.enabled || routine.lastStatus !== "skipped") return null;
  if (routine.lastSkip === "run-limit") return "Skipped at its daily run limit";
  return routine.lastSkip === "week-limit" ? WEEK_LIMIT_WORDS.skipped : null;
}

/** Its last run, for a screen reader, on the viewer's day: "Last today, done", "No runs yet". */
function lastWords(routine: Routine, now: number, wait?: string): string {
  if (routine.lastRunAt === null) return "No runs yet";
  const day = when(routine.lastRunAt, now, viewerZone()).replace(/ \d+:\d+(?:\s[AP]M)?$/u, "");
  if (routine.waitingSessionKey && routine.lastStatus === "ok") return `Last ${day}`;
  const limit = limitSkip(routine);
  if (limit) {
    const earlier = wait && routine.lastTurn === "running" ? `, ${wait}` : "";
    return `Last ${day}, ${limit}${earlier}`;
  }
  const outcome =
    routine.lastStatus === "error"
      ? lastCutOff(routine)
        ? "disconnected"
        : "failed"
      : wait && routine.lastTurn === "running"
        ? wait
        : routine.lastStatus === "skipped"
          ? "skipped"
          : ENGINE_RUN[routine.lastTurn ?? "started"].toLowerCase();
  return `Last ${day}, ${outcome}`;
}

/** A line's words inside a label: "Didn't run today at 8:15 AM." goes on as "didn't run today at 8:15 AM". */
const spoken = (words: string) => (words[0]!.toLowerCase() + words.slice(1)).replace(/\.$/u, "");

/** Whether its bot came back from another computer and none of its runs can begin, or its one didn't. */
const unchosen = (routine: Routine, bot: Pick<Bot, "needsSubscription">) =>
  bot.needsSubscription === true && (routine.enabled || routine.lastSkip === "no-subscription");

/** On the engine a run in progress is its last run's turn; on a gateway, the routine's own. */
const runningNow = (routine: Routine) =>
  routine.runningAt !== null || (routine.lastTurn === "running" && !routine.waitingSessionKey);

/**
 * A one-time routine its bot's daily limit or used-up plan skipped: it is off with no run made, and
 * Run now runs it.
 */
const skippedOnce = (routine: Routine) =>
  !routine.enabled &&
  routine.schedule.kind === "at" &&
  (routine.lastSkip === "run-limit" || routine.lastSkip === "plan-out");

const skippingTime = (routine: Routine, now: number) =>
  routine.skipAction === "undo" && routine.skipAt !== undefined
    ? skippedTime(routine, routine.skipAt, now)
    : null;

/** A row's line under its name: who, how often, and what is happening now. */
function RowLine({
  routine,
  bot,
  now,
  wait,
}: {
  routine: Routine;
  bot: string;
  now: number;
  /** The computer its run waits for before it begins (`awayWait`). */
  wait: string | undefined;
}) {
  const who = routine.madeBy === "bot" ? `Made by ${bot}` : bot;
  if (routine.runningAt !== null)
    return (
      <span className="r-row-line">
        {who} · Running since {when(routine.runningAt, now, viewerZone()).replace(/^today /u, "")}
      </span>
    );
  // The engine's own reason, which names the plan. A chat says it only where its runs have one.
  const planOut =
    routine.lastSkip === "plan-out" && (routine.enabled || skippedOnce(routine))
      ? routine.lastError?.replace(/\.$/u, "")
      : undefined;
  const limit = limitSkip(routine);
  const done = doneToday(routine, now);
  const told = !isPaused(routine, now);
  return (
    <span className={done ? "r-row-line r-done" : "r-row-line"}>
      {who} · {cadence(routine)}
      {done && ` · ${done}`}
      {/* One that didn't run at its bot's weekly or daily run limit says so under its row. */}
      {skippedOnce(routine) && !routine.notRun && !planOut && "\u00a0· Skipped"}
      {planOut && ` · Skipped: ${planOut}`}
      {limit && ` · ${limit}`}
      {runningNow(routine) && ` · ${wait ?? "Running now"}`}
      {told && lastCutOff(routine) && " · Last run disconnected"}
      {told && routine.lastTurn === "no-brief" && " · Last run posted no brief"}
      {told && routine.lastTurn === "time-limit" && " · Last run stopped at the time limit"}
      {told && lastFailed(routine) && (
        <>
          {" · "}
          <span data-tone="danger">Last run failed</span>
        </>
      )}
    </span>
  );
}

/**
 * The row's name for a screen reader: the time, zone, cadence and status. `since`: when it
 * was due, for one that waits for its bot's folder (`waitingSince`). `wait`: the computer its run
 * waits for (`awayWait`).
 */
export function rowLabel(
  routine: Routine,
  bot: string,
  now: number,
  since: string | null = null,
  wait?: string,
  clock = rowClock(routine, now),
): string {
  const waiting = routine.waitingSessionKey ? ", waiting for you" : "";
  const missed = missedWords(routine, now);
  const made = routine.madeBy === "bot" ? `, made by ${bot}` : "";
  const skip = skippingTime(routine, now);
  const pending = skip ? `, skipping ${skip}` : "";
  if (routine.runningAt !== null) return `${routine.name}, ${bot}, running${pending}`;
  const how = cadence(routine, clock);
  if (!routine.enabled) {
    const over = isOver(routine, now);
    const skipped = missed
      ? `, ${spoken(missed)}`
      : routine.notRun
        ? `, didn't run at its bot's ${routine.notRun === "run-limit" ? "daily run" : "weekly"} limit`
        : skippedOnce(routine)
          ? ", skipped"
          : "";
    // A one-time one is off once it is sent, and its run may still wait or go on.
    const runs = runningNow(routine) ? `, ${(wait ?? "Running now").toLowerCase()}` : "";
    const last = over && !runs && !skipped ? `, ${lastWords(routine, now).toLowerCase()}` : "";
    const off = over ? `${how}, no next run` : `paused, ${how}`;
    return `${routine.name}, ${bot}${waiting}, ${off}${runs}${skipped}${pending}${last}${made}`;
  }
  const said = missed ?? doneToday(routine, now);
  // A miss may come while an earlier run still waits or goes on: the row's line says that too.
  const goesOn = missed && runningNow(routine) ? `, ${(wait ?? "Running now").toLowerCase()}` : "";
  const last = said ? spoken(said) + goesOn : lastWords(routine, now, wait).toLowerCase();
  const next =
    since !== null
      ? `, was due ${since}`
      : clock.next === null
        ? ", no next run"
        : `, next run ${clock.next}`;
  return `${routine.name}, ${bot}${waiting}, ${how}${next}${pending}, ${last}${made}`;
}

function Mark({ routine, now, wait }: { routine: Routine; now: number; wait: string | undefined }) {
  const state = routine.waitingSessionKey
    ? "waiting"
    : runningNow(routine)
      ? wait
        ? "queued"
        : "working"
      : !isPaused(routine, now) && lastFailed(routine)
        ? "failed"
        : !isPaused(routine, now) && lastCutOff(routine)
          ? "stopped"
          : null;
  return state && <span className="glyph" data-state={state} aria-hidden="true" />;
}

/**
 * Under the row of a one-time routine whose time came at its bot's weekly or daily run limit: that
 * it didn't run, with Run now; and under any row, a Run now that failed, that
 * found it already running or that the engine didn't confirm.
 */
function RowRun({
  routine,
  bot,
  wait,
  admin,
  actions,
}: {
  routine: Routine;
  bot: string;
  wait: string | undefined;
  admin: boolean;
  actions: RoutineActions;
}) {
  const note = actions.runs[routine.id];
  if (note?.status === "failed" && note.week)
    return (
      <div className="r-row-note">
        <RunAtLimit routine={routine} actions={actions} />
      </div>
    );
  if (!routine.notRun)
    return note && note.status !== "starting" ? (
      <p className="r-row-note" role="status" data-testid="routine-run-note">
        {runNoteWords(note, false, wait)}
      </p>
    ) : null;
  return (
    <div className="r-row-note r-run-status" role="status" data-testid="routine-not-run">
      <span>
        {note
          ? runNoteWords(note, false, wait)
          : routine.notRun === "run-limit"
            ? RUN_LIMIT_DIDNT_RUN
            : WEEK_LIMIT_WORDS.didntRun}
      </span>
      {admin && !routine.cantReword && (
        <button
          type="button"
          className="button"
          data-size="sm"
          aria-label={`Run ${routine.name} now for ${bot}`}
          disabled={note?.status === "starting"}
          onClick={() => void actions.runNow(routine)}
        >
          Run now
        </button>
      )}
    </div>
  );
}

/** The control that had the keyboard as its row went, for the same routine's row under its new day. */
let focusLeaving: { routine: string; control: string } | null = null;

/**
 * A row that moves to another day is drawn anew: its switch and its More keep the keyboard. Once that
 * control is gone, or for any other, it goes to the row itself, which only opens the routine: never to
 * what stands where it was, such as Run now.
 */
const keepFocus = (routine: string) => (row: HTMLLIElement | null) => {
  if (!row) return;
  if (focusLeaving?.routine === routine && !row.contains(document.activeElement))
    (
      row.querySelector<HTMLElement>(focusLeaving.control) ??
      row.querySelector<HTMLElement>(".r-row-main")
    )?.focus();
  return () => {
    const at = document.activeElement;
    if (mouseWasLast() || !row.contains(at)) return;
    const control = [".r-switch", ".r-more"].find((each) => at?.matches(each)) ?? ".r-row-main";
    focusLeaving = { routine, control };
    queueMicrotask(() => (focusLeaving = null));
  };
};

export function ScheduleList({
  routines,
  machines,
  bot,
  ownerOf,
  now,
  admin,
  actions,
  onOpen,
  onDetails,
  onOpenTask,
  onOpenBot,
  unreadLine,
  onMenu,
  announce,
}: {
  routines: Routine[];
  /** The computers bots work on, for a run that waits for one. */
  machines?: readonly WorkMachine[] | undefined;
  /** The bot the list is for, when one is chosen. */
  bot: string | null;
  ownerOf: (botId: string) => Bot;
  now: number;
  admin: boolean;
  actions: RoutineActions;
  onOpen: (id: string) => void;
  /** The routine's page, with its runs. */
  onDetails: (id: string) => void;
  onOpenTask: (botId: string, key: string) => void;
  /** The bot's main chat. */
  onOpenBot: (botId: string) => void;
  /** Under a row: that nobody opened its last runs (`UnreadRunsLine`). */
  unreadLine?: (routine: Routine) => ReactNode;
  /** The row's menu, at a point or under its More button. */
  onMenu: (routine: Routine, at: { x: number; y: number }, trigger?: HTMLElement) => void;
  announce: (text: string) => void;
}) {
  const computer = useClawtrateSelector((state) => machineName(state.connection));
  const groups = new Map<string, Routine[]>();
  const listed = ordered(routines).sort(
    (a, b) => Number(isPaused(a, now)) - Number(isPaused(b, now)),
  );
  for (const routine of listed) {
    const heading = groupOf(routine, now);
    groups.set(heading, [...(groups.get(heading) ?? []), routine]);
  }
  const named = bot === null ? null : ownerOf(bot);
  return (
    <div className="r-schedule">
      {[...groups].map(([heading, rows]) => (
        <section key={heading} className="r-day" aria-label={heading}>
          <div className="r-day-head">
            <h2>{heading}</h2>
            {(heading === "Today" || heading === "Tomorrow") && (
              <span>{monthDay(rows[0]!.nextRunAt!)}</span>
            )}
          </div>
          <ul className="r-rows">
            {rows.map((routine) => {
              const owner = ownerOf(routine.botId);
              const clock = rowClock(routine, now);
              const { time, zone, local } = clock;
              const skip = skippingTime(routine, now);
              const since = waitingSince(routine, owner, now);
              const hold = teamHold(routine);
              const wait = awayWait(machines, routine);
              const missed = missedWords(routine, now);
              return (
                <li key={routine.id} ref={keepFocus(routine.id)} data-testid="routine-row">
                  <div
                    className="r-row"
                    data-paused={!routine.enabled || routine.nextRunAt === null || undefined}
                    data-routine={routine.id}
                  >
                    <button
                      type="button"
                      className="r-row-main"
                      aria-label={rowLabel(routine, owner.name, now, since, wait, clock)}
                      title={routine.name}
                      onClick={() => onOpen(routine.id)}
                      onContextMenu={(event: MouseEvent) => {
                        if (!admin) return;
                        event.preventDefault();
                        onMenu(routine, { x: event.clientX, y: event.clientY });
                      }}
                      onKeyDown={(event) => {
                        if (
                          admin &&
                          (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
                        ) {
                          event.preventDefault();
                          const rect = event.currentTarget.getBoundingClientRect();
                          onMenu(
                            routine,
                            { x: rect.left + 48, y: rect.bottom },
                            event.currentTarget,
                          );
                        }
                      }}
                    >
                      <time className="r-row-time">
                        {time ? (
                          <>
                            {time[0]} <small>{time[1]}</small>
                          </>
                        ) : (
                          <ClockIcon />
                        )}
                      </time>
                      <span className="r-face">
                        <Avatar bot={owner} />
                      </span>
                      <span className="r-row-text">
                        <span className="r-row-name">
                          <Mark routine={routine} now={now} wait={wait} />
                          {routine.name}
                        </span>
                        <RowLine routine={routine} bot={owner.name} now={now} wait={wait} />
                        {skip && (
                          <span className="r-row-line r-row-zone r-row-skip">Skipping {skip}</span>
                        )}
                        {time && zone && (
                          <span className="r-row-line r-row-zone">
                            {zone}
                            {local && ` · ${local} your time`}
                          </span>
                        )}
                      </span>
                      {!admin && <ChevronIcon className="icon r-chevron r-row-chevron" />}
                    </button>
                    {admin && (
                      <div className="r-row-actions">
                        {(routine.enabled || !timePassed(routine.schedule, now)) && (
                          <RoutineSwitch routine={routine} bot={owner.name} actions={actions} />
                        )}
                        <button
                          type="button"
                          className="icon-button r-more"
                          aria-label={`More for ${routine.name}, ${owner.name}`}
                          aria-haspopup="menu"
                          onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            onMenu(
                              routine,
                              { x: rect.right - 200, y: rect.bottom + 4 },
                              event.currentTarget,
                            );
                          }}
                        >
                          <MoreIcon />
                        </button>
                      </div>
                    )}
                  </div>
                  {routine.waitingSessionKey && (
                    <div className="r-row-note r-run-status" role="status">
                      <strong>Waiting for you</strong>
                      <WaitingChat
                        botId={routine.waitingOnHelper ? null : routine.botId}
                        taskKey={routine.waitingSessionKey}
                        onOpenTask={onOpenTask}
                      />
                    </div>
                  )}
                  {missed && (
                    <div className="r-row-note r-run-status r-missed" data-testid="routine-missed">
                      <span>{missed}</span>
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        aria-label={`Runs and details for ${routine.name}, ${owner.name}`}
                        onClick={() => onDetails(routine.id)}
                      >
                        Runs and details
                      </button>
                    </div>
                  )}
                  {hold !== null && (
                    <div
                      className="r-row-note r-run-status r-held"
                      role="status"
                      data-testid="routine-held"
                    >
                      <span>{TEAM_HOLD[hold].why}</span>
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        aria-label={`Runs and details for ${routine.name}, ${owner.name}`}
                        onClick={() => onDetails(routine.id)}
                      >
                        Runs and details
                      </button>
                    </div>
                  )}
                  {since !== null && (
                    <div
                      className="r-row-note r-run-status"
                      role="status"
                      data-testid="routine-folder-wait"
                    >
                      <span>{folderWaitWords(since, owner.name)}</span>
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        onClick={() => onOpenBot(routine.botId)}
                      >
                        Open chat
                      </button>
                    </div>
                  )}
                  {unchosen(routine, owner) && hold === null && since === null && (
                    <div
                      className="r-row-note r-run-status r-held"
                      role="status"
                      data-testid="routine-needs-subscription"
                    >
                      <span>{WORKS_ON_WORDS.needsSubscription(owner.name, computer)}.</span>
                      {admin && (
                        <button
                          type="button"
                          className="button"
                          data-size="sm"
                          aria-label={`Choose a subscription for ${owner.name}, ${routine.name}`}
                          onClick={() => requestBotSettings(owner.id, "runs-on")}
                        >
                          Choose a subscription
                        </button>
                      )}
                    </div>
                  )}
                  <RowRun
                    routine={routine}
                    bot={owner.name}
                    wait={wait}
                    admin={admin}
                    actions={actions}
                  />
                  {unreadLine?.(routine)}
                  {actions.notes[routine.id] && (
                    <p
                      className="r-row-note"
                      role="alert"
                      data-testid="row-note"
                      data-tone={noteTone(actions.notes[routine.id])}
                    >
                      {actions.notes[routine.id]}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {named && (
        <TimeZoneLine
          routines={routines}
          botId={named.id}
          botName={named.name}
          admin={admin}
          announce={announce}
        />
      )}
    </div>
  );
}

/** The templates a new routine starts from; the first-run version leads with what a routine is. */
export function Templates({
  first,
  onUse,
}: {
  /** No routine on the engine yet: the templates are the page. */
  first: boolean;
  onUse: (template: RoutineTemplate) => void;
}) {
  return (
    <section
      className="r-templates"
      data-first={first || undefined}
      aria-labelledby="r-templates-title"
      data-testid="routine-templates"
    >
      <h2 id="r-templates-title">
        {first ? "Create your first routine" : "Start from a template"}
      </h2>
      {first && (
        <p>
          Give a bot a task and choose when it repeats. Start with a template or write your own.
        </p>
      )}
      <div className="r-cards">
        {ROUTINE_TEMPLATES.map((template) => (
          <button
            key={template.art}
            type="button"
            aria-label={`Use the ${template.title} template`}
            onClick={() => onUse(template)}
          >
            <span className="r-frame">
              <TemplateArt art={template.art} />
            </span>
            <span className="r-card-text">
              <strong>{template.title}</strong>
              <span>{template.caption}</span>
            </span>
            <PlusIcon />
          </button>
        ))}
      </div>
    </section>
  );
}
