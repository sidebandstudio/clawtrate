// Settings › Machines › Paired devices, on the desktop host: the devices let in to the engine in
// use, read with `devices.list`, and one of them renamed, removed or marked as the owner's own
// (`device.rename`, `device.revoke`, `device.owner.set`), or no longer marked so from another
// computer (`device.owner.unmark`). A change is sent only on the list it was pressed on: the same
// client, engine, target and connection (its welcome's count), the latest list read there, and a
// device that list had, while this app's session there still manages devices. A reconnect, another
// machine, a list read since, or a lost grant takes that away, and nothing is sent. This app's own
// device is never removed here. Separate from the joining sheet's Remove (`phoneRemove`), which
// keeps its own guard.

import type {
  DeviceRefusal,
  DevicesStamp,
  ListedDevice,
  PairedDeviceChange,
  PairedDevicesRead,
} from "@clawtrate/core";
import {
  EngineRefusal,
  NOT_CONNECTED,
  NotAvailable,
  OutcomeUnknownError,
  type EngineClient,
} from "@clawtrate/engine-client";
import { MARK_WORDS } from "@clawtrate/engine/mark-words";
import { NO_SUCH_DEVICE } from "@clawtrate/engine/wire";

/** The engine's refusals of a device command, by their exact words: only their kind crosses. */
const NOT_ALLOWED = "not allowed";
const REFUSALS: Record<string, DeviceRefusal> = {
  [NO_SUCH_DEVICE]: "gone",
  "That name can't be used.": "name",
  [MARK_WORDS.wrongCode]: "code",
  [NOT_ALLOWED]: "not-allowed",
};

/**
 * What became of a write whose call failed: a refusal the engine gave, by its kind; one that never
 * went (not connected, or a command it doesn't have), as refused; anything else, whether it went or
 * not, unknown.
 */
export const failedWith = (error: unknown): PairedDeviceChange =>
  error instanceof EngineRefusal
    ? { kind: "failed", reason: REFUSALS[error.reason] ?? "other" }
    : error instanceof NotAvailable ||
        (error instanceof Error &&
          !(error instanceof OutcomeUnknownError) &&
          error.message === NOT_CONNECTED)
      ? { kind: "failed", reason: "other" }
      : { kind: "unknown" };

/**
 * The client in use for the devices of its engine, and this app's own device there when the host
 * knows it for certain: none on this computer's own engine. `ssh`: for a computer reached over SSH,
 * its id in the app's list and the name `ssh` reaches it by. `thisMac`: for this Mac's background
 * engine, as the host found it at this Mac's own address, its id in that list.
 */
export type DevicesOn = {
  client: EngineClient;
  self: string | null;
  ssh?: { homeId: string; name: string };
  thisMac?: { homeId: string };
};

/** A device that joined as this person: the client that told of it, its engine then, and its id. */
export type JoinedDevice = { client: EngineClient; gatewayId: string | null; deviceId: string };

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
  /**
   * Remove on the notice of a device that joined as this person, on the engine that told of it,
   * whichever is in use. A person's other devices are theirs to remove whatever their role, so only
   * the engine says no.
   */
  removeJoined(id: string, caller: () => boolean): Promise<PairedDeviceChange>;
  /**
   * Only the engine says whether this app may: the owner's on the engine's own computer, and for a
   * mark taken back another device of theirs too. `code`: what that device shows, for `mine`, which
   * the engine takes only with it.
   */
  mark(
    stamp: DevicesStamp,
    deviceId: string,
    mine: boolean,
    code: string | undefined,
    caller: () => boolean,
  ): Promise<PairedDeviceChange>;
}

/** Where `client` is: its engine, target and connection, while it is connected; else null. */
export type Connection = Omit<DevicesStamp, "list">;
export function connectionOf(client: EngineClient): Connection | null {
  const { status, gatewayId, target, hello } = client.state.connection;
  return status === "connected" && gatewayId !== null ? { gatewayId, target, hello } : null;
}

export const sameConnection = (a: Connection, b: Connection) =>
  a.gatewayId === b.gatewayId && a.target === b.target && a.hello === b.hello;

/** Whether this app's session there may manage its devices, as its welcome said. */
const manages = (client: EngineClient) => client.state.connection.canManage;

/** Who made its code, where the engine says so. */
function madeByOf(value: unknown): Pick<ListedDevice, "by"> {
  if (typeof value !== "object" || value === null) return {};
  const { name, you } = value as Record<string, unknown>;
  return { by: { ...(typeof name === "string" && { name }), ...(you === true && { you }) } };
}

/** A device as the list gives it, every field checked; null for anything else. */
function listedOf(value: unknown): ListedDevice | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, name, createdAt, lastSeenAt, connected, ...more } = value as Record<string, unknown>;
  const { ownerDevice, mayUnmark, cantChange, mayRemove, by, mayMark, waits, iphone, markCode } =
    more;
  if (typeof id !== "string" || id === "" || typeof name !== "string") return null;
  if (typeof createdAt !== "number" || typeof lastSeenAt !== "number") return null;
  if (typeof connected !== "boolean") return null;
  return {
    id,
    name,
    createdAt,
    lastSeenAt,
    connected,
    ...((ownerDevice === true || mayUnmark === true) && { mine: true }),
    ...(cantChange === true && { cantChange, ...(mayRemove === true && { mayRemove }) }),
    ...madeByOf(by),
    ...((mayMark === "alone" || mayMark === "team") && { mayMark }),
    ...(waits === true && { waits }),
    ...(iphone === true && { iphone }),
    ...(typeof markCode === "boolean" && { markCode }),
  };
}

/** Paired devices on the client `on` gives, as it is at each press; `joined`: a notice's device. */
export function pairedDevicesHost(
  on: () => DevicesOn | null,
  joined: (id: string) => JoinedDevice | null = () => null,
): PairedDevicesHost {
  /** The number of the latest list read. */
  let lists = 0;
  /**
   * The latest list read, where it was read, and its devices' ids. `away`: those whose mark this app
   * may take back from another computer than the engine's.
   */
  let listed: {
    at: DevicesOn;
    stamp: DevicesStamp;
    ids: Set<string>;
    away: Set<string>;
  } | null = null;

  /** The latest list, while a press on `stamp` is still on it and `deviceId` was in it. */
  const bound = (stamp: DevicesStamp, deviceId: string) => {
    const now = on();
    if (listed === null || now === null) return null;
    if (now.client !== listed.at.client || now.self !== listed.at.self) return null;
    const current = connectionOf(now.client);
    if (current === null || !sameConnection(current, listed.stamp)) return null;
    if (!sameConnection(stamp, listed.stamp) || stamp.list !== listed.stamp.list) return null;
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
    // The grant is read again for the write: one the list was read with may have gone since.
    if (!manages(at.at.client)) return { kind: "failed", reason: "not-allowed" };
    try {
      await send(at.at.client);
    } catch (error) {
      // Nothing of the error: its words are the engine's.
      return failedWith(error);
    }
    return { kind: "done" };
  };

  return {
    async list(caller) {
      const at = on();
      if (!caller() || at === null) return { kind: "failed" };
      const before = connectionOf(at.client);
      if (before === null) return { kind: "failed" };
      if (!manages(at.client)) return { kind: "failed", notAllowed: true };
      let value: unknown;
      try {
        value = await at.client.read("devices.list", {});
      } catch (error) {
        return error instanceof EngineRefusal && error.reason === NOT_ALLOWED
          ? { kind: "failed", notAllowed: true }
          : { kind: "failed" };
      }
      // Read on the connection it was asked on, by the client still in use, still managing.
      const now = on();
      const after = connectionOf(at.client);
      if (!caller() || now?.client !== at.client || now.self !== at.self) return { kind: "failed" };
      if (after === null || !sameConnection(before, after)) return { kind: "failed" };
      if (!manages(at.client)) return { kind: "failed", notAllowed: true };
      if (!Array.isArray(value)) return { kind: "failed" };
      const devices: ListedDevice[] = [];
      const away = new Set<string>();
      for (const each of value) {
        const device = listedOf(each);
        if (device === null) return { kind: "failed" };
        devices.push(device);
        if ((each as { mayUnmark?: unknown }).mayUnmark === true) away.add(device.id);
      }
      // A new list: a press on any earlier one is no longer taken.
      const stamp = { ...before, list: ++lists };
      listed = { at, stamp, ids: new Set(devices.map((device) => device.id)), away };
      const self = at.self !== null && listed.ids.has(at.self) ? at.self : null;
      return { kind: "listed", stamp, devices, self };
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
    async removeJoined(id, caller) {
      const told = joined(id);
      if (!caller() || told === null) return { kind: "failed", reason: "other" };
      const { client, gatewayId, deviceId } = told;
      if (connectionOf(client)?.gatewayId !== gatewayId) return { kind: "stale" };
      try {
        await client.call("device.revoke", { deviceId });
      } catch (error) {
        const came = failedWith(error);
        // Removed already, on another device.
        return came.kind === "failed" && came.reason === "gone" ? { kind: "done" } : came;
      }
      return { kind: "done" };
    },
    mark: (stamp, deviceId, mine, code, caller) =>
      change(stamp, deviceId, caller, (client) =>
        !mine && listed?.away.has(deviceId)
          ? client.call("device.owner.unmark", { deviceId })
          : client.call("device.owner.set", {
              deviceId,
              ownerDevice: mine,
              ...(code !== undefined && { code }),
            }),
      ),
  };
}
