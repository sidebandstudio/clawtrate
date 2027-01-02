import {
  gatewayStamp,
  type Bot,
  type BotRoutines,
  type BridgeCommand,
  type BridgeResultFor,
  type ClawtrateState,
  type ConnectionState,
  type Routine,
  type RoutineWrite,
} from "@clawtrate/core";
import { editorEntry, othersRoutineWords } from "../../../../packages/ui/src/others-chat-words.ts";
import type { Read } from "../../../../packages/ui/src/routines/read.ts";
import { runRevision } from "../../../../packages/ui/src/routines/runHistory.ts";
import {
  CAME_OFF,
  isOver,
  ordered,
  omittedWords,
  PAUSED,
  scheduleLine,
  skippedTime,
  nextRunWords,
  nextRunZoneWords,
  folderWaitWords,
  waitingSince,
} from "../../../../packages/ui/src/routines/words.ts";
import { overWords } from "../../../../packages/ui/src/routines/over-words.ts";
import { BRING_WORDS } from "../../../../packages/ui/src/import/words.ts";
import { partsIn, viewerZone, when } from "../../../../packages/ui/src/routines/schedule.ts";
import { capital } from "../../../../packages/ui/src/settings/skills-words.ts";
import { shownStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { skipCommand } from "../../../../packages/ui/src/routines/runnable.ts";
import { switchNote } from "../../../../packages/ui/src/routines/refusals.ts";

export const ROUTINES_BACK = "Back to routines";

/**
 * Someone else's routine on an engine several people share (`Routine.cantReword`): why its name and
 * words are only read here, with no Run now, and what opens its editor, where time, pause and
 * Delete stay this person's. Null for one's own.
 */
export const othersRoutine = (
  routine: Pick<Routine, "cantReword" | "whose">,
  connection: Pick<ConnectionState, "computer">,
): { why: string; entry: string } | null =>
  routine.cantReword
    ? { why: othersRoutineWords(routine.whose, connection), entry: editorEntry(routine) }
    : null;

export const HISTORY_BACK = "Back to run history";

export function allTimeZones(): string[] {
  const intl = Intl as typeof Intl & {
    supportedValuesOf?: (key: string) => string[];
  };
  if (typeof intl.supportedValuesOf === "function") {
    try {
      return intl.supportedValuesOf("timeZone");
    } catch {
      return [viewerZone()];
    }
  }
  return [viewerZone()];
}

type Send = <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;

export function routineList(
  state: ClawtrateState["routines"],
  botId: string | null,
  read: Read<BotRoutines>,
  kept?: BotRoutines,
  /** On the engine, its machine's name. */
  on?: string,
) {
  const scoped = botId !== null && state.omitted > 0;
  const confirmed = read.status === "ready" ? read.value : kept;
  const all = scoped ? (confirmed?.routines ?? []) : state.routines;
  const removed = scoped && read.status !== "ready" ? state.removed?.id : undefined;
  const rows = ordered(
    all.filter((routine) => (botId === null || routine.botId === botId) && routine.id !== removed),
  );
  const omitted = scoped ? (confirmed?.omitted ?? state.omitted) : state.omitted;
  const loading =
    state.status === "idle" || state.status === "loading" || (scoped && read.status === "loading");
  const error =
    state.status === "error"
      ? {
          text: rows.length ? "Couldn't refresh routines." : "Couldn't load routines.",
          reason: state.error,
          scoped: false,
        }
      : scoped && read.status === "error"
        ? { text: "Couldn't load this bot's routines.", reason: read.error, scoped: true }
        : null;
  return {
    rows,
    loading: loading && error === null,
    error,
    empty: !loading && error === null && rows.length === 0 && omitted === 0,
    omitted:
      omitted > 0
        ? omittedWords(omitted, on) +
          (botId === null ? " Choose a bot to see all of its routines." : "")
        : null,
  };
}

export function routineRow(
  routine: Routine,
  owner: Pick<Bot, "name" | "missingFolder">,
  now: number,
  redact: (text: string) => string,
  redactExcerpt: (text: string) => string,
  on?: string,
) {
  const title = redactExcerpt(routine.name);
  const schedule = redact(scheduleLine(routine, on).text);
  const next = redact(nextRunWords(routine, now));
  const skipping =
    routine.skipAction === "undo" && routine.skipAt !== undefined
      ? `Skipping ${skippedTime(routine, routine.skipAt, now)}`
      : null;
  const over = isOver(routine, now);
  const status = !routine.enabled && !over ? "Paused" : null;
  const since = waitingSince(routine, owner, now);
  const waits = since === null ? null : redact(folderWaitWords(since, owner.name));
  return {
    title,
    schedule,
    next,
    skipping,
    nextZone: nextRunZoneWords(routine, now, on),
    status,
    /** Its one time has passed: nothing is left to turn on. */
    over,
    /** While it waits for its bot's folder, what that says in place of its next run. */
    waits,
    spoken: [
      title,
      status,
      schedule,
      skipping,
      waits ?? (routine.enabled ? `Next run, ${next}` : next),
    ]
      .filter(Boolean)
      .join(", "),
  };
}

/** What the page of a routine that is off says: how its one time went, or what Resume waits for. */
export function offWords(routine: Routine, now: number): string | null {
  if (isOver(routine, now)) return overWords(routine, now);
  if (routine.enabled) return null;
  if (routine.pausedReason !== "imported") return PAUSED;
  return routine.movedHere ? CAME_OFF : BRING_WORDS.routinePaused(routine.importedFrom);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Counted from the wall clock: Hermes splits a "GMT-4" offset at its sign and calls "GMT" the zone. */
function offsetMinutes(at: number, zone: string) {
  const p = partsIn(at, zone);
  return (
    (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(at / MINUTE) * MINUTE) /
    MINUTE
  );
}

/** In the person's own zone; only in the hour the clocks repeat does the offset tell two runs apart. */
export function runTime(at: number, now: number, zone: string) {
  const time = capital(when(at, now, zone));
  const offset = offsetMinutes(at, zone);
  if (offsetMinutes(at - HOUR, zone) <= offset && offsetMinutes(at + HOUR, zone) >= offset)
    return time;
  const size = Math.abs(offset);
  return `${time} GMT${offset < 0 ? "-" : "+"}${Math.floor(size / 60)}${size % 60 ? `:${size % 60}` : ""}`;
}

/** Include the connection's hello and the live cron changes that affect history. */
export function runReadKey(connection: ClawtrateState["connection"], routine: Routine) {
  return JSON.stringify([
    connection.target,
    connection.gatewayId,
    connection.connectedAt,
    runRevision(routine),
  ]);
}

export function sameRoutineConnection(drawn: ShownStamp, state: ClawtrateState) {
  return (
    state.connection.status === "connected" &&
    drawn.target === state.connection.target &&
    drawn.gatewayId === state.connection.gatewayId &&
    drawn.connectedAt === state.connection.connectedAt
  );
}

/** The scope and list version are checked again by core when the command arrives. */
export function routineActionTarget(state: ClawtrateState, routine: Routine) {
  const stamp = gatewayStamp(state.connection);
  if (
    state.connection.status !== "connected" ||
    !state.connection.canManage ||
    stamp.gatewayId === null ||
    state.routines.status !== "loaded"
  )
    return null;
  return {
    id: routine.id,
    botId: routine.botId,
    scopedRevision: state.routines.omitted > 0 ? state.routines.revision : null,
    listedOn: state.routines.listedOn,
    stamp,
    skip: skipCommand(state, routine),
    drawn: shownStamp(state.connection),
  };
}

export type RoutineActionTarget = NonNullable<ReturnType<typeof routineActionTarget>>;

export function canActOnRoutine(target: RoutineActionTarget, state: ClawtrateState) {
  const { routines } = state;
  const latest = routines.routines.find((routine) => routine.id === target.id);
  // Outside the retained list, only the bot's read at the current revision proves ownership.
  const owned =
    routines.omitted > 0
      ? target.scopedRevision === routines.revision && (!latest || latest.botId === target.botId)
      : latest?.botId === target.botId;
  return (
    sameRoutineConnection(target.drawn, state) &&
    state.connection.canManage &&
    routines.status === "loaded" &&
    routines.listedOn === target.listedOn &&
    owned
  );
}

export async function toggleRoutine(
  target: RoutineActionTarget,
  enabled: boolean,
  getState: () => ClawtrateState,
  send: Send,
  redraw: (enabled: boolean | null, note: string | null) => void,
  rereadBot: (() => void) | undefined,
  redact: (text: string) => string,
) {
  if (!canActOnRoutine(target, getState())) return;
  redraw(enabled, null);
  let result: RoutineWrite;
  try {
    result = await send({
      type: "setRoutineEnabled",
      id: target.id,
      enabled,
      listedOn: target.listedOn,
      stamp: target.stamp,
    });
  } catch (error) {
    result = { status: "refused", error: error instanceof Error ? error.message : String(error) };
  }
  const note = switchNote(enabled ? "resume" : "pause", result);
  redraw(null, note === null ? null : redact(note));
  if (!sameRoutineConnection(target.drawn, getState())) return;
  // Core checks a lost cron.update reply against cron.get. Reload the list too, including
  // if it answered with a job that did not show the change or this bot's list was capped.
  if (result.status === "unknown") void send({ type: "refreshRoutines" }).catch(() => {});
  if (result.status === "saved" || result.status === "unknown") rereadBot?.();
}
