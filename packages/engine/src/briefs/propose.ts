// A brief on a schedule, proposed by the task's bot (`propose_brief`): a line in the task that the
// app draws as a card to check, change and turn on. Nothing is scheduled here. The person turns it
// on, or changes the task's brief routine, with the same routine commands Routines uses.
import type { CheckIn } from "../checkins/state.ts";
import type { Schedule } from "../checkins/schedule.ts";
import { usableTimeZone } from "../situation.ts";
import type { Command, Decider, NewEvent, Payload, Projector, StateView } from "../types.ts";

/** A time of day as a proposal gives it: 24-hour HH:MM. */
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A brief routine names only the person's own open chat of its bot (`checkin.create`). */
export const PROPOSE_NOT_HERE =
  "A brief is proposed only in an open chat the person started in Clawtrate.";
export const PROPOSE_NO_DAYS = "Give the days as numbers from 0 (Sunday) to 6 (Saturday).";
export const PROPOSE_BAD_TIME = "Give the time as HH:MM, such as 08:00.";
export const PROPOSE_BAD_ZONE = "Give an IANA time zone, such as America/New_York.";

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
   * the bot's, archived, a bot started or from Slack or Discord, and for days, a time or a zone that are not ones.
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
      task.startedBy !== null ||
      state.chatService(taskId) !== undefined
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

/** A press whose card isn't a proposal this write can take: nothing is written. */
export const PROPOSAL_REFUSED = "Nothing changed. That proposal isn't one for this brief.";
/** A press whose write leaves a schedule the card can't say: nothing is written. */
export const PROPOSAL_UNSAID = "Nothing changed. That schedule can't be shown on the card.";

/** Cron's names for the days, Sunday first. */
const DAY_WORDS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/**
 * The days, time and zone a weekly `schedule` runs on, as a card says them, or undefined for one
 * that isn't a time on days of the week: `M H * * days`, the days `*`, a range or a list.
 */
export function weeklyOf(schedule: Schedule): Omit<Receipt, "did"> | undefined {
  if (schedule.kind !== "cron") return undefined;
  const parts = schedule.expression.trim().split(/\s+/u);
  if (parts.length !== 5 || parts[2] !== "*" || parts[3] !== "*") return undefined;
  const [minute, hour] = parts
    .slice(0, 2)
    .map((part) => (/^\d{1,2}$/u.test(part) ? Number(part) : NaN));
  if (!(minute! >= 0 && minute! <= 59 && hour! >= 0 && hour! <= 23)) return undefined;
  const days = new Set<number>();
  const day = (word: string) => {
    const at = DAY_WORDS.indexOf(word.toUpperCase());
    return at === -1 ? Number(word) : at;
  };
  for (const token of parts[4] === "*" ? ["0-6"] : parts[4]!.split(",")) {
    const range = /^([0-7]|[A-Za-z]{3})(?:-([0-7]|[A-Za-z]{3}))?$/u.exec(token);
    if (!range) return undefined;
    const from = day(range[1]!);
    const to = range[2] === undefined ? from : day(range[2]);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from > 7 || to > 7) return undefined;
    if (to < from) return undefined;
    for (let day = from; day <= to; day += 1) days.add(day % 7);
  }
  const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return { days: [...days].sort((a, b) => a - b), time, timeZone: schedule.timeZone };
}

/**
 * What a press on a proposal's card (`checkin.create` turning it on, `checkin.update` changing the
 * chat's brief) adds to its write. With no `proposal`, nothing. With one, `{ messageId,
 * proposalId }` among what the card showed, the receipt that write leaves on the card's line, in
 * the same commit: what it did, and the days, time and zone of `routine` as this write leaves it.
 * A press the receipt can't be written for is refused whole: a proposal in another chat, from
 * another bot, already answered, not a proposal at all, a change to a brief other than the one it
 * named, or a write that leaves a schedule the card can't say.
 */
export function proposalReceipt(
  state: StateView,
  command: Command,
  did: Receipt["did"],
  routine: Pick<CheckIn, "id" | "botId" | "taskId" | "schedule">,
): { event: NewEvent } | { refused: string } | undefined {
  if (!("proposal" in command.payload)) return undefined;
  const pressed = command.payload.proposal;
  if (typeof pressed !== "object" || pressed === null) return { refused: PROPOSAL_REFUSED };
  const { messageId, proposalId } = pressed as Payload;
  if (typeof messageId !== "string") return { refused: PROPOSAL_REFUSED };
  const message = state.message(messageId);
  const line = message?.line;
  if (message === undefined || line?.kind !== "brief-proposed" || line.proposalId !== proposalId)
    return { refused: PROPOSAL_REFUSED };
  if ((line.receipt ?? null) !== null) return { refused: PROPOSAL_REFUSED };
  if (message.taskId !== routine.taskId || line.botId !== routine.botId)
    return { refused: PROPOSAL_REFUSED };
  if (did === "turned-on" && line.routineId !== null) return { refused: PROPOSAL_REFUSED };
  // A change proposed names its brief: it writes that one only, never another made since.
  if (did === "changed" && line.routineId !== routine.id) return { refused: PROPOSAL_REFUSED };
  const written = weeklyOf(routine.schedule);
  if (written === undefined) return { refused: PROPOSAL_UNSAID };
  const receipt: Receipt = { did, ...written };
  return {
    event: {
      kind: "brief.proposal.receipt",
      taskId: message.taskId,
      payload: { messageId, proposalId, receipt },
    },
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
