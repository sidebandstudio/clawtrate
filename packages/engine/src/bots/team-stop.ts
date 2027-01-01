// What the one Stop of a bot team's chat (`botTeam.stop`) ends and takes back, as that Stop does it
// and as whose messages it may take back goes by. It loads no commands and no state of the record.
import { ownWritten } from "../tools/written.ts";
import type { Retry } from "../turns/retry.ts";
import type { StateView } from "../types.ts";
import type { Turn } from "../wire/frames.ts";

/**
 * Whether the run waits to go again: it had begun, and its program, or its computer, went before it
 * was given anything. One that only waited for its turn hasn't, also when a restart put its start
 * back, which counts as an attempt too.
 */
export function waitsAgain(state: StateView, { id, status }: Turn): boolean {
  if (status !== "queued") return false;
  return (state.attempt(id)?.generation ?? 0) > state.recoveriesSince(id, 0);
}

/** Whether the message that waits in the chat is the person's or a routine's, not an answer. */
function ownMessage(state: StateView, messageId: string): boolean {
  const message = state.message(messageId);
  if (message === undefined) return false;
  if (message.checkInId !== null) return true;
  return state.sentByClient(messageId) && message.answers === undefined;
}

/**
 * Whether a run in a helper's task is work of its own, that a Stop of the chat leaves alone: what
 * the person wrote in such a task or handed on from it, a routine's run there, and all that either
 * led to, as each message keeps its first (`turns/first-message.ts`). A message the person added to
 * a run is part of that run, and one they handed on from the chat is part of the chat.
 */
function ownWork(
  state: StateView,
  chatId: string,
  run: Pick<Turn, "taskId" | "messageId">,
): boolean {
  const first = state.message(state.firstMessage(run, []));
  // Gone with its task: what the person wrote there can't be told from a "@" sent from the chat.
  if (first === undefined) return true;
  if (first.taskId === chatId) return false;
  const joined = first.turnId === null ? undefined : state.turn(first.turnId);
  if (joined !== undefined && joined.messageId !== first.id) return ownWork(state, chatId, joined);
  const handoff = state.handoffOf(first.taskId);
  const began = handoff?.turnId == null ? undefined : state.turn(handoff.turnId);
  if (handoff !== undefined && began?.messageId === first.id) {
    return handoff.tool === "person" && handoff.sourceTaskId !== chatId;
  }
  return first.checkInId !== null || state.sentByClient(first.id);
}

/** A paused helper keeps its place in the task queue, including retries and nested requests. */
export function heldForTeam(state: StateView, turnId: string): boolean {
  const turn = state.turn(turnId);
  return turn !== undefined && heldTurn(state, turn);
}

/** Starts in a task run in order. A message behind the paused start waits with it. */
export function teamHoldsTask(state: StateView, taskId: string): boolean {
  const first = state.activeTurns(taskId)[0];
  return first !== undefined && heldTurn(state, first);
}

function heldTurn(state: StateView, turn: Turn): boolean {
  if (turn.stopRequested) return false;
  // An attempt put back before its input went out is queued even if the turn had begun.
  if (
    turn.status !== "queued" &&
    !(turn.status === "running" && state.attempt(turn.id)?.phase === "queued")
  )
    return false;
  const chat = state.botTeamChat(turn.taskId);
  if (!chat || chat.taskId === turn.taskId) return false;
  const botId = state.task(turn.taskId)?.botId;
  return (
    botId !== undefined &&
    state.helperPaused(chat.teamId, botId) &&
    !ownWork(state, chat.taskId, turn)
  );
}

/**
 * The runs at work in `taskId`, the chat or a task under it, that a Stop of the chat ends: not a
 * message the person has waiting there whose run hasn't begun, nor work that is a helper's own
 * (`ownWork`). A retry's run that waits is cancelled as that retry.
 */
export const endedIn = (state: StateView, chatId: string, taskId: string): Turn[] =>
  state.activeTurns(taskId).filter((turn) => {
    const queued = turn.status === "queued";
    if (queued && turn.retryOf !== undefined) return false;
    return taskId === chatId
      ? !queued || waitsAgain(state, turn) || !ownMessage(state, turn.messageId)
      : !ownWork(state, chatId, turn);
  });

/**
 * What a Stop of the chat ends in one of its tasks. `kept`: a run that waits, whose reply stays for
 * the next one. `again`: any other that waits to go again, stopped as one at work is.
 */
interface Stopped {
  taskId: string;
  retries: Retry[];
  runs: { turn: Turn; kept: boolean; again: boolean }[];
}

/**
 * What a Stop of the chat ends, in the chat and each task under it: every retry that waits and every
 * run, but a message a person has waiting in the chat, not begun, and what `ownWork` leaves alone.
 */
export function stoppedIn(state: StateView, chatId: string): Stopped[] {
  return [chatId, ...state.tasksUnder(chatId)].map((taskId) => {
    const inChat = taskId === chatId;
    const retries = state
      .pendingRetries({ taskId })
      .filter(({ messageId }) => inChat || !ownWork(state, chatId, { taskId, messageId }));
    const runs = endedIn(state, chatId, taskId).map((turn) => {
      const message = state.message(turn.messageId);
      const reply =
        message !== undefined &&
        (message.answers !== undefined ||
          message.t3Code !== undefined ||
          (message.fromTask !== undefined && !ownWritten(state, message)));
      return {
        turn,
        kept: turn.status === "queued" && reply,
        again: !reply && waitsAgain(state, turn),
      };
    });
    return { taskId, retries, runs };
  });
}

/**
 * The messages a Stop of the chat takes back, or keeps from ever running: each whose run or whose
 * retry waits, but for the replies it keeps.
 */
export const takenBack = (state: StateView, chatId: string): string[] =>
  stoppedIn(state, chatId).flatMap(({ retries, runs }) => [
    ...retries.map(({ messageId }) => messageId),
    ...runs.flatMap(({ turn, kept }) =>
      turn.status === "queued" && !kept ? [turn.messageId] : [],
    ),
  ]);
