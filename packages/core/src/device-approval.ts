// Approving a waiting device from inside Clawtrate (docs/design/setup-effortless.md §5).
//
// The waiting device shows a code made from its own public key. A connection with admin lists
// the gateway's pending requests and, for one, shows that request's code among a few made up
// here; the person picks the one the waiting device shows. A right pick approves with the
// gateway's own `device.pair.approve`, by request id, after the request is read again and still
// has the key, roles and scopes shown. Afterwards the paired device is read back; anything other
// than the key and access shown is removed at once and said. Nothing here is inferred from what
// a device reports about itself: its name, platform and app are shown as reported.
//
// A device already paired that asks for more (`isRepair`) offers no code: the gateway ties its
// request to a device it already knows. It is shown with what it holds now, read from the same
// list, beside what it asks to add, and approved only while the result stays within the six
// without the gateway's settings (`operator.admin`) or approving devices (`operator.pairing`).
// Afterwards the paired device must hold exactly both; if it doesn't, the sheet says what differs
// and the person may remove it. Nothing of a device already paired is removed here without that
// press.

/** Requests kept and shown, newest first; past it, `omitted` counts the rest. */
export const MAX_DEVICE_REQUESTS = 16;
/** A reported name, platform or app, as shown, in characters. */
export const MAX_REPORTED_CHARS = 64;
/** The same as JSON: two units for a character past the basic plane, and the quotes. */
export const MAX_REPORTED_JSON_CHARS = 2 * MAX_REPORTED_CHARS + 2;
/** Codes offered for one request: its own and the made-up ones. */
export const PAIR_CODE_CHOICES = 4;

/** Why a request isn't approved here; it is still listed, and Deny still works. */
export type DeviceRequestBlock =
  /** It asks for a role other than `operator` (a machine): Machines handles those. */
  | "not-operator"
  /**
   * The device is already paired and asks for more, but what it holds now can't be told: the list
   * doesn't name it among the paired devices, or its token and its pairing hold different access.
   */
  | "repair"
  /** Already paired as more than an operator device, or holding access Clawtrate can't name. */
  | "paired-beyond"
  /** Already paired, and with this it could change the gateway's settings (`operator.admin`). */
  | "asks-settings"
  /** Already paired, and with this it could approve other devices (`operator.pairing`). */
  | "asks-pairing"
  /** Already paired, and it asks for nothing it doesn't hold. */
  | "nothing-new"
  /** It asks for a scope outside the six Clawtrate can name. */
  | "unknown-scope"
  /** Its key isn't a raw Ed25519 key, or its device id isn't that key's hash. */
  | "bad-key"
  /** Another waiting request shows the same code: neither is picked; deny both and ask again. */
  | "same-code"
  /** More requests wait than are shown: none is picked until the hidden ones are cleared. */
  | "too-many";

/** What a device already paired holds now, read from the same list as its request for more. */
export type DeviceHolding = {
  /** The name the gateway keeps for it: one given it (`operatorLabel`), else its own report. */
  name: string | null;
  /** `name` is what the device reported (`displayName`), not a name given it. */
  nameReported: boolean;
  scopes: string[];
};

/** A pending request as the gateway listed it, cleaned and bounded. */
export type DeviceRequest = {
  requestId: string;
  deviceId: string;
  publicKey: string;
  /** Written by the device itself: shown as reported. Null when it sent none. */
  name: string | null;
  platform: string | null;
  app: string | null;
  /** The address the gateway saw (`remoteIp`), when it reports one. */
  remoteIp: string | null;
  /** The web page it says it came from (`browserOrigin`), when it sent one. */
  origin: string | null;
  /**
   * SHA-256 of that origin whole, before it is cut for display, or null for none: what a request
   * read again is compared by.
   */
  originDigest: string | null;
  roles: string[];
  /** Everything it asks for; for a device already paired, what it holds as well. */
  scopes: string[];
  /** When the gateway filed it (`ts`). */
  at: number;
  /** The device is already paired and asks for more (`isRepair`): it takes no code. */
  repair: boolean;
  /** For a device already paired: what it holds now, when the same list says. */
  paired: DeviceHolding | null;
  blocked: DeviceRequestBlock | null;
  /** The codes to pick from, its own among them. Empty when it is blocked. */
  choices: string[];
  /** A pick or "None of these match" on this host already approved nothing for it. */
  spent: boolean;
  /** A decision on it is under way on this host: it takes no other until that one ends. */
  deciding: boolean;
};

export type DeviceRequestsState = {
  /** `admin`: listed and decided here. `notice`: a connection without admin saw a request. */
  access: "admin" | "notice" | "none";
  requests: DeviceRequest[];
  omitted: number;
  /** Requests seen asking on a connection without admin, until they end or expire. */
  noticed: number;
  /** The one request this host opens by itself, when it is the only one and not yet shown. */
  prompt: string | null;
  /** The last list read failed: its message. */
  error: string | null;
  /**
   * The connection the list was read on. A decision carries it back, and one made on a list an
   * earlier connection published sends nothing.
   */
  listedOn: number;
  /**
   * Approvals this client has learned of on its gateways, by the gateway's event or by a device
   * newly paired in a list read: raised, never lowered (Connect a phone takes its code off when it
   * changes).
   */
  approvals: number;
};

/**
 * A list read a caller waited for (`readNow`): `fresh` when a list at least as new as that read
 * was applied; otherwise `error` says why, or is null when the connection changed or has no
 * admin.
 */
export type DeviceListRead = { fresh: boolean; error: string | null };

/** What a decision did, for the sheet to say. */
export type DeviceDecision =
  | { kind: "approved"; deviceId: string }
  /** A code that isn't this request's: nothing approved, and this request takes no other pick here. */
  | { kind: "wrong-code" }
  | { kind: "none-match" }
  | { kind: "denied" }
  /** Decided elsewhere, expired or superseded: the gateway no longer lists it. */
  | { kind: "gone" }
  /** Not among the requests shown, while more wait than are shown: it may be one of those. */
  | { kind: "not-shown" }
  /** The request read again has another key, roles or scopes than shown: nothing approved. */
  | { kind: "changed"; what: string[] }
  /** A device already paired was given exactly what it held and what it asked to add. */
  | { kind: "access-approved"; deviceId: string; holds: string[] }
  /**
   * A device already paired was approved, then holds other than shown (`what`). `holds` is what
   * its one live operator token holds as read now, or null when it hasn't exactly one: never
   * the pairing's list. It stays paired: removing it is the person's press.
   */
  | { kind: "access-differs"; deviceId: string; what: string[]; holds: string[] | null }
  /** Approved, then the paired device had other access than shown: its pairing was removed. */
  | { kind: "undone"; what: string[] }
  /** As `undone`, but removing it failed, as the gateway said or before it was sent. */
  | { kind: "undo-failed"; what: string[]; message: string }
  /**
   * As `undone`, but the removal's answer was lost or its read-back didn't arrive: whether the
   * pairing is still there isn't known.
   */
  | { kind: "undo-unknown"; what: string[] }
  /** The gateway refused: its message. */
  | { kind: "refused"; message: string }
  /** The answer was lost: what the gateway did isn't known. */
  | { kind: "unknown" }
  /** The connection changed before the approval was sent: nothing was approved. */
  | { kind: "interrupted" }
  /**
   * The read before approving failed without a refusal from the gateway (its answer was lost,
   * or it timed out): no approval was sent.
   */
  | { kind: "unread"; message: string }
  /** Not offered here: not admin, a read-only host, or a blocked request. */
  | { kind: "not-allowed" };

/** What a sheet showed of a request from a device already paired, sent back with its press. */
export type ShownRequest = {
  deviceId: string;
  publicKey: string;
  roles: string[];
  /** Everything it asked for. */
  scopes: string[];
  originDigest: string | null;
  /** What it held. */
  holds: string[];
};
