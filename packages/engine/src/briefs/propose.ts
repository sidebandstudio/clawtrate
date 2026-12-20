// A brief on a schedule, proposed by the task's bot (`propose_brief`): a line in the task that the
// app draws as a card to check, change and turn on. Nothing is scheduled here. The person turns it
// on, or changes the task's brief routine, with the same routine commands Routines uses.
import { usableTimeZone } from "../situation.ts";
import type { Decider, Payload } from "../types.ts";

/** A time of day as a proposal gives it: 24-hour HH:MM. */
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A brief routine names only the person's own open chat of its bot (`checkin.create`). */
export const PROPOSE_NOT_HERE = "A brief is proposed only in an open chat the person started.";
export const PROPOSE_NO_DAYS = "Give the days as numbers from 0 (Sunday) to 6 (Saturday).";
export const PROPOSE_BAD_TIME = "Give the time as HH:MM, such as 08:00.";
export const PROPOSE_BAD_ZONE = "Give a time zone this computer knows, such as America/New_York.";

/** The days, each once and in order, or undefined when they are not days. */
function daysOf(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  if (!value.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)) return undefined;
  return [...new Set(value as number[])].sort((a, b) => a - b);
}

/** "every day", "weekdays", or the days by name: "Monday, Wednesday and Friday". */
function daysText(days: number[]): string {
  if (days.length === 7) return "every day";
  if (days.join() === "1,2,3,4,5") return "weekdays";
  const names = days.map((day) => DAY_NAMES[day]!);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export const PROPOSE_DECIDERS: Record<string, Decider> = {
  /**
   * `{ botId, taskId, days, time, timeZone, phone? }`, the tool's for the bot its token stands
   * for: a line in the task, after its last message, proposing a brief at that schedule. With a
   * brief routine already in the task, the line proposes the change to it. Refused for a task not
   * the bot's, archived or a bot started, and for days, a time or a zone that are not ones.
   */
  "brief.propose"(state, command, newId) {
    const { botId, taskId, time, timeZone, phone } = command.payload as Payload & {
      botId: string;
      taskId: string;
    };
    const task = state.task(taskId);
    if (
      task === undefined ||
      task.botId !== botId ||
      task.archivedAt !== null ||
      task.startedBy !== null
    ) {
      return { refused: PROPOSE_NOT_HERE };
    }
    const days = daysOf(command.payload.days);
    if (days === undefined) return { refused: PROPOSE_NO_DAYS };
    if (typeof time !== "string" || !TIME.test(time)) return { refused: PROPOSE_BAD_TIME };
    if (typeof timeZone !== "string" || usableTimeZone(timeZone) !== timeZone) {
      return { refused: PROPOSE_BAD_ZONE };
    }
    const routine = state.briefOfTask(taskId);
    const line = {
      kind: "brief-proposed",
      botId,
      proposalId: newId(),
      routineId: routine?.id ?? null,
      change: routine === undefined ? null : (state.changeOf(routine.id) ?? null),
      days,
      time,
      timeZone,
      phone: typeof phone === "boolean" ? phone : null,
    };
    const text =
      `${routine === undefined ? "Proposed a brief" : "Proposed a change to this chat's brief"}: ` +
      `${daysText(days)} at ${time}, ${timeZone}. Nothing changes until it is confirmed.`;
    const ordinal = (state.messages(taskId).at(-1)?.ordinal ?? 0) + 1;
    const payload = { messageId: newId(), role: "system", text, status: "whole", ordinal, line };
    return { events: [{ kind: "message.sent", taskId, payload }], effects: [] };
  },
};
