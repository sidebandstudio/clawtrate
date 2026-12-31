// The words of Settings › Machines › a machine › Paired devices. `machine` is the machine as a
// sentence names it: "this Mac", or its name. A line about what became of a press says only what
// is known: Removed, Renamed or marked only once the engine said so, and "Nothing changed" only when it
// refused, or nothing was sent.
import type { DeviceRefusal } from "@clawtrate/core";
import { MAX_DEVICE_NAME_CHARS } from "@clawtrate/core";
import { MARK_WORDS } from "@clawtrate/engine/mark-words";
import { PAIRED_LINES } from "@clawtrate/engine/paired-words";

/** What a press on a device's row does: `mark` says it is the owner's own, `unmark` that it isn't. */
export type DeviceAction = "remove" | "rename" | "mark" | "unmark";

/** A press that changed nothing, and one whose outcome isn't known, with the device's name. */
const FAILED: Record<DeviceAction, (name: string) => string> = {
  remove: (name) => `Clawtrate couldn't remove ${name}. Nothing changed.`,
  rename: (name) => `Clawtrate couldn't rename ${name}. Nothing changed.`,
  mark: (name) => `Clawtrate couldn't mark ${name} as yours. Nothing changed.`,
  unmark: (name) => `${name} is still marked as yours. Clawtrate couldn't change it.`,
};
const UNSURE: Record<DeviceAction, (name: string) => string> = {
  remove: (name) => `Clawtrate couldn't confirm whether ${name} was removed`,
  rename: (name) => `Clawtrate couldn't confirm whether ${name} was renamed`,
  mark: (name) => `Clawtrate couldn't confirm whether ${name} is marked as yours`,
  unmark: (name) => `Clawtrate couldn't confirm whether ${name} is still marked as yours`,
};

export const PAIRED_WORDS = {
  group: "Paired devices",
  unfamiliar: "Remove any you don't know.",
  connected: "Connected",
  lastSeen: (when: string) => `Last seen ${when}`,
  /** When it joined, and for a tie at the second the end of its id: devices of one name told apart. */
  joined: (when: string, idEnd: string | null) =>
    idEnd === null ? `Joined ${when}` : `Joined ${when} · ID ending ${idEnd}`,
  /** A device as its row's buttons and the confirmation name it: its name, then that detail. */
  which: (name: string, detail: string | null) =>
    detail === null ? name : `${name}, ${detail.charAt(0).toLowerCase()}${detail.slice(1)}`,
  thisDevice: "This device",
  cantRename: "You don't have permission to rename this device.",
  cantChange: "You don't have permission to rename or remove this device.",
  rename: "Rename",
  remove: "Remove",
  save: "Save",
  cancel: "Cancel",
  removing: "Removing…",
  saving: "Saving…",
  nameField: (which: string) => `New name for ${which}`,
  empty: PAIRED_LINES.empty,
  readFailed: "Clawtrate couldn't read the paired devices.",
  tryAgain: "Try again",
  notAllowed: (machine: string) =>
    `This device doesn't have permission to view, rename or remove paired devices on ${machine}.`,
  // The owner's own devices, said on the engine's own computer.
  mark: "This is mine",
  unmark: "Not mine",
  yours: "Yours",
  /** In the same place, on one that is shown nothing until it is marked. */
  waits: "Waiting to be marked as yours",
  /** `which` tells it from another device of its name. */
  markTitle: (which: string, name: string) => `Is ${which}${which === name ? "" : ","} yours?`,
  /** The question's words, one after the other. */
  markLine:
    "Say yes only if nobody else uses it. It can do what only you can, such as approve emails your bots write and connect your other computers.",
  /** With a team, what else the mark gives. */
  markTeam:
    "It can also have your bots read the accounts you connected, and manage your team and bots as you.",
  /** Last, while a bot may send. */
  markEmails: MARK_WORDS.sendingOff,
  /** The field for the code that device shows, and where it shows it. */
  markCode: (which: string) => `Code from ${which}`,
  markCodeHint: (name: string, computer: string) =>
    `On ${name}, go to Settings › Computers, choose ${computer} and press Mark as yours. If the button isn't there, update Clawtrate on ${name}.`,
  /** The same for one that waits: its app shows the code by itself, unless it is an older one. */
  markCodeShown: (name: string, computer: string) =>
    `${name} shows the code. If it doesn't, go to Settings › Computers there, choose ${computer} and press Mark as yours.`,
  markCodeForm: "Type the 8 letters and numbers it shows.",
  markCodeWrong: MARK_WORDS.wrongCode,
  /** An unmarked iPhone's row, while its app can't show a code. */
  iPhoneNoCode: "This iPhone can't be marked as yours yet. It needs a newer version of the app.",
  /** The same while it isn't connected and hasn't said whether it can. */
  iPhoneClosed: "To mark this iPhone as yours, open Clawtrate on it first.",
  markYes: "Yes, it's mine",
  removeTitle: PAIRED_LINES.removeTitle,
  removeLine: PAIRED_LINES.removeLine,
  removeLastOther: PAIRED_LINES.removeLastOther,
  // The announcer, on a confirmed result only.
  removed: (name: string) => `Removed ${name}`,
  renamed: (name: string) => `Renamed to ${name}`,
  marked: (name: string) => `${name} is marked as yours`,
  unmarked: (name: string) => `${name} isn't marked as yours any more`,
  // What became of a press, when it wasn't done.
  stale: "Nothing was sent. Check the list before trying again.",
  refused: (refusal: DeviceRefusal, name: string, action: DeviceAction, machine: string) =>
    refusal === "gone"
      ? `${name} isn't paired with ${machine} any more.`
      : refusal === "name"
        ? `That name can't be used. Use one line of up to ${MAX_DEVICE_NAME_CHARS} characters.`
        : refusal === "code"
          ? PAIRED_WORDS.markCodeWrong
          : refusal === "not-allowed" && (action === "remove" || action === "rename")
            ? `This device doesn't have permission to rename or remove paired devices on ${machine}. Nothing changed.`
            : FAILED[action](name),
  unknown: (name: string, action: DeviceAction) => `${UNSURE[action](name)}.`,
  unknownUnread: (name: string, action: DeviceAction) =>
    `${UNSURE[action](name)}, and couldn't read the list again.`,
} as const;
