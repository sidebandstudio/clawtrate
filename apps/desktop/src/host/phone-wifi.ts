// A phone on the same Wi-Fi as this computer, on its own engine as its owner: the listener on the
// local network turned on and a code made for it, the phone that joined with it removed, and
// sharing turned off. With Tailscale, the engine's entry there turned on and a code made for the
// address it serves, or that entry turned off. Each answer is a kind: the engine's words never
// leave here, and its pin leaves only inside the code's link. Remove takes only a phone that joined
// with a code made here.
import type {
  ClawtrateState,
  EngineKeyRenewal,
  PhoneAddressCode,
  PhoneRemoval,
  PhoneTailscaleCode,
  PhoneWifiCode,
  SharingOff,
  TailscaleLook,
  TailscaleOff,
  TailscaleProblem,
  WifiOn,
  WifiProblem,
} from "@clawtrate/core";
import {
  EngineRefusal,
  engineLink,
  keyMissing,
  NotAvailable,
  parseEngineLink,
} from "@clawtrate/engine-client";
import { lanPortTaken } from "@clawtrate/engine/wire";

/** What is used of this computer's engine: a call as its owner. */
export interface OwnerCalls {
  call(kind: string, payload: Record<string, unknown>): Promise<unknown>;
}

/**
 * And the engine's word that a code was redeemed, by the code's id; and the client's state, which
 * says which engine it is connected to now, with what grant, and whether that engine has a tunnel.
 */
export interface OwnerEngine extends OwnerCalls {
  onDevicePaired(listener: (paired: { codeId: string; deviceId: string }) => void): () => void;
  readonly state?: Pick<ClawtrateState, "connection">;
}

/** How many of the latest codes made here, and of the phones that joined with them, are kept. */
export const KEPT_CODES = 8;

/** The port in the engine's refusal for a port another program holds; undefined for any other. */
export function takenPort(error: unknown): number | undefined {
  if (!(error instanceof EngineRefusal)) return undefined;
  const port = Number(/\d+/.exec(error.reason)?.[0]);
  return Number.isInteger(port) && error.reason === lanPortTaken(port) ? port : undefined;
}

/** Why the engine refused to turn the local network on, as a kind. */
export function wifiProblem(error: unknown): WifiProblem {
  const port = takenPort(error);
  if (port !== undefined) return { kind: "port-taken", port };
  return keyMissing(error) ?? { kind: "failed" };
}

/** Turns the local network on, when it isn't: on, or why not, as a kind. */
export async function wifiOn(engine: OwnerCalls, caller: () => boolean): Promise<WifiOn> {
  const failed = { kind: "failed" } as const;
  if (!caller()) return failed;
  let on: unknown;
  try {
    on = await engine.call("lan.on", {});
  } catch (error) {
    return wifiProblem(error);
  }
  const { addresses } = (on ?? {}) as { addresses?: unknown };
  return Array.isArray(addresses) && addresses.length === 0
    ? { kind: "no-network" }
    : { kind: "on" };
}

/** A code the engine made, as a link for `host`, or failed: only a link the phone reads back. */
function madeCode(made: unknown, lan: boolean): PhoneWifiCode {
  const { code, host, pin, key, expiresAt, codeId, waitsForMark } = (made ?? {}) as Record<
    string,
    unknown
  >;
  if (typeof code !== "string" || typeof host !== "string" || typeof expiresAt !== "number")
    return { kind: "failed" };
  if (lan !== (typeof pin === "string")) return { kind: "failed" };
  // An engine from before the key's name in codes gives none.
  const named = typeof key === "string" ? key : undefined;
  const link = engineLink(host, code, lan ? (pin as string) : undefined, named);
  const read = parseEngineLink(link);
  if (read === null || read.pin !== pin) return { kind: "failed" };
  const id = typeof codeId === "string" ? { codeId } : {};
  const waits = waitsForMark === true ? { waitsForMark: true as const } : {};
  return { kind: "made", link, expiresAtMs: expiresAt, ...id, ...waits };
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

/** The same page and owner connection, and for Tailscale the engine the sheet named. */
function phoneTarget(engine: OwnerEngine, caller: () => boolean, tunnelFor?: string) {
  const asked = engine.state?.connection;
  return (): boolean => {
    const connection = engine.state?.connection;
    // A fixed owner without connection state can answer only Wi-Fi and typed addresses.
    if (!asked) return !connection && tunnelFor === undefined && caller();
    return (
      caller() &&
      connection !== undefined &&
      connection.status === "connected" &&
      connection.engine === true &&
      connection.gatewayId !== null &&
      connection.gatewayId === asked.gatewayId &&
      connection.target === asked.target &&
      connection.hello === asked.hello &&
      connection.scopes.includes("owner") &&
      (tunnelFor === undefined ||
        (connection.gatewayId === tunnelFor && connection.tunnel !== undefined))
    );
  };
}

/** The active machine in the desktop window. Switching leaves the local client connected. */
export interface ShownView {
  isLocal(): boolean;
  subscribe(listener: () => void): () => void;
}

const LOOK_REASONS = [
  "not-found",
  "not-signed-in",
  "not-running",
  "no-https",
  "version",
  "not-supported",
  "failed",
] as const;
const ON_REASONS = [...LOOK_REASONS, "no-port", "pending", "slow"] as const;
const OFF_REASONS = [...LOOK_REASONS, "slow"] as const;

/** A reason of `known`, else `failed`: never another guess. */
const reasonOf = <R extends string>(known: readonly R[], reason: unknown): R | "failed" =>
  known.find((each) => each === reason) ?? "failed";

/** A call the engine refused, or doesn't know (one before the tunnel), is `refused`; else failed. */
const thrown = (error: unknown): "refused" | "failed" =>
  error instanceof EngineRefusal || error instanceof NotAvailable ? "refused" : "failed";

/** The engine's answer to `tunnel.on`: the host its entry serves the engine at, or why none. */
export function tunnelHost(on: unknown): { host: string } | { reason: TailscaleProblem } {
  const { result, host, reason } = (on ?? {}) as Record<string, unknown>;
  if (result === "on" && typeof host === "string" && host !== "") return { host };
  return { reason: result === "failed" ? reasonOf(ON_REASONS, reason) : "failed" };
}

/**
 * With Tailscale: the engine's entry turned on, when it isn't, then a code for the host the engine
 * saw that entry serve it at, each step only while `target` still holds, and the code given only if
 * it still holds once made. A code for any other host is not given.
 */
export async function phoneTailscaleCode(
  engine: OwnerCalls,
  target: () => boolean,
): Promise<PhoneTailscaleCode> {
  const refused = { kind: "failed", reason: "refused" } as const;
  if (!target()) return refused;
  let on: { host: string } | { reason: TailscaleProblem };
  try {
    on = tunnelHost(await engine.call("tunnel.on", {}));
  } catch (error) {
    // Nothing of the error: its words are the engine's.
    return { kind: "failed", reason: thrown(error) };
  }
  if ("reason" in on) return { kind: "failed", reason: on.reason };
  if (!target()) return refused;
  let made: PhoneWifiCode;
  try {
    made = madeCode(await engine.call("device.code.create", { host: on.host }), false);
  } catch (error) {
    // The entry stays on; a new key, then Turn on again, makes the code.
    return keyMissing(error) ?? { kind: "failed", reason: thrown(error) };
  }
  if (made.kind !== "made" || parseEngineLink(made.link)?.host !== on.host)
    return { kind: "failed", reason: "failed" };
  return target() ? made : refused;
}

/** Turn off Tailscale: only the engine's own entry comes down; one it didn't add, or one changed, stays. */
export async function tailscaleOff(
  engine: OwnerCalls,
  target: () => boolean,
): Promise<TailscaleOff> {
  if (!target()) return { kind: "failed", reason: "refused" };
  let off: unknown;
  try {
    off = await engine.call("tunnel.off", {});
  } catch (error) {
    return { kind: "failed", reason: thrown(error) };
  }
  const { result, removed, entry, reason } = (off ?? {}) as Record<string, unknown>;
  if (result === "off" && (removed === true || entry === "none" || entry === "gone"))
    return { kind: "off" };
  if (result === "off" && (entry === "changed" || entry === "not-ours"))
    return { kind: "left", entry };
  // Not off yet: Tailscale may still add the entry, which the engine then removes.
  if (result === "failed" && reason === "pending") return { kind: "pending" };
  return { kind: "failed", reason: result === "failed" ? reasonOf(OFF_REASONS, reason) : "failed" };
}

/**
 * A screen's look at Tailscale as it opens: the engine looks, unless it just did, and its shell
 * shows what it saw. A look that couldn't read Tailscale (`failed`) tells nothing of the entry.
 */
export async function tailscaleLook(
  engine: OwnerCalls,
  target: () => boolean,
): Promise<TailscaleLook> {
  if (!target()) return { kind: "failed", reason: "refused" };
  let looked: unknown;
  try {
    looked = await engine.call("tunnel.look", {});
  } catch (error) {
    return { kind: "failed", reason: thrown(error) };
  }
  const { tunnel } = (looked ?? {}) as Record<string, unknown>;
  const { available, reason } = (tunnel ?? {}) as Record<string, unknown>;
  if (typeof available !== "boolean" || (!available && reason === "failed"))
    return { kind: "failed", reason: "failed" };
  return { kind: "looked" };
}

/** The app on its background engine is a device. It can read availability there,
 * never the owner's details or any of the commands that change sharing. */
export async function backgroundTailscaleLook(
  client: Partial<OwnerCalls> & { readonly state: Pick<ClawtrateState, "connection"> },
  id: string,
  shown: string | null | undefined,
): Promise<TailscaleLook> {
  const { connection: c } = client.state;
  if (
    !client.call ||
    !id ||
    id !== shown ||
    c.gatewayId !== id ||
    c.status !== "connected" ||
    !c.engine ||
    !c.tunnel ||
    !c.scopes.includes("read")
  )
    return { kind: "failed", reason: "refused" };
  try {
    const result = (await client.call("tunnel.look", {})) as { tunnel?: { available?: unknown } };
    const available = result?.tunnel?.available;
    if (typeof available === "boolean") return { kind: "looked", available };
  } catch {
    /* Keep the last reason visible. */
  }
  return { kind: "failed", reason: "failed" };
}

/** The host's side of the three, on this computer's engine. */
export interface PhoneWifiHost {
  code(caller: () => boolean): Promise<PhoneWifiCode>;
  on(caller: () => boolean): Promise<WifiOn>;
  addressCode(address: string, caller: () => boolean): Promise<PhoneAddressCode>;
  remove(deviceId: string, caller: () => boolean): Promise<PhoneRemoval>;
  sharingOff(caller: () => boolean): Promise<SharingOff>;
  /**
   * With Tailscale on the engine `engineId` names; one ask of the two at a time, the next `busy`.
   * Turn off sharing takes away a code being made, and none is asked for while it is under way.
   */
  tailscaleCode(engineId: string, caller: () => boolean): Promise<PhoneTailscaleCode>;
  tailscaleOff(engineId: string, caller: () => boolean): Promise<TailscaleOff>;
  /** A look at Tailscale on that engine, beside either ask: it asks for no change. */
  tailscaleLook(engineId: string, caller: () => boolean): Promise<TailscaleLook>;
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

/** Keep only the ids of codes made here and the phones that joined with them for Remove. */
export function phoneWifiHost(engine: OwnerEngine, shown?: ShownView): PhoneWifiHost {
  const made = new Set<string>();
  const joined = new Set<string>();
  const unfollow = engine.onDevicePaired(({ codeId, deviceId }) => {
    if (made.has(codeId)) keep(joined, deviceId);
  });
  // All three ways to make a code share a generation. A new request, leaving this machine
  // (even briefly) or turning off sharing invalidates the old one without undoing the route.
  let tailscale = false;
  let generation = 0;
  let turningOffSharing = 0;
  const unwatch = shown?.subscribe(() => {
    if (!shown.isLocal()) generation += 1;
  });
  const local = (caller: () => boolean) => () => caller() && (shown?.isLocal() ?? true);
  const make = async <T extends PhoneWifiCode | PhoneTailscaleCode>(
    caller: () => boolean,
    request: (current: () => boolean) => Promise<T>,
    refused: T,
    tunnelFor?: string,
  ): Promise<T> => {
    const target = phoneTarget(engine, local(caller), tunnelFor);
    const started = ++generation;
    const current = () => generation === started && turningOffSharing === 0 && target();
    const answer = await request(current);
    // A call already sent can still make a code. Neither return its link nor keep its id.
    if (!current()) return refused;
    if (answer.kind === "made" && answer.codeId !== undefined) keep(made, answer.codeId);
    return answer;
  };
  const oneAtATime = async <T>(busy: T, work: () => Promise<T>): Promise<T> => {
    if (tailscale) return busy;
    tailscale = true;
    try {
      return await work();
    } finally {
      tailscale = false;
    }
  };
  return {
    code: (caller) => make(caller, (current) => phoneWifiCode(engine, current), { kind: "failed" }),
    on: (caller) => wifiOn(engine, caller),
    addressCode: (address, caller) =>
      make(caller, (current) => phoneAddressCode(engine, address, current), { kind: "failed" }),
    async remove(deviceId, caller) {
      if (!joined.has(deviceId)) return { kind: "failed" };
      const answer = await removePhone(engine, deviceId, caller);
      if (answer.kind === "removed") joined.delete(deviceId);
      return answer;
    },
    async sharingOff(caller) {
      generation += 1;
      turningOffSharing += 1;
      try {
        return await sharingOff(engine, caller);
      } finally {
        turningOffSharing -= 1;
      }
    },
    tailscaleCode: (engineId, caller) =>
      oneAtATime({ kind: "failed", reason: "busy" }, () =>
        make(
          caller,
          (current) => phoneTailscaleCode(engine, current),
          { kind: "failed", reason: "refused" },
          engineId,
        ),
      ),
    tailscaleOff: (engineId, caller) =>
      oneAtATime({ kind: "failed", reason: "busy" }, () =>
        tailscaleOff(engine, phoneTarget(engine, local(caller), engineId)),
      ),
    tailscaleLook: (engineId, caller) =>
      tailscaleLook(engine, phoneTarget(engine, local(caller), engineId)),
    renewKey: (caller) => renewKey(engine, caller),
    stop() {
      unfollow();
      generation += 1;
      unwatch?.();
    },
  };
}
