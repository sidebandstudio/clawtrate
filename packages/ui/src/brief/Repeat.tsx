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
  type ProposalPress,
  type Routine,
  type RoutineBrief,
  type RoutineFailure,
  type RoutineWrite,
} from "@clawtrate/core";
import {
  createContext,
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
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CardEnvContext, type CardEnv } from "../cards/context.tsx";
import { machineName } from "../format.ts";
import { CloseIcon, RepeatIcon } from "../icons.tsx";
import { RailNoticeLine, useActionRunner, type RailNotice } from "../RailActions.tsx";
import {
  draftOf,
  newDraft,
  nextRuns,
  scheduleOf,
  usualZone,
  zoneOf,
  type Draft,
} from "../routines/draft.ts";
import { useKeyedRead } from "../routines/read.ts";
import { scheduleWords, viewerZone, zoneCity } from "../routines/schedule.ts";
import { notSentNote } from "../routines/refusals.ts";
import { ROUTINE_SAID, UNDO } from "../routines/words.ts";
import { botZones, ZoneSelect } from "../routines/ZoneSelect.tsx";
import { itemIdentity } from "../hold-place.ts";
import { useNewProposalStands } from "./proposals.ts";
import { dayWords } from "./words.ts";
import { useWholeReadsContext } from "../whole-text.tsx";

export const FollowingContext = createContext<(() => boolean) | null>(null);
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
export type Choice = { botId: string; days: number[]; time: string; tz: string; phone: boolean };

/** The routine as it was when Edit opened, on the engine that listed it. */
type Editor = { routine: Routine; stamp: GatewayStamp };
type OpenCard = { creating: true } | Editor | null;

export type CreateAnswer =
  | { made: Routine; change: string | null; back?: BriefRoutineEdit }
  // `under`: what is said under the line once the card is gone, unless the record shows it on as
  // the press `asked`, on the routine `id` its write addressed when it named one.
  | { error: string; under?: string; asked?: Choice; id?: string; close?: boolean; retry?: boolean }
  | { listed: true; retry?: boolean };

export type Creation = {
  opening: OpenCard;
  commandId?: string;
  running?: Promise<void>;
  answer?: CreateAnswer;
};

// The message holding the card can disappear before the engine answers. Keep both the
// request and its answer with the viewer until this chat can show the result.
type ChatCreates = { bots: Map<string, Creation>; notify?: () => void };
const creates = new WeakMap<ClawtrateBridge, Map<string, ChatCreates>>();
export function chatCreates(bridge: ClawtrateBridge, key: string) {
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
export const repeats = (routine: Routine) =>
  routine.purpose === "brief" &&
  (routine.schedule.kind === "cron" || routine.schedule.kind === "every") &&
  !routine.deleteAfterRun;

/**
 * The brief routines whose briefs come to this chat, by the record: the one named (a brief's own,
 * or the one a proposal changes), or one kept here.
 */
export const briefHere = (routine: Routine, routineId: string | null, taskKey: string) =>
  routine.purpose === "brief" && (routine.id === routineId || routine.sharedSessionKey === taskKey);

export const pausedLine = (name: string) => `${name}'s brief is paused.`;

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
export function choiceOf(routine: Routine, now: number): Choice | null {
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

export const clockIn = (ms: number, tz: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(ms);

/** "weekdays at 7:30 AM", from the schedule as written. */
export function cadenceWords(routine: Routine): string {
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
export function writeNote(word: string, result: RoutineWrite): string | null {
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

/**
 * What a Turn on that wasn't saved says under the line, in the app's own words: never the engine's,
 * since Edit and Routines are right there. Said only while the record doesn't show it on.
 */
function turnOnNote(result: RoutineWrite): string | null {
  if (result.status === "refused") return "Couldn't turn it on.";
  if (result.status === "unknown") return "Couldn't confirm it's on.";
  return writeNote("turn it on", result);
}

/** Said under the line when the routine is on, but not with what the card chose: named. */
const NOT_SAVED = {
  schedule: "It's on, but the new schedule wasn't saved.",
  phone: "It's on, but the phone notification wasn't saved.",
  both: "It's on, but the new schedule and phone notification weren't saved.",
};

/**
 * What a press that turns a routine on asked for: its bot, the card's choice when it made one, and
 * the routine it addressed when it named one. Another routine on here is not that one.
 */
type Asked = { botId: string; choice?: Choice | undefined; id?: string | undefined };

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** The input a Turn on writes: this brief's choice, its reads all the engine records. */
export function newRoutine(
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
export function changesFrom(routine: Routine, choice: Choice, now: number): BriefRoutineEdit {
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
 * What a Turn on's reads and answers showed of this chat's routine: a read names its bot and where
 * it started among what was remembered (`mark`).
 */
type Seen = (routines: Routine[], omitted?: number, read?: { botId: string; from: number }) => void;

/**
 * After a complete read of a bot's routines with nothing for this chat, what is still known of it:
 * nothing, when what was known is that bot's and was remembered before the read started. A partial
 * read, another bot's read and anything remembered since the read started leave it as it is.
 */
export function afterAbsence<T extends { botId: string | null; at: number }>(
  known: T | null,
  read: { botId: string; from: number; omitted: number },
): T | null {
  if (!known || read.omitted > 0 || known.botId !== read.botId || known.at > read.from)
    return known;
  return null;
}

/**
 * Resolve a single press independently of the message the person pressed it under. `seen` hears of
 * each routine list a read gives and each routine an answer proves, as the chat may not list them.
 * `press`: a Turn on from a proposal's card, sent with the create for the receipt the engine keeps
 * on that card. Its create is the card's one write: a replay that finds it made changes nothing.
 */
export async function createBrief(
  env: CardEnv,
  entry: Creation,
  owns: () => boolean,
  routineId: string | null,
  choice: Choice,
  input: NewBriefRoutine,
  name: string,
  seen: Seen,
  mark: () => number,
  press?: ProposalPress,
): Promise<CreateAnswer> {
  // The desktop host can reattach to the same engine on another port.
  // Keep the command id, but take the stamp from this press.
  const stamp = gatewayStamp(env.connection);
  const read = async () => {
    const from = mark();
    const answer = await env.invoke({ type: "readBotRoutines", botId: choice.botId });
    seen(answer.routines, answer.omitted, { botId: choice.botId, from });
    return answer.routines;
  };
  const refresh = () => env.invoke({ type: "refreshRoutines" });
  const receipt = (commandId: string) =>
    env.invoke({ type: "readRoutineCreate", commandId, stamp }).catch(() => null);
  const occupied = async (existing: Routine, retry = false): Promise<CreateAnswer> => {
    await refresh();
    return repeats(existing)
      ? { listed: true, retry }
      : {
          retry,
          error: "Couldn't turn it on. That chat already has a brief routine.",
          close: true,
        };
  };

  // A receipt or replay proves the original create. Only a further press can
  // apply new choices, and only while that exact change is still current.
  const settle = async (made: Routine, readOnly = false): Promise<CreateAnswer> => {
    seen([made]);
    if (made.botId !== choice.botId) {
      await refresh();
      return { listed: true, retry: true };
    }
    if (!made.enabled || !repeats(made) || press) {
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
    if (result.status !== "saved")
      return {
        error: writeNote("turn it on", result)!,
        under: turnOnNote(result)!,
        asked: choice,
        id: made.id,
        retry: true,
        // The original create can be drawn here now. Its line takes the card's place, so the
        // error goes where it stays in view, even when only the phone choice was to change.
        ...(briefHere(made, routineId, env.taskKey) ? { close: true } : {}),
      };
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
      // A brief routine here, even one the chat's list leaves out, is the chat's already.
      const existing =
        goesThere(before, input) ?? before.find((each) => briefHere(each, routineId, env.taskKey));
      if (existing) return occupied(existing);
    }
  }

  // Missing from the list need not mean deleted. Replay the original id on
  // this engine, and replace it at most once if its own answer says deleted.
  const send = async (commandId: string): Promise<RoutineWrite> => {
    entry.commandId = commandId;
    try {
      return await env.invoke({
        type: "createBriefRoutine",
        input,
        commandId,
        ...(press === undefined ? {} : { proposal: press }),
        stamp,
      });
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
    (unknown && after?.find((each) => briefHere(each, routineId, env.taskKey)));
  if (existing) return occupied(existing, keep);
  if (unknown && after) await refresh();
  return {
    error: writeNote("turn it on", result)!,
    under: turnOnNote(result)!,
    asked: choice,
    retry: keep,
  };
}

/**
 * The time, an hour at a time: what the line and the card say changes with the day, and a chat open
 * for hours redraws them a few times, not every half minute.
 */
export function useHourClock(): number {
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
function useKeptRoom({ items, outbox }: CardEnv["transcript"]) {
  const following = useContext(FollowingContext);
  const marker = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // The mark holding the chat's old end, while the room is kept: drawn in the transcript itself,
  // since a message's section clips what reaches past it.
  const [hold, setHold] = useState<{ scroller: HTMLElement; top: number } | null>(null);
  const kept = useRef<{ stop: () => void; align: () => void } | null>(null);
  // Set while a card closes: its height, and the rows under it to raise once it is drawn.
  const rising = useRef<{ from: number; rows: HTMLElement[] } | null>(null);
  const rises = useRef<Animation[]>([]);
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
    const top = scroller.scrollHeight - 1;
    setHold({ scroller, top });
    rising.current = { from: at.height, rows: rowsNow() };
    const view = () => scroller.getBoundingClientRect();
    // The mark keeps its distance below the box: the chat above getting shorter (a fold closing)
    // moves it up by as much, so the room under the last row never grows. A new width ends it.
    const boxTop = () => element.getBoundingClientRect().top - view().top + scroller.scrollTop;
    const below = top - boxTop();
    const width = scroller.clientWidth;
    const align = () => {
      if (scroller.clientWidth !== width) return release();
      // Move the mark with the brief before the conversation restores its reading position.
      if (marker.current) marker.current.style.top = `${Math.round(boxTop() + below)}px`;
    };
    const resized = new ResizeObserver(align);
    if (scroller.firstElementChild) resized.observe(scroller.firstElementChild);
    resized.observe(scroller);
    const check = () => {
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
    const frame = requestAnimationFrame(check);
    scroller.addEventListener("scroll", check, { passive: true });
    kept.current = {
      align,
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
  const last = items.at(-1);
  const tail = last?.messageId ?? itemIdentity(last?.id);
  const seen = useRef({ tail, outbox });
  useLayoutEffect(() => {
    const previous = seen.current;
    seen.current = { tail, outbox };
    if (!kept.current) return;
    // A queued send can reach the outbox well before it appears in history.
    if (
      outbox !== previous.outbox &&
      outbox.some(
        (row) =>
          row.status !== "not-sent" &&
          !previous.outbox.some((was) => was.id === row.id && was.status !== "not-sent"),
      )
    )
      return release();
    // Earlier pages can renumber rows. Look after the old tail, even when the
    // window is full. A routine or another bot also writes a user row.
    if (tail !== previous.tail) {
      const at = items.findLastIndex(
        (item) => (item.messageId ?? itemIdentity(item.id)) === previous.tail,
      );
      if (
        at >= 0 &&
        (following?.() || items.slice(at + 1).some((item) => item.role === "user" && !item.sender))
      )
        return release();
    }
    kept.current.align();
  }, [items, tail, outbox, following, release]);
  useEffect(() => () => kept.current?.stop(), []);
  return [box, keep, hold, marker] as const;
}

/**
 * A card that proposes a brief, or a change to one, rather than repeating a brief: its title and
 * press, what it shows above and below the choices, and Cancel in place of Close. Its bot is the
 * one that proposed it, and it never takes the keyboard as it opens.
 */
export type CardProposal = {
  title: string;
  confirm: string;
  lead?: ReactNode;
  rows: ReactNode;
  onCancel: () => void;
};

/** The card, filled from this brief, for the brief's own bot; or filled from a proposal. */
export function RepeatCard({
  env,
  start,
  editing,
  bots,
  routines,
  ownChat,
  now,
  busy,
  checking,
  held,
  note,
  onClose,
  onTurnOn,
  onSave,
  onTurnOff,
  proposal,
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
  /** The routine Edit opened on is being checked by id: Save and Turn off wait for it. */
  checking: boolean;
  held: boolean;
  note: string | null;
  onClose: () => void;
  onTurnOn: (choice: Choice) => void;
  onSave: (choice: Choice) => void;
  onTurnOff: () => void;
  proposal?: CardProposal;
}) {
  const [choice, setChoice] = useState(start);
  const ids = useId();
  const head = useRef<HTMLHeadingElement>(null);
  // The card opens below the brief's end: all of it comes into view at once, then its title takes
  // the keyboard. A chat followed at its end would otherwise show only its title until it re-pins.
  const reads = useRef(useWholeReadsContext());
  // A proposal comes with the bot's reply, while the person may be typing: it never takes the keys.
  const quiet = useRef(proposal !== undefined);
  useEffect(() => {
    if (quiet.current) return;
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
    if (proposal || event.key !== "Escape" || event.defaultPrevented) return;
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
          {proposal?.title ?? (editing ? "Edit this brief" : "Repeat this brief")}
        </h3>
        {!proposal && (
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label="Close"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        )}
      </header>
      {proposal?.lead}
      <div className="rrepeat-field">
        <label className="rrepeat-label" id={`${ids}-bot-name`} htmlFor={`${ids}-bot`}>
          Bot
        </label>
        {editing || proposal ? (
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
      {proposal?.rows}
      <footer className="rrepeat-foot">
        {/* A paused brief sends nothing, so it names no next brief. */}
        <p className="rrepeat-first" role={note ? "alert" : undefined} data-testid="repeat-first">
          {note ? (
            <span className="rrepeat-note">{note}</span>
          ) : first === undefined ? (
            "Choose at least one day."
          ) : checking ? (
            "Checking this brief…"
          ) : first === null || (editing && !editing.enabled) ? null : (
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
          {proposal && (
            <button type="button" className="button" disabled={busy} onClick={proposal.onCancel}>
              Cancel
            </button>
          )}
          {editing && !proposal && (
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
            {proposal?.confirm ?? (editing ? "Save" : "Turn on")}
          </button>
        </div>
      </footer>
    </section>
  );
}

/** The words of the line, drawn again only when the routine, its bot's name or the hour changes. */
export const OnLine = memo(function OnLine({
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

// A new brief replaces the row that made the routine. Keep only an id to look
// up across openings of the same chat. It proves neither a schedule nor a write.
const RECENT_CHATS = 256;
const recentIds = new WeakMap<ClawtrateBridge, Map<string, string>>();

function rememberId(bridge: ClawtrateBridge, chat: string, id: string) {
  const ids = recentIds.get(bridge) ?? new Map<string, string>();
  recentIds.set(bridge, ids);
  ids.delete(chat);
  ids.set(chat, id);
  if (ids.size > RECENT_CHATS) ids.delete(ids.keys().next().value!);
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
  const pressed = useRef<DOMRect | null>(null);
  const [press, setPress] = useState<"down" | "released" | null>(null);
  // Each opening has its own identity. A late answer belongs to the opening that asked.
  const shown = useRef(open);
  const bridge = useBridge();
  const [box, keepRoom, hold, marker] = useKeptRoom(env.transcript);
  // A bot's proposal of a new brief offers the same: while it stands, this offers nothing.
  const proposed = useNewProposalStands(bridge, env.connection.gatewayId, env.transcript.items);
  const setOpen = (next: OpenCard) => {
    shown.current = next;
    setOpenState(next);
  };

  const now = useHourClock();
  const { routines, omitted, revision, status } = state.routines;
  const stamp = () => gatewayStamp(env.connection);
  // A read or write can name a routine past the shared list's end. Keep just this
  // chat's routine, and check it by id when a newer partial list can't account for it.
  // `botId` is whose routines it was read among, and `at` its place in the order remembered.
  const [known, setKnown] = useState<{
    routine: Routine | null;
    stamp: GatewayStamp;
    revision: number;
    omitted: number;
    listed: boolean;
    botId: string | null;
    at: number;
  } | null>(null);
  const remembered = useRef(0);
  const current = known && sameStamp(known.stamp, stamp()) ? known : null;
  const missing = current?.revision === revision ? current.omitted : 0;
  // The id is only a hint: kept for this engine and chat across a reattach on another port, and
  // read again there with the new stamp. Another engine keeps its own.
  const recentKey = JSON.stringify([env.connection.gatewayId, env.taskKey]);
  const remember = (
    routine: Routine | null,
    missed?: number,
    botId: string | null = routine?.botId ?? null,
  ) => {
    // A write can finish after the chat closed, or before a separate read
    // confirms its schedule. Save the id even if this row never draws it.
    if (
      routine &&
      env.connection.gatewayId !== null &&
      briefHere(routine, brief.routineId, env.taskKey)
    )
      rememberId(bridge, recentKey, routine.id);
    const at = ++remembered.current;
    setKnown((previous) => ({
      routine,
      stamp: stamp(),
      revision,
      listed: false,
      botId,
      at,
      omitted:
        missed ??
        (previous?.revision === revision && sameStamp(previous.stamp, stamp())
          ? previous.omitted
          : 0),
    }));
  };
  /** What a Turn on's reads and answers showed of this chat's routine. */
  const seen: Seen = (found, missed, read) => {
    const match = found.find((each) => briefHere(each, brief.routineId, env.taskKey));
    if (match || missed) remember(match ?? null, missed, match?.botId ?? read?.botId ?? null);
    // A complete read with nothing here: what that bot's earlier reads showed no longer stands.
    else if (read) setKnown((previous) => afterAbsence(previous, { ...read, omitted: 0 }));
  };
  const mark = () => remembered.current;
  const complete = status === "loaded" && omitted === 0 && missing === 0;
  // On or paused, a brief routine here is the chat's: it is shown, and no other is offered.
  const here = routines.filter((each) => briefHere(each, brief.routineId, env.taskKey));
  const listedHere = here.find((each) => each.enabled) ?? here[0];
  // A create refreshes the list before its receipt returns. Its id can
  // arrive after that new revision has already omitted the routine.
  const saved =
    current?.routine && briefHere(current.routine, brief.routineId, env.taskKey)
      ? current.routine
      : null;
  const extra =
    !listedHere &&
    saved &&
    current?.revision === revision &&
    (!complete || !current.listed) &&
    !routines.some((each) => each.id === saved.id)
      ? saved
      : null;
  const hint = saved?.id ?? recentIds.get(bridge)?.get(recentKey) ?? brief.routineId;
  const checkId =
    status === "loaded" &&
    !listedHere &&
    !complete &&
    hint &&
    !extra &&
    !routines.some((each) => each.id === hint)
      ? hint
      : null;
  const [checked] = useKeyedRead(
    checkId && env.connected
      ? JSON.stringify([stamp(), env.taskKey, checkId, revision, env.connection.hello])
      : null,
    () => env.invoke({ type: "readRoutine", id: checkId!, stamp: stamp() }),
  );
  // A failed list keeps the previous revision and its rows. Neither a row
  // nor its absence establishes anything until the next successful read.
  const unverified = status !== "loaded" || (checkId !== null && checked.status !== "ready");
  const found = checked.status === "ready" ? checked.value : extra;
  const routine = unverified
    ? null
    : (listedHere ?? (found && briefHere(found, brief.routineId, env.taskKey) ? found : null));
  useLayoutEffect(() => {
    if (env.connection.gatewayId === null) return;
    if (routine) rememberId(bridge, recentKey, routine.id);
    else if (!unverified) recentIds.get(bridge)?.delete(recentKey);
  }, [bridge, recentKey, env.connection.gatewayId, routine, unverified]);
  useLayoutEffect(() => {
    if (!known) return;
    if (!current || (current.routine && !routine && !unverified)) setKnown(null);
    else if (
      routine &&
      (routine !== current.routine ||
        (listedHere && (!current.listed || current.revision !== revision)))
    )
      setKnown({
        ...current,
        routine,
        botId: routine.botId,
        revision,
        omitted: missing,
        listed: current.listed || !!listedHere,
      });
  }, [known, current, routine, listedHere, revision, missing, unverified]);

  const admin = env.connection.canAdmin;
  const away = !env.connected;
  // Only an engine whose brief routines name their chat and honour the phone is offered the card.
  const offered = env.connection.briefRoutines === true;
  const owner = (routine && env.bots.find((each) => each.id === routine.botId)) ?? bot;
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
    if (status !== "loaded" && runner.notice?.tone === "info") return runner.dismiss();
    const last = undoing.current;
    if (!last || !runner.notice?.action?.undo) return;
    if (!sameStamp(last.stamp, stamp()) || env.connection.routineGuards !== true)
      return runner.dismiss();
    if (checkId === last.id && checked.status !== "ready") {
      if (checked.status === "error") runner.dismiss();
      return;
    }
    const confirmed =
      routines.find((each) => each.id === last.id) ??
      (!complete && routine?.id === last.id ? routine : null);
    if (confirmed?.change === last.change) {
      last.listed = true;
      return;
    }
    if (last.listed || checkId === last.id) return runner.dismiss();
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
  // The routine Edit opened on, left out by a newer partial list, is being checked by id: the draft
  // stays, and nothing is written until the check finds it. Gone, unread or unguarded, Edit closes.
  const checking =
    editor !== null &&
    offered &&
    env.connection.routineGuards === true &&
    sameStamp(editor.stamp, stamp()) &&
    checkId === editor.routine.id &&
    checked.status === "loading";
  useLayoutEffect(() => {
    if (creating && routine && !busy) close();
    if (
      editor &&
      !checking &&
      (!canGuard || editor.routine.id !== routine?.id || !sameStamp(editor.stamp, stamp()))
    )
      close();
  });

  const tell = (tone: "danger" | "info", text: string) => {
    undoing.current = null;
    runner.tell({ tone, text });
  };

  // A shown state wins over a stale error: a line that shows the brief on as the press asked
  // already says what is set, so a Turn on's error isn't said under it, and goes once the record
  // shows it so. On without the schedule or phone the press chose, it names only what is missing.
  const turnOnError = useRef<{ notice: RailNotice; said: string; asked: Asked } | null>(null);
  const lacking = (said: string, { botId, choice, id }: Asked): string | null => {
    if (
      routine === null ||
      !routine.enabled ||
      !repeats(routine) ||
      routine.botId !== botId ||
      (id !== undefined && routine.id !== id)
    )
      return said;
    if (!choice) return null;
    const schedule = changesFrom(routine, choice, now).schedule !== undefined;
    const phone = (routine.deliver?.phone ?? false) !== choice.phone;
    return schedule && phone
      ? NOT_SAVED.both
      : schedule
        ? NOT_SAVED.schedule
        : phone
          ? NOT_SAVED.phone
          : null;
  };
  // A write's answer can come to a press made in an earlier drawing: it reads the record as it is.
  const lackingNow = useRef(lacking);
  useLayoutEffect(() => {
    lackingNow.current = lacking;
  });
  const failedTurnOn = (said: string, asked: Asked) => {
    const text = lackingNow.current(said, asked);
    if (text === null) return false;
    undoing.current = null;
    turnOnError.current = { notice: { tone: "danger", text }, said, asked };
    runner.tell(turnOnError.current.notice);
    return true;
  };
  useLayoutEffect(() => {
    const last = turnOnError.current;
    if (!last || runner.notice === null || runner.notice !== last.notice) return;
    const text = lacking(last.said, last.asked);
    if (text === null) runner.dismiss();
    else if (text !== last.notice.text) {
      last.notice = { tone: "danger", text };
      runner.tell(last.notice);
    }
  });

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
      if (result.status === "removed") {
        setKnown(null);
        return requestAnimationFrame(() => offer.current?.focus({ preventScroll: true }));
      }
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
    if (result.status === "saved") remember(result.routine);
    const why = writeNote("undo", result);
    if (why) tell("danger", why);
  };

  /** On: the card gives way, and the notice says when, and where when it isn't this chat. */
  const turnedOn = ({ made, change, back }: Extract<CreateAnswer, { made: Routine }>) => {
    remember(made);
    // A receipt proves who made it. Only the routine as it stands can say it still repeats.
    if (!repeats(made))
      return tell("danger", writeNote("turn it on", { status: "conflict", current: made })!);
    const name = env.bots.find((each) => each.id === made.botId)?.name ?? bot.name;
    if (!made.enabled) {
      if (!briefHere(made, brief.routineId, env.taskKey)) return tell("info", pausedLine(name));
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
          if (answer.under === undefined) tell("danger", answer.error);
          else if (!failedTurnOn(answer.under, { botId, choice: answer.asked, id: answer.id }))
            continue;
          break;
        }
      }
    }
  });

  const turnOn = async (pressed: Choice) => {
    // The device's zone as the press found it: the write, and what the record is held to after,
    // both use this one, so a zone that moves meanwhile never reads as a schedule not saved.
    const choice = pressed.tz === "auto" ? { ...pressed, tz: viewerZone() } : pressed;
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
      entry.running = createBrief(
        env,
        entry,
        owns,
        brief.routineId,
        choice,
        input,
        name,
        seen,
        mark,
      )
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
    remember(saved.routine);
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
    if (result.status === "saved") remember(result.routine);
    const why =
      undo !== undefined &&
      (result.status === "deleted" ||
        (result.status === "refused" && result.error === "That routine does not exist."))
        ? `Couldn't undo: ${CHANGED_SINCE}`
        : writeNote(undo !== undefined ? "undo" : enabled ? "turn it on" : "turn it off", result);
    // Turn on pressed on the paused line, or Undo of Turn off: what didn't happen is said under the
    // line, only while the record doesn't show it on.
    if (why && enabled)
      return void failedTurnOn(undo === undefined ? turnOnNote(result)! : why, {
        botId: target.botId,
        id: target.id,
      });
    if (why && undo !== undefined) return tell("danger", why);
    if (why) return say(why);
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

  const zone = usualZone(routines, bot.id, complete);
  const start: Choice = {
    botId: bot.id,
    days: WEEKDAYS,
    time: wallTime(sentAt ?? now, zone ?? viewerZone()),
    tz: zone ?? "auto",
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
  // Keep the captured button mounted through pointer up. A click made
  // during a refresh opens the card only once the chat still needs one.
  useLayoutEffect(() => {
    if (press !== "released") return;
    if (unverified && status !== "error" && checked.status !== "error" && !away) return;
    setPress(null);
    if (admin && offered && !away && !unverified && !routine) setOpen({ creating: true });
  });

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
          busy={busy || checking}
          checking={checking}
          held={editor !== null && editor === waiting}
          note={note}
          onClose={close}
          onTurnOn={(choice) => void turnOn(choice)}
          onSave={(choice) => editor && void save(editor, choice)}
          onTurnOff={() => editor && void setEnabled(editor.routine, false, editor.stamp)}
        />
      ) : routine?.enabled && press !== "down" ? (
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
      ) : routine && press !== "down" ? (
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
      ) : admin && offered && !proposed && (!unverified || press === "down") ? (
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
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return;
              // The end can move as a run finishes. Keep a stationary press
              // on its button, but let a drag outside cancel the click.
              setPress("down");
              pressed.current = event.currentTarget.getBoundingClientRect();
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const rect = pressed.current;
              if (!rect || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
              if (
                event.clientX < rect.left ||
                event.clientX > rect.right ||
                event.clientY < rect.top ||
                event.clientY > rect.bottom
              )
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onLostPointerCapture={() => {
              pressed.current = null;
              // Capture ends before click. Clean up a cancelled press after
              // the browser has had a chance to deliver that click.
              requestAnimationFrame(() => {
                if (!pressed.current) setPress((state) => (state === "down" ? null : state));
              });
            }}
            onClick={() => setPress("released")}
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
          <span ref={marker} className="rrepeat-room" style={{ top: hold.top }} aria-hidden />,
          hold.scroller,
        )}
    </div>
  );
}
