// What a run that looked at a bot with `check_bot` (#1649) is held to from there: a move to another
// subscription, an install and an update each ask the person first, and once a look after a repair
// of a bot still finds something wrong with it, nothing more is repaired until the person says
// something. The runs it leads to are held with it: a task it starts, a message it sends to a bot
// or to a task of its own, the run another bot's reply begins, and those of a routine it makes or
// changes.
import type { BotRow } from "../bots/record.ts";
import type { CheckIn } from "../checkins/state.ts";
import type { EngineRecord } from "../record.ts";
import type { StateView, Turn } from "../types.ts";
import type { TaskLine } from "../wire/frames.ts";
import { retriedTurns } from "./tool.ts";
import { ownWritten, writtenFrom } from "./written.ts";

interface Held {
  /** The task the runs began in, and its bot: the entry goes with either. */
  readonly taskId: string;
  readonly botId: string;
  /** What the person had said in the runs at the latest call: said more, the stop starts afresh. */
  heard: ReadonlySet<string>;
  /** The bots looked at since. */
  looked: Set<string>;
  /** Those of them something was repaired for since, each until a look finds it well. */
  repaired: Set<string>;
  /** Those of them a look after that still found something wrong with: with one, no more repairs. */
  wrong: Set<string>;
}

/** What a look found: nothing wrong, something wrong, or that it couldn't tell. */
export type LookEnd = "well" | "wrong" | "unclear";

/** The turn a call came in and its task: one that comes once that is over has no turn. */
type Called = { readonly taskId: string; readonly turnId?: string | undefined };

/** For the message of a routine's run, the held run that made or changed the routine, by its turn. */
type Routines = ReadonlyMap<string, string>;

/**
 * The run whose call began `turn`: one that started its task or messaged its bot, for the first run
 * there; one that wrote to it with `message_task`; one that asked the bot whose reply began it; one
 * that made or changed the routine it is a run of. Undefined for a run anything else began, such as
 * the person's message.
 */
function begunBy(state: StateView, turn: Turn, routines: Routines): Turn | undefined {
  const message = state.message(turn.messageId);
  if (message === undefined) return undefined;
  if (message.checkInId !== null) return state.turn(routines.get(message.id) ?? "");
  if (ownWritten(state, message)) return writtenFrom(state, message);
  const handoff = state.handoffOf(message.fromTask ?? turn.taskId);
  if (handoff === undefined || handoff.sourceTurnId === null) return undefined;
  const first = handoff.turnId === null ? undefined : state.turn(handoff.turnId);
  if (message.fromTask === undefined && first?.messageId !== message.id) return undefined;
  return state.turn(handoff.sourceTurnId);
}

/**
 * The run all of this began with, by its first attempt, as a retry after a usage limit goes on with
 * what that one was held to; and what the person said in it and in those from there to this one: their
 * messages and the questions they answered, by id.
 */
function runOf(state: StateView, turnId: string, routines: Routines) {
  const heard = new Set<string>();
  let root: Turn | undefined;
  for (let turn = state.turn(turnId); turn !== undefined; turn = begunBy(state, root, routines)) {
    const attempts = [...retriedTurns(state, turn), turn.id];
    for (const each of state.wordsOf(turn, attempts)) if (each.byClient) heard.add(each.id);
    for (const { id, kind, status } of attempts.flatMap((attempt) => state.requestsOf(attempt)))
      if (kind === "question" && status === "answered") heard.add(id);
    root = state.turn(attempts[0]!) ?? turn;
  }
  return root && { root: root.id, taskId: root.taskId, heard };
}

/** By the run it all began with; kept by the engine's tools, not by a session. */
export function createRunChecks(record: EngineRecord) {
  const runs = new Map<string, Held>();
  /** The turns whose calls made or changed a routine, by its id, the latest last. */
  const changed = new Map<string, Set<string>>();
  const routines = new Map<string, string>();
  /** A bot's call in the task `taskId` made or changed the routine. */
  const changedIn = (taskId: string, checkInId: string): void => {
    const turn = record.view((state) => state.runningTurn(taskId) ?? state.lastTurn(taskId));
    if (turn === undefined) return;
    const turns = changed.get(checkInId) ?? new Set();
    turns.delete(turn.id);
    changed.set(checkInId, turns.add(turn.id));
  };
  /** The routine's run starts with this message: held as the run that made or changed it last is. */
  const ranFrom = (checkInId: string, messageId: string): void => {
    const by = record.view((state) =>
      [...(changed.get(checkInId) ?? [])].findLast((turnId) => {
        const run = runOf(state, turnId, routines);
        return run !== undefined && runs.has(run.root);
      }),
    );
    if (by !== undefined) routines.set(messageId, by);
  };
  const stop = record.subscribe(({ kind, taskId, payload }) => {
    if (kind === "checkin.created") {
      const { id, startedByTask } = payload.checkIn as CheckIn;
      if (startedByTask != null) changedIn(startedByTask, id);
    }
    if (kind === "message.sent" && taskId != null) {
      const line = payload.line as TaskLine | undefined;
      if (line?.kind === "routine-changed") changedIn(taskId, line.checkInId);
      if (typeof payload.checkInId === "string" && payload.role === "person")
        ranFrom(payload.checkInId, String(payload.messageId));
    }
    if (kind === "checkin.purged") changed.delete(String(payload.checkInId));
    if (kind !== "task.deleted" && kind !== "bot.purged") return;
    record.view((state) => {
      for (const [messageId, turnId] of routines)
        if (state.message(messageId) === undefined || state.turn(turnId) === undefined)
          routines.delete(messageId);
    });
    for (const [root, kept] of runs) {
      if (kind === "task.deleted" ? kept.taskId === taskId : kept.botId === payload.botId)
        runs.delete(root);
      else if (kind === "bot.purged")
        for (const bots of [kept.looked, kept.repaired, kept.wrong])
          bots.delete(String(payload.botId));
    }
  });
  /** The run the call came in, or the last one of its task once that is over. */
  const held = ({ taskId, turnId }: Called): Held | undefined => {
    if (runs.size === 0) return undefined;
    const run = record.view((state) => {
      const of = turnId ?? state.lastTurn(taskId)?.id;
      return of === undefined ? undefined : runOf(state, of, routines);
    });
    const kept = run && runs.get(run.root);
    if (run === undefined || kept === undefined) return undefined;
    if ([...run.heard].some((id) => !kept.heard.has(id))) {
      kept.heard = new Set([...kept.heard, ...run.heard]);
      for (const bots of [kept.looked, kept.repaired, kept.wrong]) bots.clear();
    }
    return kept;
  };
  return {
    /** Whether the run looked at a bot: from then on its larger repairs ask first. */
    asks: (call: Called): boolean => held(call) !== undefined,
    /** Whether nothing more is repaired in the run until the person says something. */
    over: (call: Called): boolean => (held(call)?.wrong.size ?? 0) > 0,
    /**
     * The run looks at `botId`. What it returns is told how the look ended, and says whether that
     * was a look after a repair of this bot: never once the person said something since it began.
     */
    look(call: Called & { readonly turnId: string }, botId: string): (end: LookEnd) => boolean {
      const run = record.view((state) => {
        const of = runOf(state, call.turnId, routines);
        return of && { ...of, botId: state.task(of.taskId)?.botId ?? botId };
      });
      if (run !== undefined && !runs.has(run.root))
        runs.set(run.root, {
          ...{ taskId: run.taskId, botId: run.botId, heard: run.heard },
          ...{ looked: new Set(), repaired: new Set(), wrong: new Set() },
        });
      const before = held(call);
      before?.looked.add(botId);
      const again = before?.repaired.has(botId) === true;
      return (end) => {
        const kept = held(call);
        kept?.looked.add(botId);
        if (!again || kept?.repaired.has(botId) !== true) return false;
        if (end === "wrong") kept.wrong.add(botId);
        if (end === "well") for (const bots of [kept.repaired, kept.wrong]) bots.delete(botId);
        return true;
      };
    },
    /** One of the run's repairs changed something for the bots `touched` picks. */
    repaired(call: Called, touched: (bot: BotRow) => boolean): void {
      const kept = held(call);
      if (kept === undefined) return;
      const bots = record.view((state) => [...kept.looked].map((id) => state.bot(id)));
      for (const bot of bots) if (bot !== undefined && touched(bot)) kept.repaired.add(bot.id);
    },
    close() {
      stop();
      runs.clear();
      changed.clear();
      routines.clear();
    },
  };
}
export type RunChecks = ReturnType<typeof createRunChecks>;
