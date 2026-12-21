// A brief on a schedule, proposed by the task's bot (`propose_brief`): a line in the task that the
// app draws as a card to check, change and turn on. Nothing is scheduled here. The person turns it
// on, or changes the task's brief routine, with the same routine commands Routines uses.
import type { CheckIn } from "../checkins/state.ts";
import { nextRun, type Schedule } from "../checkins/schedule.ts";
import { usableTimeZone } from "../situation.ts";
import type { Command, Decider, NewEvent, Payload, Projector, StateView } from "../types.ts";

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
      receipt: null,
    };
    const text =
      `${routine === undefined ? "Proposed a brief" : "Proposed a change to this chat's brief"}: ` +
      `${daysText(days)} at ${time}, ${timeZone}. Nothing changes until it is confirmed.`;
    const ordinal = (state.messages(taskId).at(-1)?.ordinal ?? 0) + 1;
    const payload = { messageId: newId(), role: "system", text, status: "whole", ordinal, line };
    return { events: [{ kind: "message.sent", taskId, payload }], effects: [] };
  },
};

/** What a press on a proposal's card wrote, as its line keeps it. */
type Receipt = { did: "turned-on" | "changed"; days: number[]; time: string; timeZone: string };

/** Runs compared to tell two weekly schedules apart: more than a week of any days. */
const RUNS_COMPARED = 8;

/**
 * Whether `schedule` runs as the brief `receipt` says, on its days at its time in its zone: the
 * same next runs from `at`, however the schedule's days are written.
 */
function writes(schedule: Schedule, receipt: Receipt, at: number): boolean {
  if (schedule.kind !== "cron" || schedule.timeZone !== receipt.timeZone) return false;
  const [hour, minute] = receipt.time.split(":").map(Number);
  const expression = `${minute} ${hour} * * ${receipt.days.join(",")}`;
  const pressed: Schedule = { kind: "cron", expression, timeZone: receipt.timeZone };
  let from = at;
  for (let run = 0; run < RUNS_COMPARED; run += 1) {
    const next = nextRun(schedule, from);
    if (next === null || next !== nextRun(pressed, from)) return false;
    from = next;
  }
  return true;
}

/**
 * The receipt a person's press on a proposal's card leaves on the card's line, in the write it came
 * with (`checkin.create` turning it on, `checkin.update` changing the chat's brief), or undefined.
 * The command's `proposal`, `{ messageId, proposalId, days, time, timeZone }`, is what the card
 * showed. It is written only once, only on a proposal in the routine's own chat by its bot (a new
 * one only by turning it on), and only when `routine`, as this write leaves it, runs as pressed.
 */
export function proposalReceipt(
  state: StateView,
  command: Command,
  did: Receipt["did"],
  routine: Pick<CheckIn, "botId" | "taskId" | "schedule">,
): NewEvent | undefined {
  const pressed = command.payload.proposal;
  if (typeof pressed !== "object" || pressed === null) return undefined;
  const { messageId, proposalId, time, timeZone } = pressed as Payload;
  if (typeof messageId !== "string") return undefined;
  const message = state.message(messageId);
  const line = message?.line;
  if (message === undefined || line?.kind !== "brief-proposed" || line.proposalId !== proposalId)
    return undefined;
  if ((line.receipt ?? null) !== null) return undefined;
  if (message.taskId !== routine.taskId || line.botId !== routine.botId) return undefined;
  if (did === "turned-on" && line.routineId !== null) return undefined;
  const days = daysOf((pressed as Payload).days);
  if (days === undefined || typeof time !== "string" || !TIME.test(time)) return undefined;
  if (typeof timeZone !== "string" || usableTimeZone(timeZone) !== timeZone) return undefined;
  const receipt: Receipt = { did, days, time, timeZone };
  if (!writes(routine.schedule, receipt, command.at)) return undefined;
  return {
    kind: "brief.proposal.receipt",
    taskId: message.taskId,
    payload: { messageId, proposalId, receipt },
  };
}

export const PROPOSE_PROJECTORS: Record<string, Projector> = {
  /** A press's receipt on its card's line: written once, never over another. */
  "brief.proposal.receipt"(db, event) {
    db.prepare(
      `UPDATE messages SET line_json = json_set(line_json, '$.receipt', json(?))
       WHERE id = ? AND json_extract(line_json, '$.receipt') IS NULL`,
    ).run(JSON.stringify(event.payload.receipt), String(event.payload.messageId));
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
};
