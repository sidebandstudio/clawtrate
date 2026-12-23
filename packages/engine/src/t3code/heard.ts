// What the engine heard of a T3 Code thread a bot wrote to or started (#49), and how its bot hears
// it: a message in the chat the call was made in, which starts a run there as another bot's reply
// that comes back does (`replyRun`). One message for all that chat sent to the thread. The words in
// it are T3 Code's, from outside: nobody's own, so the run they start can start nothing there.
import { firstMessageOf } from "../turns/first-message.ts";
import { nextOrdinal, sendToTask, whyNotRunnable } from "../turns/commands.ts";
import { carried } from "../turns/speaker.ts";
import type { Decider, StateView } from "../types.ts";
import type { T3Watch } from "../wire/frames.ts";
import { t3Changed, type T3CallRow } from "./record.ts";

/** How long the engine asks after a call before it asks once more and stops, told nothing. */
export const T3_WATCH_MS = 24 * 60 * 60 * 1000;

/**
 * `t3.heard`'s payload. `ids` are the calls it is about, as they were before T3 Code was asked: one
 * made since is not what the answer is of. Without `heard`, only what is over is closed.
 */
export interface T3HeardPayload {
  readonly ids: readonly string[];
  /** `gone`: T3 Code has no such thread now. */
  readonly heard?: T3Watch | "gone";
  /** What the bot is told; without it, it knows already, as when it read the thread itself. */
  readonly text?: string;
}

/** Whether a person stopped the run that made the call, or a later try of it. */
function wasStopped(state: StateView, turnId: string): boolean {
  for (let id: string | null | undefined = turnId; id != null;) {
    const turn = state.turn(id);
    if (turn?.stopRequested === true && turn.stopReason === null) return true;
    id = state.retryOf(id)?.retryTurnId;
  }
  return false;
}

/**
 * Whether nothing more is to be heard of a call: the owner turned T3 Code off or stopped the run, its
 * chat or bot is gone or archived, or its bot works on another computer now.
 */
export function watchOver(state: StateView, row: T3CallRow): boolean {
  const task = state.task(row.taskId);
  const bot = task === undefined ? undefined : state.bot(task.botId);
  return (
    state.settings().t3Code !== true ||
    task === undefined ||
    task.archivedAt !== null ||
    bot === undefined ||
    bot.worksOn != null ||
    wasStopped(state, row.turnId)
  );
}

export const T3_HEARD_DECIDERS: Record<string, Decider> = {
  /** The engine's own (`T3HeardPayload`). All decided here, so nothing is told twice. */
  "t3.heard"(state, command, newId) {
    const { ids, heard, text } = command.payload as unknown as T3HeardPayload;
    const open = state.t3Watched().filter(({ id }) => ids.includes(id));
    const over = open.filter((row) => heard === "gone" || watchOver(state, row));
    const ended = over.map((row) => t3Changed(row, { watch: "ended" }));
    const rows = open.filter((row) => !over.includes(row));
    const last = rows.at(-1);
    if (heard === undefined || heard === "gone" || last === undefined)
      return { events: ended, effects: [] };
    const waits = heard === "waiting";
    const news = rows.some((row) => !(waits && row.toldWaiting));
    const changed = rows
      .filter((row) => row.watch !== heard || (waits && !row.toldWaiting))
      .map((row) => t3Changed(row, { watch: heard, ...(waits && { toldWaiting: true }) }));
    const events = [...ended, ...changed];
    if (!news || text === undefined || heard === "working" || heard === "expired")
      return { events, effects: [] };
    const task = state.task(last.taskId)!;
    const turn = state.turn(last.turnId);
    const from = {
      fromBot: task.botId,
      t3Code: { kind: "t3-thread" as const, threadId: last.threadId!, heard },
      others: true as const,
      ...carried(state, last.turnId),
    };
    // As a reply that finds a retry waiting, or a bot that can't run now: shown, and given to the
    // next run there.
    if (
      state.pendingRetries({ taskId: task.id }).length > 0 ||
      whyNotRunnable(state, task) !== undefined
    ) {
      const payload = {
        messageId: newId(),
        role: "person",
        text,
        ordinal: nextOrdinal(state, task.id),
        ...from,
      };
      events.push({ kind: "message.sent", taskId: task.id, payload });
      return { events, effects: [] };
    }
    const sent = sendToTask(state, task.id, text, newId, {
      ...from,
      ...(turn !== undefined && { firstMessageId: firstMessageOf(state, turn) }),
    });
    return { events: [...events, ...sent.events], effects: sent.effects };
  },
};
