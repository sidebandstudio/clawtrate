// The words of marking a device as the owner's own: what `pair --mine` says in the administrator's
// Terminal, and the engine's refusals; the app's question takes its own from here too. All in one
// place, so each can change here alone.

/** What a mark does to every bot's Send, said before the yes while a bot may send. */
const SENDING_OFF = "Sending email turns off for all your bots until you turn it on again.";

export const MARK_WORDS = {
  sendingOff: SENDING_OFF,
  /** `pair --mine`'s first question. */
  typeCode: "Type the code Clawtrate shows: ",
  /** A code no device waits with; also once too many were wrong. */
  noneWaiting: "No device is waiting with that code. Nothing changed.",
  /** The device the code is for, and when it joined on a line of its own. */
  joined: (name: string, when: string) => `“${name}”\nJoined ${when}.`,
  /** The question, answered y or n. `sends`: a bot may send email now, which a mark turns off. */
  question: (name: string, sends: boolean) =>
    `Mark “${name}” as yours?${sends ? ` ${SENDING_OFF}` : ""} [y/N] `,
  marked: (name: string) => `“${name}” is now yours.`,
  /** Nothing came back after the yes: it may be marked. */
  unheard: (name: string) =>
    `The engine didn't say whether “${name}” is now yours. Look at that device to see.`,
  /** The mark couldn't be written. */
  failed: (name: string) => `The engine couldn't mark “${name}” as yours. Nothing changed.`,
  /** Taking the mark back couldn't be written. */
  stillYours: (name: string) => `“${name}” is still marked as yours. Nothing changed.`,
  nothingChanged: "Nothing changed.",
  /** The device was removed, renamed, marked or given to a person meanwhile. */
  gone: (name: string) => `“${name}” can't be marked as yours any more. Nothing changed.`,
  /** The same, before the Terminal named it. */
  goneDevice: "That device can't be marked as yours any more. Nothing changed.",
  /** `pair --mine` on a computer that isn't a Mac. */
  unavailable: "Marking a device as yours isn't available on this computer yet.",
  /** Where `sudo` asks for no password, or there is none. */
  unconfirmable:
    "This computer can't confirm who its owner is, so no device can be marked as yours here.",
  /** Where `sudo` asks for a password that the bots' account, no administrator, doesn't have. */
  notAdministrator:
    "The bots' account on this computer isn't an administrator, so no device can be marked as yours here.",
  /** `pair --mine` without `sudo`. */
  needsSudo: (program: string) =>
    `Run it with sudo, as this computer's administrator: sudo ${program} pair --mine`,
  /** `pair --mine` with anything but `--home`. */
  mineAlone: "--mine can only be given with --home.",
  /** The engine's refusals of `device.owner.ask` and of a mark with a code. */
  onlyDevice: "Only a paired device can ask to be marked as yours.",
  notMarkable: "This device can't be marked as yours.",
  askNothing: "Nothing may be given.",
  wrongCode: "No device is waiting with that code. Nothing changed.",
  /** A mark needs the code. */
  needsCode: "Update Clawtrate on this computer, then type the code that device shows.",
} as const;
