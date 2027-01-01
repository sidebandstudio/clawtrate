// How many tokens a bot may use in a week, and what happens at that number (#4659). With Pause,
// the check is where work is accepted: a person's new message is refused, a routine is skipped and
// another bot's request is refused. What was accepted before runs to its end: a run going, a
// message already waiting, a retry, a reply that comes back, a run put back after a restart. With
// Warn, nothing is refused; the bot's main chat is told, once a week.
//
// The tokens are counted from `run_use` each time something would start: what the runs of the bot
// as it is now used, those that ended this week. There is no counter and nothing resets on Monday.
// A run says what it used only as it ends, so a limit can be passed by the runs already going.
import type { DatabaseSync } from "node:sqlite";
import type { BotRow } from "../bots/record.ts";
import type { CheckIn } from "../checkins/state.ts";
import { nextRun } from "../checkins/schedule.ts";
import { readMeta, USAGE_COUNTED_FROM } from "../schema.ts";
import {
  WEEK_TOKENS_MAX,
  WEEK_TOKENS_MIN,
  AGENT_NAMES,
  WEEK_SKIPPED,
  type BotAgent,
  type BotWeek,
  type Message,
  type WeekLimit,
  type WeekLimitAsked,
  type WeekLimitRefused,
} from "../wire/frames.ts";
import type { Command, Decision, NewEvent, Payload, Reader, StateView } from "../types.ts";
import type { RunUsed } from "./usage.ts";
import { ownZone } from "../situation.ts";

const HOUR = 60 * 60 * 1000;

/** A bot's weekly limit as its row keeps it. `until`: for one week only, when it ends. */
export interface KeptWeekLimit {
  tokens: number;
  pause: boolean;
  until: number | null;
}

/** The agents whose programs say what a run used in tokens: a limit holds only on these. */
const COUNTS_TOKENS: readonly BotAgent[] = ["claude", "codex"];
export const countsTokens = (agent: string): boolean =>
  (COUNTS_TOKENS as readonly string[]).includes(agent);

/** Why a weekly limit is refused for a bot on an agent whose program doesn't say what it used. */
export const WEEK_LIMIT_NOT_HELD = (agent: string): string =>
  `${AGENT_NAMES[agent as BotAgent] ?? "This agent"} doesn't say how many tokens a run used, ` +
  "so a weekly limit can't be held there. Use the daily run limit instead.";

export const isWeekLimitAsked = (value: unknown): value is WeekLimitAsked => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { tokens, pause, once, ...rest } = value as Record<string, unknown>;
  return (
    Object.keys(rest).length === 0 &&
    Number.isSafeInteger(tokens) &&
    (tokens as number) >= WEEK_TOKENS_MIN &&
    (tokens as number) <= WEEK_TOKENS_MAX &&
    typeof pause === "boolean" &&
    typeof once === "boolean"
  );
};

/** The week that holds `at` in `timeZone`: from its Monday's midnight up to the next one. */
export function weekOf(at: number, timeZone = ownZone()): { from: number; to: number } {
  const monday = { kind: "cron", expression: "0 0 * * 1", timeZone } as const;
  // A week is at most 169 hours, so one starts in the 170 before `at`.
  let from = nextRun(monday, at - 170 * HOUR)!;
  let to = nextRun(monday, from)!;
  while (to <= at) [from, to] = [to, nextRun(monday, to)!];
  return { from, to };
}

/** Why a one-week limit isn't put back once its week is over: it would hold for a new one. */
export const WEEK_OVER = { refused: "That limit was for one week only, and that week is over." };

/** What `bot.update` asks for, as the row keeps it: a one-week limit ends with the week of `at`. */
export const weekLimitKept = (asked: WeekLimitAsked | null, at: number): KeptWeekLimit | null =>
  asked === null
    ? null
    : { tokens: asked.tokens, pause: asked.pause, until: asked.once ? weekOf(at).to : null };

/** The limit as the shell shows it: what is kept, and whether its agent can be held to it. */
export const shownWeekLimit = (row: BotRow): WeekLimit | null =>
  row.weekLimit === null
    ? null
    : {
        tokens: row.weekLimit.tokens,
        pause: row.weekLimit.pause,
        ...(row.weekLimit.until !== null && { until: row.weekLimit.until }),
        held: countsTokens(row.agent),
      };

/** The limit that holds at `at`: none past a one-week limit's end, or on an agent that can't be held. */
export function holding(bot: BotRow, at: number): KeptWeekLimit | undefined {
  const limit = bot.weekLimit;
  if (limit === null || !countsTokens(bot.agent)) return undefined;
  return limit.until !== null && at >= limit.until ? undefined : limit;
}

/** What the runs of a bot that ended in a week used, and how many said nothing or only part. */
export interface WeekUse {
  tokens: number;
  runs: number;
  counted: number;
  partly: number;
  /** Runs that gave no tokens: they said nothing, or only a cost. */
  untold: number;
}

const WEEK_USE = `SELECT COUNT(*) AS runs, COALESCE(SUM(reported), 0) AS counted,
    COALESCE(SUM(part), 0) AS partly,
    COALESCE(SUM(COALESCE(tokens_read, tokens_reread, tokens_written) IS NULL), 0) AS untold,
    COALESCE(SUM(COALESCE(tokens_read, 0)
      + COALESCE(tokens_reread, 0) + COALESCE(tokens_written, 0)), 0) AS tokens
  FROM run_use WHERE bot_id = :bot AND ended_at >= :from AND ended_at < :to`;

export interface WeekLimitView {
  /** What the runs of the bot `botId` that ended from `from` up to `to` used, by `run_use_by_bot`. */
  weekUse(botId: string, week: { from: number; to: number }): WeekUse;
}

const weekUse = (db: DatabaseSync, botId: string, { from, to }: { from: number; to: number }) => {
  const row = db.prepare(WEEK_USE).get({ bot: botId, from, to })!;
  return {
    tokens: Number(row.tokens),
    runs: Number(row.runs),
    counted: Number(row.counted),
    partly: Number(row.partly),
    untold: Number(row.untold),
  };
};

export const weekLimitView = (db: DatabaseSync): WeekLimitView => ({
  weekUse: (botId, week) => weekUse(db, botId, week),
});

/** Each bot with when its last counted run ended, left out when none did. */
export function withLastUse<T extends { id: string }>(
  db: DatabaseSync,
  bots: T[],
): (T & { usedAt?: number })[] {
  const last = db.prepare("SELECT MAX(ended_at) AS at FROM run_use WHERE bot_id = ?");
  return bots.map((bot) => {
    const at = last.get(bot.id)?.at;
    return at == null ? bot : { ...bot, usedAt: Number(at) };
  });
}

export const tokensText = (tokens: number): string => tokens.toLocaleString("en-US");

/** The words of a reached limit, as a refusal and its chat line say them. */
export const reachedText = (bot: Pick<BotRow, "name">, tokens: number): string =>
  `${bot.name} has used its ${tokensText(tokens)} tokens this week. New work can start on Monday.`;

/** Said after the limit's words to someone who may not change it. */
export const ONLY_MANAGERS = "Only an Owner or a Manager can change its limit.";

/** The limit that stops new work of the bot at `at`: undefined with none, with Warn, or below it. */
export function pausedBy(state: StateView, bot: BotRow, at: number): KeptWeekLimit | undefined {
  const limit = holding(bot, at);
  if (limit === undefined || !limit.pause) return undefined;
  return state.weekUse(bot.id, weekOf(at)).tokens >= limit.tokens ? limit : undefined;
}

/** Whether the command's sender may change the bot's settings: an Owner's or a Manager's. */
const mayManage = (command: Command): boolean =>
  command.from === undefined || command.from.allowed !== "operate";

/**
 * Why a person's new work for `bot` is refused for its weekly limit, with what the app's box needs;
 * undefined when it may start. `pastWeekLimit` lets one through, sent by someone who may change the
 * bot's settings: it counts as any run does. Checked last, so a refusal for another reason says that
 * one.
 */
export function personPastWeek(
  state: StateView,
  bot: BotRow,
  command: Command,
): Extract<Decision, { refused: string }> | undefined {
  const limit = pausedBy(state, bot, command.at);
  if (limit === undefined) return undefined;
  const mayChange = mayManage(command);
  if (mayChange && command.payload.pastWeekLimit === true) return undefined;
  const words = reachedText(bot, limit.tokens);
  const detail: WeekLimitRefused = {
    botId: bot.id,
    botName: bot.name,
    tokens: limit.tokens,
    resetsAt: weekOf(command.at).to,
    mayChange,
  };
  return {
    refused: mayChange ? words : `${words} ${ONLY_MANAGERS}`,
    refusedKind: "week-limit",
    refusedDetail: detail as unknown as Payload,
  };
}

/**
 * Why a task a bot's tool starts of `bot`, or a message it sends to a task of its own, is refused
 * for the weekly limit, in words the bot that asked reads; undefined when it may. `persons`: a
 * person's own request, handed on, which was accepted with that person's message.
 */
export function startPastWeek(
  state: StateView,
  bot: BotRow,
  at: number,
  start: { fromBot: boolean; persons: boolean },
): string | undefined {
  const limit = start.persons ? undefined : pausedBy(state, bot, at);
  if (limit === undefined) return undefined;
  const tokens = tokensText(limit.tokens);
  return start.fromBot
    ? `${bot.name} has used its ${tokens} tokens this week. Nothing was sent.`
    : `You have used your ${tokens} tokens this week. Nothing was started.`;
}

type WeekLine = NonNullable<Message["weekLine"]>;

/** Whether what was said `at`, of the limit `tokens`, still holds: this week, of that number or more. */
const saidOf = (at: number | null, tokens: number | null, limit: KeptWeekLimit, from: number) =>
  at !== null && at >= from && (tokens ?? 0) >= limit.tokens;

/** A line in the bot's main chat about its weekly limit, sent apart from `line`. */
const weekLineSent = (
  newId: () => string,
  taskId: string,
  ordinal: number,
  text: string,
  weekLine: WeekLine,
): NewEvent => ({
  kind: "message.sent",
  taskId,
  payload: { messageId: newId(), role: "system", status: "whole", ordinal, text, weekLine },
});

/**
 * Why a routine's run that came due is skipped for its bot's weekly limit, and the line its bot's
 * main chat gets in the same commit; undefined when it may run. A one-time routine has no other
 * run, so each has its line: its time comes once, so it is never said twice. For the repeating
 * ones the first skip says it, once a week and once more when a limit raised since is reached too.
 */
export function routinePastWeek(
  state: StateView,
  checkIn: CheckIn,
  at: number,
  newId: () => string,
): { reason: string; lines: NewEvent[] } | undefined {
  const bot = state.bot(checkIn.botId);
  const limit = bot && pausedBy(state, bot, at);
  if (bot === undefined || limit === undefined) return undefined;
  const reason = WEEK_SKIPPED;
  const main = state.mainTask(bot.id);
  const once = checkIn.schedule.kind === "once";
  const { skippedAt, skippedTokens } = bot.weekTold;
  if (main === undefined || (!once && saidOf(skippedAt, skippedTokens, limit, weekOf(at).from)))
    return { reason, lines: [] };
  const ordinal = (state.messages(main.id).at(-1)?.ordinal ?? 0) + 1;
  const text = `${bot.name} reached its weekly limit, so ${checkIn.name} didn't run.`;
  const line: WeekLine = {
    kind: "week-routine-skipped",
    botId: bot.id,
    tokens: limit.tokens,
    checkInId: checkIn.id,
    name: checkIn.name,
    once,
  };
  return { reason, lines: [weekLineSent(newId, main.id, ordinal, text, line)] };
}

/** Tokens a run's end says it used; none for a run that said nothing of tokens. */
const tokensOf = (used: unknown): number => {
  const tokens = (used as RunUsed | undefined)?.count?.tokens;
  return tokens === undefined ? 0 : tokens.read + tokens.reread + tokens.written;
};

/**
 * The lines the runs that `events` end write in their bots' main chats, in the same commit: that
 * the bot reached its weekly limit, once a week and once more when a limit raised since is reached
 * too; and that a run of it said nothing of what it used, once a week. Only for a bot whose limit
 * holds. A run's end is counted with those that ended before it this week.
 */
export function weekLines(
  state: StateView,
  events: readonly NewEvent[],
  at: number,
  newId: () => string,
): NewEvent[] {
  const ended = new Map<string, { tokens: number; uncounted: boolean }>();
  for (const event of events) {
    if (event.kind !== "turn.ended") continue;
    const turn = state.turn(String(event.payload.turnId));
    const botId = turn && state.task(turn.taskId)?.botId;
    if (turn === undefined || botId === undefined) continue;
    const said = (event.payload.used as RunUsed | undefined)?.count !== undefined;
    const { failureKind } = event.payload;
    // As `keepRunUse` keeps it: a run given to its program that said nothing, a restart's aside.
    // One the plan's own limit or a busy program ended before it did anything used nothing.
    const uncounted =
      !said &&
      state.given(turn.messageId) &&
      failureKind !== "engine-restarted" &&
      !((failureKind === "usage-limit" || failureKind === "busy") && !state.didAnything(turn.id));
    const sum = ended.get(botId) ?? { tokens: 0, uncounted: false };
    ended.set(botId, {
      tokens: sum.tokens + tokensOf(event.payload.used),
      uncounted: sum.uncounted || uncounted,
    });
  }
  const lines: NewEvent[] = [];
  for (const [botId, run] of ended) {
    const bot = state.bot(botId);
    const main = state.mainTask(botId);
    const limit = bot && holding(bot, at);
    if (bot === undefined || main === undefined || limit === undefined) continue;
    const week = weekOf(at);
    const said: WeekLine[] = [];
    const told = bot.weekTold;
    const used = state.weekUse(botId, week).tokens + run.tokens;
    if (used >= limit.tokens && !saidOf(told.at, told.tokens, limit, week.from)) {
      said.push({ kind: "week-limit-reached", botId, tokens: limit.tokens, pause: limit.pause });
    }
    if (run.uncounted && !(told.uncountedAt !== null && told.uncountedAt >= week.from)) {
      said.push({ kind: "week-uncounted", botId });
    }
    // After every message the same commit writes in that chat.
    let ordinal = (state.messages(main.id).at(-1)?.ordinal ?? 0) + 1;
    for (const event of [...events, ...lines]) {
      const placed = event.payload.ordinal;
      if (event.taskId === main.id && typeof placed === "number" && placed >= ordinal)
        ordinal = placed + 1;
    }
    for (const weekLine of said) {
      const text =
        weekLine.kind === "week-uncounted"
          ? `Clawtrate couldn't count one of ${bot.name}'s runs, so its weekly limit may be ` +
            "reached later than it should."
          : limit.pause
            ? reachedText(bot, limit.tokens)
            : `${bot.name} has used its ${tokensText(limit.tokens)} tokens this week. It can go ` +
              "on: this is only a warning.";
      lines.push(weekLineSent(newId, main.id, ordinal, text, weekLine));
      ordinal += 1;
    }
  }
  return lines;
}

/** Keeps that a bot's main chat was told of its weekly limit, from the line's `message.sent`. */
export function keepWeekTold(db: DatabaseSync, line: WeekLine, at: number): void {
  if (line.kind === "week-uncounted") {
    db.prepare("UPDATE bots SET week_uncounted_at = ? WHERE id = ?").run(at, line.botId);
    return;
  }
  if (line.kind === "week-routine-skipped") {
    // A one-time routine's is its own: a repeating one's is still to say.
    if (!line.once)
      db.prepare("UPDATE bots SET week_skipped_at = ?, week_skipped_tokens = ? WHERE id = ?").run(
        at,
        line.tokens,
        line.botId,
      );
    return;
  }
  db.prepare("UPDATE bots SET week_told_at = ?, week_told_tokens = ? WHERE id = ?").run(
    at,
    line.tokens,
    line.botId,
  );
}

export const WEEK_LIMIT_READERS: Record<string, Reader> = {
  /** The bot's weekly limit, what its runs used this week and when the next starts. */
  "bot.week"(db, payload) {
    const { botId, now = Date.now() } = payload;
    if (typeof botId !== "string" || typeof now !== "number" || !Number.isFinite(now))
      return { refused: "Bad read." };
    const row = db
      .prepare("SELECT agent, week_tokens, week_pause, week_until FROM bots WHERE id = ?")
      .get(botId);
    if (row === undefined) return { refused: "That bot does not exist." };
    const week = weekOf(now);
    const use = weekUse(db, botId, week);
    const reports = countsTokens(String(row.agent));
    const until = row.week_until == null ? null : Number(row.week_until);
    const limit: WeekLimit | null =
      row.week_tokens == null || (until !== null && now >= until)
        ? null
        : {
            tokens: Number(row.week_tokens),
            pause: row.week_pause !== 0,
            ...(until !== null && { until }),
            held: reports,
          };
    const going = db
      .prepare(
        `SELECT COUNT(*) AS going FROM turns JOIN tasks ON tasks.id = turns.task_id
         WHERE turns.status = 'running' AND tasks.bot_id = ?`,
      )
      .get(botId);
    const from = Number(readMeta(db, USAGE_COUNTED_FROM));
    const value: BotWeek = {
      limit,
      used: use.tokens,
      reached: limit !== null && use.tokens >= limit.tokens,
      counted: use.counted,
      unreported: use.runs - use.counted,
      partly: use.partly,
      going: Number(going?.going),
      from: week.from,
      resetsAt: week.to,
      countedFrom: Number.isFinite(from) && from > week.from ? from : null,
      reports,
    };
    return { value };
  },
};
