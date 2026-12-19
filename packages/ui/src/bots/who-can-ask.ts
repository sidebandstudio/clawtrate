// A bot's "Who can ask this bot" setting, on the engine: its `closedTo` as three choices. "Chosen
// bots" is `{ except }`, so a bot made later can't ask until the person picks it.

import type { Bot, BotClosedTo } from "@clawtrate/core";

export const WHO_CAN_ASK_LABEL = "Who can ask this bot";

export type WhoCanAsk = "all" | "chosen" | "none";

export const WHO_CAN_ASK: readonly { id: WhoCanAsk; name: string }[] = [
  { id: "all", name: "All your bots" },
  { id: "chosen", name: "Chosen bots" },
  { id: "none", name: "No bots" },
];

export const whoCanAskLine = (who: WhoCanAsk, name: string): string =>
  who === "all"
    ? `Your other bots can ask ${name} for help.`
    : who === "none"
      ? `No other bot can ask ${name} for help.`
      : `Only the bots you pick can ask ${name} for help.`;

const closes = (closedTo: BotClosedTo | undefined, botId: string): boolean =>
  closedTo !== undefined &&
  (closedTo === "all" ||
    ("except" in closedTo ? !closedTo.except.includes(botId) : closedTo.includes(botId)));

/** The choice `bot`'s record shows, and which of `others` may ask it now. */
export function whoCanAsk(
  bot: Pick<Bot, "closedTo">,
  others: readonly Pick<Bot, "id">[],
): { who: WhoCanAsk; chosen: string[] } {
  const { closedTo } = bot;
  return {
    who: closedTo === undefined ? "all" : closedTo === "all" ? "none" : "chosen",
    chosen: others.filter((other) => !closes(closedTo, other.id)).map((other) => other.id),
  };
}

/**
 * The `closedTo` a choice writes. Switching to "Chosen bots" keeps the bots that may ask now, so
 * the switch alone changes nothing today.
 */
export const closedToFor = (who: WhoCanAsk, chosen: readonly string[]): BotClosedTo | null =>
  who === "all" ? null : who === "none" ? "all" : { except: [...chosen] };
