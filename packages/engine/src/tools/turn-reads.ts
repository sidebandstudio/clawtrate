// With a team, or once a message came from Slack or Discord, one turn reads a chat with someone
// else's words or uses the owner's connected accounts, never both: whichever comes second is
// refused, and the next message starts clean. One that makes changes without asking reads no chat
// with a Member's words at all. A brief's list counts as reading the chats it is made from, also one
// a routine's run was handed.
// What a turn read or used is kept in memory: a turn a restart puts back was never given its input,
// and one a retry runs again keeps what it did before. That a turn read words from Slack or Discord
// is kept in the record with it, so it counts after a restart too, and in what it hands on
// (`carriedFrom`).
import { handedSources, type BriefMaterial } from "../briefs/state.ts";
import type { EngineRecord } from "../record.ts";
import {
  chatsOf,
  holdsService,
  memberIn,
  othersIn,
  readService,
  turnAsks,
} from "../turns/speaker.ts";
import type { StateView } from "../types.ts";
import { refuse, retriedTurns, type ToolContext } from "./tool.ts";

const NEXT = "The next message can.";
/** A routine's reply is read later, by someone who didn't see what was refused. */
const LEFT_OUT = "Say in your reply what you left out.";
const USED = `This run used the owner's connected accounts, so it can't read a chat someone else wrote in. ${NEXT}`;
const read = (who: string): string =>
  `This run read a chat ${who} wrote in, so it can't use the owner's connected accounts. ${NEXT}`;

/** Who wrote what a run read before a restart: which service is not kept. */
const SOMEONE_THERE = "someone in Slack or Discord";

/** `on`: the bot asks from its next run, as it was set to since this one began. */
const DOES_NOT_ASK = (who: string, on: boolean): string =>
  `This run changes things without asking, so it can't read a chat ${who} wrote in. ${on ? NEXT : "To allow it, turn on Ask before changes for this bot."}`;

const CANT_ASK = (who: string): string =>
  `This bot can't ask before it makes changes, so it can't read a chat ${who} wrote in.`;

/** The events after which what a turn did may no longer count. */
const ENDS: ReadonlySet<string> = new Set(["turn.ended", "turn.retry.cancelled", "task.deleted"]);

interface Done {
  /** Who wrote in the first chat it read that isn't the owner's alone. */
  read?: string;
  /** Uses of an account under way, and whether one was made. */
  using: number;
  used: boolean;
}

export interface TurnReads {
  /** Keeps that the call's turn is given these chats, or refuses the call. */
  read(context: ToolContext, taskIds: readonly string[]): void;
  /** `read`, of the chats a brief is about to be written from. */
  readBrief(context: ToolContext, material: BriefMaterial): void;
  /** Why the call may not use an account; else what ends its use, told whether it was made. */
  use(context: ToolContext): { refused: string } | { end(used: boolean): void };
  close(): void;
}

export function createTurnReads(record: EngineRecord): TurnReads {
  const turns = new Map<string, Done>();
  /** The turns the call counts for: its own and the one running now, which its answer goes to. */
  const own = (state: StateView, { taskId, turnId }: ToolContext) =>
    [...new Set([state.runningTurn(taskId)?.id, turnId])].flatMap((id) => {
      const turn = id === undefined ? undefined : state.turn(id);
      return turn === undefined ? [] : [turn];
    });
  /** Those, and the ones they run again. */
  const all = (state: StateView, context: ToolContext) =>
    own(state, context).flatMap((turn) => [...retriedTurns(state, turn), turn.id]);
  const mark = (state: StateView, context: ToolContext): Done[] =>
    own(state, context).flatMap(({ id, status }) => {
      if (status !== "running") return [];
      const done = turns.get(id) ?? { using: 0, used: false };
      turns.set(id, done);
      return [done];
    });
  const inRoutine = (state: StateView, context: ToolContext): boolean =>
    own(state, context).some(({ messageId }) => state.message(messageId)?.checkInId != null);
  const said = (state: StateView, context: ToolContext, why: string): string =>
    inRoutine(state, context) ? `${why} ${LEFT_OUT}` : why;

  /**
   * Whether what the turn did still counts: while it runs, or a turn that runs it again, or while
   * its task's latest turn, it or one that runs it again, waits or is one a usage limit stopped,
   * whose retry can still come.
   */
  const counts = (state: StateView, id: string): boolean => {
    const taskId = state.turn(id)?.taskId;
    if (taskId === undefined) return false;
    const last = state.lastTurn(taskId);
    const again =
      last?.status === "queued" ||
      (last?.failureKind === "usage-limit" && state.retryOf(last.id)?.state !== "cancelled");
    return [state.runningTurn(taskId), again ? last : undefined].some(
      (turn) => turn && [...retriedTurns(state, turn), turn.id].includes(id),
    );
  };
  const stop = record.subscribe(({ kind }) => {
    if (turns.size === 0 || !ENDS.has(kind)) return;
    record.view((state) => {
      for (const id of turns.keys()) if (!counts(state, id)) turns.delete(id);
    });
  });

  const keep = (context: ToolContext, chats: (state: StateView) => readonly string[]): void => {
    const refused = record.viewMarking((state, marks) => {
      // The chat it is in is what its agent is given already, and counts by its words.
      const other = chats(state).filter((taskId) => taskId !== context.taskId);
      // Only where its program was opened to ask, which nothing since changes, and it still is to.
      const asks =
        context.asksChanges === true &&
        own(state, context).some(({ id }) => turnAsks(state, context.botId, id));
      const member = asks ? undefined : memberIn(state, other);
      if (member !== undefined) {
        const on = state.bot(context.botId)?.permissions === "ask";
        const never = context.asksChanges === "never";
        return said(state, context, never ? CANT_ASK(member) : DOES_NOT_ASK(member, on));
      }
      const who = othersIn(state, other);
      if (who === undefined) return undefined;
      const used = all(state, context).some((id) => {
        const done = turns.get(id);
        return done !== undefined && (done.used || done.using > 0);
      });
      if (used) return said(state, context, USED);
      if (other.some((taskId) => holdsService(state, taskId)))
        for (const { id } of own(state, context)) marks(id);
      for (const done of mark(state, context)) done.read ??= who;
      return undefined;
    });
    if (refused !== undefined) refuse(refused);
  };

  return {
    read: (context, taskIds) => keep(context, () => taskIds),
    readBrief: (context, material) =>
      keep(context, (state) => chatsOf(state, handedSources(material))),
    use: (context) =>
      record.view((state) => {
        for (const id of all(state, context)) {
          const handed = state.briefHandoff(id);
          const listed =
            handed &&
            othersIn(
              state,
              chatsOf(state, handed.sources).filter((taskId) => taskId !== handed.taskId),
            );
          const who = turns.get(id)?.read ?? listed;
          if (who !== undefined) return { refused: said(state, context, read(who)) };
        }
        if (own(state, context).some((turn) => readService(state, turn)))
          return { refused: said(state, context, read(SOMEONE_THERE)) };
        const marked = mark(state, context);
        for (const done of marked) done.using += 1;
        return {
          end(used) {
            for (const done of marked) {
              done.using -= 1;
              done.used ||= used;
            }
          },
        };
      }),
    close() {
      stop();
      turns.clear();
    },
  };
}
