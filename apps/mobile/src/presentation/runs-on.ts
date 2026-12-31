// The Runs on sheet's words that are the phone's own.

/** What another subscription changes for a bot, said above the list before Move. */
export const runsOnLead = (bot: string) =>
  `${bot} uses this from the next message on, also in the chats you already have. What's running now finishes where it started.`;

/**
 * Said under the list once a subscription of another agent program is chosen, so the list doesn't
 * move under the finger.
 */
export const readsEarlier = (program: string) =>
  `${program} then reads the earlier messages of a chat you continue.`;
