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
  /** It is marked as the owner's, and this app may take that back. Told to the owner's devices alone. */
  mine?: true;
  /** With a team, the engine refuses this app its new name and, without `mayRemove`, its removal. */
  cantChange?: true;
  /** Beside `cantChange`: another device of this person's, which they may remove. */
  mayRemove?: true;
  /** Another person's or their own, with a team: who made the code it joined with (`JoinedNotice`). */
  by?: MadeBy;
  /** They may say so, there: with a `team`, it then does more than approve their bots' emails. */
  mayMark?: "alone" | "team";
  /** Beside `mayMark`: it is shown nothing there until they say so. */
  waits?: true;
  /**
   * An iPhone, whatever it is called. Told on the engine's own computer alone, and by an older engine
   * only beside `mayMark`. Its app can't send an email yet.
   */
  iphone?: true;
  /**
   * Beside `iphone` and `mayMark`: whether its app has said it can show the code to be marked. Absent from an
   * engine that doesn't tell.
   */
  markCode?: boolean;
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
 * no longer paired, the name can't be used, no device is waiting with that code, this app's session
 * can't manage devices there, or anything else (refused, or never sent).
 */
export type DeviceRefusal = "gone" | "name" | "code" | "not-allowed" | "other";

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

/** A code a device is shown to be marked with: eight letters and digits of base32. */
const MARK_CODE = /^[A-Z2-7]{8}$/;

/** A code as a person types it, in capitals and without the space or dash in it. */
export const markCodeOf = (typed: string): string => typed.replace(/[\s-]/g, "").toUpperCase();

export const isMarkCode = (value: unknown): value is string =>
  typeof value === "string" && MARK_CODE.test(value);

/**
 * Whether this device is marked as the owner's own on the engine in use, as that engine said, and
 * if not, whether it can be: with that computer's password, asked for here (`password`), with a code
 * typed in the administrator's Terminal there (`terminal`), or on the owner's app there (`app`).
 * `unconfirmable`: that computer can't tell who its owner is. `not-administrator`: its bots' account
 * isn't an administrator, whose password each way but the app there takes. `none`: not offered, or not known.
 */
export type OwnMark =
  | { kind: "mine" }
  | { kind: "offered"; by: "password" | "terminal" | "app" }
  | { kind: "unconfirmable" | "not-administrator" }
  /** `unread`: the engine couldn't be asked, so nothing is known of it. */
  | { kind: "none"; unread?: true };

/**
 * The code made to mark this device, and where it is typed. `command` is the line the app built for
 * it, null when it has none; `opens`, that the app can open this Mac's own Terminal with it.
 */
export type OwnMarkCode =
  | {
      kind: "made";
      id: string;
      code: string;
      expiresAt: number;
      by: "terminal" | "app";
      /** Beside `terminal`: the owner's app is open there, and takes the code too. */
      app?: true;
      /** What this device is called there, as that computer's Paired devices list it. */
      name?: string;
      /** The line is run in Terminal on this computer; else in Terminal there. */
      command: { line: string; reaches: boolean } | null;
      opens: boolean;
    }
  | { kind: "failed" };

/**
 * What came of one try to mark this device with an administrator's password. `asks-more`: that
 * computer wants more than a password. `cant-tell`: what it wants can't be told, and nothing was sent.
 * `locked`: too many were wrong just now. `key-changed`: another
 * computer, engine or account answered, and nothing was sent. `other-program`: Clawtrate there isn't
 * where the app installs it, and nothing was sent. `unproven`: nothing showed that it is the computer
 * this app knows, and nothing was sent. `lost`: the engine's connection went before that computer
 * was told to mark this device. `unknown`: it was told to, and didn't answer. `stopped`: the person called it off.
 */
export type OwnMarkTry = {
  kind:
    | "marked"
    | "wrong"
    | "not-administrator"
    | "asks-more"
    | "cant-tell"
    | "unconfirmable"
    | "locked"
    | "key-changed"
    | "other-program"
    | "unproven"
    | "lost"
    | "unknown"
    | "stopped"
    | "failed";
};

/**
 * Whether the password may be asked for: only once the computer was found to be the one this app
 * knows, by its host key and by what its engine signed for this one look. `account`: whose password it is, as that
 * computer says who signed in. `sends`: a bot may send email now, which the mark turns off. `id`:
 * until its `ownMarkEnd`, when the field is to go: `lost` once the connection went, else this
 * computer sleeps, is locked or quits the app, or its window was closed or hidden for a while.
 */
export type OwnMarkAsk =
  | { kind: "asks"; id: string; account: string; sends?: true }
  | {
      kind:
        | "unconfirmable"
        | "not-administrator"
        | "key-changed"
        | "other-program"
        | "unproven"
        | "failed";
    };

/** No account has a longer password than this. */
export const MAX_MARK_PASSWORD_CHARS = 1024;

/**
 * How a request ended: as the engine says it, or `lost` with the connection it was made on, when
 * nothing more is heard of it.
 */
export type OwnMarkEnd =
  | "marked"
  | "declined"
  | "failed"
  | "gone"
  | "expired"
  | "wrong"
  | "replaced"
  | "lost";

/**
 * Another device marked as the owner's own, to say once: `computer` is where, as the app names it.
 * `app`: the owner's app is on that computer, where a mark is taken back.
 */
export type MarkedNotice = { id: string; name: string; computer: string; app: boolean };

/**
 * On a computer added just now, how many other devices are marked as the owner's own there already,
 * to say once: `computer` is that one, as the app names it.
 */
export type AlreadyNotice = { id: string; computer: string; count: number };

/** Who made the code a device joined with; no name: the engine's owner, who gave none. */
export type MadeBy = { name?: string; you?: true };

/**
 * Another device that joined as this person, said until they close it or the device is gone: its
 * name, the computer it joined as the app calls it, and who made its code.
 */
export type JoinedNotice = { id: string; name: string; computer: string; by: MadeBy };

/** A control, line or paragraph break, or a format character other than a joiner. */
const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}]|(?!\u200d)\p{Cf}/u;
/** A character that shows: not a space, a mark on another, or a control or format character. */
const VISIBLE = /[^\s\p{M}\p{C}\p{Z}]/u;

/** A name the engine takes (its `isDeviceName`): one line, within its length, with one that shows. */
export function isDeviceName(value: string): boolean {
  if ([...value].length > MAX_DEVICE_NAME_CHARS) return false;
  return !NOT_ONE_LINE.test(value) && VISIBLE.test(value);
}
