import type { Command, Payload } from "../types.ts";

/**
 * Who sent a command, as an event's `speaker` names a person alone. In a file of its own, as what
 * `speaker.ts` imports needs it too.
 */
export const senderOf = ({ from }: Pick<Command, "from">): Payload =>
  from?.owner ? { owner: true } : from?.person === undefined ? {} : { person: from.person };
