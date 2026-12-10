// A phone on the same Wi-Fi as this computer, on its own engine as its owner: the listener on the
// local network turned on and a code made for it, the phone that joined with it removed, and
// sharing turned off. Each answer is a kind: the engine's words never leave here, and its pin
// leaves only inside the code's link. Remove takes only a phone that joined with a code made here.
import type { PhoneRemoval, PhoneWifiCode, SharingOff } from "@clawtrate/core";
import { EngineRefusal, engineLink, parseEngineLink } from "@clawtrate/engine-client";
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

/**
 * Turns the local network on, when it isn't, and makes a code for it, each step only while `caller`
 * is still the page that asked. With no private address, no code is asked for.
 */
export async function phoneWifiCode(
  engine: OwnerCalls,
  caller: () => boolean,
): Promise<PhoneWifiCode> {
  const failed = { kind: "failed" } as const;
  if (!caller()) return failed;
  let on: unknown;
  try {
    on = await engine.call("lan.on", {});
  } catch (error) {
    const port = takenPort(error);
    return port === undefined ? failed : { kind: "port-taken", port };
  }
  const { addresses } = (on ?? {}) as { addresses?: unknown };
  if (Array.isArray(addresses) && addresses.length === 0) return { kind: "no-network" };
  if (!caller()) return failed;
  try {
    const made = (await engine.call("device.code.create", { lan: true })) as Record<
      string,
      unknown
    >;
    const { code, host, pin, expiresAt, codeId } = made ?? {};
    if (typeof code !== "string" || typeof host !== "string" || typeof pin !== "string")
      return failed;
    if (typeof expiresAt !== "number") return failed;
    const link = engineLink(host, code, pin);
    // Only a link the phone reads back as one, with its pin.
    if (parseEngineLink(link)?.pin !== pin) return failed;
    const id = typeof codeId === "string" ? { codeId } : {};
    return { kind: "made", link, expiresAtMs: expiresAt, ...id };
  } catch {
    // Nothing of the error: its words are the engine's.
    return failed;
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
  remove(deviceId: string, caller: () => boolean): Promise<PhoneRemoval>;
  sharingOff(caller: () => boolean): Promise<SharingOff>;
  /** Stops following the engine's word that a code was redeemed. */
  stop(): void;
}

/** Adds `value` last to `set`, keeping only the latest `KEPT_CODES`. */
function keep(set: Set<string>, value: string): void {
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
    async remove(deviceId, caller) {
      if (!joined.has(deviceId)) return { kind: "failed" };
      const answer = await removePhone(engine, deviceId, caller);
      if (answer.kind === "removed") joined.delete(deviceId);
      return answer;
    },
    sharingOff: (caller) => sharingOff(engine, caller),
    stop: unfollow,
  };
}
