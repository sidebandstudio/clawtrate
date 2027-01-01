// A bot's own fast mode turned on from its chat, as an entry of `setting-changes.ts`. It costs the
// person more, so only their own message asks for it, and the line says what it costs in the words of
// the switch in its settings. Turning it off is `bot.run-setting.change` (`run-settings.ts`).
import { FAST_MODE_COST } from "@clawtrate/core";
import type { SettingEntry } from "../setting-changes.ts";

export const FAST_MODE: SettingEntry = {
  command: "bot.update",
  place: "the bot's settings",
  personsOnly: true,
  read: (state, of) => state.bot(of)?.fast,
  write: (of, value) => ({ botId: of, fast: value }),
  words(state, of, _from, to) {
    const bot = state.bot(of);
    if (bot === undefined || to !== true) return undefined;
    return {
      said: () => `${bot.name} turned on fast mode. ${FAST_MODE_COST}`,
      undone: "Fast mode is off again.",
      // Never shown: it is refused where another change would ask.
      card: "",
    };
  },
};
