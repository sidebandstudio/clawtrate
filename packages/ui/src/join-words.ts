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
  /** Under them, what the command gives and where it goes. */
  prints: "It prints a link. Press Enter link and paste it here.",
  enter: "Enter link",
  cancel: "Cancel",
  ended: {
    declined: "The request to connect was turned down.",
    expired: "No one answered in time.",
    closed: "The connection closed before anyone answered.",
  },
  /** No wait starts: no device may say yes there, and its account isn't an administrator. */
  nobody: {
    /**
     * On this computer, `here` as the app says it: "this Mac", "this PC", "this computer".
     * `administrator`: its engine lets an administrator's account in, which only a Mac's does.
     */
    here: (here: string, administrator: boolean) => ({
      title: "This app can't be let back in yet",
      line: administrator
        ? `It needs a yes on another device, and there isn't one. An administrator of ${here} can make your account an administrator too. Then press Connect again. Your account can be changed back afterwards.`
        : "It needs a yes on another device, and there isn't one.",
    }),
    /** On another computer; `then`: what to do once it is one. */
    there: (computer: string, then: string) => ({
      title: "This app can't be let in yet",
      line: `It needs a yes on another device, and there isn't one. An administrator of ${computer} can make your account there an administrator too. Then ${then}. Your account can be changed back afterwards.`,
    }),
  },
  /** Under each on the setup code's sheet: the code was given, so it is used up. */
  codeUsed: "That code is used up.",
} as const;

/** The words of the question on a connected device: whether to let a device in that waits there. */
export const LET_IN_WORDS = {
  title: "Let a new device in?",
  /** What it says of itself, in two parts: its name stands between them. */
  asked: (computer: string, time: string) =>
    [
      "It calls itself “",
      `”. It asked on ${computer} at ${time}. If that wasn't you, say no.`,
    ] as const,
  /** On a device that can only say no. */
  elsewhere: "To let it in, answer on another device.",
  letIn: "Let it in",
  no: "No",
  /** No answer came back; the engine's own words are shown for a refusal. */
  failed: "Couldn't send your answer. Try again.",
  /** It went while its question was open here. */
  answered: "Answered on another device.",
  gone: "That device isn't waiting any more.",
  left: (minutes: number) => `${minutes} ${minutes === 1 ? "minute" : "minutes"} left`,
} as const;

/** `join` while it waits; undefined once it ended. */
export const waitingJoin = (join: JoinWait | undefined) =>
  join?.ended === undefined ? join : undefined;
