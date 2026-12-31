import type { ListedDevice, PairedDeviceChange, PairedDevicesRead } from "@clawtrate/core";
import { fullDate, stampTime } from "../format.ts";
import { PAIRED_WORDS as W, type DeviceAction as Action } from "./paired-device-words.ts";

export function deviceActions(device: ListedDevice, self: string | null) {
  return {
    rename: !device.cantChange,
    remove: device.id !== self && (!device.cantChange || device.mayRemove === true),
  };
}

export type Note = { text: string; alert: boolean };

/** "Last seen today 5:36 PM", "Last seen Wed, Nov 11 5:40 PM": a device's last time there. */
export const lastSeen = (at: number) =>
  W.lastSeen(stampTime(at).replace(/^(Today|Yesterday)\b/, (day) => day.toLowerCase()));

/** "Jan 1, 12:11:10 PM": when it paired, to the second. */
const toTheSecond = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });

/** How often each of `values` comes. */
const counted = (values: readonly string[]) => {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
};

/**
 * What tells devices of the same name apart, by id: when each paired, to the minute, or to the
 * second where the minute is the same; and where even the second is, the end of its id. A device
 * whose name is its own has none.
 */
export function pairedDetails(devices: readonly ListedDevice[]): Map<string, string> {
  const details = new Map<string, string>();
  const names = counted(devices.map((device) => device.name));
  const groups = new Map<string, ListedDevice[]>();
  for (const device of devices) {
    if ((names.get(device.name) ?? 0) < 2) continue;
    groups.set(device.name, [...(groups.get(device.name) ?? []), device]);
  }
  for (const group of groups.values()) {
    const minutes = counted(group.map((device) => fullDate(device.createdAt)));
    const when = (device: ListedDevice) => {
      const minute = fullDate(device.createdAt);
      return (minutes.get(minute) ?? 0) > 1 ? toTheSecond(device.createdAt) : minute;
    };
    const times = counted(group.map(when));
    for (const device of group) {
      const at = when(device);
      details.set(device.id, W.joined(at, (times.get(at) ?? 0) > 1 ? device.id.slice(-4) : null));
    }
  }
  return details;
}

/**
 * What a press's outcome says above the list: nothing once done (the announcer says it); that
 * nothing was sent; why it was refused; or that the outcome isn't known, with whether the list
 * read again (`again`) could be read.
 */
export function outcomeNote(
  answer: PairedDeviceChange,
  action: Action,
  name: string,
  machine: string,
  again?: PairedDevicesRead["kind"],
): Note | null {
  switch (answer.kind) {
    case "done":
      return null;
    case "stale":
      return { text: W.stale, alert: false };
    case "failed":
      return { text: W.refused(answer.reason, name, action, machine), alert: true };
    default:
      return {
        text: again === "listed" ? W.unknown(name, action) : W.unknownUnread(name, action),
        alert: true,
      };
  }
}

/** What the announcer says once a press is done, with the device's name, a new one for a rename. */
export const DONE: Record<Action, (name: string) => string> = {
  remove: W.removed,
  rename: W.renamed,
  mark: W.marked,
  unmark: W.unmarked,
};
