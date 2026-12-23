// The words of this device's wait for a yes (`JoinWait.tsx`), and how it ended.
import type { JoinWait } from "@clawtrate/core";

export const JOIN_WORDS = {
  waiting: "Waiting for your yes on another device.",
  noDevice: (computer: string) => `No other device? Run this in Terminal on ${computer}:`,
  /** Under the command, for a computer at an address its owner gave it: never the address itself. */
  ownAddress: [
    "You set up this computer's address yourself. Add ",
    "--host",
    " and that address to the command.",
  ],
  cancel: "Cancel",
  ended: {
    declined: "The request to connect was turned down.",
    expired: "No one answered in time.",
    closed: "The connection closed before anyone answered.",
  },
  /** Under each on the setup code's sheet: the code was given, so it is used up. */
  codeUsed: "That code is used up. Make a new one on that computer.",
} as const;

/** `join` while it waits; undefined once it ended. */
export const waitingJoin = (join: JoinWait | undefined) =>
  join?.ended === undefined ? join : undefined;
