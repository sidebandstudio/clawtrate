// The words of Settings › Machines › a machine › Paired devices. `machine` is the machine as a
// sentence names it: "this Mac", or its name. A line about what became of a press says only what
// is known: Removed or Renamed only once the engine said so, and "Nothing changed" only when it
// refused, or nothing was sent.
import type { DeviceRefusal } from "@clawtrate/core";
import { MAX_DEVICE_NAME_CHARS } from "@clawtrate/core";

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
  removeTitle: (name: string) => `Remove ${name}?`,
  removeLine: (which: string, machine: string) =>
    `${which} will no longer open the bots on ${machine}. To use it again, pair it with a new code.`,
  // The announcer, on a confirmed result only.
  removed: (name: string) => `Removed ${name}`,
  renamed: (name: string) => `Renamed to ${name}`,
  // What became of a press, when it wasn't done.
  stale: "Nothing was sent. Check the list before trying again.",
  refused: (refusal: DeviceRefusal, name: string, action: "remove" | "rename", machine: string) =>
    refusal === "gone"
      ? `${name} isn't paired with ${machine} any more.`
      : refusal === "name"
        ? `That name can't be used. Use one line of up to ${MAX_DEVICE_NAME_CHARS} characters.`
        : refusal === "not-allowed"
          ? `This device doesn't have permission to rename or remove paired devices on ${machine}. Nothing changed.`
          : action === "remove"
            ? `Clawtrate couldn't remove ${name}. Nothing changed.`
            : `Clawtrate couldn't rename ${name}. Nothing changed.`,
  unknown: (name: string, action: "remove" | "rename") =>
    action === "remove"
      ? `Clawtrate couldn't confirm whether ${name} was removed.`
      : `Clawtrate couldn't confirm whether ${name} was renamed.`,
  unknownUnread: (name: string, action: "remove" | "rename") =>
    action === "remove"
      ? `Clawtrate couldn't confirm whether ${name} was removed, and couldn't read the list again.`
      : `Clawtrate couldn't confirm whether ${name} was renamed, and couldn't read the list again.`,
} as const;
