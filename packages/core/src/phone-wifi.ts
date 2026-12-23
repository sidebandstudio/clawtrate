// A phone on the same Wi-Fi as this computer: the desktop app on its own engine turns the engine's
// listener on the local network on and makes a code for it, says when a phone joined with that
// code, removes it, and turns sharing off. The host answers these for the app's own page only; a
// window only says what was pressed.

/** The engine on the local network, as the owner's connection shows it. */
export type LanState = {
  /** As the person last set it, kept across restarts. */
  on: boolean;
  /** While its listener is open. */
  listening: boolean;
  /**
   * To the engine's owner only, while it is on and does not listen: why (its port taken by another
   * program, its key gone, its key unreadable, or anything else), and the port it keeps there.
   */
  reason?: "port-taken" | "no-certificate" | "key-unreadable" | "failed";
  port?: number;
};

/**
 * No code can be made, nor the local network turned on: the engine's own key, which devices check,
 * is gone, or is there and can't be read. Only `engineKeyRenew` makes another.
 */
export type KeyMissing = { kind: "no-key"; why: "gone" | "unreadable" };

/** Make a new key: made; `by-hand`, the command that moves the old one, which the engine can't. */
export type EngineKeyRenewal =
  | { kind: "made" }
  | { kind: "by-hand"; command: string }
  | { kind: "failed" };

/**
 * A code for the local network: its link carries the address, the port and the engine's pin, and
 * the pin is nowhere else. Or why none was made, as a kind: never the engine's words.
 */
export type PhoneWifiCode =
  /** `codeId`, the code's own id and not the code, once the engine gives one. */
  | { kind: "made"; link: string; expiresAtMs: number; codeId?: string }
  /** Another program holds the port the engine keeps there. */
  | { kind: "port-taken"; port: number }
  /** The engine listens, and this computer has no private address. */
  | { kind: "no-network" }
  | KeyMissing
  | { kind: "failed" };

/** Turn off sharing: every device out, and the local network off. */
export type SharingOff = { kind: "off" } | { kind: "failed" };

/**
 * The latest phone or app that joined this computer's engine with a code, as the engine's
 * `device.paired` notice says it to the owner: the code's id (never the code), the device and the
 * name it gave.
 */
export type PhoneJoined = { codeId: string; deviceId: string; name: string };

/** Remove on the joined sheet: that device's session revoked. */
export type PhoneRemoval = { kind: "removed" } | { kind: "failed" };

/** Try again on the Sharing card: the local network turned on again, and no code made. */
export type WifiOn = { kind: "on" } | Exclude<PhoneWifiCode, { kind: "made" }>;

/** A code for a secure address the person typed: its link names that address, with no pin. */
export type PhoneAddressCode =
  | Extract<PhoneWifiCode, { kind: "made" }>
  | KeyMissing
  | { kind: "failed" };

/** The longest typed address the host reads. */
export const MAX_PHONE_ADDRESS_CHARS = 300;
