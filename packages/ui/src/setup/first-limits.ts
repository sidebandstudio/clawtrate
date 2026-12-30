import { limitName, type ProviderLimits } from "@clawtrate/core";
import { fullDate } from "../format.ts";
import { LIMIT_STALE_MS, limitNoteWords } from "../usage/words.ts";

/** Welcome shows the default sign-in. A model's own allowance says nothing about the whole plan. */
export function firstLimits(limits?: ProviderLimits) {
  if (limits?.status !== "ok") return [];
  return limits.providers.flatMap(({ provider, displayName, account, windows, error }) => {
    if (error || account !== `${provider}:${provider}`) return [];
    return windows.flatMap((window) => {
      const { usedPercent, resetAt, readAt } = window;
      const name = limitName(window.label).word;
      if (
        usedPercent < 100 ||
        readAt === undefined ||
        !name ||
        !/^(?:daily|weekly|monthly|\d+-(?:minute|hour|day))$/iu.test(name)
      )
        return [];
      const until = Math.min(resetAt ?? Infinity, readAt + LIMIT_STALE_MS);
      const reset = resetAt === null ? null : fullDate(resetAt);
      return [
        { account, provider, until, words: limitNoteWords(displayName, window, null, reset, true) },
      ];
    });
  });
}
