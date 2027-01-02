// What a chat's proposals of a brief on a schedule (`engineLine` `brief-proposed`) stand at, for the
// card and for Repeat this brief, which offers nothing while a new one stands. Cancel leaves nothing
// in the record: each app keeps the proposals it cancelled while it runs, by engine, so a card
// stays closed when its chat is opened again, and a new proposal comes open.
import {
  BRIEF_READS,
  CLOCK_HOURS,
  gatewayStamp,
  type BridgeSession,
  type BriefRead,
  type BriefRoutineEdit,
  type ClawtrateBridge,
  type ConnectionState,
  type EngineLine,
  type NewBriefRoutine,
  type ProposalPress,
  type Routine,
  type RoutineWrite,
  type TranscriptItem,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { draftOf, newDraft, scheduleOf, zoneOf, type Draft } from "../routines/draft.ts";
import { notSentNote } from "../routines/refusals.ts";
import { viewerZone, zoneCity } from "../routines/schedule.ts";

type Viewer = ClawtrateBridge | BridgeSession;

export type Proposed = Extract<EngineLine, { kind: "brief-proposed" }>;

const MAX_CANCELLED = 256;
const cancelled = new WeakMap<Viewer, Set<string>>();
const listeners = new Set<() => void>();

/** The key a cancel is kept by: the engine's, then the proposal's. */
export const proposalKey = (gatewayId: string | null, line: Proposed) =>
  JSON.stringify([gatewayId, line.proposalId]);

export function cancelProposal(bridge: Viewer, key: string) {
  const kept = cancelled.get(bridge) ?? new Set<string>();
  cancelled.set(bridge, kept);
  kept.add(key);
  if (kept.size > MAX_CANCELLED) kept.delete(kept.values().next().value!);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Whether this app cancelled the proposal kept by `key`, drawn again when it does. */
export function useCancelled(bridge: Viewer, key: string | null): boolean {
  const read = useCallback(
    () => key !== null && (cancelled.get(bridge)?.has(key) ?? false),
    [bridge, key],
  );
  return useSyncExternalStore(subscribe, read, read);
}

/** The chat's newest proposal: the only one drawn as a card. */
export const newestProposal = (items: readonly TranscriptItem[]): Proposed | undefined => {
  const line = items.findLast((item) => item.engineLine?.kind === "brief-proposed")?.engineLine;
  return line?.kind === "brief-proposed" ? line : undefined;
};

/**
 * Whether a new brief stands proposed in the chat: its newest proposal is one, no press on it was
 * taken, and this app hasn't cancelled it. One turned on leaves a brief routine in the chat, which
 * Repeat this brief shows.
 */
export function useNewProposalStands(
  bridge: Viewer,
  gatewayId: string | null,
  items: readonly TranscriptItem[],
): boolean {
  const line = newestProposal(items);
  const fresh = line !== undefined && line.routineId === null && !line.receipt;
  const gone = useCancelled(bridge, fresh ? proposalKey(gatewayId, line) : null);
  return fresh && !gone;
}

export const WEEKDAYS = [1, 2, 3, 4, 5];

/** What the card chooses: the days, the time and zone, and whether the phone is told. */
export type Choice = { botId: string; days: number[]; time: string; tz: string; phone: boolean };

/**
 * The brief routines whose briefs come to this chat, by the record: the one named (a brief's own,
 * or the one a proposal changes), or one kept here.
 */
export const briefHere = (routine: Routine, routineId: string | null, taskKey: string) =>
  routine.purpose === "brief" && (routine.id === routineId || routine.sharedSessionKey === taskKey);

/** The draft the Routines page would hold for this choice, so its schedule is written the same way. */
export function draftFor(choice: Choice, now: number): Draft {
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

export const CHANGED_SINCE = "the routine has changed since.";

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

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** What a brief reads, by kind, as the card names it. */
const READ_WORDS: Record<BriefRead["kind"], string> = {
  overnight: "your bots' work since the last brief",
  questions: "questions waiting on you",
  tasks: "tasks that need you",
  routines: "routines due today",
};

/** "Your bots' work since the last brief, questions waiting on you and routines due today." */
export function readsWords(reads: readonly BriefRead["kind"][]): string {
  const parts = BRIEF_READS.filter((kind) => reads.includes(kind)).map((kind) => READ_WORDS[kind]);
  if (parts.length === 0) return "Nothing.";
  const text =
    parts.length < 2 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${text[0]!.toUpperCase()}${text.slice(1)}.`;
}

/** "weekdays at 8:00 AM New York": a proposal as the bot gave it, or a routine's days and time. */
export function proposedWords({
  days,
  time,
  timeZone,
}: Pick<Proposed, "days" | "time" | "timeZone">): string {
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    hour: "numeric",
    minute: "2-digit",
    ...CLOCK_HOURS,
  }).format(Date.UTC(2000, 0, 1, hour, minute));
  const sorted = [...days].sort((a, b) => a - b);
  const names = sorted.map((day) => DAY_NAMES[day] ?? "");
  const when =
    sorted.length === 7
      ? "every day"
      : sorted.join() === "1,2,3,4,5"
        ? "weekdays"
        : names.length < 2
          ? names.join("")
          : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${when} at ${clock} ${zoneCity(timeZone)}`;
}

/** The engine's refusal of a Turn on for a chat that already has a brief routine. */
export const CHAT_HAS_BRIEF = "That chat already has a brief routine.";

/**
 * The command id of a Turn on: the proposal's own, and what the press showed. A press again with
 * the same choice is the same create; another card's press, or another choice, is never it.
 */
const turnOnId = (press: ProposalPress, phone: boolean) =>
  [
    "proposal",
    press.proposalId,
    "turn-on",
    press.days.join(""),
    press.time,
    press.timeZone,
    phone ? "phone" : "chat",
  ].join(":");

/** What is said on a day with nothing new, and on a day the brief can't be written. */
export const QUIET_WORDS = "A short brief says so. If it can't run, this chat says why instead.";

const said = (id: string, text: string, update?: string, open?: Pick<Routine, "id" | "botId">) => ({
  id,
  text,
  update,
  open,
});

/** A receipt stays as the engine recorded it even if the routine changes or goes away. */
export function proposalSummary(line: Proposed, name: string, items: readonly TranscriptItem[]) {
  const { receipt } = line;
  if (receipt)
    return receipt.did === "changed"
      ? said("proposal-changed", `Changed to ${proposedWords(receipt)}.`)
      : said("proposal-turned-on", `Turned on for ${proposedWords(receipt)}.`);
  return newestProposal(items)?.proposalId === line.proposalId
    ? null
    : said("proposal-earlier", `${name} proposed ${proposedWords(line)}.`);
}

export function useProposal(
  env: {
    taskKey: string;
    connected: boolean;
    connection: ConnectionState;
    invoke: ClawtrateBridge["invoke"];
  },
  bridge: Viewer,
  revision: number,
  line: Proposed,
  name: string,
  messageId: string | undefined,
  // The iPhone uses this hint. The desktop card supplies its own explanation.
  olderEngine = "Update the engine to turn this on from chat.",
) {
  const now = useHourClock();
  const key = proposalKey(env.connection.gatewayId, line);
  const closed = useCancelled(bridge, key);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // A press the engine took: the card waits for the receipt that write left on it.
  const [pressTaken, setTaken] = useState(false);
  // A Turn on the engine refused, the chat already having a brief routine.
  const [refused, setRefused] = useState<{ key: string; hello: number; id?: string } | null>(null);
  const pressing = useRef(false);
  const stamp = () => gatewayStamp(env.connection);

  // A change reads the brief it names, by its id, and only that: the shared list is capped, so it
  // never says which brief this is, nor that one was deleted. A new list, or a save answered, only
  // reads again: each answer newer than the last one kept stands, so a list that changes meanwhile
  // never holds the card back. A new brief reads nothing.
  const [answered, setAnswered] = useState(0);
  const named = line.routineId;
  const identity = JSON.stringify([stamp(), named, env.taskKey]);
  const [read, setRead] = useState<{ identity: string; routine: Routine | null } | null>(null);
  const asked = useRef(0);
  const newest = useRef(0);
  const readKey =
    named !== null && env.connected && env.connection.proposalReceipts === true
      ? JSON.stringify([identity, revision, env.connection.hello, answered])
      : null;
  useEffect(() => {
    if (readKey === null || named === null) return;
    const order = ++asked.current;
    env.invoke({ type: "readRoutine", id: named, stamp: stamp() }).then(
      (one) => {
        if (order < newest.current) return;
        newest.current = order;
        setRead({ identity, routine: one && briefHere(one, named, env.taskKey) ? one : null });
      },
      () => undefined,
    );
    // The key says what it reads; `env` and the rest are new each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readKey]);
  const shown = read?.identity === identity ? read : null;
  const routine = shown?.routine ?? null;
  const change = named !== null;

  if (closed)
    return said(
      "proposal-cancelled",
      change ? "Cancelled. The brief stays as it was." : "Cancelled. Nothing was set up.",
    );
  if (env.connection.proposalReceipts !== true)
    return said("proposal-older", `${name} proposed ${proposedWords(line)}.`, olderEngine);
  if (refused && refused.key === key)
    return said(
      "proposal-taken",
      "Couldn't turn it on. This chat already has a brief routine.",
      undefined,
      refused.id &&
        refused.hello === env.connection.hello &&
        env.connected &&
        env.connection.canManage &&
        !env.connection.onlyReads
        ? { id: refused.id, botId: line.botId }
        : undefined,
    );
  if (change && shown === null) return null;
  if (change && routine === null)
    return said("proposal-gone", "The brief this changes was deleted.");
  if (routine !== null && choiceOf(routine, now) === null)
    return said(
      "proposal-cant",
      `${name} proposed ${proposedWords(line)}. This card can't change that schedule.`,
      undefined,
      env.connected &&
        env.connection.canManage &&
        !env.connection.onlyReads &&
        routine.id === named &&
        routine.botId === line.botId
        ? { id: routine.id, botId: routine.botId }
        : undefined,
    );
  if (
    !env.connection.briefRoutines ||
    !env.connection.canManage ||
    messageId === undefined ||
    (routine !== null && !routine.change)
  )
    return said(
      "proposal-cant",
      `${name} proposed ${proposedWords(line)}. It can't be turned on from here.`,
    );

  const hold = () => {
    if (pressing.current || !env.connected || pressTaken) return false;
    pressing.current = true;
    setBusy(true);
    setNote(null);
    return true;
  };
  const letGo = () => {
    pressing.current = false;
    setBusy(false);
  };
  /** What a press shows the engine, for the receipt it keeps on this card once it takes the write. */
  const card = messageId;
  const pressOf = (choice: Choice): ProposalPress => ({
    messageId: card,
    proposalId: line.proposalId,
    days: [...choice.days].sort((a, b) => a - b),
    time: choice.time,
    timeZone: choice.tz === "auto" ? viewerZone() : choice.tz,
  });

  /**
   * Turn on: one create, and only the engine's answer to it says what the card shows next. Made:
   * the receipt that write left on this card. Refused for a brief routine already in the chat: that
   * refusal, in the card's place.
   */
  const turnOn = async (choice: Choice) => {
    if (!hold()) return;
    const press = pressOf(choice);
    let result: RoutineWrite;
    try {
      result = await env.invoke({
        type: "createBriefRoutine",
        input: newRoutine(choice, name, env.taskKey, Date.now()),
        commandId: turnOnId(press, choice.phone),
        proposal: press,
        stamp: stamp(),
      });
    } catch (error) {
      result = { status: "unknown", error: errorText(error) };
    } finally {
      letGo();
    }
    if (result.status === "saved") return setTaken(true);
    if (result.status === "refused" && result.error === CHAT_HAS_BRIEF) {
      const one = result.existingBrief;
      const exact =
        one?.purpose === "brief" &&
        one.sharedSessionKey === env.taskKey &&
        one.botId === line.botId;
      return setRefused({ key, hello: env.connection.hello, ...(exact && { id: one.id }) });
    }
    setNote(writeNote("turn it on", result));
  };

  /** Save change: only what changes, held to the routine as the card shows it. */
  const save = async (target: Routine, choice: Choice) => {
    const edit = changesFrom(target, choice, Date.now());
    if (!Object.keys(edit).length || !target.change || !hold()) return;
    let result: RoutineWrite;
    try {
      result = await env.invoke({
        type: "updateBriefRoutine",
        id: target.id,
        edit,
        ifChange: target.change,
        proposal: pressOf(choice),
        stamp: stamp(),
      });
    } catch (error) {
      result = { status: "unknown", error: errorText(error) };
    } finally {
      letGo();
    }
    if (result.status === "saved") return setTaken(true);
    setNote(writeNote("save", result));
    // Unanswered or refused: read again what the routine is now.
    setAnswered((count) => count + 1);
  };

  // Who chose: the bot for the person, or the brief as it is. Undefined, nobody did.
  const phone = line.phone ?? routine?.deliver?.phone;
  const proposedChoice: Choice = {
    botId: line.botId,
    days: line.days,
    time: line.time,
    tz: line.timeZone,
    phone: phone ?? true,
  };
  const reads = routine?.reads?.map((each) => each.kind) ?? [...BRIEF_READS];

  return {
    now,
    routine,
    start: proposedChoice,
    phone,
    reads: readsWords(reads),
    title: change ? "Change this brief" : "A brief on a schedule",
    confirm: change ? "Save change" : "Turn on",
    busy: busy || pressTaken,
    note,
    submit: (choice: Choice) => (routine ? void save(routine, choice) : void turnOn(choice)),
    cancel: () => cancelProposal(bridge, key),
  };
}
