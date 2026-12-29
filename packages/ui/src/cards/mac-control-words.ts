// Every word on screen for a bot on View only that asks to control its Mac (#4657): its card,
// waiting and settled. The engine's own words, for an app from before the card and for the bot, are
// `MAC_LEVEL_WORDS` (`packages/engine/src/bots/mac-level.ts`).
import type { ApprovalCard } from "@clawtrate/core";

export const macControlTitle = (bot: string, mac = "this Mac") => `Let ${bot} control ${mac}?`;

export const macControlWords = (bot: string, mac = "this Mac") => ({
  title: macControlTitle(bot, mac),
  line: `${bot} could click and type on it, not only look. It asks before it uses ${mac} again.`,
  /** On a device that may not change a bot's Mac access. */
  notHere: `Only someone who can change ${bot}'s Mac access can allow this.`,
  /** The settled card's line, beside its tag. */
  settled: `Let ${bot} control ${mac}`,
});

/**
 * A settled card: its tag, and what the record holds. An answer the level didn't follow gave nothing.
 * An allowed one says what was agreed then: the bot may be back on View only since.
 */
export function macControlOutcome(
  card: Pick<ApprovalCard, "status" | "action">,
  bot: string,
  mac = "this Mac",
): { tag: string; sentence: string } {
  if (card.status === "allowed" && card.action?.macControl === "given")
    return {
      tag: "Allowed",
      sentence: `${bot} was allowed to control ${mac}. It still had to ask before its next use.`,
    };
  if (card.status === "denied") return { tag: "Denied", sentence: `${bot} stayed on View only.` };
  return { tag: "Closed", sentence: "This card changed nothing." };
}
