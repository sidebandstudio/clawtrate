// The words of Settings › Machines › a machine › Paired devices. `machine` is the machine as a
// sentence names it: "this Mac", or its name. A line about what became of a press says only what
// is known: Removed, Renamed or marked only once the engine said so, and "Nothing changed" only when it
// refused, or nothing was sent.
import type { DeviceRefusal } from "@clawtrate/core";
import { MAX_DEVICE_NAME_CHARS } from "@clawtrate/core";

/** What a press on a device's row does: `mark` says it is the owner's own, `unmark` that it isn't. */
export type DeviceAction = "remove" | "rename" | "mark" | "unmark";

/** A press that changed nothing, and one whose outcome isn't known, with the device's name. */
const FAILED: Record<DeviceAction, (name: string) => string> = {
  remove: (name) => `Clawtrate couldn't remove ${name}. Nothing changed.`,
  rename: (name) => `Clawtrate couldn't rename ${name}. Nothing changed.`,
  mark: (name) => `Clawtrate couldn't mark ${name} as yours. Nothing changed.`,
  unmark: (name) => `${name} is still yours. Clawtrate couldn't change it.`,
};
const UNSURE: Record<DeviceAction, (name: string) => string> = {
  remove: (name) => `Clawtrate couldn't confirm whether ${name} was removed`,
  rename: (name) => `Clawtrate couldn't confirm whether ${name} was renamed`,
  mark: (name) => `Clawtrate couldn't confirm whether ${name} is marked as yours`,
  unmark: (name) => `Clawtrate couldn't confirm whether ${name} is still yours`,
};

export const PAIRED_WORDS = {
  group: "Paired devices",
  connected: "Connected",
  lastSeen: (when: string) => `Last seen ${when}`,
  /** When it paired, and for a tie at the second the end of its id: devices of one name told apart. */
  paired: (when: string, idEnd: string | null) =>
    idEnd === null ? `Paired ${when}` : `Paired ${when} · ID ending ${idEnd}`,
  /** A device as its row's buttons and the confirmation name it: its name, then that detail. */
  which: (name: string, detail: string | null) =>
    detail === null ? name : `${name}, ${detail.charAt(0).toLowerCase()}${detail.slice(1)}`,
  thisDevice: "This device",
  rename: "Rename",
  remove: "Remove",
  save: "Save",
  cancel: "Cancel",
  removing: "Removing…",
  saving: "Saving…",
  nameField: (which: string) => `New name for ${which}`,
  empty: (machine: string) => `No phones or computers are paired with ${machine}.`,
  readFailed: "Clawtrate couldn't read the paired devices.",
  tryAgain: "Try again",
  notAllowed: (machine: string) =>
    `This device doesn't have permission to view, rename or remove paired devices on ${machine}.`,
  // The owner's own devices, said on the engine's own computer.
  mark: "This is mine",
  unmark: "Not mine",
  yours: "Yours",
  /** `which` tells it from another device of its name. */
  markTitle: (which: string, name: string) => `Is ${which}${which === name ? "" : ","} yours?`,
  markLine: "Anyone using it can send emails your bots write, from accounts you connected.",
  /** With a team, what else the mark gives. */
  markTeam: "It can also have your bots read those accounts, and manage your team and bots as you.",
  /** Last, for an iPhone, until its app can. */
  markIPhone: "The iPhone app can't send emails yet.",
  markYes: "Yes, it's mine",
  removeTitle: (name: string) => `Remove ${name}?`,
  removeLine: (which: string, machine: string) =>
    `${which} will no longer open the bots on ${machine}. To use it again, pair it with a new code.`,
  // The announcer, on a confirmed result only.
  removed: (name: string) => `Removed ${name}`,
  renamed: (name: string) => `Renamed to ${name}`,
  marked: (name: string) => `${name} is yours`,
  unmarked: (name: string) => `${name} isn't yours any more`,
  // What became of a press, when it wasn't done.
  stale: "Nothing was sent. Check the list before trying again.",
  refused: (refusal: DeviceRefusal, name: string, action: DeviceAction, machine: string) =>
    refusal === "gone"
      ? `${name} isn't paired with ${machine} any more.`
      : refusal === "name"
        ? `That name can't be used. Use one line of up to ${MAX_DEVICE_NAME_CHARS} characters.`
        : refusal === "not-allowed" && (action === "remove" || action === "rename")
          ? `This device doesn't have permission to rename or remove paired devices on ${machine}. Nothing changed.`
          : FAILED[action](name),
  unknown: (name: string, action: DeviceAction) => `${UNSURE[action](name)}.`,
  unknownUnread: (name: string, action: DeviceAction) =>
    `${UNSURE[action](name)}, and couldn't read the list again.`,
} as const;
