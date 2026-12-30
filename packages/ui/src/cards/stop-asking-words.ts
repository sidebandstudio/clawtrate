// Every word on screen for a bot that asks to turn its Ask before changes off (#4144): its card,
// waiting and settled, and the line once a person turned it off. The engine's own words, for an app
// from before the card and for the bot, are `STOP_ASKING_WORDS` (`packages/engine`).
import type { ApprovalCard, EngineLine } from "@clawtrate/core";

export const stopAskingTitle = (bot: string) => `Let ${bot} work without asking you first?`;

export const stopAskingWords = (bot: string) => ({
  title: stopAskingTitle(bot),
  line:
    `From its next run, ${bot} changes things and runs commands without asking you. ` +
    `This run still asks. You can turn Ask before changes back on in ${bot}'s settings.`,
  /** On a device that may not change bots. */
  notHere: `Only someone who can change ${bot}'s settings can allow this.`,
  /** The settled card's line, beside its tag. */
  settled: `Let ${bot} work without asking first`,
});

/**
 * A settled card: its tag, and what the record holds. An answered one says what was agreed then:
 * Ask before changes may have been switched since, and the bot's settings say how it is now.
 */
export function stopAskingOutcome(
  card: Pick<ApprovalCard, "status" | "stopAsking">,
  bot: string,
  restarted: boolean,
): { tag: string; sentence: string } {
  if (card.status === "allowed")
    return {
      tag: "Allowed",
      sentence: `${bot} was allowed to work without asking you, from its next run.`,
    };
  if (card.status === "denied")
    return { tag: "Denied", sentence: `Ask before changes stayed on for ${bot}.` };
  if (card.stopAsking === "changed")
    return {
      tag: "Closed",
      sentence: "Ask before changes was changed somewhere else first, so this card closed.",
    };
  const how = restarted ? "engine restarted" : "run ended";
  return {
    tag: "Closed",
    sentence: `The ${how} before you answered. This card changed nothing.`,
  };
}

/** The line in the chat. `mine`: the reader is the owner, in the owner's own app. */
export function askingTurnedOffWords(
  line: Extract<EngineLine, { kind: "asking-turned-off" }>,
  bot: string,
  mine: boolean,
): string {
  const start = `It starts with ${bot}'s next run.`;
  if (line.by === "owner")
    return `${mine ? "You" : "The owner"} turned off Ask before changes for ${bot}. ${start}`;
  const where = line.device === undefined ? "" : ` on “${line.device}”`;
  return `Ask before changes for ${bot} was turned off${where}. ${start}`;
}
