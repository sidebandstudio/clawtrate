// The Runs on sheet's words that are the phone's own.

/**
 * What another subscription changes for a bot, said before Move. `program`: the agent program it
 * moves to, when that changes too.
 */
export const runsOnLead = (bot: string, program: string | null) =>
  `${bot} uses this from the next message on, also in the chats you already have. What's running now finishes where it started.${
    program === null ? "" : ` ${program} then reads the earlier messages of a chat you continue.`
  }`;
