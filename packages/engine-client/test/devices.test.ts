// A device: paired with a one-time code, reconnecting with its token, told when its session ends.
import { MARK_WORDS } from "@clawtrate/engine/mark-words";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import {
  createEngineClient,
  DEVICE_NAME_INVALID,
  DEVICE_SESSION_ENDED,
  EngineRefusal,
  markMissing,
  PAIR_CODE_REFUSED,
  RETRY_FIRST_MS,
  type DeviceCode,
  type DeviceJoined,
  type DeviceMarked,
  type DevicePaired,
  type EngineClient,
  type EngineSocket,
  type PairedDevice,
} from "../src/index.ts";
import { connected, engine, manualClock, peer, until } from "./engine.ts";

type Way = (
  | { credential: string }
  | { pair: { code: string; name: string }; onPaired(device: PairedDevice): void }
  | { device: PairedDevice; showsMarkCode?: true }
) & { people?: boolean };

/** A client for a device, and the frames each of its sockets sent. */
function device(address: string, way: Way) {
  const clock = manualClock();
  const sockets: { socket: WebSocket; sent: Record<string, unknown>[] }[] = [];
  const client = createEngineClient({
    ...way,
    clock,
    open(url) {
      const socket = new WebSocket(url);
      const opened = { socket, sent: [] as Record<string, unknown>[] };
      sockets.push(opened);
      const send = socket.send.bind(socket);
      socket.send = ((data: string) => {
        opened.sent.push(JSON.parse(data) as Record<string, unknown>);
        send(data);
      }) as typeof socket.send;
      return socket as unknown as EngineSocket;
    },
  });
  onTestFinished(() => client.stop());
  void client.connect({ url: address });
  return { client, clock, sockets };
}

const ended = (client: EngineClient) =>
  until(client, (state) => state.connection.status === "error" && state.connection.error);

describe("a device's client", () => {
  it("checks the device's name before it dials, and says the name is the problem", async () => {
    const { address } = await engine([]);
    const phone = device(address, { pair: { code: "ANYCODE", name: "two\nlines" }, onPaired() {} });
    const error = await ended(phone.client);
    expect(error.code).toBe(DEVICE_NAME_INVALID);
    expect(error.message).toMatch(/name/);
    expect(phone.sockets).toHaveLength(0);
  });

  it("pairs, hands the token back once, reconnects with it, and reports a revoked session as its own error", async () => {
    const { address } = await engine([]);
    const owner = await peer(address);
    await connected(owner.client);
    const { code } = (await owner.client.call("device.code.create", {})) as { code: string };

    const handed: PairedDevice[] = [];
    const phone = device(address, {
      pair: { code, name: "Phone" },
      onPaired: (paired: PairedDevice) => handed.push(paired),
    });
    await connected(phone.client);
    expect(handed).toHaveLength(1);
    const [paired] = handed as [PairedDevice];
    expect(phone.client.state.connection.scopes).toEqual(["read", "operate", "manage"]);
    expect(phone.sockets[0]!.sent[0]).toMatchObject({ t: "hello", pair: { code, name: "Phone" } });

    // After a drop it says hello with the token, and hands nothing over again.
    phone.sockets[0]!.socket.terminate();
    await until(phone.client, (state) => state.connection.status === "reconnecting");
    phone.clock.advance(RETRY_FIRST_MS);
    await until(phone.client, (state) => state.connection.hello === 2);
    expect(phone.sockets[1]!.sent[0]).toEqual({
      t: "hello",
      protocol: 1,
      credential: paired.token,
    });
    expect(handed).toHaveLength(1);

    // Revoked while connected: its own error, and no retry.
    await owner.client.call("device.revoke", { deviceId: paired.id });
    expect((await ended(phone.client)).code).toBe(DEVICE_SESSION_ENDED);
    phone.clock.advance(60 * RETRY_FIRST_MS);
    expect(phone.sockets).toHaveLength(2);

    // An app that kept the token and starts again is told the same.
    const again = device(address, { device: paired });
    expect((await ended(again.client)).code).toBe(DEVICE_SESSION_ENDED);
    // A code that is not taken is its own error, not a session's end.
    const late = device(address, { pair: { code, name: "Late" }, onPaired() {} });
    expect((await ended(late.client)).code).toBe(PAIR_CODE_REFUSED);
    // The owner's own refusal is not a device's.
    const stranger = device(address, { credential: "not-the-owners-secret" });
    expect((await ended(stranger.client)).code).toBe("AUTH_TOKEN_MISMATCH");
  });

  it("#4146: tells a device how its mark ended, and a marked one of each other device marked", async () => {
    const { address } = await engine([]);
    const owner = await peer(address);
    await connected(owner.client);
    const paired: PairedDevice[] = [];
    const pair = async (name: string) => {
      const { code } = (await owner.client.call("device.code.create", {})) as DeviceCode;
      const made = device(address, { pair: { code, name }, onPaired: (own) => paired.push(own) });
      await connected(made.client);
      return { ...made, id: paired.at(-1)!.id };
    };
    const mark = async (each: { client: EngineClient; id: string }) => {
      const { code } = (await each.client.call("device.owner.ask", {})) as { code: string };
      await owner.client.call("device.owner.set", { deviceId: each.id, ownerDevice: true, code });
    };
    const laptop = await pair("Laptop");
    const ends: string[] = [];
    const stop = laptop.client.onMarkEnded((end) => ends.push(end));
    await laptop.client.call("device.owner.ask", {});
    await mark(laptop);
    await vi.waitFor(() => expect(ends).toEqual(["replaced", "marked"]));
    stop();

    // Told live, before anything listens: kept for the first that does, and given once.
    const tablet = await pair("Tablet");
    await mark(tablet);
    await laptop.client.read("devices.list", {});
    const heard: DeviceMarked[] = [];
    laptop.client.onDeviceMarked((marked) => heard.push(marked))();
    expect(heard).toEqual([{ deviceId: tablet.id, name: "Tablet", app: true, missed: false }]);
    const unheard: DeviceMarked[] = [];
    laptop.client.onDeviceMarked((marked) => unheard.push(marked));
    expect(unheard).toEqual([]);

    // One marked while it was away comes right after its next welcome, here put there by hand.
    laptop.sockets.at(-1)!.socket.terminate();
    await until(laptop.client, (state) => state.connection.status !== "connected");
    laptop.clock.advance(RETRY_FIRST_MS);
    const { socket } = laptop.sockets.at(-1)!;
    const frame = { t: "device.marked", deviceId: "studio", name: "Studio", app: false };
    socket.once("message", () => socket.emit("message", JSON.stringify(frame), false));
    await until(laptop.client, (state) => state.connection.hello === 2);
    await laptop.client.read("devices.list", {});
    expect(unheard).toEqual([{ deviceId: "studio", name: "Studio", app: false, missed: true }]);
  });

  it("#3617: tells a person's device of each other that joined as them, also one from while it was away, and only an app that has people", async () => {
    const { address } = await engine([], { people: true });
    const owner = await peer(address);
    await connected(owner.client);
    const sam = { name: "Sam", role: "member" };
    const { code, personId } = (await owner.client.call("person.invite", sam)) as DeviceCode & {
      personId: string;
    };
    const phone = device(address, { pair: { code, name: "Phone" }, onPaired() {}, people: true });
    await connected(phone.client);
    const joins = async (name: string, people: boolean) => {
      const made = (await owner.client.call("person.device.code", { personId })) as DeviceCode;
      const joined = device(address, { pair: { code: made.code, name }, onPaired() {}, people });
      await connected(joined.client);
      return joined;
    };

    // Told before anything listens: kept for the first that does, and given once.
    const laptop = await joins("Laptop", false);
    const inTouch = () =>
      phone.client.call("device.revoke", { deviceId: "nobody" }).catch(() => {});
    await inTouch();
    const heard: DeviceJoined[] = [];
    phone.client.onDeviceJoined((joined) => heard.push(joined))();
    expect(heard).toEqual([
      { deviceId: expect.any(String), name: "Laptop", by: {}, missed: false },
    ]);
    const later: DeviceJoined[] = [];
    const others: string[][] = [];
    phone.client.onDeviceJoined(
      (joined) => later.push(joined),
      (deviceIds) => others.push([...deviceIds]),
    );
    expect(later).toEqual([]);

    // One that is removed before anything listened is never said, and the others are told as they are.
    const spare = await joins("Spare", false);
    await vi.waitFor(() => expect(later).toMatchObject([{ name: "Spare" }]));
    await owner.client.call("device.revoke", { deviceId: later.pop()!.deviceId });
    await vi.waitFor(() => expect(others).toEqual([[heard[0]!.deviceId]]));
    spare.client.stop();

    // An app without people says nothing of the next one.
    const unsaid: DeviceJoined[] = [];
    laptop.client.onDeviceJoined((joined) => unsaid.push(joined));
    await joins("Tablet", true);
    await vi.waitFor(() => expect(later).toMatchObject([{ name: "Tablet", missed: false }]));
    await laptop.client.call("device.revoke", { deviceId: "nobody" }).catch(() => {});
    expect(unsaid).toEqual([]);

    // One from while it was away comes right after its next welcome, here put there by hand.
    phone.sockets.at(-1)!.socket.terminate();
    await until(phone.client, (state) => state.connection.status !== "connected");
    phone.clock.advance(RETRY_FIRST_MS);
    const { socket } = phone.sockets.at(-1)!;
    const frame = { t: "device.joined", deviceId: "watch", name: "Watch" };
    socket.once("message", () => {
      for (const by of [
        { name: "Noor", owner: true },
        { name: "Sam", you: true },
        { name: 7 },
        null,
      ])
        socket.emit("message", JSON.stringify({ ...frame, by }), false);
    });
    await until(phone.client, (state) => state.connection.hello === 2);
    await inTouch();
    // What isn't one is passed over.
    expect(later.filter(({ deviceId }) => deviceId === "watch")).toEqual([
      { deviceId: "watch", name: "Watch", by: { name: "Noor" }, missed: true },
      { deviceId: "watch", name: "Watch", by: { name: "Sam", you: true }, missed: true },
    ]);
  });

  it("#3617: tells a code refused because no device can be marked there from any other refusal", () => {
    const why = (reason: string) => markMissing(new EngineRefusal(reason));
    expect(why(MARK_WORDS.unconfirmable)).toEqual({ kind: "no-mark", why: "unconfirmable" });
    expect(why(MARK_WORDS.notAdministrator)).toEqual({ kind: "no-mark", why: "not-administrator" });
    expect(why(MARK_WORDS.notMarkable)).toBeUndefined();
    expect(markMissing(new Error(MARK_WORDS.unconfirmable))).toBeUndefined();
  });

  it("#3617: an iPhone waiting on a shared engine is offered its mark, asks for its code and has all the owner's may do once marked", async () => {
    const { address } = await engine([], { people: true });
    const owner = await peer(address);
    await connected(owner.client);
    const sam = { name: "Sam", role: "member" };
    const invite = (await owner.client.call("person.invite", sam)) as DeviceCode;
    await connected(
      device(address, { pair: { code: invite.code, name: "Sam's phone" }, onPaired() {} }).client,
    );
    const { code } = (await owner.client.call("device.code.create", {})) as DeviceCode;
    const { promise: joined, resolve } = Promise.withResolvers<PairedDevice>();
    const joining = device(address, { pair: { code, name: "iPhone" }, onPaired: resolve });
    await connected(joining.client);
    joining.client.stop();

    // From here as the iPhone's app does it: it says it shows the code, then only these two calls.
    const paired = await joined;
    const phone = device(address, { device: paired, showsMarkCode: true });
    await connected(phone.client);
    expect(phone.client.state.connection.scopes).toEqual([]);
    const ends: string[] = [];
    phone.client.onMarkEnded((end) => ends.push(end));
    // The owner's app is open there, so the row is offered.
    expect(await phone.client.call("device.owner.get", {})).toMatchObject({
      mine: false,
      app: true,
    });
    const shown = (await phone.client.call("device.owner.ask", {})) as DeviceCode;
    expect(shown).toMatchObject({ code: expect.any(String), app: true, name: "iPhone" });
    const calls = phone.sockets[0]!.sent.filter(({ t }) => t === "call");
    expect(calls).toMatchObject([
      { kind: "connection.understands", payload: { markCode: true } },
      { kind: "device.owner.get", payload: {} },
      { kind: "device.owner.ask", payload: {} },
    ]);

    const mark = { deviceId: paired.id, ownerDevice: true, code: shown.code };
    await owner.client.call("device.owner.set", mark);
    await until(phone.client, (state) => state.connection.status === "reconnecting");
    expect(ends).toEqual(["marked"]);
    phone.clock.advance(RETRY_FIRST_MS);
    await until(phone.client, (state) => state.connection.hello === 2);
    expect(phone.client.state.connection.scopes).toEqual(["read", "operate", "manage"]);
    expect(await phone.client.call("device.owner.get", {})).toEqual({ mine: true });
  });

  it("hands each device.paired to a client that holds manage, named by the codeId its code answer carried", async () => {
    const { address } = await engine([]);
    const owner = await peer(address);
    await connected(owner.client);
    const heard: DevicePaired[] = [];
    const stop = owner.client.onDevicePaired((paired) => heard.push(paired));
    const made = (await owner.client.call("device.code.create", {})) as DeviceCode;
    expect(made.codeId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );

    const handed: PairedDevice[] = [];
    const phone = device(address, {
      pair: { code: made.code, name: "Phone" },
      onPaired: (paired: PairedDevice) => handed.push(paired),
    });
    const phoneHeard: DevicePaired[] = [];
    phone.client.onDevicePaired((paired) => phoneHeard.push(paired));
    await connected(phone.client);
    await vi.waitFor(() => expect(heard).toHaveLength(1));
    expect(heard).toEqual([
      { codeId: made.codeId, deviceId: handed[0]!.id, name: "Phone", pairedAt: expect.any(Number) },
    ]);
    expect(JSON.stringify(heard)).not.toContain(made.code);

    // The phone holds manage: it is told of the next device, never of its own pairing. A listener
    // stopped is told nothing more.
    stop();
    const still: DevicePaired[] = [];
    owner.client.onDevicePaired((paired) => still.push(paired));
    const next = (await owner.client.call("device.code.create", {})) as DeviceCode;
    const tablet = device(address, { pair: { code: next.code, name: "Tablet" }, onPaired() {} });
    await connected(tablet.client);
    await vi.waitFor(() => expect(still).toHaveLength(1));
    await vi.waitFor(() => expect(phoneHeard).toHaveLength(1));
    expect(phoneHeard).toEqual([expect.objectContaining({ codeId: next.codeId, name: "Tablet" })]);
    expect(still).toEqual(phoneHeard);
    expect(heard).toHaveLength(1);
  });
});
