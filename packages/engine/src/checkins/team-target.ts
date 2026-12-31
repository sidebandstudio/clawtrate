// A routine sent to a particular bot team stays with that chat. Neither a name nor
// botTeamChat alone identifies it: that view also follows a helper back to its parent.
import { BOT_TEAM_KEEP_MS } from "../bots/teams.ts";
import { isClosedTo } from "../bots/bot.ts";
import { reachesComputer, TEAM_UNCONFIRMED } from "../wire/frames.ts";
import { runsIn } from "../devices/writes.ts";
import type { StateView } from "../types.ts";
import { ownWritten, writtenFrom } from "../tools/written.ts";
import type { CheckIn } from "./state.ts";

export const CHANGED =
  "The team or its chat changed. Check the original team chat before running this routine again.";
const LOST = "The original team chat is gone. Make a new routine in the team chat you want.";
const EXPIRED =
  "The original team can no longer be restored. Make a new routine in the team chat you want.";

/** Why a routine in a bot team's chat is given no files, however it is made or changed. */
export const NO_TEAM_FILES = "A routine in a bot team's chat can't keep files.";

/** For a new schedule, only the root of a team chat has a destination to hold. */
export function teamChatRefusal(state: StateView, taskId: string): string | undefined {
  const target = state.teamDestination(taskId);
  if (target === undefined) return undefined;
  if (target === null) return CHANGED;
  const chat = state.botTeamChat(taskId);
  const person = state.chatFrom(taskId);
  if (
    !chat ||
    chat.taskId !== taskId ||
    state.task(taskId)?.archivedAt !== null ||
    state.chatService(taskId) !== undefined ||
    (person !== null && state.person(person)?.removed !== false)
  )
    return CHANGED;
  const lead = state.bot(chat.leadBotId);
  if (!lead) return CHANGED;
  for (const { botId } of chat.members) {
    const bot = state.bot(botId);
    if (
      bot?.status !== "ready" ||
      (botId !== chat.leadBotId &&
        (!reachesComputer(lead.worksOn, bot.worksOn) || isClosedTo(bot.closedTo, chat.leadBotId)))
    )
      return CHANGED;
  }
  return undefined;
}

/** The team chat the routine was made for, as it was then; undefined for any other routine. */
const teamOf = (state: StateView, { id, target, taskId }: CheckIn): string | undefined =>
  state.scheduledTeam(id, target === "one-task" ? (taskId ?? undefined) : undefined);

/** Whether the routine was made for a bot team's chat, whatever became of the team since. */
export const isOfTeam = (state: StateView, routine: CheckIn): boolean =>
  teamOf(state, routine) !== undefined;

/**
 * A chat keeps the same bots when someone unticks a helper and picks it again.
 * Compare the complete member records, including each bot's job, creation time and computer.
 * The last field of team_routine_chats can be nested JSON or its text on older records.
 */
function sameDestination(saved: string, current: string | null): boolean {
  if (current === null) return false;
  if (saved === current) return true;
  const ordered = (text: string) => {
    const fields: unknown = JSON.parse(text);
    if (!Array.isArray(fields) || fields.length !== 8) return null;
    const last = fields[7];
    const members: unknown = typeof last === "string" ? JSON.parse(last) : last;
    if (!Array.isArray(members) || !members.every(Array.isArray)) return null;
    fields[7] = members.map((member) => JSON.stringify(member)).sort();
    return JSON.stringify(fields);
  };
  try {
    const original = ordered(saved);
    return original !== null && original === ordered(current);
  } catch {
    // An unreadable destination cannot confirm a chat.
    return false;
  }
}

/** Compared before dispatch, even when a routine is disabled and Run now is pressed. */
export function teamHold(
  state: StateView,
  routine: CheckIn,
  at?: number,
): { pause: "team" | "team-lost"; reason: string } | undefined {
  const saved = teamOf(state, routine);
  if (saved === undefined) return undefined;
  if (saved === "unconfirmed") return { pause: "team-lost", reason: TEAM_UNCONFIRMED };
  const { taskId } = routine;
  if (taskId === null || state.task(taskId) === undefined)
    return { pause: "team-lost", reason: LOST };
  const current = state.teamDestination(taskId);
  if (current === undefined) return { pause: "team-lost", reason: LOST };
  if (current === null && at !== undefined) {
    const removed = state.teamRemovedAt(taskId);
    if (removed !== undefined && at >= removed + BOT_TEAM_KEEP_MS)
      return { pause: "team-lost", reason: EXPIRED };
  }
  // A chat keeps null for the original owner. A routine can keep their local id.
  // Do not let a removed person's id fall back to that owner's.
  const from = state.checkInFrom(routine.id);
  const owner = from === state.ownerPerson() ? null : from;
  if (
    routine.target !== "one-task" ||
    !sameDestination(saved, current) ||
    state.task(taskId)?.botId !== routine.botId ||
    !runsIn(state, routine, taskId) ||
    owner !== state.chatFrom(taskId) ||
    teamChatRefusal(state, taskId)
  )
    return { pause: "team", reason: CHANGED };
  return undefined;
}

export function teamTargetRefusal(
  state: StateView,
  routine: CheckIn,
  at?: number,
): string | undefined {
  return teamHold(state, routine, at)?.reason;
}

/** Follow a retry's own message, or the exact turn that handed work over. A person's
 * later message in the same chat is independent of the routine. */
export function scheduledTeamOf(
  state: StateView,
  turnId: string,
): { id: string | null; taskId: string } | undefined {
  let turn = state.turn(turnId);
  const seen = new Set<string>();
  while (turn !== undefined && !seen.has(turn.id)) {
    seen.add(turn.id);
    const message = state.message(turn.messageId);
    if (!message) return undefined;
    if (message.checkInId !== null) {
      const id = message.checkInId;
      if (state.scheduledTeam(id, turn.taskId) === undefined) return undefined;
      return { id, taskId: turn.taskId };
    }
    if (message.answers !== undefined) {
      turn = state.turn(message.answers.turnId);
      continue;
    }
    if (turn.retryOf) {
      turn = state.turn(turn.retryOf);
      continue;
    }
    if (ownWritten(state, message)) {
      turn = writtenFrom(state, message);
      if (!turn) return state.detachedWrite(message.id);
      continue;
    }
    if (!message.fromBot && message.fromTask === undefined && !state.task(turn.taskId)?.startedBy)
      return undefined;
    const start = state.handoffOf(message.fromTask ?? turn.taskId);
    if (!start) return state.detachedTeam(turn.taskId, message.id);
    if (!start.sourceTurnId) return undefined;
    if (
      message.fromTask === undefined &&
      (!start.turnId || state.turn(start.turnId)?.messageId !== message.id)
    )
      return undefined;
    turn = state.turn(start.sourceTurnId);
  }
  return undefined;
}

export function teamRunRefusal(
  state: StateView,
  turnId: string,
  recipient?: string,
): string | undefined {
  const source = scheduledTeamOf(state, turnId);
  if (!source) return undefined;
  if (source.id === null) return CHANGED;
  const routine = state.checkIn(source.id);
  if (!routine || routine.target !== "one-task" || routine.taskId !== source.taskId) return CHANGED;
  const why = teamTargetRefusal(state, routine);
  if (why || recipient === undefined) return why;
  return state.botTeamChat(source.taskId)?.members.some(({ botId }) => botId === recipient)
    ? undefined
    : "That bot isn't on the team this routine was scheduled for.";
}
