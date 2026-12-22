// A bot's "Messages from other bots" setting, on the engine: its `closedTo`, the bots left out, as
// three choices. A bot made later is on no list, so it can message the bot.

import type { Bot, BotClosedTo } from "@clawtrate/core";
import { useState } from "react";

export const BOT_MESSAGES_LABEL = "Messages from other bots";

export type BotMessages = "every" | "except" | "none";

export const BOT_MESSAGES_CHOICES: readonly { id: BotMessages; name: string }[] = [
  { id: "every", name: "Every bot" },
  { id: "except", name: "Every bot except…" },
  { id: "none", name: "No bot" },
];

export const botMessagesLine = (who: BotMessages, name: string): string =>
  who === "every"
    ? `Any of your other bots can message ${name}.`
    : who === "none"
      ? `No other bot can message ${name}.`
      : `Bots switched off can't message ${name}.`;

/**
 * The choice the bot's record shows, and what each change writes. "Every bot except…" with no bot
 * left out yet is the record's "Every bot", so the list stays open on this screen until another
 * choice is made.
 */
export function useBotMessages(
  bot: Pick<Bot, "closedTo">,
  others: readonly Pick<Bot, "id">[],
  write: (closedTo: BotClosedTo | null) => void,
) {
  const [picking, setPicking] = useState(false);
  const { closedTo } = bot;
  const left = typeof closedTo === "object" ? closedTo : [];
  const record: BotMessages =
    closedTo === undefined ? "every" : closedTo === "all" ? "none" : "except";
  const who = picking && record === "every" ? "except" : record;
  return {
    who,
    canMessage: (botId: string) => closedTo !== "all" && !left.includes(botId),
    choose(next: BotMessages) {
      if (next === who) return;
      setPicking(next === "except");
      // From "No bot", every bot starts left out, so the change alone lets none in.
      if (next === "except") {
        if (record === "none") write(others.map((other) => other.id));
        return;
      }
      write(next === "every" ? null : "all");
    },
    switchBot(botId: string, on: boolean, current = bot) {
      const blocked = current.closedTo ?? [];
      if (blocked === "all" || blocked.includes(botId) !== on) return;
      setPicking(true);
      write(on ? blocked.filter((id) => id !== botId) : [...blocked, botId]);
    },
  };
}
