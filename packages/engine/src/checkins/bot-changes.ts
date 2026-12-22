// A bot's own change to one of its routines, from its tools, and the Undo on the line it leaves.
// Each change is decided by the command a Routines button sends (`checkin.disable`, `.enable`,
// `.update` or `.remove`), so it makes that same write; the line goes in the bot's task in the
// same commit. Undo is decided by the command that reverses it (`checkin.enable`, `.disable`,
// `.update` or `.restore`), guarded by the change it undoes, and marks the line in the same commit.
import type { Decider, Decision, NewEvent, Payload, StateView } from "../types.ts";
import { ROUTINE_CHANGES, type RoutineChange, type TaskLine } from "../wire/frames.ts";
import { CHECKIN_DECIDERS } from "./commands.ts";
import type { Schedule } from "./schedule.ts";
import { REMOVED_KEEP_MS, type CheckIn, type KeptUndo } from "./state.ts";

type Line = Extract<TaskLine, { kind: "routine-changed" }>;

export const NOT_YOUR_ROUTINE =
  "That routine isn't one of yours. list_routines lists yours, with their ids.";
export const ALREADY_PAUSED = "That routine is already paused.";
export const ALREADY_ON = "That routine is already on.";
/** One an import brought over with its bot stays off until a person has looked at it. */
export const CAME_OVER =
  "That routine came over with you, and it stays off until the person turns it on, on the " +
  "Routines page. Nothing was changed.";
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

/** What the line says to an agent and in a transcript, the routine's name in straight quotes. */
export function routineLineText(bot: string, change: RoutineChange, name: string): string {
  const routine = `the routine "${name}"`;
  switch (change) {
    case "paused":
      return `${bot} paused ${routine}.`;
    case "resumed":
      return `${bot} resumed ${routine}.`;
    case "schedule":
      return `${bot} changed when ${routine} runs.`;
    case "message":
      return `${bot} changed the message of ${routine}.`;
    case "removed":
      return `${bot} removed ${routine}.`;
  }
}

const sameSchedule = (a: Schedule, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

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
 * or why the change is refused before it is sent.
 */
function changeOf(
  checkIn: CheckIn,
  change: RoutineChange,
  given: Payload,
): { payload: Payload; before?: KeptUndo["before"] } | { refused: string } {
  const payload: Payload = { checkInId: checkIn.id };
  switch (change) {
    case "paused":
      return checkIn.enabled ? { payload } : { refused: ALREADY_PAUSED };
    case "resumed":
      if (checkIn.enabled) return { refused: ALREADY_ON };
      return checkIn.pausedReason === "imported" ? { refused: CAME_OVER } : { payload };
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
    if (!isChange(change)) return { refused: "Bad change." };
    const checkIn = typeof checkInId === "string" ? state.checkIn(checkInId) : undefined;
    if (checkIn === undefined || checkIn.botId !== bot.id) return { refused: NOT_YOUR_ROUTINE };
    const asked = changeOf(checkIn, change, command.payload);
    if ("refused" in asked) return asked;
    const made = CHECKIN_DECIDERS[MAKES[change]]!(
      state,
      { ...command, payload: asked.payload },
      newId,
    );
    if ("refused" in made) return made;
    const changeId = changeIdOf(made.events);
    if (changeId === undefined) return { refused: "Nothing changed." };
    const events: NewEvent[] = [...made.events];
    if (asked.before !== undefined) {
      const kept = { checkInId: checkIn.id, changeId, before: asked.before };
      events.push({ kind: "checkin.undo.kept", payload: kept });
    }
    const line: Line = {
      kind: "routine-changed",
      botId: bot.id,
      checkInId: checkIn.id,
      name: checkIn.name,
      change,
      changeId,
      ...(change === "removed" ? { until: command.at + REMOVED_KEEP_MS } : {}),
      undone: false,
    };
    const ordinal = (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1;
    const text = routineLineText(bot.name, change, checkIn.name);
    events.push({
      kind: "message.sent",
      taskId: task.id,
      payload: { messageId: newId(), role: "system", text, status: "whole", ordinal, line },
    });
    return { events, effects: made.effects };
  },
};

export const LINE_UNDO_DECIDERS: Record<string, Decider> = {
  /**
   * Undo on a bot's own `routine-changed` line, the message `messageId`: the Routines command that
   * reverses its change, guarded by it, and the line marked undone in the same commit. Refused once
   * the routine has changed since, or the line is undone already.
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
    // A guarded edit of a routine changed or removed since says so in its own words.
    if ("refused" in made) {
      return made.refused === "the routine has changed since."
        ? { refused: NOTHING_TO_UNDO }
        : made;
    }
    if (made.events.length === 0) return { refused: NOTHING_TO_UNDO };
    const undone = {
      kind: "checkin.line.undone",
      taskId: message.taskId,
      payload: { messageId: message.id, changeId: line.changeId },
    };
    return { events: [...made.events, undone], effects: made.effects };
  },
};
