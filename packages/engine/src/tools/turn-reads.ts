// With a team, or once a message came from Slack or Discord, one turn reads a chat with someone
// else's words or uses the owner's connected accounts, never both: whichever comes second is
// refused, and the next message starts clean. One that makes changes without asking reads no chat
// with a Member's words at all. A brief's list counts as reading the chats it is made from, also one
// a routine's run was handed.
// That a turn used an account, or read someone else's words, is kept in the record with it, written
// before it does either: one a retry runs again keeps what it did before, after a restart or once the
// chat it read is deleted too, and what it hands on carries such words (`carriedFrom`). Who wrote
// them is kept in memory.
import { settingRefusal } from "../setting-refusal.ts";
import { handedSources, type BriefMaterial } from "../briefs/state.ts";
import type { EngineRecord, MarkTurn } from "../record.ts";
import {
  chatsOf,
  holdsService,
  memberIn,
  notAllOwners,
  othersIn,
  othersRead,
  readOthers,
  readService,
  turnAsks,
  usedAccount,
  type Given,
} from "../turns/speaker.ts";
import type { StateView } from "../types.ts";
import { refuse, retriedTurns, type ToolContext } from "./tool.ts";

const NEXT = "The next message can.";
/** A routine's reply is read later, by someone who didn't see what was refused. */
const LEFT_OUT = "Say in your reply what you left out.";
const USED = `This run used the owner's connected accounts, so it can't read a chat someone else wrote in. ${NEXT}`;
const read = (who: string): string =>
  `This run read a chat ${who} wrote in, so it can't use the owner's connected accounts. ${NEXT}`;

/** Who wrote what a run read before a restart: which service, or which person, is not kept. */
const SOMEONE_THERE = "someone in Slack or Discord";
const SOMEONE_ELSE = "someone else";

/** `on`: the bot asks from its next run, as it was set to since this one began. */
const DOES_NOT_ASK = (who: string, on: boolean): string =>
  `This run changes things without asking, so it can't read a chat ${who} wrote in. ${on ? NEXT : "The person can ask you in that chat or turn on Ask before changes."}`;

const CANT_ASK = (who: string): string =>
  `This bot can't ask before it makes changes, so it can't read a chat ${who} wrote in. Tell the person they can ask you in that chat itself.`;

/** The events after which what a turn did may no longer count. */
const ENDS: ReadonlySet<string> = new Set(["turn.ended", "turn.retry.cancelled", "task.deleted"]);

interface Done {
  /** Who wrote in the first chat it read that isn't the owner's alone. */
  read?: string;
  /** Uses of an account under way, and whether they alone are why the record says it used one. */
  using: number;
  only: boolean;
}

export interface TurnReads {
  /** `given`, of a chat it reads: keeps that the call's turn is given it, or refuses the call. */
  read(context: ToolContext, given: Given): void;
  /**
   * Keeps that the call's result gives its turn these names and words of the record. It refuses
   * nothing: once any isn't known to be the owner's, the chat's reads of an account ask again
   * (`allFromConnector`).
   */
  given(context: ToolContext, given: Given): void;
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
  /** Those, or with none the task's last: what the call hands over is in that chat from now on. */
  const holding = (state: StateView, context: ToolContext) => {
    const turns = own(state, context);
    const last = turns.length === 0 ? state.lastTurn(context.taskId) : undefined;
    return last === undefined ? turns : [last];
  };
  /** Those, and the ones they run again. */
  const all = (state: StateView, context: ToolContext) =>
    own(state, context).flatMap((turn) => [...retriedTurns(state, turn), turn.id]);
  const doneIn = (id: string): Done => {
    const done = turns.get(id) ?? { using: 0, only: false };
    turns.set(id, done);
    return done;
  };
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

  // The chat it is in is what its agent is given already, and counts by its words.
  const others = (context: ToolContext, taskIds: readonly string[] = []) =>
    taskIds.filter((taskId) => taskId !== context.taskId);
  const giving = (state: StateView, mark: MarkTurn, context: ToolContext, given: Given): void => {
    const { chats, names, routines = [] } = given;
    const other = { chats: others(context, chats), names: others(context, names), routines };
    if (notAllOwners(state, other))
      for (const { id } of holding(state, context)) mark(id, "read_unproven");
  };

  const keep = (context: ToolContext, given: (state: StateView) => Given): void => {
    const refused = record.viewMarking((state, mark) => {
      const gives = given(state);
      const other = others(context, gives.chats);
      // Only where its program was opened to ask, which nothing since changes, and it still is to.
      const asks =
        context.asksChanges === true &&
        own(state, context).some(({ id }) => turnAsks(state, context.botId, id));
      const member = asks ? undefined : memberIn(state, other);
      if (member !== undefined) {
        const on = state.bot(context.botId)?.permissions === "ask";
        const never = context.asksChanges === "never";
        const why = said(state, context, never ? CANT_ASK(member) : DOES_NOT_ASK(member, on));
        return never || on ? why : settingRefusal(why, { part: "ask-first" });
      }
      const who = othersIn(state, other);
      if (who !== undefined && own(state, context).some(({ id }) => usedAccount(state, id)))
        return said(state, context, USED);
      giving(state, mark, context, gives);
      if (who === undefined) return undefined;
      const kept = othersRead(state, other);
      if (kept !== undefined)
        for (const { id } of own(state, context)) mark(id, "read_unproven", kept);
      if (other.some((taskId) => holdsService(state, taskId)))
        for (const { id } of own(state, context)) mark(id, "read_service");
      for (const { id, status } of own(state, context))
        if (status === "running") doneIn(id).read ??= who;
      return undefined;
    });
    if (refused !== undefined) refuse(refused);
  };

  return {
    read: (context, given) => keep(context, () => given),
    // What it is given beside those chats is kept as it is handed (`brief.hand`).
    readBrief: (context, material) =>
      keep(context, (state) => ({ chats: chatsOf(state, handedSources(material)) })),
    given: (context, given) =>
      record.viewMarking((state, mark) => giving(state, mark, context, given)),
    use(context) {
      const may = record.viewMarking((state, mark) => {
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
        if (own(state, context).some((turn) => readOthers(state, turn) !== undefined))
          return { refused: said(state, context, read(SOMEONE_ELSE)) };
        return own(state, context).map(({ id }) => {
          const first = !state.usedAccount(id);
          if (first) mark(id, "used_account");
          return { id, first };
        });
      });
      if ("refused" in may) return may;
      const held = may.map(({ id, first }) => {
        const done = doneIn(id);
        done.using += 1;
        done.only ||= first;
        return { id, done };
      });
      return {
        end(used) {
          for (const { id, done } of held) {
            done.using -= 1;
            if (used) done.only = false;
            else if (done.only && done.using === 0) {
              done.only = false;
              record.viewMarking((_state, mark) => mark(id, "used_account", false));
            }
          }
        },
      };
    },
    close() {
      stop();
      turns.clear();
    },
  };
}
