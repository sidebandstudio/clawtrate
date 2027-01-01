// A bot's daily run limit and weekly limit raised or taken off from its chat (#9113), as entries of
// `setting-changes.ts`: it may use more of the person's plan then, so a card with the limit there is
// and the new one always asks first. Lowering one, or setting a first, goes at once
// (`run-settings.ts`).
import type { SettingEntry } from "../setting-changes.ts";
import type { StateView } from "../types.ts";
import { tokensText, type KeptWeekLimit } from "../turns/week-limit.ts";

const called = (state: StateView, of: string): string | undefined => state.bot(of)?.name;

const COMMON = {
  command: "bot.update",
  place: "the bot's settings",
  personsOnly: true,
  managers: true,
  access: () => "more",
} satisfies Partial<SettingEntry>;

export const LIMIT_SETTINGS: Readonly<Record<string, SettingEntry>> = {
  /** `of` is the bot, the value how many runs it may have in a day; null for no limit. */
  "run-limit": {
    ...COMMON,
    read: (state, of) => state.bot(of)?.runsADay,
    write: (of, value) => ({ botId: of, runsADay: value }),
    words(state, of, from, to) {
      const bot = called(state, of);
      if (bot === undefined || typeof from !== "number") return undefined;
      const undone = `${bot}'s daily run limit is ${from} again.`;
      if (to === null)
        return {
          said: () => `${bot} took off its daily run limit of ${from}.`,
          undone,
          card: `Take off ${bot}'s daily run limit of ${from}?`,
        };
      if (typeof to !== "number" || to <= from) return undefined;
      return {
        said: () => `${bot} raised its daily run limit from ${from} to ${to}.`,
        undone,
        card: `Raise ${bot}'s daily run limit from ${from} to ${to}?`,
      };
    },
  },
  /** `of` is the bot, the value its weekly limit as its row keeps it; null for none. */
  "week-limit": {
    ...COMMON,
    read: (state, of) => state.bot(of)?.weekLimit,
    write(of, value) {
      const limit = value as KeptWeekLimit | null;
      if (limit === null) return { botId: of, weekLimit: null };
      const { tokens, pause, until } = limit;
      return {
        botId: of,
        weekLimit: { tokens, pause, once: until !== null },
        ...(until !== null && { weekLimitUntil: until }),
      };
    },
    words(state, of, from, to) {
      const bot = called(state, of);
      const [was, now] = [from as KeptWeekLimit | null, to as KeptWeekLimit | null];
      if (bot === undefined || was == null) return undefined;
      const before = tokensText(was.tokens);
      const undone = `${bot}'s weekly limit is ${before} tokens again.`;
      if (now === null)
        return {
          said: () => `${bot} took off its weekly limit of ${before} tokens.`,
          undone,
          card: `Take off ${bot}'s weekly limit of ${before} tokens?`,
        };
      if (now.tokens <= was.tokens) return undefined;
      const after = tokensText(now.tokens);
      return {
        said: () => `${bot} raised its weekly limit from ${before} to ${after} tokens.`,
        undone,
        card: `Raise ${bot}'s weekly limit from ${before} to ${after} tokens?`,
      };
    },
  },
};
