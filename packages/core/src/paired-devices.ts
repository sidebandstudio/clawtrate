// Settings › Machines › the machine in use › Paired devices: the devices let in to that machine's
// engine, renamed, removed, or said to be the owner's own, one at a time. The desktop host answers these for the app's own page
// only, on the engine it is connected to then; a window only says what was pressed and when it
// read the list.

/** The most characters of a device's name, as the engine takes it. */
export const MAX_DEVICE_NAME_CHARS = 60;

/** A device let in to the engine, as its list gives it: never its token. */
export type ListedDevice = {
  id: string;
  name: string;
  /** When it paired. */
  createdAt: number;
  lastSeenAt: number;
  /** Whether it is connected now. */
  connected: boolean;
  /** The owner said it is theirs. Only their app on the engine's own computer is told. */
  mine?: true;
  /** They may say so, there: with a `team`, it then does more than approve their bots' emails. */
  mayMark?: "alone" | "team";
  /** Beside `mayMark`: an iPhone, whose app can't send an email yet. */
  iphone?: true;
};

/**
 * Which list a press was made on: the engine's identity, the host's target, the connection's
 * generation (its welcome's count, `hello`) and the host's own number for that read of the list. A
 * change of a device carries it back, and the host sends nothing unless it is still the latest list
 * read, on that same connection.
 */
export type DevicesStamp = { gatewayId: string; target: number; hello: number; list: number };

/**
 * The list, read on the engine in use: its devices, and the one that is this app's own session,
 * when the host knows it for certain (null for this computer's own engine, which lets the app in
 * without a device). Or that it couldn't be read.
 */
export type PairedDevicesRead =
  | { kind: "listed"; stamp: DevicesStamp; devices: ListedDevice[]; self: string | null }
  /** `notAllowed`: this app's session there can't manage that engine's devices. */
  | { kind: "failed"; notAllowed?: true };

/**
 * Why a change of a device changed nothing, as a kind and never the engine's words: that device is
 * no longer paired, the name can't be used, this app's session can't manage devices there, or
 * anything else (refused, or never sent).
 */
export type DeviceRefusal = "gone" | "name" | "not-allowed" | "other";

/**
 * What became of a change of a device: done; not sent, as the list it was pressed on is no longer
 * the one in use (a reconnect, another machine, or a device not on it); refused or never sent,
 * and why; or sent, with its answer lost, so what happened is not known.
 */
export type PairedDeviceChange =
  | { kind: "done" }
  | { kind: "stale" }
  | { kind: "failed"; reason: DeviceRefusal }
  | { kind: "unknown" };

/** A control, line or paragraph break, or a format character other than a joiner. */
const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}]|(?!\u200d)\p{Cf}/u;
/** A character that shows: not a space, a mark on another, or a control or format character. */
const VISIBLE = /[^\s\p{M}\p{C}\p{Z}]/u;

/** A name the engine takes (its `isDeviceName`): one line, within its length, with one that shows. */
export function isDeviceName(value: string): boolean {
  if ([...value].length > MAX_DEVICE_NAME_CHARS) return false;
  return !NOT_ONE_LINE.test(value) && VISIBLE.test(value);
}
