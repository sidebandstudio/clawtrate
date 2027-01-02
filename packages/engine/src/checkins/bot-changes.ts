// A bot's own change to one of its routines, from its tools, and the Undo on the line it leaves.
// Each change is decided by the command a Routines button sends (`checkin.disable`, `.enable`,
// `.update` or `.remove`), so it makes that same write; the line goes in the bot's task in the
// same commit. Undo is decided by the command that reverses it (`checkin.enable`, `.disable`,
// `.update` or `.restore`), guarded by the change it undoes, and marks the line in the same commit.
import { MACHINE_SOURCE } from "../bots/record.ts";
import { PRODUCTS } from "../moved-writer.ts";
import { settingRefusal } from "../setting-refusal.ts";
import { routinePerson } from "../devices/writes.ts";
import { personBegan } from "../turns/run-limit.ts";
import type { Decider, Decision, NewEvent, Payload, StateView } from "../types.ts";
import {
  ROUTINE_CHANGES,
  type RoutineChange,
  type RoutineScheduleKind,
  type TaskLine,
} from "../wire/frames.ts";
import { canPause } from "./helper.ts";
import { CHECKIN_DECIDERS, clockTime, lineZone, restoreBlocked } from "./commands.ts";
import {
  BOT_MIN_EVERY_MS,
  isTooSoonAfter,
  nextRun,
  parseSchedule,
  sameSchedule,
  scheduleKind,
  type Schedule,
} from "./schedule.ts";
import {
  BOT_CHECKINS_FULL,
  isOver,
  MAX_BOT_CHECKINS,
  REMOVED_KEEP_MS,
  type CheckIn,
  type KeptUndo,
} from "./state.ts";
import { besideSender, forRoutine, keptSpeaker, turnPerson } from "../turns/speaker.ts";
import { MOVED_DURING_RUN } from "../tools/tool.ts";
import { ownWritten, writtenFrom } from "../tools/written.ts";

type Line = Extract<TaskLine, { kind: "routine-changed" }>;

export const NOT_YOUR_ROUTINE =
  "That routine isn't one of yours. list_routines lists yours, with their ids.";
/** With a team, a routine whose words are another person's than this turn's. */
export const SOMEONE_ELSES =
  "That routine is someone else's, so you can't change what it says here. Say so in your reply.";
export const ALREADY_PAUSED = "That routine is already paused.";
export const ALREADY_ON = "That routine is already on.";
/**
 * One that came over with its bot stays off until a person has looked at it, for the reason its own
 * page on the Routines page gives: it may still run in the product it came from, or it came from
 * another computer turned off.
 */
function cameOver({ sourceId }: CheckIn): string {
  const from = sourceId?.split(":")[0];
  if (from === "openclaw" || from === "hermes")
    return (
      `That routine came over from ${PRODUCTS[from]} and may still run there, so it could run twice. ` +
      `The person can turn it on here once it's off in ${PRODUCTS[from]}. Nothing was changed.`
    );
  if (sourceId?.startsWith(MACHINE_SOURCE))
    return (
      "That routine came here turned off with you, from another computer. The person can turn it on " +
      "once they have checked its chat. Nothing was changed."
    );
  return "That routine came over with you turned off. Only the person can turn it on. Nothing was changed.";
}
export const SAME_SCHEDULE = "That routine already runs then.";
export const SAME_MESSAGE = "That routine's message is already that.";
export const NOTHING_TO_UNDO = "The routine has changed since, so there is nothing to undo.";
export const ALREADY_UNDONE = "That change is already undone.";
const NOT_A_LINE = "That line can't be undone.";

/** The Routines command that makes each change. */
const MAKES: Record<RoutineChange, string> = {
  paused: "checkin.disable",
  resumed: "checkin.enable",
  schedule: "checkin.update",
  message: "checkin.update",
  removed: "checkin.remove",
};

/** The Routines command that puts each change back. */
const UNDOES: Record<RoutineChange, string> = {
  paused: "checkin.enable",
  resumed: "checkin.disable",
  schedule: "checkin.update",
  message: "checkin.update",
  removed: "checkin.restore",
};

/** A kind of schedule, as a line says a routine runs. */
const KIND_WORDS: Record<RoutineScheduleKind, string> = {
  once: "once",
  every: "at a set interval",
  days: "on set days each week",
  cron: "on a custom schedule",
};

type Kinds = NonNullable<Line["kinds"]>;

/**
 * What the line says to an agent and in a transcript, the routine's name in straight quotes;
 * `kinds` when a change of schedule changed its kind.
 */
export function routineLineText(
  bot: string,
  change: RoutineChange,
  name: string,
  kinds?: Kinds,
): string {
  const routine = `the routine "${name}"`;
  switch (change) {
    case "paused":
      return `${bot} paused ${routine}.`;
    case "resumed":
      return `${bot} resumed ${routine}.`;
    case "schedule":
      return kinds === undefined
        ? `${bot} changed when ${routine} runs.`
        : `${bot} changed when ${routine} runs: now ${KIND_WORDS[kinds.to]}, instead of ` +
            `${KIND_WORDS[kinds.from]}.`;
    case "message":
      return `${bot} changed the message of ${routine}.`;
    case "removed":
      return `${bot} removed ${routine}.`;
  }
}

/**
 * The run of a routine that led to the turn running in `taskId`: the routine, when its run sent its
 * message, and whether that message started the turn itself. It leads to a turn through the tasks
 * its tools start, whichever bot's they are, through their replies that come back, and through
 * the messages the bot sends to its own tasks: each such turn goes back to the one whose call
 * started the task or sent the message. Undefined when anything else did, such as
 * the person's message in one of those tasks, when the person spoke in one of those turns as it ran,
 * or when no turn runs.
 */
function routineRunOf(state: StateView, taskId: string) {
  let turn = state.runningTurn(taskId);
  for (let direct = true; turn !== undefined; direct = false) {
    const message = state.message(turn.messageId);
    if (message === undefined || state.personSpokeIn(turn.id)) return undefined;
    const { checkInId, fromTask, createdAt } = message;
    if (checkInId !== null) return { checkInId, at: createdAt, direct };
    // A message the bot sent from another task of its own goes back to the turn that sent it.
    if (ownWritten(state, message)) {
      turn = writtenFrom(state, message);
      continue;
    }
    const started = state.handoffOf(fromTask ?? turn.taskId);
    if (started === undefined) return undefined;
    // Only the brief a task was started with, or a try of it again: never a later message there.
    const first = started.turnId === null ? undefined : state.turn(started.turnId);
    if (fromTask === undefined && first?.messageId !== message.id) return undefined;
    turn = started.sourceTurnId === null ? undefined : state.turn(started.sourceTurnId);
  }
  return undefined;
}

/**
 * How a time `next` that the bot `botId` sets in its task `taskId` is too soon after the routine's
 * run that led to that turn, in `zone`; undefined when it isn't. `within` is where the bot set it.
 * Another bot's routine is not named to it.
 */
export function soonAfterRun(
  state: StateView,
  botId: string,
  taskId: string,
  next: number,
  zone: string,
): { after: string; within: string } | undefined {
  const ran = routineRunOf(state, taskId);
  if (ran === undefined || !isTooSoonAfter(next, ran.at)) return undefined;
  const routine = state.checkIn(ran.checkInId);
  const run = routine?.botId === botId ? `the run of "${routine.name}"` : "a routine's run";
  return {
    after:
      `less than ${BOT_MIN_EVERY_MS / 60_000} minutes after ${run} that ` +
      `${ran.direct ? "started" : "led to"} this turn, at ${clockTime(ran.at, zone)}`,
    within: ran.direct ? "in a routine's run" : "in work a routine's run led to",
  };
}

/**
 * Why the bot's new schedule for `checkIn`, set in its task `taskId`, is refused: its next run would
 * come less than the bot's minimum after the routine's last planned run, whoever made it, or after the
 * routine's run that led to this turn, so two routines can't move each other on and on. Undefined
 * when it may.
 */
function tooSoon(
  state: StateView,
  checkIn: CheckIn,
  taskId: string,
  schedule: Schedule,
  at: number,
) {
  const next = nextRun(schedule, at);
  if (next === null) return undefined;
  const zone = lineZone(schedule);
  const minutes = BOT_MIN_EVERY_MS / 60_000;
  const would = `That would run "${checkIn.name}" at ${clockTime(next, zone)}, `;
  const sooner =
    checkIn.madeBy === "bot" ? "" : " The person can set a sooner time on the Routines page.";
  const last = state.lastPlannedRun(checkIn.id)?.firedAt;
  if (last !== undefined && isTooSoonAfter(next, last)) {
    return (
      `${would}less than ${minutes} minutes after its last planned run at ${clockTime(last, zone)}. A ` +
      `routine you change runs no sooner than ${minutes} minutes after its last planned run.${sooner}`
    );
  }
  const soon = soonAfterRun(state, checkIn.botId, taskId, next, zone);
  if (soon === undefined) return undefined;
  return (
    `${would}${soon.after}. A routine you change ${soon.within} runs no sooner than ${minutes} ` +
    `minutes after that run.${sooner}`
  );
}

/** The kinds a change of schedule moved between, when it changed the kind. */
function kindsOf(before: Schedule, after: Schedule): Kinds | undefined {
  const [from, to] = [scheduleKind(before), scheduleKind(after)];
  return from === to ? undefined : { from, to };
}

/** The id of the change a Routines command's decision made, from its event. */
function changeIdOf(events: readonly NewEvent[]): string | undefined {
  const event = events.find(
    (each) => each.kind === "checkin.changed" || each.kind === "checkin.removed",
  );
  const id =
    event?.kind === "checkin.removed"
      ? event.payload.changeId
      : (event?.payload.fields as Payload | undefined)?.changeId;
  return typeof id === "string" ? id : undefined;
}

/**
 * The payload the Routines command for `change` takes, with what the change replaces for its Undo;
 * or why the change is refused before it is sent, and whether the person's way on is the routine.
 */
function changeOf(
  checkIn: CheckIn,
  change: RoutineChange,
  given: Payload,
): { payload: Payload; before?: KeptUndo["before"] } | { refused: string; opens?: true } {
  const payload: Payload = { checkInId: checkIn.id };
  switch (change) {
    case "paused":
      return canPause(checkIn) ? { payload } : { refused: ALREADY_PAUSED };
    case "resumed":
      if (checkIn.enabled) return { refused: ALREADY_ON };
      return checkIn.pausedReason === "imported"
        ? { refused: cameOver(checkIn), opens: true }
        : { payload };
    case "schedule":
      if (sameSchedule(checkIn.schedule, given.schedule)) return { refused: SAME_SCHEDULE };
      return {
        payload: { ...payload, schedule: given.schedule },
        before: { schedule: checkIn.schedule },
      };
    case "message":
      if (given.text === checkIn.text) return { refused: SAME_MESSAGE };
      return { payload: { ...payload, text: given.text }, before: { text: checkIn.text } };
    case "removed":
      return { payload };
  }
}

const isChange = (value: unknown): value is RoutineChange =>
  ROUTINE_CHANGES.includes(value as RoutineChange);

/** The words that Undo of a bot's own line would put back, and in which routine; undefined for none. */
export function wordsPutBack(state: StateView, messageId: unknown): Payload | undefined {
  const line = typeof messageId === "string" ? state.message(messageId)?.line : undefined;
  if (line?.kind !== "routine-changed" || UNDOES[line.change] !== "checkin.update")
    return undefined;
  return undoOf(state, line);
}

/** The payload that puts `line`'s change back, guarded by it, or undefined when nothing is kept. */
function undoOf(state: StateView, line: Line): Payload | undefined {
  const guarded = { checkInId: line.checkInId, ifChange: line.changeId };
  const kept = state.undoOf(line.checkInId);
  const before = kept?.changeId === line.changeId ? kept.before : undefined;
  switch (line.change) {
    case "paused":
    case "resumed":
    case "removed":
      return guarded;
    case "schedule":
      return before?.schedule === undefined ? undefined : { ...guarded, schedule: before.schedule };
    case "message":
      return before?.text === undefined ? undefined : { ...guarded, text: before.text };
  }
}

/** What only the engine's tools commit: none is in the scope table, so no client can send it. */
export const BOT_CHANGE_DECIDERS: Record<string, Decider> = {
  /**
   * The bot `botId` changes its own routine `checkInId` from its task `taskId`: `change` is one of
   * `ROUTINE_CHANGES`, `schedule` the new schedule and `text` the new message. Its line, in that
   * task, names the change the Routines command made, for its Undo.
   */
  "checkin.bot.change"(state, command, newId): Decision {
    const { botId, taskId, checkInId, change } = command.payload;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    const bot = typeof botId === "string" ? state.bot(botId) : undefined;
    if (task === undefined || bot === undefined || task.botId !== bot.id) {
      return { refused: "That task is not yours." };
    }
    if (task.archivedAt !== null) return { refused: "This task is archived." };
    const turn = state.runningTurn(task.id);
    if (turn?.worksOn !== undefined && turn.worksOn !== bot.worksOn)
      return { refused: MOVED_DURING_RUN };
    if (!isChange(change)) return { refused: "Bad change." };
    const checkIn = typeof checkInId === "string" ? state.checkIn(checkInId) : undefined;
    if (checkIn === undefined || checkIn.botId !== bot.id) return { refused: NOT_YOUR_ROUTINE };
    const asked = changeOf(checkIn, change, command.payload);
    const open = () => ({ part: "routine" as const, botId: bot.id, routineId: checkIn.id });
    if ("refused" in asked) return asked.opens ? settingRefusal(asked.refused, open()) : asked;
    // One that is over takes none of the bot's places until it is given a new time.
    if (
      change === "schedule" &&
      checkIn.madeBy === "bot" &&
      isOver(state, checkIn) &&
      state.botMadeCheckIns(bot.id) >= MAX_BOT_CHECKINS
    )
      return { refused: BOT_CHECKINS_FULL };
    // A schedule that can't be read is refused by the Routines command, in its words.
    const schedule = change === "schedule" ? parseSchedule(command.payload.schedule) : undefined;
    const given = schedule === undefined || "refused" in schedule ? undefined : schedule;
    const soon =
      given === undefined ? undefined : tooSoon(state, checkIn, task.id, given, command.at);
    if (soon !== undefined) return settingRefusal(soon, open());
    const made = CHECKIN_DECIDERS[MAKES[change]]!(
      state,
      { ...command, payload: asked.payload },
      newId,
    );
    if ("refused" in made) return made;
    const changeId = changeIdOf(made.events);
    if (changeId === undefined) return { refused: "Nothing changed." };
    // New words are the bot's turn's, as one it schedules is; nobody's when none of it was recorded.
    // A change of only the schedule, a pause or a removal keeps who wrote them.
    const speaker = forRoutine(state, turn?.id) ?? {};
    const reworded = made.events.some(
      (event) => event.kind === "checkin.changed" && event.payload.speaker !== undefined,
    );
    if (reworded && state.team() && turnPerson(state, turn?.id) !== routinePerson(state, checkIn))
      return { refused: SOMEONE_ELSES };
    // A new time is a person's only when their message began this run.
    const askedFor = personBegan(state, state.runningTurn(task.id));
    const events: NewEvent[] = made.events.map((event) =>
      event.kind === "checkin.changed"
        ? {
            ...event,
            payload: {
              ...event.payload,
              ...(event.payload.speaker !== undefined && {
                speaker: { ...speaker, ...besideSender(event.payload.speaker) },
              }),
              ...(change === "message" && { googleFrom: [task.id] }),
              ...(change === "schedule" && {
                fields: { ...(event.payload.fields as Payload), askedFor },
              }),
            },
          }
        : event,
    );
    if (asked.before !== undefined) {
      // Who the replaced words were from goes back with them on Undo.
      const earlier = reworded
        ? { speaker: keptSpeaker(state, state.checkInSpeaker(checkIn.id)) }
        : {};
      const kept = { checkInId: checkIn.id, changeId, before: asked.before, ...earlier };
      events.push({ kind: "checkin.undo.kept", payload: kept });
    }
    const kinds = given === undefined ? undefined : kindsOf(checkIn.schedule, given);
    const line: Line = {
      kind: "routine-changed",
      botId: bot.id,
      checkInId: checkIn.id,
      name: checkIn.name,
      change,
      changeId,
      ...(change === "removed" ? { until: command.at + REMOVED_KEEP_MS } : {}),
      ...(kinds === undefined ? {} : { kinds }),
      undone: false,
    };
    const ordinal = (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1;
    const text = routineLineText(bot.name, change, checkIn.name, kinds);
    events.push({
      kind: "message.sent",
      taskId: task.id,
      payload: { messageId: newId(), role: "system", text, status: "whole", ordinal, line },
    });
    return { events, effects: made.effects };
  },
};

/**
 * Why Undo of the removal `line` waits on the person, when deleting one routine made since lets it
 * work: one of the bot's, whose places are full again, or the other brief for its chat. Says which,
 * and how long a routine is kept; `undo-blocked`, so the line keeps its Undo. Undefined once the
 * routine is no longer kept, when nothing is in the way, or when it would take two deletions: no
 * one is told to delete a routine that doesn't bring this one back.
 */
function blockedUndo(state: StateView, line: Line, at: number): Decision | undefined {
  const removed = state.removedCheckIn(line.checkInId);
  const removedAt = state.removedAt(line.checkInId);
  if (removed === undefined || removedAt === undefined) return undefined;
  if (at >= removedAt + REMOVED_KEEP_MS) return undefined;
  const { full, brief } = restoreBlocked(state, removed);
  // One of the bot's own deleted leaves it a place, unless it holds more than it may.
  const frees = state.botMadeCheckIns(removed.botId) <= MAX_BOT_CHECKINS;
  const again = "and Undo works again. A removed routine can be put back for an hour.";
  // The other brief, deleted, clears both when it is one of the bot's own.
  if (brief !== undefined && (!full || (frees && brief.madeBy === "bot"))) {
    const refused =
      `The chat its briefs go to has another brief routine now, “${brief.name}”. Delete that ` +
      `one, ${again}`;
    return { refused, refusedKind: "undo-blocked" };
  }
  if (brief !== undefined || !full || !frees) return undefined;
  const refused =
    `${state.bot(removed.botId)?.name ?? "This bot"} has already set up ${MAX_BOT_CHECKINS} ` +
    `routines, the most it can. Delete one of them, ${again}`;
  return { refused, refusedKind: "undo-blocked" };
}

export const LINE_UNDO_DECIDERS: Record<string, Decider> = {
  /**
   * Undo on a bot's own `routine-changed` line, the message `messageId`: the Routines command that
   * reverses its change, guarded by it, and the line marked undone in the same commit. Refused once
   * the routine has changed since, or the line is undone already; a removal, while something made
   * since is in the way of putting it back (`blockedUndo`).
   */
  "checkin.line.undo"(state, command, newId): Decision {
    const { messageId } = command.payload;
    const message = typeof messageId === "string" ? state.message(messageId) : undefined;
    const line = message?.line;
    if (message === undefined || line?.kind !== "routine-changed") return { refused: NOT_A_LINE };
    if (line.undone) return { refused: ALREADY_UNDONE };
    const payload = undoOf(state, line);
    if (payload === undefined) return { refused: NOTHING_TO_UNDO };
    const made = CHECKIN_DECIDERS[UNDOES[line.change]]!(state, { ...command, payload }, newId);
    // A guarded edit of a routine changed or removed since says so in its own words. A removal
    // that something made since is in the way of says what to do next.
    if ("refused" in made) {
      if (made.refused === "the routine has changed since.") return { refused: NOTHING_TO_UNDO };
      const blocked = line.change === "removed" ? blockedUndo(state, line, command.at) : undefined;
      return blocked ?? made;
    }
    if (made.events.length === 0) return { refused: NOTHING_TO_UNDO };
    // The words put back are from whoever they were from before the bot changed them. A change kept
    // from before that was recorded is the choice of the person who pressed Undo (`SENDER`). One
    // that doesn't say whether all of them were known to be that person's holds some that weren't.
    const kept = state.undoOf(line.checkInId);
    const earlier = kept?.changeId === line.changeId ? kept.speaker : undefined;
    const events = made.events.map((event) =>
      event.kind === "checkin.changed" && event.payload.speaker !== undefined
        ? {
            ...event,
            payload: {
              ...event.payload,
              speaker: { unproven: true, ...(earlier ?? (event.payload.speaker as Payload)) },
            },
          }
        : event,
    );
    const undone = {
      kind: "checkin.line.undone",
      taskId: message.taskId,
      payload: { messageId: message.id, changeId: line.changeId },
    };
    return { events: [...events, undone], effects: made.effects };
  },
};
