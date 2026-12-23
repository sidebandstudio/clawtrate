// The words of a bot's daily run limit, for any screen: plain text, no React and no DOM, so the
// phone takes them too.
import { MAX_RUNS_A_DAY, type BotRuns } from "@clawtrate/core";
import { clockTime } from "../format.ts";

export const RUN_LIMIT_LABEL = "Daily run limit";
export const RUNS_A_DAY_LABEL = "Runs a day";
/** The limit a bot gets when a person first turns it on. */
export const FIRST_RUN_LIMIT = 20;
export const CHANGE_LIMIT = "Change limit";
/** Under a one-time routine whose time came at the limit, until it has run. */
export const RUN_LIMIT_DIDNT_RUN = "Didn't run: its bot had reached its daily run limit.";

export const runLimitLine = (name: string, on: boolean): string =>
  on
    ? "At the limit, its routines are skipped and other bots can't message it."
    : `${name} runs as often as its routines and other bots ask.`;

export const runLimitNote = (name: string): string =>
  "Your own messages always run, and count. A run that has started is never cut short. " +
  `At the limit, ${name} can't start tasks of its own either.`;

export const RUNS_A_DAY_REFUSED = `Use a whole number from 1 to ${MAX_RUNS_A_DAY.toLocaleString("en-US")}.`;

/** When the engine's next day starts, on this device's own clock. */
function startsAgain(at: number): string {
  const time = new Date(at);
  const midnight = time.getHours() === 0 && time.getMinutes() === 0;
  return `Starts again at ${midnight ? "midnight" : clockTime(at)}.`;
}

/** Today's runs beside the limit `limit`; `full` once none is left. */
export function runsUsedWords(
  { used, resetsAt }: Pick<BotRuns, "used" | "resetsAt">,
  limit: number,
): { text: string; full: boolean } {
  const over = used - limit;
  const count =
    over > 0
      ? `${used} used today, ${over} over the limit.`
      : over === 0 && limit > 1
        ? `All ${limit} used today.`
        : `${used} of ${limit} used today.`;
  return { text: `${count} ${startsAgain(resetsAt)}`, full: over >= 0 };
}
