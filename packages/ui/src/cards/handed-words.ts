// What a card says of a person's message to another bot. On its own, so that words can use it
// without loading the cards.
export const HANDED_WORDS = {
  /** A bot's own message to another reads "Messaged": the person's is told apart. */
  messaged: (who: string) => `${who} messaged`,
  you: "You",
  sent: "sent",
  replied: "replied",
  failed: (bot: string) => `${bot}'s run for this message failed.`,
  stopped: (bot: string) => `${bot}'s run for this message was stopped before it replied.`,
  noReply: (bot: string) => `${bot}'s run finished without a reply.`,
  open: (bot: string) => `Open in ${bot}`,
} as const;
