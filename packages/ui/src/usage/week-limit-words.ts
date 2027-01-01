// The words of a bot's weekly limit in tokens (#4659), for any screen: plain text and rules, no
// React and no DOM, so the phone takes them too.
import {
  isWeekTokens,
  WEEK_TOKENS_MAX,
  WEEK_TOKENS_MIN,
  type Bot,
  type BotWeek,
  type UsageHistory,
  type WeekLimit,
  type WeekLimitAsked,
  type WeekLimitRefused,
} from "@clawtrate/core";
import { clockTime } from "../format.ts";
import { fullCount, shortCount } from "../settings/usage-chart.ts";

export const WEEK_LIMIT_WORDS = {
  set: "Set limit",
  edit: "Edit limit",
  paused: "Paused",
  remove: "Remove limit",
  save: "Save changes",
  cancel: "Cancel",
  weekly: "Weekly limit",
  title: (bot: string) => `Limit ${bot}`,
  week: "Current week",
  /** What the week and the limit count, whichever subscription Usage shows. */
  across: "across all its subscriptions",
  field: "Tokens a week",
  atLimit: "At the limit",
  pause: "Pause new work",
  warn: "Warn me",
  warnOnly: "Warn only",
  duration: "Duration",
  every: "Every week",
  once: "This week only",
  change: "Change limit",
  sendOnce: "Send once anyway",
  runOnce: "Run once anyway",
  skipped: "Skipped at its weekly limit",
  didntRun: "Didn't run: its bot had reached its weekly limit.",
  /** Who can, to anyone who can't. */
  managers: "Only an Owner or a Manager can change a bot's limit.",
  replaces: "This replaces its weekly limit.",
  finish: "Runs that have already started, or are waiting, still finish.",
  pausesNow: "New work will pause immediately.",
  pausedAlready: "New work is paused.",
  dailyLimit: "daily run limit",
  changed: "Its limit was changed since.",
  /** In place of Undo's work, once the week of a limit for this week only is over. */
  weekOver: "That limit was for one week only, and that week is over.",
  /** Before a message goes again at its plan's reset, `at`, with the pause still on then. */
  outlasts: (bot: string, until: number, at: string): string =>
    `${bot} has reached its weekly limit ${WEEK_LIMIT_WORDS.across} and is paused until ${weekEnds(until)}, so it can't try again at ${at} unless that limit changes.`,
  /** Why one didn't, for as long as the pause lasts; `hadReached` once it is over. */
  reached: (bot: string, tokens: number, until: number): string =>
    `${bot} has used its ${fullCount(tokens)} tokens this week ${WEEK_LIMIT_WORDS.across}. New work can start on ${weekEnds(until)}.`,
  hadReached: (bot: string) => `${bot} had reached its weekly limit`,
} as const;

/** A limit as a person would set it again; null for none. */
export const askedOf = (limit: WeekLimit | null): WeekLimitAsked | null =>
  limit && { tokens: limit.tokens, pause: limit.pause, once: limit.until !== undefined };

export const sameLimit = (a: WeekLimitAsked | null, b: WeekLimitAsked | null) =>
  a === b ||
  (a !== null && b !== null && a.tokens === b.tokens && a.pause === b.pause && a.once === b.once);

/** The same limit as the engine keeps it: one week's is another once set again in the next. */
export const sameKeptLimit = (a: WeekLimit | null, b: WeekLimit | null) =>
  sameLimit(askedOf(a), askedOf(b)) && a?.until === b?.until;

/** Where no number is set or typed yet. */
const choose = (name: string) =>
  `Choose how many tokens ${name} can use in a week ${WEEK_LIMIT_WORDS.across}.`;

export const TOKENS_REFUSED = `Use a whole number from ${fullCount(WEEK_TOKENS_MIN)} to ${fullCount(WEEK_TOKENS_MAX)}.`;

/**
 * The tokens typed; null for anything the engine refuses. Commas count wherever they are: a digit
 * added to "5,000,000" or taken from it leaves them in the wrong places.
 */
export function tokensTyped(text: string): number | null {
  const typed = text.trim();
  if (!/^\d[\d,]*$/.test(typed)) return null;
  const tokens = Number(typed.replaceAll(",", ""));
  return isWeekTokens(tokens) ? tokens : null;
}

/** When a week ends, on this device's own clock: "Mon, Dec 28, 12:00 AM". */
export const weekEnds = (at: number): string =>
  `${new Date(at).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}, ${clockTime(at)}`;

/**
 * The limit a bot is held to now: none past a one-week limit's end. The engine's own week says it
 * where it has been read, else this device's clock.
 */
export function limitNow(
  bot: Pick<Bot, "weekLimit">,
  week: Pick<BotWeek, "from"> | null,
  now: number,
): WeekLimit | null {
  const limit = bot.weekLimit ?? null;
  return limit?.until !== undefined && limit.until <= (week?.from ?? now) ? null : limit;
}

/** Whether what was counted is at or past `tokens`. */
const past = (week: Pick<BotWeek, "used"> | null, tokens: number) =>
  week !== null && week.used >= tokens;

/** Whether the bot's new work is held for its limit. */
export const pausedNow = (limit: WeekLimit | null, week: Pick<BotWeek, "used"> | null): boolean =>
  limit !== null && limit.held && limit.pause && past(week, limit.tokens);

/**
 * When the pause the bot is in at its weekly limit ends, where that is after `at`. Null for a bot
 * that isn't paused, one whose week turns by then, and while its week isn't known.
 */
export function pausedPast(
  bot: Pick<Bot, "weekLimit">,
  week: BotWeek | null,
  at: number,
  now: number,
): number | null {
  if (week === null || now >= week.resetsAt || week.resetsAt <= at) return null;
  return pausedNow(limitNow(bot, week, now), week) ? week.resetsAt : null;
}

/**
 * Whether a refusal at a weekly limit no longer stands: the week turned, or the limit was raised,
 * removed or set to warn since. `limit` is the bot's as the list has it now, and `first` as it had
 * it (as JSON) when the refusal came, which may be a moment behind the refusal.
 */
export function refusalOver(
  refused: Pick<WeekLimitRefused, "tokens" | "resetsAt">,
  limit: WeekLimit | null | undefined,
  first: string | undefined,
  now: number,
): boolean {
  if (now >= refused.resetsAt) return true;
  if (limit === undefined || JSON.stringify(limit) === first) return false;
  return limit === null || !limit.pause || !limit.held || limit.tokens > refused.tokens;
}

/**
 * What a task says once its bot has reached its weekly limit: that its new work is paused, and until
 * when, or that it can go on, as the engine's line in its main chat says. Null below the limit, once
 * the week has turned, and where the limit isn't held or the week isn't known.
 */
export function limitReachedNote(
  bot: Pick<Bot, "name" | "weekLimit">,
  week: BotWeek | null,
  now: number,
): string | null {
  const limit = limitNow(bot, week, now);
  if (limit === null || !limit.held || week === null) return null;
  if (now >= week.resetsAt || !past(week, limit.tokens)) return null;
  const then = limit.pause
    ? `New work is paused until ${weekEnds(week.resetsAt)}.`
    : "It can go on: this is only a warning.";
  return `${bot.name} has used its ${fullCount(limit.tokens)} tokens this week ${WEEK_LIMIT_WORDS.across}. ${then}`;
}

/** Runs this week that couldn't be counted, whole or in part. */
const uncounted = (week: Pick<BotWeek, "unreported" | "partly">) => week.unreported + week.partly;
/** "At least " before what was used, whenever something couldn't be counted. */
const atLeast = (week: Pick<BotWeek, "unreported" | "partly">) =>
  uncounted(week) > 0 ? "At least " : "";

/** How many runs weren't counted: "2 runs weren't counted"; null for none. */
export function uncountedWords(week: Pick<BotWeek, "unreported" | "partly">): string | null {
  const runs = uncounted(week);
  if (runs === 0) return null;
  const were = runs === 1 ? "run wasn't" : "runs weren't";
  return `${fullCount(runs)} ${were} ${week.partly > 0 ? "fully " : ""}counted`;
}

/** Why a bot has no limit to set: its agent's program doesn't say what a run used. */
export const notReported = (agent: string): string =>
  `${agent} doesn't say how many tokens a run used, so a weekly limit can't be held there.`;

/** The limit's row on the bot's own page: its state, then what was used of how many. */
export function limitRow(name: string, limit: WeekLimit | null, week: BotWeek | null) {
  if (limit === null)
    return {
      title: "No weekly limit",
      line: choose(name),
      paused: false,
    };
  const paused = pausedNow(limit, week);
  const does = limit.pause ? WEEK_LIMIT_WORDS.pause : WEEK_LIMIT_WORDS.warnOnly;
  const tokens = shortCount(limit.tokens);
  return {
    title: paused
      ? "New work paused"
      : past(week, limit.tokens)
        ? "Limit reached"
        : limit.until !== undefined
          ? WEEK_LIMIT_WORDS.once
          : WEEK_LIMIT_WORDS.weekly,
    line: `${week ? `${atLeast(week)}${shortCount(week.used)} of ${tokens}` : `Up to ${tokens}`} tokens ${WEEK_LIMIT_WORDS.across} · ${does}`,
    paused,
  };
}

/** This week's row on the bot's own page. */
export const weekRow = (week: BotWeek) => ({
  line: [
    "Across all its subscriptions",
    `Resets ${weekEnds(week.resetsAt)}`,
    uncountedWords(week),
    week.countedFrom === null ? null : `Counted from ${weekEnds(week.countedFrom)}`,
  ]
    .filter((each) => each !== null)
    .join(" · "),
  value: `${atLeast(week)}${fullCount(week.used)} tokens`,
});

/**
 * What the dialog says of the number typed: what happens at it, and what is left this week.
 * `already`: it is the limit the bot has, unchanged, so a pause isn't still to come.
 */
export function limitReadout(
  name: string,
  tokens: number | null,
  pause: boolean,
  week: BotWeek | null,
  already = false,
) {
  const says =
    tokens === null
      ? { before: choose(name), tokens: null }
      : {
          before: pause ? `${name} can use up to ` : `Warn me when ${name} reaches `,
          tokens: `${fullCount(tokens)} tokens`,
        };
  if (week === null) return { says, used: null, state: null, now: false };
  const missed = uncountedWords(week);
  const reached = tokens !== null && past(week, tokens);
  const left = tokens === null ? null : fullCount(tokens - week.used);
  return {
    says,
    used: `${atLeast(week)}${shortCount(week.used)} used`,
    state: reached
      ? pause
        ? already
          ? WEEK_LIMIT_WORDS.pausedAlready
          : WEEK_LIMIT_WORDS.pausesNow
        : `${name} has already used this many this week.`
      : [
          left && `${missed ? "At most " : ""}${left} tokens left this week.`,
          missed && `${missed}.`,
        ]
          .filter(Boolean)
          .join(" ") || null,
    now: reached && pause,
  };
}

/** When the week ends, what a one-week limit does to a weekly one, and what still finishes. */
export function limitEnds(once: boolean, was: WeekLimit | null, week: BotWeek | null): string {
  return [
    week && `${once ? "Ends" : "Resets"} ${weekEnds(week.resetsAt)}.`,
    once && was !== null && was.until === undefined ? WEEK_LIMIT_WORDS.replaces : null,
    WEEK_LIMIT_WORDS.finish,
  ]
    .filter(Boolean)
    .join(" ");
}

/** What the notice after a change says. */
export const limitSaved = (name: string, limit: WeekLimit | null, week: BotWeek | null): string =>
  limit === null
    ? `${name}'s limit removed`
    : `${name} · ${
        pausedNow(limit, week)
          ? "New work paused"
          : limit.until === undefined
            ? "Weekly limit saved"
            : "Limited for this week"
      }`;

/**
 * What the bot used in the week before `week`, from the page's own history by the day. Null unless
 * its days begin where the engine's weeks do and all of that week was counted; `atLeast` when a run
 * in it said nothing, or only part, of what it used.
 */
export function lastWeek(
  history: UsageHistory | null,
  botId: string,
  week: BotWeek | null,
): { tokens: number; atLeast: boolean } | null {
  if (history === null || week === null) return null;
  const end = history.starts.indexOf(week.from);
  const first = end - 7;
  if (first < 0) return null;
  const known = Math.max(history.countedFrom ?? 0, history.cut ?? 0);
  if (known > history.starts[first]!) return null;
  let tokens = 0;
  let missed = 0;
  for (const row of history.rows) {
    if (row.botId !== botId || row.bucket < first || row.bucket >= end) continue;
    tokens += row.tokens.read + row.tokens.reread + row.tokens.written;
    missed += row.unreported + row.partly;
  }
  return { tokens, atLeast: missed > 0 };
}

export const lastWeekWords = (last: { tokens: number; atLeast: boolean }): string =>
  `Used last week: ${last.atLeast ? "at least " : ""}${fullCount(last.tokens)}`;
