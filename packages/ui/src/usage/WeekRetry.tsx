// A message to go again at its plan's reset, for a bot paused at its weekly limit (#6472). Before
// and while it waits: that the pause outlasts that reset, with Change limit for who may. After it
// was stopped by it: whether the pause still holds. Both from the engine's own count of the week.
import type { Bot, Run } from "@clawtrate/core";
import { useLayoutEffect, type ReactNode, type RefObject } from "react";
import { canChangeBots } from "../bots/line-words.ts";
import { untilWords } from "../bots/runs-on-words.ts";
import { useClawtrateState } from "../bridge.tsx";
import { limitKey, tellReached } from "./limit-told.ts";
import { useBotWeeks, useWeekLimit } from "./WeekLimit.tsx";
import { pausedPast, refusalOver, WEEK_LIMIT_WORDS as W } from "./week-limit-words.ts";

const NONE: readonly Bot[] = [];

/**
 * What to say of the bot `botId`, whose message can go again at `at` or waits to; `at` null where
 * none can. `words` is null while its limit isn't known to stop it, and `button` is Change limit,
 * for who may. `after` holds the dialog, and the notice of a change just made here.
 */
export function useWeekOutlasts({
  botId,
  at,
  now,
  announce,
  fallbackFocus,
}: {
  botId: string;
  at: number | null;
  now: number;
  announce: (text: string) => void;
  /** Where the keyboard goes when the words go with their button. */
  fallbackFocus: RefObject<HTMLElement | null>;
}): { words: string | null; button: ReactNode; after: ReactNode } {
  const { bots, connection } = useClawtrateState();
  const change = useWeekLimit(announce, fallbackFocus);
  const bot = bots.find((each) => each.id === botId);
  const weeks = useBotWeeks(at !== null && bot?.weekLimit?.pause ? [bot] : NONE, at !== null);
  const until = bot && at !== null ? pausedPast(bot, weeks.get(botId) ?? null, at, now) : null;
  const held = bot !== undefined && at !== null && until !== null;
  const may = canChangeBots(connection);
  // It says what the note over the message box would (WeekLimitNote.tsx), which then needn't.
  const said = held && bot.weekLimit ? limitKey(connection.gatewayId, bot.id, bot.weekLimit) : null;
  useLayoutEffect(() => {
    if (said !== null && until !== null) tellReached(said, until);
  }, [said, until]);
  return {
    words: held
      ? `${W.outlasts(bot.name, until, untilWords(at, now))}${may ? "" : ` ${W.managers}`}`
      : null,
    button: held && may && (
      <button
        type="button"
        className="button"
        data-size="sm"
        data-variant="primary"
        onClick={() => change.open(botId)}
      >
        {W.change}
      </button>
    ),
    after: (
      <>
        {!held && change.notice && <div className="week-changed">{change.notice}</div>}
        {change.dialog}
      </>
    ),
  };
}

/**
 * Whether the weekly limit that stopped a message at its plan's reset holds its bot still, for the
 * card to offer what gets past it, or else Try again. Until the week is read, by what was recorded.
 */
export function WeekStopped({
  bot,
  week: stopped,
  now,
  children,
}: {
  bot: Bot;
  week: NonNullable<NonNullable<Run["atReset"]>["week"]>;
  now: number;
  children: (holds: boolean) => ReactNode;
}) {
  const week = useBotWeeks([bot], true).get(bot.id);
  // A later week's pause didn't stop it: its card would give a day that has passed.
  const holds =
    now < stopped.resetsAt &&
    (week
      ? pausedPast(bot, week, now, now) !== null
      : !refusalOver(stopped, bot.weekLimit, undefined, now));
  return children(holds);
}
