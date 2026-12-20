// Under the newest brief in a chat: the offer to repeat it with any bot, or the routine
// already here. The engine's record says when it runs, whether it is paused and why it missed
// a brief. Only the create's own answer or receipt can settle a Turn on whose reply was lost.
import {
  BRIEF_READS,
  gatewayStamp,
  randomId,
  sameStamp,
  type Bot,
  type BriefRoutineEdit,
  type ClawtrateBridge,
  type GatewayStamp,
  type NewBriefRoutine,
  type Routine,
  type RoutineBrief,
  type RoutineFailure,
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
  useReducer,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CardEnvContext, type CardEnv } from "../cards/context.tsx";
import { machineName } from "../format.ts";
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
import { ROUTINE_SAID, UNDO } from "../routines/words.ts";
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

/** The routine as it was when Edit opened, on the engine that listed it. */
type Editor = { routine: Routine; stamp: GatewayStamp };
type OpenCard = { creating: true } | Editor | null;

type CreateAnswer =
  | { made: Routine; change: string | null; back?: BriefRoutineEdit }
  | { error: string; close?: boolean; retry?: boolean }
  | { listed: true; retry?: boolean };

type Creation = {
  opening: OpenCard;
  commandId?: string;
  running?: Promise<void>;
  answer?: CreateAnswer;
};

// The message holding the card can disappear before the engine answers. Keep both the
// request and its answer with the viewer until this chat can show the result.
type ChatCreates = { bots: Map<string, Creation>; notify?: () => void };
const creates = new WeakMap<ClawtrateBridge, Map<string, ChatCreates>>();
function chatCreates(bridge: ClawtrateBridge, key: string) {
  let chats = creates.get(bridge);
  if (!chats) {
    chats = new Map();
    creates.set(bridge, chats);
  }
  let chat = chats.get(key);
  if (!chat) {
    chat = { bots: new Map() };
    chats.set(key, chat);
  }
  return chat;
}

/** Only a recurring brief can promise another brief. */
const repeats = (routine: Routine) =>
  routine.purpose === "brief" &&
  (routine.schedule.kind === "cron" || routine.schedule.kind === "every") &&
  !routine.deleteAfterRun;

/** The brief routines whose briefs come to this chat, by the record: its own, or one kept here. */
const briefHere = (routine: Routine, brief: RoutineBrief, taskKey: string) =>
  routine.purpose === "brief" &&
  (routine.id === brief.routineId || routine.sharedSessionKey === taskKey);

const pausedLine = (name: string) => `${name}'s brief is paused.`;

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

/** "today", "yesterday", else the weekday's name ("Saturday"), of a past `ms` in `tz`. */
function pastDayWords(ms: number, now: number, tz: string): string {
  const key = (at: number) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, dateStyle: "short" }).format(at);
  if (key(ms) === key(now)) return "today";
  if (key(ms) === key(now - DAY)) return "yesterday";
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long" }).format(ms);
}

/**
 * The failures this line is for, with their reason said, the engine's own sentence for a person: a
 * run it could not start (its bot not ready, its agent unable to run here). A run whose turn started
 * and failed is already in the chat as a failed run, and adds nothing here.
 */
const LINED_FAILURES: ReadonlySet<RoutineFailure> = new Set(["not-started"]);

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

const CHANGED_SINCE = "the routine has changed since.";

/** What a write that wasn't saved says. */
function writeNote(word: string, result: RoutineWrite): string | null {
  switch (result.status) {
    case "saved":
      return null;
    case "refused":
      if (word === "save" && result.error === CHANGED_SINCE)
        return "Couldn't save: it changed meanwhile.";
      return `Couldn't ${word}: ${result.error}`;
    case "unknown":
      return `Not confirmed. ${result.error}`;
    case "not-sent":
      return `Couldn't ${word}: ${notSentNote(result.reason)}`;
    case "deleted":
      return `Couldn't ${word}: it was deleted.`;
    case "conflict":
      return `Couldn't ${word}: ${word === "undo" ? CHANGED_SINCE : "it changed meanwhile."}`;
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

/** Resolve a single press independently of the message the person pressed it under. */
async function createBrief(
  env: CardEnv,
  entry: Creation,
  owns: () => boolean,
  brief: RoutineBrief,
  choice: Choice,
  input: NewBriefRoutine,
  name: string,
): Promise<CreateAnswer> {
  // The desktop host can reattach to the same engine on another port.
  // Keep the command id, but take the stamp from this press.
  const stamp = gatewayStamp(env.connection);
  const read = async () =>
    (await env.invoke({ type: "readBotRoutines", botId: choice.botId })).routines;
  const refresh = () => env.invoke({ type: "refreshRoutines" });
  const receipt = (commandId: string) =>
    env.invoke({ type: "readRoutineCreate", commandId, stamp }).catch(() => null);
  const occupied = async (existing: Routine, retry = false): Promise<CreateAnswer> => {
    await refresh();
    return repeats(existing)
      ? { listed: true, retry }
      : {
          retry,
          error: writeNote("turn it on", {
            status: "refused",
            error: "That chat already has a brief routine.",
          })!,
          close: true,
        };
  };

  // A receipt or replay proves the original create. Only a further press can
  // apply new choices, and only while that exact change is still current.
  const settle = async (made: Routine, readOnly = false): Promise<CreateAnswer> => {
    if (made.botId !== choice.botId) {
      await refresh();
      return { listed: true, retry: true };
    }
    if (!made.enabled || !repeats(made)) {
      await refresh();
      return { made, change: null };
    }
    const edit = changesFrom(made, choice, Date.now());
    const same = Object.keys(edit).length === 0;
    if (!env.connection.routineGuards) {
      if (!same)
        return {
          error: `${name}'s brief was already on, so your changes weren't saved. Make them in Routines.`,
          close: true,
        };
      return { made, change: null };
    }
    if (made.change !== made.id || same || readOnly) {
      await refresh();
      if (made.change !== made.id) return { made, change: null };
      return same ? { made, change: made.change } : { listed: true, retry: true };
    }
    const back: BriefRoutineEdit = {
      ...(edit.schedule ? { schedule: made.schedule } : {}),
      ...(edit.deliver && made.deliver ? { deliver: made.deliver } : {}),
    };
    if (!owns()) return { listed: true };
    let result: RoutineWrite;
    try {
      result = await env.invoke({
        type: "updateBriefRoutine",
        id: made.id,
        edit,
        ifChange: made.change,
        stamp,
      });
    } catch (error) {
      result = { status: "unknown", error: errorText(error) };
    }
    if (result.status !== "saved") return { error: writeNote("turn it on", result)!, retry: true };
    await refresh();
    return { made: result.routine, change: result.change ?? null, back };
  };

  const retry = entry.commandId;
  const id = retry && (await receipt(retry));
  if (!retry || id) {
    const before = await read();
    if (retry) {
      const made = before.find((each) => each.id === id);
      if (made) return settle(made);
    } else {
      const existing = goesThere(before, input);
      if (existing) return occupied(existing);
    }
  }

  // Missing from the list need not mean deleted. Replay the original id on
  // this engine, and replace it at most once if its own answer says deleted.
  const send = async (commandId: string): Promise<RoutineWrite> => {
    entry.commandId = commandId;
    try {
      return await env.invoke({ type: "createBriefRoutine", input, commandId, stamp });
    } catch (error) {
      return { status: "unknown", error: errorText(error) };
    }
  };
  if (!owns()) return { listed: true };
  let commandId = retry ?? randomId();
  let result = await send(commandId);
  if (retry && result.status === "deleted") {
    if (!owns()) return { listed: true };
    commandId = randomId();
    result = await send(commandId);
  }
  if (result.status === "saved")
    return commandId === retry
      ? settle(result.routine)
      : { made: result.routine, change: result.change ?? null };

  const after = await read().catch(() => null);
  const unknown = result.status === "unknown";
  const keep = unknown || (result.status === "not-sent" && commandId === retry);
  if (unknown && after) {
    const created = await receipt(commandId);
    const made = after.find((each) => each.id === created);
    // A receipt for the replay proves the same create as its direct answer.
    // A fresh create, including a replacement after deletion, still only reads back.
    if (made) return settle(made, commandId !== retry);
  }
  // A bot-started chat has no taskId in the request. Its brief can still
  // identify the routine to show, but never proves who created it.
  const existing =
    goesThere(after ?? [], input) ??
    (unknown && after?.find((each) => briefHere(each, brief, env.taskKey)));
  if (existing) return occupied(existing, keep);
  if (unknown && after) await refresh();
  return { error: writeNote("turn it on", result)!, retry: keep };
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
  editing,
  bots,
  routines,
  ownChat,
  now,
  busy,
  held,
  note,
  onClose,
  onTurnOn,
  onSave,
  onTurnOff,
}: {
  env: CardEnv;
  start: Choice;
  /** The routine on here, when the card edits it rather than making one. */
  editing: Routine | null;
  bots: Bot[];
  routines: Routine[];
  /** This chat can take the brief's runs: the person started it, and it is listed open. */
  ownChat: boolean;
  now: number;
  busy: boolean;
  held: boolean;
  note: string | null;
  onClose: () => void;
  onTurnOn: (choice: Choice) => void;
  onSave: (choice: Choice) => void;
  onTurnOff: () => void;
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
  const changes = editing && changesFrom(editing, choice, now);
  const first =
    editing && !changes?.schedule
      ? editing.nextRunAt
      : choice.days.length
        ? nextRuns(draft, now)[0]
        : undefined;
  const away = !env.connected;
  const botName = bots.find((each) => each.id === choice.botId)?.name ?? "This bot";
  // This chat only for the brief's own bot: another bot's briefs go to that bot's chat.
  const here = editing
    ? editing.sharedSessionKey === env.taskKey
    : choice.botId === start.botId && ownChat;
  // One whose runs each go to a new task: the chip keeps the Routines page's name for that target,
  // and the footer, about the next brief alone, says the one new task it goes to.
  const fresh = editing?.target === "isolated";
  const chat = here ? "this chat" : `${botName}'s chat`;
  const chip = fresh ? "A new task each run" : chat.replace(/^./u, (first) => first.toUpperCase());
  const where = `${fresh ? "a new task" : chat}${choice.phone ? " and your phone" : ""}`;
  const changed = changes && Object.keys(changes).length > 0;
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
          {editing ? "Edit this brief" : "Repeat this brief"}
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
        <label className="rrepeat-label" id={`${ids}-bot-name`} htmlFor={`${ids}-bot`}>
          Bot
        </label>
        {editing ? (
          <span
            className="rrepeat-value"
            aria-labelledby={`${ids}-bot-name`}
            data-testid="repeat-bot"
          >
            {botName}
          </span>
        ) : (
          <select
            className="b-select rrepeat-bot"
            id={`${ids}-bot`}
            value={choice.botId}
            onChange={(event) => set({ botId: event.target.value })}
          >
            {bots.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="rrepeat-field">
        <span className="rrepeat-label" id={`${ids}-to`}>
          Delivered to
        </span>
        <div className="rrepeat-chips" role="group" aria-labelledby={`${ids}-to`}>
          <span className="rrepeat-chip" data-on="" data-fixed="">
            {chip}
          </span>
          <button
            type="button"
            className="rrepeat-chip"
            disabled={held}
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
              disabled={held}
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
            disabled={held}
            value={choice.time}
            onChange={(event) => event.target.value && set({ time: event.target.value })}
          />
          <ZoneSelect
            className="b-select rrepeat-zone"
            id={`${ids}-tz`}
            disabled={held}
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
          ) : first === null ? null : first === undefined ? (
            "Choose at least one day."
          ) : (
            <>
              {editing ? "Next brief " : "First brief "}
              <b>
                {dayWords(first, now, tz)} at {clockIn(first, tz)} {zoneCity(tz)}
              </b>
              , from {botName} to {where}.
            </>
          )}
        </p>
        <div className="rrepeat-acts">
          {editing && (
            <button type="button" className="button" disabled={busy || away} onClick={onTurnOff}>
              Turn off
            </button>
          )}
          <button
            type="button"
            className="button"
            data-variant="primary"
            disabled={busy || away || first === undefined || (editing !== null && !changed)}
            onClick={() => (editing ? onSave(choice) : onTurnOn(choice))}
          >
            {editing ? "Save" : "Turn on"}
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
  const [open, setOpenState] = useState<OpenCard>(null);
  const [waiting, setWaiting] = useState<OpenCard | false>(false);
  const busy = waiting !== false;
  const [note, setNote] = useState<string | null>(null);
  const runner = useActionRunner(() => {});
  const offer = useRef<HTMLButtonElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  // Each opening has its own identity. A late answer belongs to the opening that asked.
  const shown = useRef(open);
  const bridge = useBridge();
  const items = env.transcript.items;
  const [box, keepRoom, hold] = useKeptRoom({
    length: items.length,
    lastRole: items.at(-1)?.role ?? null,
  });
  const setOpen = (next: OpenCard) => {
    shown.current = next;
    setOpenState(next);
  };

  const now = useHourClock();
  const { routines } = state.routines;
  // On or paused, a brief routine here is the chat's: it is shown, and no other is offered.
  const here = routines.filter((each) => briefHere(each, brief, env.taskKey));
  const routine = here.find((each) => each.enabled) ?? here[0] ?? null;
  const admin = env.connection.canAdmin;
  const away = !env.connected;
  // Only an engine whose brief routines name their chat and honour the phone is offered the card.
  const offered = env.connection.briefRoutines === true;
  const owner = (routine && env.bots.find((each) => each.id === routine.botId)) ?? bot;
  const stamp = () => gatewayStamp(env.connection);
  const canGuard = offered && env.connection.routineGuards === true && !!routine?.change;
  const chatKey = JSON.stringify([env.connection.gatewayId, env.taskKey]);
  const [, notify] = useReducer((revision: number) => revision + 1, 0);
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

  /** The card gives way, its room kept, and focus goes to what takes its place. */
  const close = () => {
    if (!open || shown.current !== open) return;
    keepRoom();
    setOpen(null);
    setNote(null);
    requestAnimationFrame(() => (edit.current ?? offer.current)?.focus({ preventScroll: true }));
  };

  // A brief routine listed for this chat while the card is open (one that landed, or one made
  // elsewhere): the chat has one, so the card goes.
  // A Turn on under way closes it itself, with its notice in the same frame.
  const editor = open && "routine" in open ? open : null;
  const creating = open !== null && "creating" in open;
  useLayoutEffect(() => {
    if (creating && routine && !busy) close();
    if (
      editor &&
      (!canGuard || editor.routine.id !== routine?.id || !sameStamp(editor.stamp, stamp()))
    )
      close();
  });

  const tell = (tone: "danger" | "info", text: string) => {
    undoing.current = null;
    runner.tell({ tone, text });
  };

  /** Only offer to undo a change this engine can still identify and guard. */
  const savedNotice = (
    made: Routine,
    change: string | null | undefined,
    text: string,
    undo: (ifChange: string) => void,
  ) => {
    if (!env.connection.routineGuards || !change || made.change !== change)
      return tell("info", text);
    undoing.current = {
      id: made.id,
      change,
      stamp: stamp(),
      listed: false,
    };
    runner.tell({
      tone: "info",
      text,
      action: { label: UNDO, undo: true, onSelect: () => undo(change) },
    });
  };

  /** Why a write didn't happen: in the card while it is open, else in the notice. */
  const say = (text: string) => {
    if (open && shown.current === open) setNote(text);
    else tell("danger", text);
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
    tell("danger", reason ? `Couldn't undo: ${reason}` : "Couldn't undo. The brief still repeats.");
  };

  /** Put back only the fields the edit changed. */
  const putBack = async (id: string, edit: BriefRoutineEdit, ifChange: string) => {
    stay();
    let result: RoutineWrite;
    try {
      result = await env.invoke({ type: "updateBriefRoutine", id, edit, ifChange, stamp: stamp() });
    } catch (error) {
      result = { status: "unknown", error: errorText(error) };
    }
    const why = writeNote("undo", result);
    if (why) tell("danger", why);
  };

  /** On: the card gives way, and the notice says when, and where when it isn't this chat. */
  const turnedOn = ({ made, change, back }: Extract<CreateAnswer, { made: Routine }>) => {
    // A receipt proves who made it. Only the routine as it stands can say it still repeats.
    if (!repeats(made))
      return tell("danger", writeNote("turn it on", { status: "conflict", current: made })!);
    const name = env.bots.find((each) => each.id === made.botId)?.name ?? bot.name;
    if (!made.enabled) {
      if (!briefHere(made, brief, env.taskKey)) return tell("info", pausedLine(name));
      // The line here already says it is paused and offers Turn on.
      undoing.current = null;
      return runner.dismiss();
    }
    const tz = made.schedule.tz ?? viewerZone();
    const days = cadenceWords(made).replace(/ at .*$/u, "");
    const elsewhere = made.sharedSessionKey === env.taskKey ? "" : ` in ${name}'s chat`;
    const text =
      made.nextRunAt === null
        ? `Repeats ${days}${elsewhere}.`
        : `Repeats ${days}. Next brief ${dayWords(made.nextRunAt, Date.now(), tz)} at ${clockIn(made.nextRunAt, tz)}${elsewhere}.`;
    savedNotice(made, change, text, (ifChange) =>
      back ? void putBack(made.id, back, ifChange) : void remove(made, ifChange),
    );
  };

  // Only a mounted card consumes the answer. A response for a different opening
  // gets its own notice and never changes the draft open now.
  useLayoutEffect(() => {
    const chat = chatCreates(bridge, chatKey);
    chat.notify = notify;
    return () => {
      if (chat.notify !== notify) return;
      delete chat.notify;
      if (!chat.bots.size) creates.get(bridge)?.delete(chatKey);
    };
  }, [bridge, chatKey]);
  useLayoutEffect(() => {
    const chat = chatCreates(bridge, chatKey);
    for (const [botId, entry] of chat.bots) {
      const answer = entry.answer;
      if (!answer) continue;
      const mine = entry.opening === open && open !== null;
      // Results for different bots can be waiting when the chat returns.
      if (!mine && runner.notice) continue;
      if ("retry" in answer && answer.retry && entry.commandId) {
        delete entry.answer;
        entry.opening = null;
      } else chat.bots.delete(botId);
      if ("made" in answer) {
        if (mine) close();
        turnedOn(answer);
        break;
      } else if ("error" in answer) {
        if (mine && !answer.close) say(answer.error);
        else {
          if (mine) close();
          tell("danger", answer.error);
          break;
        }
      }
    }
  });

  const turnOn = async (choice: Choice) => {
    const chat = chatCreates(bridge, chatKey);
    const pending = chat.bots.get(choice.botId);
    setWaiting(open);
    setNote(null);
    try {
      // Join the whole attempt, including its reads and any replacement of a
      // deleted routine. Only its owner may allocate another command id.
      if (pending?.running || pending?.answer) {
        pending.opening = open;
        return await pending.running;
      }
      const entry: Creation = { opening: open };
      if (pending?.commandId && env.connection.gatewayId !== null)
        entry.commandId = pending.commandId;
      chat.bots.set(choice.botId, entry);
      const owns = () => chat.bots.get(choice.botId) === entry;
      const name = env.bots.find((each) => each.id === choice.botId)?.name ?? bot.name;
      const task = choice.botId === bot.id && ownChat ? env.taskKey : null;
      const input = newRoutine(choice, name, task, Date.now());
      entry.running = createBrief(env, entry, owns, brief, choice, input, name)
        .catch((error): CreateAnswer => ({
          error: `Couldn't turn it on: ${errorText(error)}`,
          retry: true,
        }))
        .then((answer) => {
          if (!owns()) return;
          delete entry.running;
          entry.answer = answer;
          chat.notify?.();
        });
      await entry.running;
    } finally {
      setWaiting(false);
    }
  };

  /** A write's result, said in the card while it is open, else in the notice. */
  const write = async (word: string, send: () => Promise<RoutineWrite>) => {
    setWaiting(open);
    setNote(null);
    try {
      const result = await send();
      const why = writeNote(word, result);
      if (why) say(why);
      return result.status === "saved" ? result : null;
    } catch (error) {
      say(`Couldn't ${word}: ${errorText(error)}`);
      return null;
    } finally {
      setWaiting(false);
    }
  };

  /** Save: one edit with only what changed, and Undo puts back what was there. */
  const save = async ({ routine: target, stamp: at }: Editor, choice: Choice) => {
    const changes = changesFrom(target, choice, Date.now());
    if (!Object.keys(changes).length) return;
    const ifChange = target.change;
    if (!canGuard || !ifChange) return;
    const back: BriefRoutineEdit = {
      ...(changes.schedule ? { schedule: target.schedule } : {}),
      ...(changes.deliver && target.deliver ? { deliver: target.deliver } : {}),
    };
    const saved = await write("save", () =>
      env.invoke({
        type: "updateBriefRoutine",
        id: target.id,
        edit: changes,
        stamp: at,
        ifChange,
      }),
    );
    if (!saved) return;
    close();
    savedNotice(
      saved.routine,
      saved.change,
      `Saved “${target.name}”`,
      (ifChange) => void putBack(target.id, back, ifChange),
    );
  };

  /** A list can lag behind an edit, including one that made this a different job. */
  const checkToggle = async (target: Routine, at: GatewayStamp): Promise<RoutineWrite | null> => {
    let current: Routine | null;
    try {
      current = await env.invoke({ type: "readRoutine", id: target.id, stamp: at });
    } catch {
      return { status: "not-sent", reason: "offline" };
    }
    const live = bridge.getState().connection;
    if (!live.routineGuards || !live.briefRoutines)
      return { status: "not-sent", reason: "changed" };
    if (
      current?.id === target.id &&
      current.purpose === "brief" &&
      current.change === target.change &&
      current.enabled === target.enabled
    )
      return null;
    await env.invoke({ type: "refreshRoutines" }).catch(() => undefined);
    return current ? { status: "conflict", current } : { status: "deleted" };
  };

  /** Turn off pauses it, and Turn on resumes it; each with Undo, which undoes only that change. */
  const setEnabled = async (target: Routine, enabled: boolean, at: GatewayStamp, undo?: string) => {
    const ifChange = undo ?? target.change;
    if (!ifChange || (undo === undefined && !canGuard)) return;
    if (undo !== undefined) stay();
    // A press while the last is unanswered writes nothing.
    else if (!holdPress()) return;
    let result: RoutineWrite;
    try {
      const blocked = undo === undefined ? await checkToggle(target, at) : null;
      result =
        blocked ??
        (await env.invoke({
          type: "setRoutineEnabled",
          id: target.id,
          enabled,
          ifChange,
          listedOn: listedOn.current,
          stamp: at,
        }));
    } catch (error) {
      result = { status: "unknown", error: errorText(error) };
    } finally {
      if (undo === undefined) letGo();
    }
    if (
      undo !== undefined &&
      (result.status === "deleted" ||
        (result.status === "refused" && result.error === "That routine does not exist."))
    )
      return tell("danger", `Couldn't undo: ${CHANGED_SINCE}`);
    const why = writeNote(
      undo !== undefined ? "undo" : enabled ? "turn it on" : "turn it off",
      result,
    );
    if (why) return undo !== undefined ? tell("danger", why) : say(why);
    if (undo !== undefined || result.status !== "saved") return;
    close();
    const text = enabled ? ROUTINE_SAID.resumed(target.name) : ROUTINE_SAID.paused(target.name);
    savedNotice(
      result.routine,
      result.change,
      text,
      (change) => void setEnabled(target, !enabled, at, change),
    );
  };

  // One press at a time for Turn off and Turn on: held from the press, before any
  // drawing, until its answer.
  const pressing = useRef(false);
  const holdPress = () => {
    if (pressing.current) return false;
    pressing.current = true;
    setWaiting(open);
    return true;
  };
  const letGo = () => {
    pressing.current = false;
    setWaiting(false);
  };

  const start: Choice = {
    botId: bot.id,
    days: WEEKDAYS,
    time: wallTime(sentAt ?? now, usualZone(routines, bot.id) ?? viewerZone()),
    tz: usualZone(routines, bot.id) ?? "auto",
    phone: true,
  };
  const tz = routine?.schedule.tz ?? viewerZone();
  // The last run, by the record, since this brief: skipped as missed while the machine was away, or
  // failed. A run skipped as busy, too soon or for no subscription says nothing here.
  const since =
    routine !== null &&
    routine.enabled &&
    routine.lastRunAt !== null &&
    routine.lastRunAt > (sentAt ?? 0);
  const missed = since && routine.lastStatus === "skipped" && routine.lastSkip === "missed";
  const failed =
    since &&
    routine.lastStatus === "error" &&
    routine.lastFailure !== undefined &&
    LINED_FAILURES.has(routine.lastFailure);
  const reason = failed && routine.lastError ? routine.lastError : null;
  // The time a machine came back cannot tell us when a missed brief was due.
  const due = routine?.lastDueAt;
  const editing = editor && choiceOf(editor.routine, now);
  // Still drawn as the record lists a routine here, so the guard above measures it as it goes.
  const card = offered && (creating || editing !== null);

  return (
    <div className="rrepeat" data-testid="repeat" ref={box} tabIndex={-1}>
      {due !== undefined && (missed || failed) && (
        <div
          className="rrepeat-status"
          role="status"
          data-testid={missed ? "repeat-missed" : "repeat-failed"}
        >
          <p>
            {owner.name} couldn&apos;t write {pastDayWords(due, now, tz)}&apos;s brief
            {missed
              ? `: ${machineName(env.connection)} was away at ${clockIn(due, tz)}.`
              : reason
                ? `: ${reason}`
                : "."}
          </p>
        </div>
      )}
      {card ? (
        <RepeatCard
          env={env}
          start={editing ?? start}
          editing={editor?.routine ?? null}
          bots={env.bots}
          routines={routines}
          ownChat={ownChat}
          now={now}
          busy={busy}
          held={editor !== null && editor === waiting}
          note={note}
          onClose={close}
          onTurnOn={(choice) => void turnOn(choice)}
          onSave={(choice) => editor && void save(editor, choice)}
          onTurnOff={() => editor && void setEnabled(editor.routine, false, editor.stamp)}
        />
      ) : routine?.enabled ? (
        repeats(routine) && (
          <div className="rrepeat-on" data-testid="repeat-on">
            <RepeatIcon className="rrepeat-on-icon" />
            <OnLine routine={routine} bot={owner.name} now={now} />
            {admin && !away && canGuard && choiceOf(routine, now) !== null && (
              <button
                ref={edit}
                type="button"
                className="button"
                data-size="sm"
                onClick={() => setOpen({ routine, stamp: stamp() })}
              >
                Edit
              </button>
            )}
          </div>
        )
      ) : routine ? (
        repeats(routine) && (
          <div className="rrepeat-offer" data-testid="repeat-paused">
            <p>{pausedLine(owner.name)}</p>
            {admin && !away && canGuard && (
              <button
                ref={offer}
                type="button"
                className="button"
                data-size="sm"
                disabled={busy}
                onClick={() => void setEnabled(routine, true, stamp())}
              >
                Turn on
              </button>
            )}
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
            onClick={() => setOpen({ creating: true })}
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
