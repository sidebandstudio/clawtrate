// The words of Settings › Machines › a machine › Paired devices. `machine` is the machine as a
// sentence names it: "this Mac", or its name. A line about what became of a press says only what
// is known: Removed or Renamed only once the engine said so.
import type { DeviceRefusal } from "@clawtrate/core";
import { MAX_DEVICE_NAME_CHARS } from "@clawtrate/core";

export const PAIRED_WORDS = {
  group: "Paired devices",
  connected: "Connected",
  lastSeen: (when: string) => `Last seen ${when}`,
  paired: (when: string) => `Paired ${when}`,
  thisDevice: "This device",
  rename: "Rename",
  remove: "Remove",
  save: "Save",
  cancel: "Cancel",
  removing: "Removing…",
  saving: "Saving…",
  nameField: (name: string) => `New name for ${name}`,
  empty: (machine: string) => `No phones or computers are paired with ${machine}.`,
  readFailed: "Clawtrate couldn't read the paired devices.",
  tryAgain: "Try again",
  notAllowed: (machine: string) =>
    `Paired devices can be seen and removed from a device with full access to ${machine}.`,
  removeTitle: (name: string) => `Remove ${name}?`,
  removeLine: (name: string, machine: string) =>
    `${name} will no longer open the bots on ${machine}. To use it again, pair it with a new code.`,
  // The announcer, on a confirmed result only.
  removed: (name: string) => `Removed ${name}`,
  renamed: (name: string) => `Renamed to ${name}`,
  // What became of a press, when it wasn't done.
  stale: "The list changed before this went through, so nothing was sent. Here is the list now.",
  refused: (refusal: DeviceRefusal, name: string, action: "remove" | "rename", machine: string) =>
    refusal === "gone"
      ? `${name} isn't paired with ${machine} any more.`
      : refusal === "name"
        ? `That name can't be used. Use one line of up to ${MAX_DEVICE_NAME_CHARS} characters.`
        : refusal === "not-allowed"
          ? `This device can't change paired devices on ${machine}. Nothing changed.`
          : action === "remove"
            ? `Clawtrate couldn't remove ${name}. Nothing changed.`
            : `Clawtrate couldn't rename ${name}. Nothing changed.`,
  unknown: (name: string, action: "remove" | "rename") =>
    action === "remove"
      ? `Clawtrate couldn't confirm whether ${name} was removed. Here is the list now.`
      : `Clawtrate couldn't confirm whether ${name} was renamed. Here is the list now.`,
  unknownUnread: (name: string, action: "remove" | "rename") =>
    action === "remove"
      ? `Clawtrate couldn't confirm whether ${name} was removed, and couldn't read the list again.`
      : `Clawtrate couldn't confirm whether ${name} was renamed, and couldn't read the list again.`,
} as const;
