// How many runs a bot may have in a day, and what stops at that number (#4319). What starts by
// itself stops: a routine's run is skipped, and a message from another bot, or a task the bot starts
// for itself, is refused. What a person starts runs, and counts. A run that has a place keeps it.
//
// The runs are counted from the record each time something would start one: there is no counter, and
// nothing to reset at midnight. Commands are decided one at a time and a queued run holds its place,
// so two can never take the last one.
import type { DatabaseSync } from "node:sqlite";
import type { BotRow } from "../bots/record.ts";
import type { CheckIn } from "../checkins/state.ts";
import { nextRun } from "../checkins/schedule.ts";
import { usableTimeZone } from "../situation.ts";
import { RUNS_A_DAY_MAX, type BotRuns } from "../wire/frames.ts";
import type { Decider, NewEvent, Reader, StateView, Turn } from "../types.ts";

const HOUR = 60 * 60 * 1000;
/** A deleted task's runs are kept this long: past the longest day, whatever the time zone. */
const KEPT_MS = 48 * HOUR;

export const isRunsADay = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= RUNS_A_DAY_MAX;

/**
 * The time zone of the engine's computer, as the bots' notes have it. Node reads it as the process
 * starts, so one changed in the system's settings is seen from the engine's next start.
 */
export const ownZone = (): string =>
  usableTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);

/** The day that holds `at` in `timeZone`: from its midnight up to the next one. */
export function dayOf(at: number, timeZone = ownZone()): { from: number; to: number } {
  const midnight = { kind: "cron", expression: "0 0 * * *", timeZone } as const;
  // A day is at most 25 hours, so one starts in the 26 before `at`.
  let from = nextRun(midnight, at - 26 * HOUR)!;
  let to = nextRun(midnight, from)!;
  while (to <= at) [from, to] = [to, nextRun(midnight, to)!];
  return { from, to };
}

/**
 * A run that counts: going, or given to its agent's program, but for one the plan's own limit
 * stopped, whose retry counts. A run brought over by an import is none of this engine's.
 */
const COUNTS = `messages.source IS NULL AND (turns.status = 'running'
  OR (messages.handed_at IS NOT NULL AND turns.failure_kind IS NOT 'usage-limit'))`;

/**
 * A waiting run has no start yet, so `turns_by_start` finds those too. It reads every bot's runs of
 * the day: a turn doesn't name its bot, and a day's runs are few.
 */
const RUNS_BETWEEN = `SELECT
  (SELECT COUNT(*) FROM turns JOIN tasks ON tasks.id = turns.task_id
     WHERE turns.started_at IS NULL AND turns.status = 'queued' AND tasks.bot_id = :bot)
  + (SELECT COUNT(*) FROM turns JOIN tasks ON tasks.id = turns.task_id
       JOIN messages ON messages.id = turns.message_id
     WHERE turns.started_at >= :from AND turns.started_at < :to AND turns.status <> 'queued'
       AND tasks.bot_id = :bot AND ${COUNTS})
  + (SELECT COUNT(*) FROM deleted_runs
     WHERE bot_id = :bot AND started_at >= :from AND started_at < :to) AS runs`;

export interface RunLimitView {
  /** The bot's runs that started from `from` up to `to`, and those that wait to start. */
  runsBetween(botId: string, day: { from: number; to: number }): number;
  /** Whether one of the bot's chats says since `since` that it has used `runs` runs or more. */
  runsUsedTold(botId: string, runs: number, since: number): boolean;
}

/** The kind a one-time routine's own line keeps, so it is never taken for the day's line. */
export const ROUTINE_SKIPPED_LINE = "run-limit-routine-skipped";

export const runLimitView = (db: DatabaseSync): RunLimitView => ({
  runsBetween: (botId, { from, to }) =>
    Number(db.prepare(RUNS_BETWEEN).get({ bot: botId, from, to })?.runs),
  runsUsedTold: (botId, runs, since) =>
    db
      .prepare(
        `SELECT 1 FROM messages JOIN tasks ON tasks.id = messages.task_id
         WHERE messages.runs_used >= ? AND messages.created_at >= ? AND tasks.bot_id = ?
           AND messages.line_json IS NULL LIMIT 1`,
      )
      .get(runs, since, botId) !== undefined,
});

/** Keeps when the runs of a task about to be deleted started, so deleting it gives none back. */
export function keepDeletedRuns(db: DatabaseSync, taskId: string, at: number): void {
  db.prepare("DELETE FROM deleted_runs WHERE started_at < ?").run(at - KEPT_MS);
  db.prepare(
    `INSERT INTO deleted_runs (bot_id, started_at)
     SELECT tasks.bot_id, turns.started_at FROM turns JOIN tasks ON tasks.id = turns.task_id
       JOIN messages ON messages.id = turns.message_id
     WHERE turns.task_id = ? AND turns.started_at >= ? AND turns.status <> 'queued' AND ${COUNTS}`,
  ).run(taskId, at - KEPT_MS);
}

/** Whether the bot has no run left today: always false with no limit. */
const usedUp = (state: StateView, bot: BotRow, at: number): boolean =>
  bot.runsADay !== null && state.runsBetween(bot.id, dayOf(at)) >= bot.runsADay;

const runs = (bot: BotRow): string => `${bot.runsADay} ${bot.runsADay === 1 ? "run" : "runs"}`;

const REFUSED_OTHER = (bot: BotRow): string =>
  `${bot.name} has used its ${runs(bot)} for today. Nothing was sent.`;
const REFUSED_OWN = (bot: BotRow): string =>
  `You have used your ${runs(bot)} for today. Nothing was started.`;

/**
 * Why a task a bot's tool starts of `bot` is refused for the limit, in words the bot that asked
 * reads; undefined when it may start. `fromBot`: another bot asks. `persons`: it is a person's own
 * request, handed on, which always runs.
 */
export function startPastLimit(
  state: StateView,
  bot: BotRow,
  at: number,
  start: { fromBot: boolean; persons: boolean },
): string | undefined {
  if (start.persons || !usedUp(state, bot, at)) return undefined;
  return start.fromBot ? REFUSED_OTHER(bot) : REFUSED_OWN(bot);
}

/**
 * Why a routine's run that came due is skipped for its bot's limit, and the line its bot's main
 * chat gets in the same commit; undefined when it may run. A one-time routine a person asked for is
 * their own message at a set time, so it always runs.
 */
export function routinePastLimit(
  state: StateView,
  checkIn: CheckIn,
  at: number,
  newId: () => string,
): { reason: string; lines: NewEvent[] } | undefined {
  const bot = state.bot(checkIn.botId);
  if (bot === undefined || !usedUp(state, bot, at)) return undefined;
  const once = checkIn.schedule.kind === "once";
  if (once && state.checkInAskedFor(checkIn.id)) return undefined;
  return {
    reason: `Its bot had used its ${runs(bot)} for the day.`,
    lines: runsUsedLine(state, bot, at, newId, once ? checkIn : undefined),
  };
}

/**
 * Whether the turn began with a person's own message: sent from an app, or handed on whole to a
 * task of the bot's own (`start_task`, whose decider holds that to a person's request). A routine's
 * run, another bot's message and an answer that came back did not.
 */
export function personBegan(state: StateView, turn: Turn | undefined): boolean {
  if (turn === undefined) return false;
  if (state.sentByClient(turn.messageId)) return true;
  const from = state.handoffTo(turn.id);
  return from?.tool === "start_task" && (from.replyBack || from.taskOnly);
}

/**
 * The line in the bot's main chat that says its runs are used, the first time that stops something
 * in a day, and once more when a limit raised since is used too. A one-time routine skipped there
 * (`once`) has no other run, so each has a line of its own that names it, apart from the day's, as
 * at the weekly limit: it keeps `ROUTINE_SKIPPED_LINE` as its line, which no app is sent.
 * `runsUsed` tells an app what the line is; `line` stays empty, since an app from before hides a
 * kind it doesn't know.
 */
export function runsUsedLine(
  state: StateView,
  bot: BotRow,
  at: number,
  newId: () => string,
  once?: CheckIn,
): NewEvent[] {
  const main = state.mainTask(bot.id);
  if (bot.runsADay === null || main === undefined) return [];
  if (!once && state.runsUsedTold(bot.id, bot.runsADay, dayOf(at).from)) return [];
  const payload = {
    messageId: newId(),
    role: "system",
    status: "whole",
    ordinal: (state.messages(main.id).at(-1)?.ordinal ?? 0) + 1,
    text: once
      ? `${bot.name} reached its daily run limit, so ${once.name} didn't run.`
      : `${bot.name} has used its ${runs(bot)} for today. ` +
        "Routines and other bots can start it again tomorrow.",
    runsUsed: bot.runsADay,
    ...(once && {
      routineSkipped: { kind: ROUTINE_SKIPPED_LINE, checkInId: once.id, name: once.name },
    }),
  };
  return [{ kind: "message.sent", taskId: main.id, payload }];
}

/** The engine's own: not in the scope table, so no client can send it. */
export const RUN_LIMIT_DECIDERS: Record<string, Decider> = {
  /**
   * A start of the bot `botId` was refused in the words `refused`: when those are the limit's, its
   * chat says so, unless it does already. A refusal writes no event of its own, so this comes after
   * it. Refused when there is nothing to say.
   */
  "bot.runs-used.tell"(state, command, newId) {
    const { botId, refused } = command.payload;
    const bot = typeof botId === "string" ? state.bot(botId) : undefined;
    const ours =
      bot !== undefined &&
      bot.runsADay !== null &&
      (refused === REFUSED_OTHER(bot) || refused === REFUSED_OWN(bot));
    const events = ours ? runsUsedLine(state, bot, command.at, newId) : [];
    return events.length === 0 ? { refused: "Nothing to tell." } : { events, effects: [] };
  },
};

export const RUN_LIMIT_READERS: Record<string, Reader> = {
  /** The bot's limit, its runs today and when they start again: worked out as it is asked. */
  "bot.runs"(db, payload) {
    const { botId, now = Date.now() } = payload;
    if (typeof botId !== "string" || typeof now !== "number") return { refused: "Bad read." };
    const row = db.prepare("SELECT runs_a_day FROM bots WHERE id = ?").get(botId);
    if (row === undefined) return { refused: "That bot does not exist." };
    const day = dayOf(now);
    const value: BotRuns = {
      runsADay: row.runs_a_day === null ? null : Number(row.runs_a_day),
      used: runLimitView(db).runsBetween(botId, day),
      resetsAt: day.to,
    };
    return { value };
  },
};
