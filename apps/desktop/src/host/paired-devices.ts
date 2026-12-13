// Settings › Machines › Paired devices, on the desktop host: the devices let in to the engine in
// use, read with `devices.list`, and one of them renamed or removed (`device.rename`,
// `device.revoke`). A rename or remove is sent only on the list it was pressed on: the same client,
// the same engine and the same connection, for a device that list had. A reconnect, another
// machine, or a list read since takes that away, and nothing is sent. This app's own device is
// never removed here. Separate from the joining sheet's Remove (`phoneRemove`), which keeps its
// own guard.

import type {
  DeviceRefusal,
  DevicesStamp,
  ListedDevice,
  PairedDeviceChange,
  PairedDevicesRead,
} from "@clawtrate/core";
import { EngineRefusal, OutcomeUnknownError, type EngineClient } from "@clawtrate/engine-client";

/** The engine's refusals of a device command, by their exact words: only their kind crosses. */
const NOT_ALLOWED = "not allowed";
const REFUSALS: Record<string, DeviceRefusal> = {
  "No such device.": "gone",
  "That name can't be used.": "name",
  [NOT_ALLOWED]: "not-allowed",
};

/** Why a write changed nothing, as a kind. */
const refusalOf = (error: unknown): DeviceRefusal =>
  (error instanceof EngineRefusal && REFUSALS[error.reason]) || "other";

/**
 * The client in use for the devices of its engine, and this app's own device there when the host
 * knows it for certain: none on this computer's own engine.
 */
export type DevicesOn = { client: EngineClient; self: string | null };

/** The host's side of Paired devices, each answered for the app's own page only (`caller`). */
export interface PairedDevicesHost {
  list(caller: () => boolean): Promise<PairedDevicesRead>;
  rename(
    stamp: DevicesStamp,
    deviceId: string,
    name: string,
    caller: () => boolean,
  ): Promise<PairedDeviceChange>;
  remove(stamp: DevicesStamp, deviceId: string, caller: () => boolean): Promise<PairedDeviceChange>;
}

/** Where `client` is now: its engine, target and connection, while it is connected; else null. */
function stampOf(client: EngineClient): DevicesStamp | null {
  const { status, gatewayId, target, connectedAt } = client.state.connection;
  return status === "connected" && gatewayId !== null && connectedAt !== null
    ? { gatewayId, target, connectedAt }
    : null;
}

const sameStamp = (a: DevicesStamp, b: DevicesStamp) =>
  a.gatewayId === b.gatewayId && a.target === b.target && a.connectedAt === b.connectedAt;

/** A device as the list gives it, every field checked; null for anything else. */
function listedOf(value: unknown): ListedDevice | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, name, createdAt, lastSeenAt, connected } = value as Record<string, unknown>;
  if (typeof id !== "string" || id === "" || typeof name !== "string") return null;
  if (typeof createdAt !== "number" || typeof lastSeenAt !== "number") return null;
  if (typeof connected !== "boolean") return null;
  return { id, name, createdAt, lastSeenAt, connected };
}

/** Paired devices on the client `on` gives, as it is at each press. */
export function pairedDevicesHost(on: () => DevicesOn | null): PairedDevicesHost {
  /** The latest list read, where it was read, and its devices' ids. */
  let listed: { at: DevicesOn; stamp: DevicesStamp; ids: Set<string> } | null = null;

  /** The latest list, while a press on `stamp` is still on it and `deviceId` was in it. */
  const bound = (stamp: DevicesStamp, deviceId: string) => {
    const now = on();
    if (listed === null || now === null) return null;
    if (now.client !== listed.at.client || now.self !== listed.at.self) return null;
    const current = stampOf(now.client);
    if (current === null || !sameStamp(current, listed.stamp) || !sameStamp(stamp, listed.stamp))
      return null;
    return listed.ids.has(deviceId) ? listed : null;
  };

  /** One write on the list it was pressed on, and what became of it. */
  const change = async (
    stamp: DevicesStamp,
    deviceId: string,
    caller: () => boolean,
    send: (client: EngineClient) => Promise<unknown>,
  ): Promise<PairedDeviceChange> => {
    if (!caller()) return { kind: "failed", reason: "other" };
    const at = bound(stamp, deviceId);
    if (at === null) return { kind: "stale" };
    try {
      await send(at.at.client);
    } catch (error) {
      // Nothing of the error: its words are the engine's.
      return error instanceof OutcomeUnknownError
        ? { kind: "unknown" }
        : { kind: "failed", reason: refusalOf(error) };
    }
    return { kind: "done" };
  };

  return {
    async list(caller) {
      const at = on();
      if (!caller() || at === null) return { kind: "failed" };
      const before = stampOf(at.client);
      if (before === null) return { kind: "failed" };
      let value: unknown;
      try {
        value = await at.client.read("devices.list", {});
      } catch (error) {
        return error instanceof EngineRefusal && error.reason === NOT_ALLOWED
          ? { kind: "failed", notAllowed: true }
          : { kind: "failed" };
      }
      // Read on the connection it was asked on, and still the client in use.
      const now = on();
      const after = stampOf(at.client);
      if (!caller() || now?.client !== at.client || now.self !== at.self) return { kind: "failed" };
      if (after === null || !sameStamp(before, after)) return { kind: "failed" };
      if (!Array.isArray(value)) return { kind: "failed" };
      const devices: ListedDevice[] = [];
      for (const each of value) {
        const device = listedOf(each);
        if (device === null) return { kind: "failed" };
        devices.push(device);
      }
      listed = { at, stamp: before, ids: new Set(devices.map((device) => device.id)) };
      const self = at.self !== null && listed.ids.has(at.self) ? at.self : null;
      return { kind: "listed", stamp: before, devices, self };
    },
    rename: (stamp, deviceId, name, caller) =>
      change(stamp, deviceId, caller, (client) => client.call("device.rename", { deviceId, name })),
    remove(stamp, deviceId, caller) {
      // This app's own device is never removed here: that is Remove on its machine.
      if (deviceId === listed?.at.self) return Promise.resolve({ kind: "failed", reason: "other" });
      return change(stamp, deviceId, caller, (client) =>
        client.call("device.revoke", { deviceId }),
      );
    },
  };
}
