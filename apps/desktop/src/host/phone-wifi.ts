// A phone on the same Wi-Fi as this computer, on its own engine as its owner: the listener on the
// local network turned on and a code made for it, the phone that joined with it removed, and
// sharing turned off. Each answer is a kind: the engine's words never leave here, and its pin
// leaves only inside the code's link. Remove takes only a phone that joined with a code made here.
import type {
  EngineKeyRenewal,
  PhoneAddressCode,
  PhoneRemoval,
  PhoneWifiCode,
  SharingOff,
  WifiOn,
} from "@clawtrate/core";
import { EngineRefusal, engineLink, keyMissing, parseEngineLink } from "@clawtrate/engine-client";
import { lanPortTaken } from "@clawtrate/engine/wire";

/** What is used of this computer's engine: a call as its owner. */
export interface OwnerCalls {
  call(kind: string, payload: Record<string, unknown>): Promise<unknown>;
}

/** And the engine's word that a code was redeemed, by the code's id. */
export interface OwnerEngine extends OwnerCalls {
  onDevicePaired(listener: (paired: { codeId: string; deviceId: string }) => void): () => void;
}

/** How many of the latest codes made here, and of the phones that joined with them, are kept. */
export const KEPT_CODES = 8;

/** The port in the engine's refusal for a port another program holds; undefined for any other. */
function takenPort(error: unknown): number | undefined {
  if (!(error instanceof EngineRefusal)) return undefined;
  const port = Number(/\d+/.exec(error.reason)?.[0]);
  return Number.isInteger(port) && error.reason === lanPortTaken(port) ? port : undefined;
}

/** Turns the local network on, when it isn't: on, or why not, as a kind. */
export async function wifiOn(engine: OwnerCalls, caller: () => boolean): Promise<WifiOn> {
  const failed = { kind: "failed" } as const;
  if (!caller()) return failed;
  let on: unknown;
  try {
    on = await engine.call("lan.on", {});
  } catch (error) {
    const port = takenPort(error);
    return port === undefined ? (keyMissing(error) ?? failed) : { kind: "port-taken", port };
  }
  const { addresses } = (on ?? {}) as { addresses?: unknown };
  return Array.isArray(addresses) && addresses.length === 0
    ? { kind: "no-network" }
    : { kind: "on" };
}

/** A code the engine made, as a link for `host`, or failed: only a link the phone reads back. */
function madeCode(made: unknown, lan: boolean): PhoneWifiCode {
  const { code, host, pin, key, expiresAt, codeId } = (made ?? {}) as Record<string, unknown>;
  if (typeof code !== "string" || typeof host !== "string" || typeof expiresAt !== "number")
    return { kind: "failed" };
  if (lan !== (typeof pin === "string")) return { kind: "failed" };
  // An engine from before the key's name in codes gives none.
  const named = typeof key === "string" ? key : undefined;
  const link = engineLink(host, code, lan ? (pin as string) : undefined, named);
  const read = parseEngineLink(link);
  if (read === null || read.pin !== pin) return { kind: "failed" };
  const id = typeof codeId === "string" ? { codeId } : {};
  return { kind: "made", link, expiresAtMs: expiresAt, ...id };
}

/**
 * Turns the local network on, when it isn't, and makes a code for it, each step only while `caller`
 * is still the page that asked. With no private address, no code is asked for.
 */
export async function phoneWifiCode(
  engine: OwnerCalls,
  caller: () => boolean,
): Promise<PhoneWifiCode> {
  const on = await wifiOn(engine, caller);
  if (on.kind !== "on") return on;
  if (!caller()) return { kind: "failed" };
  try {
    return madeCode(await engine.call("device.code.create", { lan: true }), true);
  } catch (error) {
    // Only as a kind: its words are the engine's.
    return keyMissing(error) ?? { kind: "failed" };
  }
}

/**
 * The host of a secure address the person typed: `https://` and a name or address, with a port only
 * when it isn't 443, and nothing else (no path, query, fragment or sign-in). Null for anything else.
 */
export function addressHost(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || url.hostname === "") {
    return null;
  }
  // The URL drops the port 443 for https already, as the engine's own hosts leave it out.
  return url.host.toLowerCase();
}

/** A code that leads to the secure address the person typed, made by the engine for that host. */
export async function phoneAddressCode(
  engine: OwnerCalls,
  address: string,
  caller: () => boolean,
): Promise<PhoneAddressCode> {
  const host = addressHost(address);
  if (host === null || !caller()) return { kind: "failed" };
  try {
    const made = madeCode(await engine.call("device.code.create", { host }), false);
    return made.kind === "made" ? made : { kind: "failed" };
  } catch (error) {
    return keyMissing(error) ?? { kind: "failed" };
  }
}

/** Has the engine make a new key, where the one devices check is gone or can't be read. */
export async function renewKey(
  engine: OwnerCalls,
  caller: () => boolean,
): Promise<EngineKeyRenewal> {
  if (!caller()) return { kind: "failed" };
  try {
    const { key, byHand } = (await engine.call("key.renew", {})) as Record<string, unknown>;
    if (typeof byHand === "string") return { kind: "by-hand", command: byHand };
    return { kind: typeof key === "string" ? "made" : "failed" };
  } catch {
    return { kind: "failed" };
  }
}

/** Turns sharing off: every device out, every code dropped, and the local network down. */
export async function sharingOff(engine: OwnerCalls, caller: () => boolean): Promise<SharingOff> {
  if (!caller()) return { kind: "failed" };
  try {
    await engine.call("sharing.off", {});
    return { kind: "off" };
  } catch {
    return { kind: "failed" };
  }
}

/** Removes the device that joined: its session revoked, so it stops working at once. */
export async function removePhone(
  engine: OwnerCalls,
  deviceId: string,
  caller: () => boolean,
): Promise<PhoneRemoval> {
  if (!caller()) return { kind: "failed" };
  try {
    await engine.call("device.revoke", { deviceId });
    return { kind: "removed" };
  } catch {
    return { kind: "failed" };
  }
}

/** The host's side of the three, on this computer's engine. */
export interface PhoneWifiHost {
  code(caller: () => boolean): Promise<PhoneWifiCode>;
  on(caller: () => boolean): Promise<WifiOn>;
  addressCode(address: string, caller: () => boolean): Promise<PhoneAddressCode>;
  remove(deviceId: string, caller: () => boolean): Promise<PhoneRemoval>;
  sharingOff(caller: () => boolean): Promise<SharingOff>;
  renewKey(caller: () => boolean): Promise<EngineKeyRenewal>;
  /** Stops following the engine's word that a code was redeemed. */
  stop(): void;
}

/** Adds `value` last to `set`, keeping only the latest `KEPT_CODES`. */
export function keep(set: Set<string>, value: string): void {
  set.delete(value);
  set.add(value);
  for (const old of set) if (set.size > KEPT_CODES) set.delete(old);
}

/**
 * The three on `engine`, which keeps the ids of the codes it made and of the phones that joined
 * with them, so Remove never reaches a device that didn't join with a code made here.
 */
export function phoneWifiHost(engine: OwnerEngine): PhoneWifiHost {
  const made = new Set<string>();
  const joined = new Set<string>();
  const unfollow = engine.onDevicePaired(({ codeId, deviceId }) => {
    if (made.has(codeId)) keep(joined, deviceId);
  });
  return {
    async code(caller) {
      const answer = await phoneWifiCode(engine, caller);
      if (answer.kind === "made" && answer.codeId !== undefined) keep(made, answer.codeId);
      return answer;
    },
    on: (caller) => wifiOn(engine, caller),
    async addressCode(address, caller) {
      const answer = await phoneAddressCode(engine, address, caller);
      if (answer.kind === "made" && answer.codeId !== undefined) keep(made, answer.codeId);
      return answer;
    },
    async remove(deviceId, caller) {
      if (!joined.has(deviceId)) return { kind: "failed" };
      const answer = await removePhone(engine, deviceId, caller);
      if (answer.kind === "removed") joined.delete(deviceId);
      return answer;
    },
    sharingOff: (caller) => sharingOff(engine, caller),
    renewKey: (caller) => renewKey(engine, caller),
    stop: unfollow,
  };
}
