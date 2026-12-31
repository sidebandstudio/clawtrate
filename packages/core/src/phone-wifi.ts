// A phone on the same Wi-Fi as this computer: the desktop app on its own engine turns the engine's
// listener on the local network on and makes a code for it, says when a phone joined with that
// code, removes it, and turns sharing off. With Tailscale, the same for the engine's entry in
// Tailscale, turned off on its own. The host answers these for the app's own page only; a window
// only says what was pressed.

import type { ClawtrateState } from "./types.ts";

/** Connect a device in this computer's menu is only for its own, unshared engine. */
export function offersDeviceCode({
  connection,
  engineWork,
  engineCopied,
  hasTeam,
}: ClawtrateState): boolean {
  return (
    connection.engine === true &&
    connection.status === "connected" &&
    connection.gatewayId !== null &&
    connection.scopes.includes("owner") &&
    !connection.otherComputer?.current &&
    hasTeam === false &&
    !connection.onlyReads &&
    !connection.cantRunComputer &&
    !connection.ownersAlone &&
    !engineWork?.joined &&
    !engineCopied?.state &&
    (connection.lan !== undefined || connection.tunnel !== undefined)
  );
}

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

/**
 * No code is made: several people use the engine, and no device can be marked as the owner's there
 * (`OwnMark`), so one that joined would wait for good.
 */
export type MarkMissing = { kind: "no-mark"; why: "unconfirmable" | "not-administrator" };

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
  /**
   * `codeId`, the code's own id and not the code, once the engine gives one. `waitsForMark`: a phone
   * that joins with it shows nothing until it is marked as the owner's.
   */
  | { kind: "made"; link: string; expiresAtMs: number; codeId?: string; waitsForMark?: true }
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

/** Why the local network couldn't be turned on. */
export type WifiProblem = Exclude<WifiOn, { kind: "on" | "no-network" }>;

/** A code for a secure address the person typed: its link names that address, with no pin. */
export type PhoneAddressCode =
  | Extract<PhoneWifiCode, { kind: "made" }>
  | KeyMissing
  | { kind: "failed" };

/** The longest typed address the host reads. */
export const MAX_PHONE_ADDRESS_CHARS = 300;

/** Why the engine's look says Tailscale can't serve it, as its owner's connection shows it. */
export type TunnelLookReason =
  | "not-found"
  | "not-signed-in"
  | "not-running"
  | "no-https"
  | "version"
  | "not-supported"
  | "failed";

/**
 * Tailscale on this computer, as the engine last looked at it: absent from an engine that has no
 * tunnel. Anyone sees `on` and `available`; the rest is its owner's alone. Never its name, its
 * address or its command.
 */
export type TunnelState = {
  /** To the owner: until the first look ends, and while a look runs. */
  looking?: boolean;
  /** To the owner: while the engine turns its entry on or off. */
  working?: boolean;
  /**
   * To the owner: Turn off came while the engine's add wasn't seen yet. It isn't certainly off
   * until the engine removes the entry once it shows, or the add's wait is over.
   */
  offPending?: boolean;
  available: boolean;
  /** To the owner: while it isn't available, why, when the look said. */
  reason?: TunnelLookReason;
  /** While an entry in Tailscale serves the engine. */
  on: boolean;
  /** To the owner, with `on`: whether the engine added that entry; one it didn't is removed only by hand. */
  ours?: boolean;
};

/**
 * Why With Tailscale made no code: the look's reasons; `no-port`, every port it may use serves
 * something else; `pending`, its entry isn't seen yet; `slow`, Tailscale took too long; `refused`,
 * the engine refused (it has no tunnel, or is closing); `busy`, the app's last ask is still under
 * way.
 */
export type TailscaleProblem =
  | TunnelLookReason
  | "no-port"
  | "pending"
  | "slow"
  | "refused"
  | "busy";

/**
 * With Tailscale: the engine's entry turned on, when it isn't, and a code made for the address
 * Tailscale serves it at, once the engine has seen that entry. Or why not, as a kind: with the
 * engine's key gone or unreadable, its entry may be on and no code is made.
 */
export type PhoneTailscaleCode =
  | Extract<PhoneWifiCode, { kind: "made" }>
  | KeyMissing
  | { kind: "failed"; reason: TailscaleProblem };

/**
 * Turn off Tailscale: the engine's own entry removed, or none was there. `left`: the entry that
 * serves the engine was changed since the engine added it, or the engine never added it, so it
 * stays as it is. `pending`: Tailscale may still be adding the engine's entry; the engine removes
 * it if it shows.
 */
export type TailscaleOff =
  | { kind: "off" }
  | { kind: "pending" }
  | { kind: "left"; entry: "changed" | "not-ours" }
  | { kind: "failed"; reason: Exclude<TailscaleProblem, "no-port" | "pending"> };

/**
 * A screen's look at Tailscale as it opens (`tunnel.look`): `looked`, and the state shows what the
 * engine saw, now or a moment ago; `failed`, the look couldn't read Tailscale or the call failed, so
 * nothing is known of the entry; `refused`, the host or the engine can't look, and the state stays
 * as the engine last recorded it.
 */
export type TailscaleLook =
  | { kind: "looked"; available?: boolean }
  | { kind: "failed"; reason: "failed" | "refused" };
