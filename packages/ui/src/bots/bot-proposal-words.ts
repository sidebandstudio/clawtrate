// The words of a new bot a bot suggested (`engineLine` `bot-proposed`) and which of its suggestions
// can still be used: plain text and rules, no React and no DOM, so the phone takes them too. The
// desktop's card is `BotProposal`.
import type { EngineLine, TranscriptItem } from "@clawtrate/core";

export const BOT_PROPOSAL_WORDS = {
  title: (name: string) => `New bot: ${name}`,
  setUp: "Set it up",
  ready: (name: string) => `${name} is ready`,
  earlier: (bot: string, name: string) => `${bot} suggested a bot called ${name}.`,
  notYours: "Only an Owner or a Manager can make a bot.",
} as const;

/** Whether a later suggestion in the chat took this one's place: the engine takes only the newest. */
export const isEarlier = (
  line: Extract<EngineLine, { kind: "bot-proposed" }>,
  items: readonly TranscriptItem[],
): boolean => {
  const newest = items.findLast((item) => item.engineLine?.kind === "bot-proposed")?.engineLine;
  return newest?.kind === "bot-proposed" && newest.proposalId !== line.proposalId;
};
