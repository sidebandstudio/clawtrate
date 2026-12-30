// Paired devices on the desktop host (`host/paired-devices.ts`), on a real engine made up in this
// process: the list read on the client in use, and a rename or remove sent only on the list it was
// pressed on. Nothing dials anything but that engine's loopback port.
import { parseBridgeCommand, type ClawtrateState } from "@clawtrate/core";
import {
  createEngineClient,
  EngineRefusal,
  NOT_CONNECTED,
  NotAvailable,
  OutcomeUnknownError,
  type EngineClient,
  type EngineSocket,
  type PairedDevice,
} from "@clawtrate/engine-client";
import { FAULT_UNKNOWN } from "@clawtrate/engine/wire";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import {
  failedWith,
  pairedDevicesHost,
  type DevicesOn,
  type PairedDevicesHost,
} from "../src/host/paired-devices.ts";
import {
  answerPairedDeviceCommand,
  isPairedDeviceCommand,
} from "../src/main/paired-device-commands.ts";
import { engineBox, until } from "./machines/engine-box.ts";

const open = (url: string) => new WebSocket(url) as unknown as EngineSocket;
const page = () => true;

type Box = Awaited<ReturnType<typeof engineBox>>;

/** A device paired with a code the box's owner made, by `name`. */
async function pairDevice(box: Box, name: string): Promise<PairedDevice> {
  const { code } = (await box.owner.call("device.code.create", {})) as { code: string };
  return new Promise<PairedDevice>((resolve, reject) => {
    const client = createEngineClient({
      open,
      reconnect: false,
      pair: { code, name },
      onPaired: (device) => {
        client.stop();
        resolve(device);
      },
    });
    void client.connect({ url: `ws://127.0.0.1:${box.engine.port}/ws` }).catch(reject);
  });
}

/** A client of `device`, connected to the box. */
async function deviceClient(box: Box, device: PairedDevice): Promise<EngineClient> {
  const client = createEngineClient({ device, open });
  onTestFinished(() => client.stop());
  void client.connect({ url: `ws://127.0.0.1:${box.engine.port}/ws` });
  await until(client.store, (state) => state.connection.status === "connected");
  return client;
}

/** Whether `device`'s token still lets it in: a fresh connection, welcomed or refused. */
async function letIn(box: Box, device: PairedDevice): Promise<boolean> {
  const client = createEngineClient({ device, open, reconnect: false });
  void client.connect({ url: `ws://127.0.0.1:${box.engine.port}/ws` }).catch(() => {});
  const status = await until(client.store, ({ connection: { status } }) =>
    status === "connected" || status === "error" ? status : undefined,
  );
  client.stop();
  return status === "connected";
}

/** The engine's own calls on `client`, counted, with each write's kind and payload. */
function counted(client: EngineClient) {
  const writes: { kind: string; payload: unknown }[] = [];
  const call = client.call.bind(client);
  client.call = (kind, payload) => {
    writes.push({ kind, payload });
    return call(kind, payload);
  };
  return writes;
}

/** The box, This app's own device on it (the client in use), and the host on that client. */
async function onBox() {
  const box = await engineBox();
  const own = await pairDevice(box, "MacBook Pro");
  const phoneA = await pairDevice(box, "iPhone");
  const phoneB = await pairDevice(box, "iPhone");
  const client = await deviceClient(box, own);
  let at: DevicesOn | null = { client, self: own.id };
  const host = pairedDevicesHost(() => at);
  return {
    box,
    own,
    phoneA,
    phoneB,
    client,
    host,
    use: (next: DevicesOn | null) => (at = next),
  };
}

const listed = async (host: PairedDevicesHost) => {
  const read = await host.list(page);
  if (read.kind !== "listed") throw new Error("not listed");
  return read;
};

describe("Paired devices on the host", () => {
  it("#4146: the owner's app says a device is theirs, and that it isn't, read back from the engine; one on another computer can't say it is", async () => {
    const { box, host, client, own, phoneA, use } = await onBox();
    const marks = async () =>
      Object.fromEntries(
        (await listed(host)).devices.map(({ id, mine, mayMark }) => [id, mine ?? mayMark]),
      );
    // This app is a paired device: nothing is marked yet, and the engine takes no mark from it.
    expect(new Set(Object.values(await marks()))).toEqual(new Set([undefined]));
    const read = await listed(host);
    expect(await host.mark(read.stamp, own.id, true, undefined, page)).toEqual({
      kind: "failed",
      reason: "not-allowed",
    });
    client.stop();
    use({ client: box.owner, self: null });
    const writes = counted(box.owner);
    expect((await marks())[phoneA.id]).toBe("alone");
    // The code that device shows, which only it is given.
    const phone = await deviceClient(box, phoneA);
    const { code } = (await phone.call("device.owner.ask", {})) as { code: string };
    // Another's code, or none, marks nothing.
    const wrong = code === "AAAAAAAA" ? "BBBBBBBB" : "AAAAAAAA";
    for (const [given, reason] of [
      [wrong, "code"],
      [undefined, "other"],
    ] as const)
      expect(await host.mark((await listed(host)).stamp, phoneA.id, true, given, page)).toEqual({
        kind: "failed",
        reason,
      });
    expect((await marks())[phoneA.id]).toBe("alone");
    writes.length = 0;
    for (const mine of [true, false]) {
      const given = mine ? code : undefined;
      expect(await host.mark((await listed(host)).stamp, phoneA.id, mine, given, page)).toEqual({
        kind: "done",
      });
      expect((await marks())[phoneA.id]).toBe(mine ? true : "alone");
    }
    expect(writes).toEqual(
      [true, false].map((ownerDevice) => ({
        kind: "device.owner.set",
        payload: { deviceId: phoneA.id, ownerDevice, ...(ownerDevice && { code }) },
      })),
    );
    // On a list read since, nothing is sent.
    expect(await host.mark(read.stamp, phoneA.id, true, code, page)).toEqual({ kind: "stale" });
    expect(writes).toHaveLength(2);
  });

  it("#4146: on another computer the app is told which of the others are marked, and takes that back", async () => {
    const { box, host, client, own, phoneA, phoneB } = await onBox();
    const mark = async (device: PairedDevice) => {
      const phone = await deviceClient(box, device);
      const { code } = (await phone.call("device.owner.ask", {})) as { code: string };
      await box.owner.call("device.owner.set", { deviceId: device.id, ownerDevice: true, code });
      return code;
    };
    const code = await mark(phoneA);
    const writes = counted(client);
    const mine = async () => {
      const { devices } = await listed(host);
      // None can be marked from here, whatever is marked.
      expect(devices.some(({ mayMark }) => mayMark !== undefined)).toBe(false);
      return devices.filter((device) => device.mine).map(({ id }) => id);
    };
    expect(await mine()).toEqual([phoneA.id]);
    const read = await listed(host);
    for (const id of [phoneA.id, phoneB.id, own.id])
      expect(await host.mark(read.stamp, id, true, code, page)).toEqual({
        kind: "failed",
        reason: "not-allowed",
      });
    writes.length = 0;
    expect(await host.mark(read.stamp, phoneA.id, false, undefined, page)).toEqual({
      kind: "done",
    });
    expect(writes).toEqual([{ kind: "device.owner.unmark", payload: { deviceId: phoneA.id } }]);
    expect(await mine()).toEqual([]);
    // Its pairing stays: only the mark is gone.
    expect(await letIn(box, phoneA)).toBe(true);
  });

  it("lists every device with when it paired and whether it is connected, and marks only this app's own", async () => {
    const { host, own, phoneA, phoneB, client } = await onBox();
    const read = await listed(host);
    expect(read.devices.map((device) => device.id).sort()).toEqual(
      [own.id, phoneA.id, phoneB.id].sort(),
    );
    // Two of the same name, each with its own pairing time; only the client in use is connected.
    const phones = read.devices.filter((device) => device.name === "iPhone");
    expect(phones).toHaveLength(2);
    expect(phones.every((device) => typeof device.createdAt === "number")).toBe(true);
    expect(read.devices.find((device) => device.id === own.id)?.connected).toBe(true);
    expect(phones.map((device) => device.connected)).toEqual([false, false]);
    expect(read.self).toBe(own.id);
    const { gatewayId, target, hello } = client.state.connection;
    expect(read.stamp).toEqual({ gatewayId, target, hello, list: 1 });
  });

  it("renames just that device, read back from the engine", async () => {
    const { host, phoneA, phoneB, client } = await onBox();
    const writes = counted(client);
    const read = await listed(host);
    expect(await host.rename(read.stamp, phoneA.id, "Old iPhone", page)).toEqual({ kind: "done" });
    expect(writes).toEqual([
      { kind: "device.rename", payload: { deviceId: phoneA.id, name: "Old iPhone" } },
    ]);
    const again = await listed(host);
    const names = new Map(again.devices.map((device) => [device.id, device.name]));
    expect(names.get(phoneA.id)).toBe("Old iPhone");
    expect(names.get(phoneB.id)).toBe("iPhone");
  });

  it("removes just that id: its token is refused, and the other of the same name still works", async () => {
    const { box, host, phoneA, phoneB, client } = await onBox();
    const writes = counted(client);
    const read = await listed(host);
    expect(await host.remove(read.stamp, phoneA.id, page)).toEqual({ kind: "done" });
    expect(writes).toEqual([{ kind: "device.revoke", payload: { deviceId: phoneA.id } }]);
    expect(await letIn(box, phoneA)).toBe(false);
    expect(await letIn(box, phoneB)).toBe(true);
    const again = await listed(host);
    expect(again.devices.map((device) => device.id)).not.toContain(phoneA.id);
  });

  it("never removes this app's own device here", async () => {
    const { box, host, own, client } = await onBox();
    const writes = counted(client);
    const read = await listed(host);
    expect(await host.remove(read.stamp, own.id, page)).toEqual({
      kind: "failed",
      reason: "other",
    });
    expect(writes).toEqual([]);
    expect(await letIn(box, own)).toBe(true);
  });

  it("sends nothing after a reconnect: the list pressed on was read on another connection", async () => {
    const { box, host, phoneA, client } = await onBox();
    const writes = counted(client);
    const read = await listed(host);
    const before = client.state.connection.hello;
    client.pause();
    client.retry();
    await until(
      client.store,
      ({ connection }: ClawtrateState) =>
        connection.status === "connected" && connection.hello !== before,
    );
    expect(await host.remove(read.stamp, phoneA.id, page)).toEqual({ kind: "stale" });
    expect(await host.rename(read.stamp, phoneA.id, "Gone", page)).toEqual({ kind: "stale" });
    expect(writes).toEqual([]);
    expect(await letIn(box, phoneA)).toBe(true);
    // Read again on the new connection, the same press goes.
    const fresh = await listed(host);
    expect(await host.remove(fresh.stamp, phoneA.id, page)).toEqual({ kind: "done" });
  });

  it("sends nothing after a switch to another machine's client, nor for a device not on the list", async () => {
    const { box, host, phoneA, client, use } = await onBox();
    const writes = counted(client);
    const read = await listed(host);
    expect(await host.remove(read.stamp, "device-not-listed", page)).toEqual({ kind: "stale" });
    const other = await deviceClient(box, await pairDevice(box, "Studio"));
    const otherWrites = counted(other);
    use({ client: other, self: null });
    expect(await host.remove(read.stamp, phoneA.id, page)).toEqual({ kind: "stale" });
    // Back on the first client with a stamp the list never had.
    use({ client, self: read.self });
    for (const stamp of [
      { ...read.stamp, hello: read.stamp.hello + 1 },
      { ...read.stamp, list: read.stamp.list + 1 },
      { ...read.stamp, target: read.stamp.target + 1 },
    ])
      expect(await host.remove(stamp, phoneA.id, page)).toEqual({ kind: "stale" });
    // No client in use at all.
    use(null);
    expect(await host.list(page)).toEqual({ kind: "failed" });
    expect(writes).toEqual([]);
    expect(otherWrites).toEqual([]);
  });

  it("sends nothing for a page that is no longer the app's", async () => {
    const { host, phoneA, client } = await onBox();
    const writes = counted(client);
    const read = await listed(host);
    const gone = () => false;
    expect(await host.list(gone)).toEqual({ kind: "failed" });
    expect(await host.remove(read.stamp, phoneA.id, gone)).toEqual({
      kind: "failed",
      reason: "other",
    });
    expect(await host.rename(read.stamp, phoneA.id, "x", gone)).toEqual({
      kind: "failed",
      reason: "other",
    });
    expect(writes).toEqual([]);
  });

  it("says a device that is gone, and a name the engine won't take, as kinds", async () => {
    const { box, host, phoneA } = await onBox();
    const read = await listed(host);
    // Removed meanwhile by another of the owner's devices.
    await box.owner.call("device.revoke", { deviceId: phoneA.id });
    expect(await host.rename(read.stamp, phoneA.id, "Still here?", page)).toEqual({
      kind: "failed",
      reason: "gone",
    });
    const fresh = await listed(host);
    const other = fresh.devices.find((device) => device.id !== fresh.self)!;
    expect(await host.rename(fresh.stamp, other.id, "two\nlines", page)).toEqual({
      kind: "failed",
      reason: "name",
    });
  });
});

describe("Paired devices on a client without manage, whose connection changes, or whose answer is lost", () => {
  /** A connected client whose reads and calls answer as `answer` says; `connection` can be changed. */
  function fakeClient(answer: { read?: () => Promise<unknown>; call?: () => Promise<unknown> }) {
    const writes: string[] = [];
    const connection = {
      status: "connected",
      gatewayId: "engine-1",
      target: 1,
      hello: 1,
      connectedAt: 100,
      canManage: true,
    };
    const client = {
      state: { connection },
      read: answer.read ?? (() => Promise.resolve([])),
      call: (kind: string) => {
        writes.push(kind);
        return answer.call?.() ?? Promise.resolve(null);
      },
    } as unknown as EngineClient;
    return { client, writes, connection };
  }
  const stamp = { gatewayId: "engine-1", target: 1, hello: 1, list: 1 };
  const device = { id: "device-1", name: "iPhone", createdAt: 1, lastSeenAt: 2, connected: false };
  /** A host on a fake client whose list holds `device`, read once. */
  async function listedOnce() {
    const fake = fakeClient({ read: () => Promise.resolve([device]) });
    const host = pairedDevicesHost(() => ({ client: fake.client, self: null }));
    const read = await host.list(page);
    if (read.kind !== "listed") throw new Error("not listed");
    return { ...fake, host, read };
  }

  it("a new welcome in the same millisecond: the connection's count, not its time, sends nothing", async () => {
    const { host, read, writes, connection } = await listedOnce();
    connection.hello++;
    expect(await host.remove(read.stamp, device.id, page)).toEqual({ kind: "stale" });
    expect(await host.rename(read.stamp, device.id, "New", page)).toEqual({ kind: "stale" });
    expect(writes).toEqual([]);
  });

  it("manage lost after the list was read: checked again for the write, nothing sent", async () => {
    const { host, read, writes, connection } = await listedOnce();
    connection.canManage = false;
    expect(await host.remove(read.stamp, device.id, page)).toEqual({
      kind: "failed",
      reason: "not-allowed",
    });
    expect(await host.rename(read.stamp, device.id, "New", page)).toEqual({
      kind: "failed",
      reason: "not-allowed",
    });
    expect(writes).toEqual([]);
  });

  it("no manage before the list: no list read, and nothing sent", async () => {
    const reads: string[] = [];
    const fake = fakeClient({
      read: () => (reads.push("devices.list"), Promise.resolve([device])),
    });
    fake.connection.canManage = false;
    const host = pairedDevicesHost(() => ({ client: fake.client, self: null }));
    expect(await host.list(page)).toEqual({ kind: "failed", notAllowed: true });
    expect(reads).toEqual([]);
    expect(await host.remove(stamp, device.id, page)).toEqual({ kind: "stale" });
    expect(fake.writes).toEqual([]);
  });

  it("a press on a list read before the latest one: nothing sent; on the latest, sent once", async () => {
    const { host, read, writes } = await listedOnce();
    const latest = await host.list(page);
    if (latest.kind !== "listed") throw new Error("not listed");
    expect(latest.stamp).toEqual({ ...read.stamp, list: read.stamp.list + 1 });
    expect(await host.remove(read.stamp, device.id, page)).toEqual({ kind: "stale" });
    expect(writes).toEqual([]);
    expect(await host.remove(latest.stamp, device.id, page)).toEqual({ kind: "done" });
    expect(writes).toEqual(["device.revoke"]);
  });

  it("#8238: a write after which the engine doesn't know what was done is unknown, not refused", () => {
    for (const reason of [FAULT_UNKNOWN, `The disk is full. ${FAULT_UNKNOWN}`])
      expect(failedWith(new EngineRefusal(reason))).toEqual({ kind: "unknown" });
    expect(failedWith(new EngineRefusal("not allowed"))).toMatchObject({ kind: "failed" });
  });

  it("a write whose call fails without a refusal or proof it never went is unknown", async () => {
    let next: () => Promise<unknown> = () => Promise.reject(new Error("anything at all"));
    const fake = fakeClient({ read: () => Promise.resolve([device]), call: () => next() });
    const host = pairedDevicesHost(() => ({ client: fake.client, self: null }));
    const read = await host.list(page);
    if (read.kind !== "listed") throw new Error("not listed");
    expect(await host.remove(read.stamp, device.id, page)).toEqual({ kind: "unknown" });
    next = () => Promise.reject(new NotAvailable());
    expect(await host.remove(read.stamp, device.id, page)).toEqual({
      kind: "failed",
      reason: "other",
    });
    // No resend of its own: one call for each press.
    expect(fake.writes).toEqual(["device.revoke", "device.revoke"]);
  });

  it("reads no list without manage, and so can send nothing", async () => {
    const { client, writes } = fakeClient({
      read: () => Promise.reject(new EngineRefusal("not allowed")),
    });
    const host = pairedDevicesHost(() => ({ client, self: null }));
    expect(await host.list(page)).toEqual({ kind: "failed", notAllowed: true });
    expect(await host.remove(stamp, "device-1", page)).toEqual({ kind: "stale" });
    expect(await host.rename(stamp, "device-1", "Name", page)).toEqual({ kind: "stale" });
    expect(writes).toEqual([]);
  });

  it("says a refusal for want of manage, and an answer lost after it went, as what they are", async () => {
    let next: () => Promise<unknown> = () => Promise.reject(new EngineRefusal("not allowed"));
    const { client, writes } = fakeClient({
      read: () => Promise.resolve([device]),
      call: () => next(),
    });
    const host = pairedDevicesHost(() => ({ client, self: null }));
    const read = await host.list(page);
    expect(read).toEqual({ kind: "listed", stamp, devices: [device], self: null });
    expect(await host.remove(stamp, "device-1", page)).toEqual({
      kind: "failed",
      reason: "not-allowed",
    });
    next = () => Promise.reject(new OutcomeUnknownError());
    expect(await host.remove(stamp, "device-1", page)).toEqual({ kind: "unknown" });
    next = () => Promise.reject(new Error(NOT_CONNECTED));
    expect(await host.remove(stamp, "device-1", page)).toEqual({ kind: "failed", reason: "other" });
    expect(writes).toEqual(["device.revoke", "device.revoke", "device.revoke"]);
  });

  it("#3617: a device the engine says this person can't change is listed as one, and no other", async () => {
    const device = { name: "iPhone", createdAt: 1, lastSeenAt: 1, connected: false };
    const { client } = fakeClient({
      read: () =>
        Promise.resolve([
          { ...device, id: "owners", cantChange: true },
          { ...device, id: "theirs", cantChange: true, mayRemove: true, by: { name: "Noor" } },
          { ...device, id: "sams", by: { owner: true, you: true, name: 7 } },
          { ...device, id: "own" },
        ]),
    });
    const { devices } = await listed(pairedDevicesHost(() => ({ client, self: "own" })));
    expect(devices.map(({ id, cantChange, mayRemove }) => [id, cantChange, mayRemove])).toEqual([
      ["owners", true, undefined],
      ["theirs", true, true],
      ["sams", undefined, undefined],
      ["own", undefined, undefined],
    ]);
    expect(devices.map(({ by }) => by)).toEqual([
      undefined,
      { name: "Noor" },
      { you: true },
      undefined,
    ]);
  });

  it("#3617: Remove on a joined device's notice goes to the engine that told of it, whatever the app may manage", async () => {
    let answer: () => Promise<unknown> = () => Promise.resolve(null);
    const { client, writes, connection } = fakeClient({ call: () => answer() });
    connection.canManage = false;
    const joined = { client, gatewayId: "engine-1", deviceId: "device-1" };
    const host = pairedDevicesHost(
      () => null,
      (id) => (id === "joined-1" ? joined : null),
    );
    const other = { kind: "failed", reason: "other" };
    expect(await host.removeJoined("joined-1", () => false)).toEqual(other);
    expect(await host.removeJoined("joined-2", page)).toEqual(other);
    connection.gatewayId = "engine-2";
    expect(await host.removeJoined("joined-1", page)).toEqual({ kind: "stale" });
    expect(writes).toEqual([]);
    connection.gatewayId = "engine-1";
    expect(await host.removeJoined("joined-1", page)).toEqual({ kind: "done" });
    const refused = (reason: string) => () => Promise.reject(new EngineRefusal(reason));
    // Gone already is what was asked for.
    answer = refused("No such device.");
    expect(await host.removeJoined("joined-1", page)).toEqual({ kind: "done" });
    answer = refused("not allowed");
    const not = { kind: "failed", reason: "not-allowed" };
    expect(await host.removeJoined("joined-1", page)).toEqual(not);
    expect(writes).toEqual(["device.revoke", "device.revoke", "device.revoke"]);
  });

  it("takes no list that isn't one, nor one read across a reconnect", async () => {
    const connection = {
      status: "connected",
      gatewayId: "engine-1",
      target: 1,
      hello: 1,
      connectedAt: 100,
      canManage: true,
    };
    const client = {
      state: { connection },
      read: () => {
        connection.hello = 2;
        return Promise.resolve([]);
      },
    } as unknown as EngineClient;
    const host = pairedDevicesHost(() => ({ client, self: null }));
    expect(await host.list(page)).toEqual({ kind: "failed" });
    const bad = fakeClient({ read: () => Promise.resolve([{ id: 3 }]) });
    expect(await pairedDevicesHost(() => ({ client: bad.client, self: null })).list(page)).toEqual({
      kind: "failed",
    });
  });
});

describe("Paired devices over IPC", () => {
  const stamp = { gatewayId: "engine-1", target: 1, hello: 1, list: 1 };
  /** A host that counts what reaches it. */
  function countingHost() {
    const reached: string[] = [];
    const host: PairedDevicesHost = {
      list: async () => (reached.push("list"), { kind: "failed" }),
      rename: async () => (reached.push("rename"), { kind: "done" }),
      remove: async () => (reached.push("remove"), { kind: "done" }),
      mark: async (_stamp, _id, mine) => (reached.push(`mark ${mine}`), { kind: "done" }),
      removeJoined: async (id) => (reached.push(`joined ${id}`), { kind: "done" }),
    };
    return { host, reached };
  }

  it("answers only the app's own page, on a host with the engine, always as a value", async () => {
    const { host, reached } = countingHost();
    const gone = () => false;
    const remove = { type: "pairedDeviceRemove", stamp, deviceId: "device-1" } as const;
    const rename = { type: "pairedDeviceRename", stamp, deviceId: "device-1", name: "A" } as const;
    expect(await answerPairedDeviceCommand({ type: "pairedDevices" }, null, page)).toEqual({
      kind: "failed",
    });
    expect(await answerPairedDeviceCommand(remove, host, gone)).toEqual({
      kind: "failed",
      reason: "other",
    });
    expect(await answerPairedDeviceCommand(rename, null, page)).toEqual({
      kind: "failed",
      reason: "other",
    });
    expect(reached).toEqual([]);
    expect(await answerPairedDeviceCommand(remove, host, page)).toEqual({ kind: "done" });
    expect(await answerPairedDeviceCommand(rename, host, page)).toEqual({ kind: "done" });
    expect(reached).toEqual(["remove", "rename"]);
    const throwing: PairedDevicesHost = {
      ...host,
      remove: () => Promise.reject(new Error("anything")),
    };
    // A write that threw may have gone: never said to have changed nothing.
    expect(await answerPairedDeviceCommand(remove, throwing, page)).toEqual({ kind: "unknown" });
  });

  it("#4146: a mark goes only for the app's own page", async () => {
    const { host, reached } = countingHost();
    const mark = { type: "pairedDeviceMark", stamp, deviceId: "device-1", mine: true } as const;
    expect(await answerPairedDeviceCommand(mark, host, () => false)).toEqual({
      kind: "failed",
      reason: "other",
    });
    expect(reached).toEqual([]);
    expect(await answerPairedDeviceCommand(mark, host, page)).toEqual({ kind: "done" });
    expect(reached).toEqual(["mark true"]);
  });

  it("#3617: Remove on a joined device's notice goes only for the app's own page", async () => {
    const { host, reached } = countingHost();
    const remove = { type: "removeDeviceJoined", id: "joined-1" } as const;
    expect(isPairedDeviceCommand(remove)).toBe(true);
    expect(parseBridgeCommand({ ...remove, deviceId: "d" })).toEqual(remove);
    expect(() => parseBridgeCommand({ ...remove, id: "" })).toThrow();
    const other = { kind: "failed", reason: "other" };
    expect(await answerPairedDeviceCommand(remove, host, () => false)).toEqual(other);
    expect(reached).toEqual([]);
    expect(await answerPairedDeviceCommand(remove, host, page)).toEqual({ kind: "done" });
    expect(reached).toEqual(["joined joined-1"]);
  });

  it("routes just these commands", () => {
    expect(
      isPairedDeviceCommand({ type: "pairedDeviceMark", stamp, deviceId: "d", mine: false }),
    ).toBe(true);
    expect(isPairedDeviceCommand({ type: "pairedDevices" })).toBe(true);
    expect(isPairedDeviceCommand({ type: "pairedDeviceRemove", stamp, deviceId: "d" })).toBe(true);
    expect(isPairedDeviceCommand({ type: "machinePhoneRemove", deviceId: "d" })).toBe(false);
    expect(isPairedDeviceCommand({ type: "phoneRemove", deviceId: "d" })).toBe(false);
  });
});

describe("Paired devices from a window: the bridge takes only a whole press", () => {
  const stamp = { gatewayId: "engine-1", target: 1, hello: 1, list: 1 };
  it("takes a rename or remove with its list's stamp and a name the engine takes", () => {
    expect(
      parseBridgeCommand({ type: "pairedDeviceRename", stamp, deviceId: "d", name: "iPad" }),
    ).toEqual({ type: "pairedDeviceRename", stamp, deviceId: "d", name: "iPad" });
    expect(
      parseBridgeCommand({ type: "pairedDeviceRemove", stamp, deviceId: "d", extra: 1 }),
    ).toEqual({ type: "pairedDeviceRemove", stamp, deviceId: "d" });
    expect(parseBridgeCommand({ type: "pairedDevices", stamp })).toEqual({ type: "pairedDevices" });
    const mark = { type: "pairedDeviceMark", stamp, deviceId: "d", mine: true };
    expect(parseBridgeCommand({ ...mark, extra: 1 })).toEqual(mark);
    expect(parseBridgeCommand({ ...mark, code: "ABCD2345" })).toEqual({
      ...mark,
      code: "ABCD2345",
    });
  });

  it("refuses one without its list's engine or connection, an empty id, or a name the engine refuses", () => {
    for (const bad of [
      { type: "pairedDeviceRemove", deviceId: "d" },
      { type: "pairedDeviceRemove", stamp: { ...stamp, gatewayId: null }, deviceId: "d" },
      { type: "pairedDeviceRemove", stamp: { ...stamp, hello: null }, deviceId: "d" },
      { type: "pairedDeviceRemove", stamp: { ...stamp, list: -1 }, deviceId: "d" },
      { type: "pairedDeviceRemove", stamp: { gatewayId: "engine-1", target: 1 }, deviceId: "d" },
      { type: "pairedDeviceRemove", stamp, deviceId: "" },
      { type: "pairedDeviceRemove", stamp, deviceId: 7 },
      { type: "pairedDeviceMark", stamp, deviceId: "d" },
      { type: "pairedDeviceMark", stamp, deviceId: "d", mine: "yes" },
      { type: "pairedDeviceMark", stamp, deviceId: "d", mine: false, code: "ABCD2345" },
      { type: "pairedDeviceMark", stamp, deviceId: "d", mine: true, code: "ABCD 2345" },
      { type: "pairedDeviceMark", stamp, deviceId: "d", mine: true, code: 7 },
      { type: "pairedDeviceRename", stamp, deviceId: "d", name: "two\nlines" },
      { type: "pairedDeviceRename", stamp, deviceId: "d", name: "   " },
      { type: "pairedDeviceRename", stamp, deviceId: "d", name: "x".repeat(61) },
    ])
      expect(() => parseBridgeCommand(bad), JSON.stringify(bad)).toThrow();
  });
});
