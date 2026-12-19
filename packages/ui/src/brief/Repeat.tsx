// Under the newest brief in a chat: the offer to repeat it, the card that turns it into a brief
// routine for the brief's bot, and once one is on, the line that says who sends it, when and the
// next one. What shows as on or next comes from the routine the engine lists, never from words: a
// chat with a brief routine, on or paused, is offered nothing more. Turn on reads the bot's
// routines first, then writes once, and says so in a notice with Undo. Offered only on an engine
// whose brief routines can name their chat and honour the phone (`briefRoutines`).
import {
  BRIEF_READS,
  gatewayStamp,
  randomId,
  sameStamp,
  type Bot,
  type BriefRoutineEdit,
  type GatewayStamp,
  type NewBriefRoutine,
  type Routine,
  type RoutineBrief,
  type RoutineWrite,
} from "@clawtrate/core";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { useClawtrateState } from "../bridge.tsx";
import { CardEnvContext, type CardEnv } from "../cards/context.tsx";
import { CloseIcon, RepeatIcon } from "../icons.tsx";
import { RailNoticeLine, useActionRunner } from "../RailActions.tsx";
import {
  draftOf,
  newDraft,
  nextRuns,
  scheduleOf,
  usualZone,
  zoneOf,
  type Draft,
} from "../routines/draft.ts";
import { scheduleWords, viewerZone, zoneCity } from "../routines/schedule.ts";
import { notSentNote } from "../routines/refusals.ts";
import { UNDO } from "../routines/words.ts";
import { botZones, ZoneSelect } from "../routines/ZoneSelect.tsx";
import { useWholeReadsContext } from "../whole-text.tsx";

const DAY = 86_400_000;
const WEEKDAYS = [1, 2, 3, 4, 5];
/** The days as the card shows them, Monday first; 0 is Sunday. */
const WEEK: Array<[number, string, string]> = [
  [1, "M", "Monday"],
  [2, "T", "Tuesday"],
  [3, "W", "Wednesday"],
  [4, "T", "Thursday"],
  [5, "F", "Friday"],
  [6, "S", "Saturday"],
  [0, "S", "Sunday"],
];
/** How long the messages under a closing card take to rise into its room. */
const RISE_MS = 200;

/** What the card chooses: the days, the time and zone, and whether the phone is told. */
type Choice = { botId: string; days: number[]; time: string; tz: string; phone: boolean };

/** Only this command's receipt on this engine can confirm a lost Turn on. */
type Doubt = { commandId: string; stamp: GatewayStamp };

/** Only a recurring brief can promise another brief. */
const repeats = (routine: Routine) =>
  routine.purpose === "brief" &&
  (routine.schedule.kind === "cron" || routine.schedule.kind === "every") &&
  !routine.deleteAfterRun;

/** The brief routines whose briefs come to this chat, by the record: its own, or one kept here. */
function briefRoutinesHere(routines: Routine[], brief: RoutineBrief, taskKey: string): Routine[] {
  return routines.filter(
    (each) =>
      each.purpose === "brief" &&
      (each.id === brief.routineId || each.sharedSessionKey === taskKey),
  );
}

/** "HH:MM" of `ms` on the wall clock in `tz`. */
function wallTime(ms: number, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(ms);
}

/** The draft the Routines page would hold for this choice, so its schedule is written the same way. */
function draftFor(choice: Choice, now: number): Draft {
  const sorted = [...choice.days].sort((a, b) => a - b);
  const when =
    sorted.length === 7 ? "daily" : sorted.join() === WEEKDAYS.join() ? "weekdays" : "days";
  return {
    ...newDraft(choice.botId, [], now),
    when,
    days: sorted,
    time: choice.time,
    tz: choice.tz,
    tzChosen: true,
  };
}

/** A routine's choice as the card would hold it: its schedule as the editor reads it. */
function choiceOf(routine: Routine, now: number): Choice | null {
  const draft = draftOf(routine, now);
  if (draft.locked || draft.cron || !["daily", "weekdays", "weekly", "days"].includes(draft.when))
    return null;
  const days =
    draft.when === "daily"
      ? [0, 1, 2, 3, 4, 5, 6]
      : draft.when === "weekdays"
        ? WEEKDAYS
        : draft.days;
  return {
    botId: routine.botId,
    days,
    time: draft.time,
    tz: draft.tz,
    phone: routine.deliver?.phone ?? false,
  };
}

/** "today", "tomorrow", else "Tuesday, Nov 17", of `ms` in `tz`. */
function dayWords(ms: number, now: number, tz: string): string {
  const key = (at: number) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, dateStyle: "short" }).format(at);
  if (key(ms) === key(now)) return "today";
  if (key(ms) === key(now + DAY)) return "tomorrow";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "long",
    month: "short",
    day: "numeric",
  }).format(ms);
}

const clockIn = (ms: number, tz: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(ms);

/** "weekdays at 7:30 AM", from the schedule as written. */
function cadenceWords(routine: Routine): string {
  const { text } = scheduleWords(routine.schedule);
  return text[0]!.toLowerCase() + text.slice(1);
}

/** Who sends it, when, and the next one: "Marlow sends this brief weekdays at 7:30 AM New York." */
function onLine(routine: Routine, bot: string, now: number): { lead: string; rest: string } {
  const tz = routine.schedule.tz ?? viewerZone();
  const next =
    routine.nextRunAt === null
      ? ""
      : ` Next: ${dayWords(routine.nextRunAt, now, tz).replace(/^./u, (c) => c.toUpperCase())}.`;
  const cadence = cadenceWords(routine);
  const at = cadence.indexOf(" at ");
  // A schedule with no time of day ("every 2 hours") has no zone to name.
  if (at < 0 || routine.schedule.kind !== "cron")
    return { lead: `${bot} sends this brief ${cadence}`, rest: `.${next}` };
  return {
    lead: `${bot} sends this brief ${cadence.slice(0, at)}`,
    rest: `${cadence.slice(at)} ${zoneCity(tz)}.${next}`,
  };
}

/** What a write that wasn't saved says. */
function writeNote(word: string, result: RoutineWrite): string | null {
  switch (result.status) {
    case "saved":
      return null;
    case "refused":
      return `Couldn't ${word}: ${result.error}`;
    case "unknown":
      return `Not confirmed. ${result.error}`;
    case "not-sent":
      return `Couldn't ${word}: ${notSentNote(result.reason)}`;
    case "deleted":
      return `Couldn't ${word}: it was deleted.`;
    case "conflict":
      return `Couldn't ${word}: it changed meanwhile.`;
  }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The input a Turn on writes: this brief's choice, its reads all the engine records. */
function newRoutine(
  choice: Choice,
  botName: string,
  taskKey: string | null,
  now: number,
): NewBriefRoutine {
  return {
    botId: choice.botId,
    name: `${botName}'s brief`,
    text: "Write my brief.",
    schedule: scheduleOf(draftFor(choice, now)),
    target: "other",
    reads: BRIEF_READS.map((kind) => ({ kind })),
    deliver: { chat: true, phone: choice.phone },
    ...(taskKey === null ? {} : { taskId: taskKey }),
  };
}

/** The brief routine already going to the chat a Turn on names, as the engine would refuse. */
const goesThere = (routines: Routine[], input: NewBriefRoutine) =>
  input.taskId === undefined
    ? undefined
    : routines.find((each) => each.purpose === "brief" && each.sharedSessionKey === input.taskId);

/** Only what differs between the card's choice and a routine's: its schedule, its phone, or both. */
function changesFrom(routine: Routine, choice: Choice, now: number): BriefRoutineEdit {
  const was = choiceOf(routine, now);
  const sameDays = was !== null && [...was.days].sort().join() === [...choice.days].sort().join();
  const sameSchedule =
    was !== null &&
    sameDays &&
    was.time === choice.time &&
    was.tz === zoneOf(draftFor(choice, now));
  return {
    ...(sameSchedule ? {} : { schedule: scheduleOf(draftFor(choice, now)) }),
    ...(was?.phone === choice.phone ? {} : { deliver: { chat: true, phone: choice.phone } }),
  };
}

/**
 * The time, an hour at a time: what the line and the card say changes with the day, and a chat open
 * for hours redraws them a few times, not every half minute.
 */
function useHourClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 3_600_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Reduced motion, from the system or from the app's own setting. */
const stillMotion = () =>
  document.documentElement.dataset.motion === "reduce" ||
  (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

/** A row of the chat that is drawn: a message, a time between them; not one only read aloud. */
const drawnRow = (element: Element): element is HTMLElement =>
  element instanceof HTMLElement &&
  !element.classList.contains("visually-hidden") &&
  element.getBoundingClientRect().height > 0;

/** The transcript's row holding `element`: the column's child it sits in. */
function rowOf(element: HTMLElement, scroller: HTMLElement): HTMLElement | null {
  const column = scroller.firstElementChild;
  let at: HTMLElement | null = element;
  while (at && at.parentElement !== column) at = at.parentElement;
  return at;
}

/**
 * The room a closing card took. What takes the card's place is drawn at once and the messages under
 * it rise into the room (a transform from where they were, or at once under reduced motion). The
 * page keeps its height at the press, so nothing above moves: a mark at the chat's old end holds
 * it, and what is left of the room is there, under the last message. It goes once none of it is in
 * view, when the person sends a message, or when the chat follows a new message to its end, never
 * on a message the chat doesn't follow.
 */
function useKeptRoom(items: { length: number; lastRole: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  // The mark holding the chat's old end, while the room is kept: drawn in the transcript itself,
  // since a message's section clips what reaches past it.
  const [hold, setHold] = useState<{ scroller: HTMLElement; top: number } | null>(null);
  const kept = useRef<{ stop: () => void } | null>(null);
  // Set while a card closes: its height, and the rows under it to raise once it is drawn.
  const rising = useRef<{ from: number; rows: HTMLElement[] } | null>(null);
  const rises = useRef<Animation[]>([]);
  // Whether the chat was at its end when last seen: a new message there is one it follows.
  const atEnd = useRef(false);
  const release = useCallback(() => {
    kept.current?.stop();
    kept.current = null;
    setHold(null);
  }, []);
  const keep = useCallback(() => {
    const element = box.current;
    const scroller = element?.closest<HTMLElement>('[data-testid="transcript"]');
    if (!element || !scroller) return;
    kept.current?.stop();
    const at = element.getBoundingClientRect();
    const row = rowOf(element, scroller);
    /** The rows drawn under the box's row now: the messages after it. */
    const rowsNow = () => {
      const rows: HTMLElement[] = [];
      for (let next = row?.nextElementSibling; next; next = next.nextElementSibling)
        if (drawnRow(next)) rows.push(next);
      return rows;
    };
    let top = scroller.scrollHeight - 1;
    setHold({ scroller, top });
    rising.current = { from: at.height, rows: rowsNow() };
    const view = () => scroller.getBoundingClientRect();
    // The mark keeps its distance below the box: the chat above getting shorter (a fold closing)
    // moves it up by as much, so the room under the last row never grows. A new width ends it.
    const boxTop = () => element.getBoundingClientRect().top - view().top + scroller.scrollTop;
    const below = top - boxTop();
    const width = scroller.clientWidth;
    const resized = new ResizeObserver(() => {
      if (scroller.clientWidth !== width) return release();
      const next = Math.round(boxTop() + below);
      if (next >= top) return;
      top = next;
      setHold({ scroller, top });
    });
    if (scroller.firstElementChild) resized.observe(scroller.firstElementChild);
    resized.observe(scroller);
    const check = () => {
      atEnd.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 1;
      // A rise still under way on a row still on the page is let finish first.
      const running = rises.current.filter(
        (each) =>
          each.playState === "running" &&
          (each.effect as KeyframeEffect | null)?.target?.isConnected === true,
      );
      if (running.length > 0) return void running[0]!.finished.then(check, () => {});
      // The room is where nothing is drawn: under the last row still on the page, or under what took
      // the card's place.
      const rows = rowsNow();
      const last = rows.at(-1) ?? element;
      const filled = Math.max(
        last.getBoundingClientRect().top,
        ...[last, ...(last === element ? [...element.children] : [])].map(
          (each) => each.getBoundingClientRect().bottom,
        ),
      );
      // With no rows under it, a room wholly above the view goes too: the chat holds the place read.
      const above = rows.length === 0 && element.getBoundingClientRect().bottom <= view().top;
      if (filled >= view().bottom || above) release();
    };
    atEnd.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 1;
    const frame = requestAnimationFrame(check);
    scroller.addEventListener("scroll", check, { passive: true });
    kept.current = {
      stop: () => {
        cancelAnimationFrame(frame);
        scroller.removeEventListener("scroll", check);
        resized.disconnect();
      },
    };
  }, [release]);
  // The card's place given up: the rows under it start where they were, and rise into its room.
  useLayoutEffect(() => {
    const going = rising.current;
    const element = box.current;
    if (!going || !element) return;
    rising.current = null;
    const by = going.from - element.getBoundingClientRect().height;
    if (by <= 0 || stillMotion()) return;
    rises.current = going.rows.map((row) =>
      row.animate([{ transform: `translateY(${by}px)` }, { transform: "translateY(0)" }], {
        duration: RISE_MS,
        easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
      }),
    );
  });
  // A message the person sends, or one the chat follows to its end, takes the room's place: before
  // it is drawn, so no frame shows the room under it.
  const seen = useRef(items.length);
  useLayoutEffect(() => {
    if (items.length <= seen.current) {
      seen.current = items.length;
      return;
    }
    seen.current = items.length;
    if (items.lastRole === "user" || atEnd.current) release();
  }, [items.length, items.lastRole, release]);
  useEffect(() => () => kept.current?.stop(), []);
  return [box, keep, hold] as const;
}

/** The card, filled from this brief, for the brief's own bot. */
function RepeatCard({
  env,
  start,
  botName,
  routines,
  ownChat,
  now,
  busy,
  note,
  onClose,
  onTurnOn,
}: {
  env: CardEnv;
  start: Choice;
  botName: string;
  routines: Routine[];
  /** This chat can take the brief's runs: the person started it, and it is listed open. */
  ownChat: boolean;
  now: number;
  busy: boolean;
  note: string | null;
  onClose: () => void;
  onTurnOn: (choice: Choice) => void;
}) {
  const [choice, setChoice] = useState(start);
  const ids = useId();
  const head = useRef<HTMLHeadingElement>(null);
  // The card opens below the brief's end: all of it comes into view at once, then its title takes
  // the keyboard. A chat followed at its end would otherwise show only its title until it re-pins.
  const reads = useRef(useWholeReadsContext());
  useEffect(() => {
    reads.current?.holdPlace();
    head.current?.closest(".rrepeat-card")?.scrollIntoView({ block: "nearest" });
    head.current?.focus({ preventScroll: true });
  }, []);
  const set = (part: Partial<Choice>) => setChoice((each) => ({ ...each, ...part }));
  const draft = draftFor(choice, now);
  const tz = zoneOf(draft);
  const first = choice.days.length ? nextRuns(draft, now)[0] : undefined;
  const away = !env.connected;
  const chat = ownChat ? "this chat" : `${botName}'s chat`;
  const where = `${chat}${choice.phone ? " and your phone" : ""}`;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };
  return (
    <section
      className="rrepeat-card"
      aria-labelledby={`${ids}-title`}
      data-testid="repeat-card"
      onKeyDown={onKeyDown}
    >
      <header className="rrepeat-card-head">
        <h3 id={`${ids}-title`} ref={head} tabIndex={-1}>
          Repeat this brief
        </h3>
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Close"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>
      <div className="rrepeat-field">
        <span className="rrepeat-label" id={`${ids}-bot`}>
          Bot
        </span>
        <span className="rrepeat-value" aria-labelledby={`${ids}-bot`} data-testid="repeat-bot">
          {botName}
        </span>
      </div>
      <div className="rrepeat-field">
        <span className="rrepeat-label" id={`${ids}-to`}>
          Delivered to
        </span>
        <div className="rrepeat-chips" role="group" aria-labelledby={`${ids}-to`}>
          <span className="rrepeat-chip" data-on="" data-fixed="">
            {chat.replace(/^t/u, "T")}
          </span>
          <button
            type="button"
            className="rrepeat-chip"
            aria-pressed={choice.phone}
            data-on={choice.phone || undefined}
            onClick={() => set({ phone: !choice.phone })}
          >
            Phone notification
          </button>
        </div>
      </div>
      <div className="rrepeat-field">
        <span className="rrepeat-label" id={`${ids}-days`}>
          Days
        </span>
        <div className="rrepeat-days" role="group" aria-labelledby={`${ids}-days`}>
          {WEEK.map(([day, letter, name]) => (
            <button
              key={day}
              type="button"
              aria-label={name}
              aria-pressed={choice.days.includes(day)}
              onClick={() =>
                set({
                  days: choice.days.includes(day)
                    ? choice.days.filter((each) => each !== day)
                    : [...choice.days, day],
                })
              }
            >
              {letter}
            </button>
          ))}
        </div>
      </div>
      <div className="rrepeat-field">
        <label className="rrepeat-label" htmlFor={`${ids}-time`}>
          Time
        </label>
        <div className="rrepeat-time">
          <input
            className="input"
            type="time"
            id={`${ids}-time`}
            value={choice.time}
            onChange={(event) => event.target.value && set({ time: event.target.value })}
          />
          <ZoneSelect
            className="b-select rrepeat-zone"
            id={`${ids}-tz`}
            label="Time zone"
            value={choice.tz}
            botName={botName}
            zones={botZones(routines, choice.botId)}
            onChange={(next) => set({ tz: next })}
          />
        </div>
      </div>
      <footer className="rrepeat-foot">
        <p className="rrepeat-first" role={note ? "alert" : undefined} data-testid="repeat-first">
          {note ? (
            <span className="rrepeat-note">{note}</span>
          ) : first === undefined ? (
            "Choose at least one day."
          ) : (
            <>
              First brief{" "}
              <b>
                {dayWords(first, now, tz)} at {clockIn(first, tz)} {zoneCity(tz)}
              </b>
              , from {botName} to {where}.
            </>
          )}
        </p>
        <div className="rrepeat-acts">
          <button
            type="button"
            className="button"
            data-variant="primary"
            disabled={busy || away || first === undefined}
            onClick={() => onTurnOn(choice)}
          >
            Turn on
          </button>
        </div>
      </footer>
    </section>
  );
}

/** The words of the line, drawn again only when the routine, its bot's name or the hour changes. */
const OnLine = memo(function OnLine({
  routine,
  bot,
  now,
}: {
  routine: Routine;
  bot: string;
  now: number;
}) {
  const { lead, rest } = onLine(routine, bot, now);
  return (
    <p>
      <b>{lead}</b>
      {rest}
    </p>
  );
});

/**
 * Under a brief: the offer, the card, or the line of the brief routine that is on. Only under the
 * newest brief of the chat.
 */
export function RepeatBrief({
  brief,
  bot,
  sentAt,
}: {
  brief: RoutineBrief;
  bot: Bot | undefined;
  sentAt: number | null;
}) {
  const env = useContext(CardEnvContext);
  if (!env || !bot) return null;
  const newest = env.transcript.items.findLast((item) => item.routineBrief)?.routineBrief;
  if (newest !== brief) return null;
  return <RepeatHere env={env} brief={brief} bot={bot} sentAt={sentAt} />;
}

function RepeatHere({
  env,
  brief,
  bot,
  sentAt,
}: {
  env: CardEnv;
  brief: RoutineBrief;
  bot: Bot;
  sentAt: number | null;
}) {
  const state = useClawtrateState();
  const [open, setOpenState] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const runner = useActionRunner(() => {});
  const offer = useRef<HTMLButtonElement>(null);
  // Whether the card is open now, for an answer that comes after it was closed.
  const shown = useRef(open);
  const doubt = useRef<Doubt | null>(null);
  const items = env.transcript.items;
  const [box, keepRoom, hold] = useKeptRoom({
    length: items.length,
    lastRole: items.at(-1)?.role ?? null,
  });
  const setOpen = (next: boolean) => {
    shown.current = next;
    setOpenState(next);
  };

  const now = useHourClock();
  const { routines } = state.routines;
  // On or paused, a brief routine here is the chat's: nothing more is offered.
  const here = briefRoutinesHere(routines, brief, env.taskKey);
  const routine = here.find((each) => each.enabled) ?? here[0] ?? null;
  const admin = env.connection.canAdmin;
  const away = !env.connected;
  // Only an engine whose brief routines name their chat and honour the phone is offered the card.
  const offered = env.connection.briefRoutines === true;
  const owner = (routine && env.bots.find((each) => each.id === routine.botId)) ?? bot;
  const stamp = () => gatewayStamp(env.connection);
  const listedOn = useRef(state.routines.listedOn);
  const undoing = useRef<{
    id: string;
    change: string;
    stamp: GatewayStamp;
    listed: boolean;
    checkedRevision?: number;
  } | null>(null);
  // A later edit can leave every visible field the same. Retire the keyboard shortcut too.
  useLayoutEffect(() => {
    // The receipt can arrive on a new connection to the same engine.
    listedOn.current = state.routines.listedOn;
    const last = undoing.current;
    if (!last || !runner.notice?.action?.undo) return;
    if (!sameStamp(last.stamp, stamp()) || env.connection.routineGuards !== true)
      return runner.dismiss();
    const current = routines.find((each) => each.id === last.id);
    if (current?.change === last.change) {
      last.listed = true;
      return;
    }
    if (last.listed) return runner.dismiss();
    // The answer can overtake its list, even after another list changed during the press.
    // Until this write appears, check the routine itself once per list before retiring Undo.
    if (last.checkedRevision === state.routines.revision) return;
    last.checkedRevision = state.routines.revision;
    void env.invoke({ type: "readRoutine", id: last.id, stamp: last.stamp }).then((kept) => {
      if (kept?.change !== last.change) runner.dismiss();
    }, runner.dismiss);
  });

  // This chat takes the brief's runs only if it is listed open and no bot started it: the engine
  // refuses one a bot started, one archived and one gone.
  const listed = Object.hasOwn(state.tasksByBot, bot.id) ? state.tasksByBot[bot.id] : undefined;
  const task = listed?.find((each) => each.key === env.taskKey);
  const ownChat =
    task !== undefined && task.startedBy === undefined && task.startedByBot === undefined;

  /** The card gives way, its room kept, and focus goes to the offer if it is what takes its place. */
  const close = () => {
    if (!shown.current) return;
    keepRoom();
    setOpen(false);
    setNote(null);
    requestAnimationFrame(() => offer.current?.focus());
  };

  // A brief routine listed for this chat while the card is open (one that landed, or one made
  // elsewhere): the chat has one, so the card goes.
  // A Turn on under way closes it itself, with its notice in the same frame.
  useLayoutEffect(() => {
    if (open && routine && !busy) close();
  });

  /** Why a write didn't happen: in the card while it is open, else in the notice. */
  const say = (text: string) => {
    if (shown.current) setNote(text);
    else runner.tell({ tone: "danger", text });
  };

  /**
   * An Undo's press keeps the keyboard here, never sent on to a control further down the chat that
   * would scroll it, and gives it to the offer once that is back.
   */
  const stay = () => box.current?.focus({ preventScroll: true });
  const remove = async (made: Routine, ifChange: string) => {
    stay();
    let reason: string | null;
    try {
      const result = await env.invoke({
        type: "removeRoutine",
        id: made.id,
        ifChange,
        listedOn: listedOn.current,
        stamp: stamp(),
      });
      if (result.status === "removed")
        return requestAnimationFrame(() => offer.current?.focus({ preventScroll: true }));
      reason =
        result.status === "not-sent"
          ? notSentNote(result.reason)
          : "error" in result && result.error
            ? result.error
            : null;
    } catch (error) {
      reason = errorText(error) || null;
    }
    runner.tell({
      tone: "danger",
      text: reason ? `Couldn't undo: ${reason}` : "Couldn't undo. The brief still repeats.",
    });
  };

  /** Undo of an edit onto the routine that landed: what had landed is put back. */
  const putBack = async (id: string, edit: BriefRoutineEdit, ifChange: string) => {
    stay();
    let result: RoutineWrite;
    try {
      result = await env.invoke({ type: "updateBriefRoutine", id, edit, ifChange, stamp: stamp() });
    } catch (error) {
      result = { status: "unknown", error: errorText(error) };
    }
    const why = writeNote("undo", result);
    if (why) runner.tell({ tone: "danger", text: why });
  };

  /** The bot's routines as the engine has them now. */
  const readRoutines = async (botId: string) =>
    (await env.invoke({ type: "readBotRoutines", botId })).routines;

  /** On: the card gives way, and the notice says when, and where when it isn't this chat. */
  const turnedOn = (made: Routine, change: string | null | undefined, back?: BriefRoutineEdit) => {
    doubt.current = null;
    close();
    // A receipt proves who made it. Only the routine as it stands can say it still repeats.
    if (!repeats(made))
      return runner.tell({
        tone: "danger",
        text: writeNote("turn it on", { status: "conflict", current: made })!,
      });
    if (!made.enabled) return runner.tell({ tone: "info", text: `${bot.name}'s brief is paused.` });
    const tz = made.schedule.tz ?? viewerZone();
    const days = cadenceWords(made).replace(/ at .*$/u, "");
    const elsewhere = made.sharedSessionKey === env.taskKey ? "" : ` in ${bot.name}'s chat`;
    const text =
      made.nextRunAt === null
        ? `Repeats ${days}${elsewhere}.`
        : `Repeats ${days}. Next brief ${dayWords(made.nextRunAt, Date.now(), tz)} at ${clockIn(made.nextRunAt, tz)}${elsewhere}.`;
    if (!change || made.change !== change) return runner.tell({ tone: "info", text });
    undoing.current = {
      id: made.id,
      change,
      stamp: stamp(),
      listed: false,
    };
    const undo = () => (back ? void putBack(made.id, back, change) : void remove(made, change));
    runner.tell({ tone: "info", text, action: { label: UNDO, undo: true, onSelect: undo } });
  };

  const receipt = (asked: Doubt) =>
    env.invoke({ type: "readRoutineCreate", ...asked }).catch(() => null);

  // A receipt and a replay both identify the original create. A later edit ends
  // our claim to its choices, even when all the fields came back the same.
  const settle = async (
    asked: Doubt,
    made: Routine | undefined,
    choice: Choice,
    readOnly = false,
  ) => {
    if (!made) return void (await env.invoke({ type: "refreshRoutines" }));
    if (made.change !== made.id || !made.enabled || !repeats(made)) {
      await env.invoke({ type: "refreshRoutines" });
      return turnedOn(made, null);
    }
    const edit = changesFrom(made, choice, Date.now());
    const same = Object.keys(edit).length === 0;
    if (same || readOnly) {
      await env.invoke({ type: "refreshRoutines" });
      if (same) turnedOn(made, made.change);
      return;
    }
    const back: BriefRoutineEdit = {
      ...(edit.schedule ? { schedule: made.schedule } : {}),
      ...(edit.deliver && made.deliver ? { deliver: made.deliver } : {}),
    };
    let result: RoutineWrite;
    try {
      result = await env.invoke({
        type: "updateBriefRoutine",
        id: made.id,
        edit,
        ifChange: made.change,
        stamp: asked.stamp,
      });
    } catch (error) {
      result = { status: "unknown", error: errorText(error) };
    }
    if (result.status !== "saved") return say(writeNote("turn it on", result)!);
    await env.invoke({ type: "refreshRoutines" });
    turnedOn(result.routine, result.change, back);
  };

  const turnOn = async (choice: Choice) => {
    const input = newRoutine(choice, bot.name, ownChat ? env.taskKey : null, Date.now());
    setBusy(true);
    setNote(null);
    try {
      // The desktop host can reattach to the same engine on another port. Its
      // target changes, but that engine still holds the original command's receipt.
      const at = stamp();
      const pending = doubt.current;
      const asked =
        pending && at.gatewayId !== null && pending.stamp.gatewayId === at.gatewayId
          ? { commandId: pending.commandId, stamp: at }
          : null;
      doubt.current = asked;
      const id = asked && (await receipt(asked));
      if (!asked || id) {
        let before: Routine[];
        try {
          before = await readRoutines(bot.id);
        } catch (error) {
          return say(`Couldn't turn it on: ${errorText(error)}`);
        }
        if (asked) {
          const made = before.find((each) => each.id === id);
          if (made) return await settle(asked, made, choice);
        } else if (goesThere(before, input))
          return void (await env.invoke({ type: "refreshRoutines" }));
      }

      // A routine missing from the list may still exist. Only a replay under
      // the original id can tell us it was deleted and we can start over once.
      const fresh = () => ({ commandId: randomId(), stamp: stamp() });
      const create = async (attempt: Doubt): Promise<RoutineWrite> => {
        try {
          return await env.invoke({ type: "createBriefRoutine", input, ...attempt });
        } catch (error) {
          return { status: "unknown", error: errorText(error) };
        }
      };
      let attempt = asked ?? fresh();
      let result = await create(attempt);
      if (asked && result.status === "deleted") {
        doubt.current = null;
        attempt = fresh();
        result = await create(attempt);
      }
      if (result.status === "saved") {
        if (attempt.commandId === asked?.commandId) {
          const made = result.routine;
          if (env.connection.routineGuards) return await settle(attempt, made, choice);
          // An older engine replays the first result but can't guard a follow-up edit.
          if (
            made.enabled &&
            repeats(made) &&
            Object.keys(changesFrom(made, choice, Date.now())).length
          ) {
            doubt.current = null;
            close();
            return runner.tell({
              tone: "danger",
              text: `${bot.name}'s brief was already on, so your changes weren't saved. Make them in Routines.`,
            });
          }
        }
        return turnedOn(result.routine, result.change);
      }
      if (result.status === "refused") doubt.current = null;
      if (result.status === "unknown") doubt.current = attempt;
      const after = await readRoutines(bot.id).catch(() => null);
      if (result.status === "unknown") {
        // Without another press, only read. A matching listing alone proves nothing.
        if (after) {
          const created = await receipt(attempt);
          await settle(
            attempt,
            after.find((each) => each.id === created),
            choice,
            true,
          );
        }
        if (shown.current && doubt.current && !goesThere(after ?? [], input))
          setNote(writeNote("turn it on", result));
        return;
      }
      if (after && goesThere(after, input))
        return void (await env.invoke({ type: "refreshRoutines" }));
      say(writeNote("turn it on", result)!);
    } finally {
      setBusy(false);
    }
  };

  const start: Choice = {
    botId: bot.id,
    days: WEEKDAYS,
    time: wallTime(sentAt ?? now, usualZone(routines, bot.id) ?? viewerZone()),
    tz: usualZone(routines, bot.id) ?? "auto",
    phone: true,
  };
  // Still drawn as the record lists a routine here, so the guard above measures it as it goes.
  const card = offered && open;

  return (
    <div className="rrepeat" data-testid="repeat" ref={box} tabIndex={-1}>
      {card ? (
        <RepeatCard
          env={env}
          start={start}
          botName={bot.name}
          routines={routines}
          ownChat={ownChat}
          now={now}
          busy={busy}
          note={note}
          onClose={close}
          onTurnOn={(choice) => void turnOn(choice)}
        />
      ) : routine ? (
        routine.enabled &&
        repeats(routine) && (
          <div className="rrepeat-on" data-testid="repeat-on">
            <RepeatIcon className="rrepeat-on-icon" />
            <OnLine routine={routine} bot={owner.name} now={now} />
          </div>
        )
      ) : admin && offered ? (
        <div className="rrepeat-offer" data-testid="repeat-offer">
          <p>
            {Number(start.time.slice(0, 2)) < 12
              ? "Want this brief every weekday morning?"
              : "Want this brief every weekday?"}
          </p>
          <button
            ref={offer}
            type="button"
            className="button"
            disabled={away}
            onClick={() => setOpen(true)}
          >
            <RepeatIcon />
            Repeat this brief
          </button>
        </div>
      ) : null}
      {runner.notice && (
        <RailNoticeLine notice={runner.notice} dismiss={runner.dismiss} onHold={runner.hold} />
      )}
      {hold &&
        createPortal(
          <span className="rrepeat-room" style={{ top: hold.top }} aria-hidden />,
          hold.scroller,
        )}
    </div>
  );
}
