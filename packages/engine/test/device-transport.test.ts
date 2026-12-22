import { randomBytes } from "node:crypto";
import type { TLSSocket } from "node:tls";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { makeLanMaterial, findOpenssl, type LanMaterial } from "../src/lan/key.ts";
import { testRelay } from "./device-relay.ts";
import { authorizeDevice, connectToEngine } from "./device-transport.ts";
import { manualClock } from "./socket.ts";

async function identity() {
  const made = await makeLanMaterial({
    home: tempDir("device-transport-"),
    openssl: () => findOpenssl(process.env.PATH ?? "", process.platform),
    signal: new AbortController().signal,
  });
  if ("refused" in made) throw new Error(made.refused);
  return made;
}

let engine: LanMaterial;
let phone: LanMaterial;
let other: LanMaterial;
beforeAll(async () => {
  engine = await identity();
  phone = await identity();
  other = await identity();
});

/** Read exactly one test frame, across as many TCP chunks as it takes. */
function next(socket: TLSSocket, length: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const check = () => {
      const data: Buffer | null = socket.read(length);
      if (data === null && !socket.destroyed) return;
      socket.off("readable", check);
      socket.off("close", check);
      resolve(data);
    };
    socket.on("readable", check);
    socket.on("close", check);
    check();
  });
}

async function setup(expectedPhone = phone.pin, firstReply?: () => void) {
  const clock = manualClock();
  const wire: Buffer[] = [];
  const received: Buffer[] = [];
  const engineResumed: boolean[] = [];
  const relay = await testRelay(clock, (bytes) => wire.push(bytes), firstReply);
  const grant = authorizeDevice(
    engine,
    { cert: phone.cert, pin: expectedPhone },
    { elapsed: clock.now, after: clock.after },
    (bytes, socket) => {
      received.push(bytes);
      engineResumed.push(socket.isSessionReused());
      socket.write(bytes);
    },
  );
  onTestFinished(grant.revoke);
  async function reserve() {
    const route = await relay.reserve();
    grant.attach(route.outbound, route.name);
    return route;
  }
  function dial(
    { name }: { name: string },
    identity = phone,
    expectedEngine = engine.pin,
    session?: Buffer,
  ) {
    const socket = connectToEngine(
      relay.dial(),
      name,
      identity,
      { cert: engine.cert, pin: expectedEngine },
      session,
    );
    socket.on("error", () => socket.destroy());
    onTestFinished(() => {
      socket.destroy();
    });
    return socket;
  }
  async function open() {
    const route = await reserve();
    const socket = dial(route);
    expect(await next(socket, 1)).toEqual(Buffer.from([1]));
    expect(socket.getProtocol()).toBe("TLSv1.3");
    expect(socket.authorized).toBe(true);
    expect(socket.isSessionReused()).toBe(false);
    return { route, socket };
  }
  return { clock, wire, received, engineResumed, grant, reserve, dial, open };
}

it("#638: the relay sees the one-use name but cannot read a frame in either direction", async () => {
  const { open, dial, received, wire } = await setup();
  const { route, socket } = await open();
  expect(await next(dial(route), 1)).toBeNull();
  const mark = Buffer.from("private frame " + randomBytes(16).toString("hex"));
  const before = Buffer.concat(wire).length;
  socket.write(mark);
  expect(await next(socket, mark.length)).toEqual(mark);
  expect(Buffer.concat(received)).toEqual(mark);
  const seen = Buffer.concat(wire);
  expect(seen.includes(route.name)).toBe(true);
  expect(seen.length - before).toBeGreaterThan(2 * mark.length);
  expect(seen.includes(mark)).toBe(false);
});

it("#638: the engine and device both require the approved key even with a valid route", async () => {
  const { reserve, dial, received } = await setup();
  expect(await next(dial(await reserve(), other), 1)).toBeNull();
  // A certificate the TLS stack trusts still has to match the independently approved pin.
  expect(await next(dial(await reserve(), phone, other.pin), 1)).toBeNull();
  const wrong = await setup(other.pin);
  expect(await next(wrong.dial(await wrong.reserve()), 1)).toBeNull();
  expect(received).toHaveLength(0);
  expect(wrong.received).toHaveLength(0);
});

it("#638: a route expires before a minute even when nobody used it", async () => {
  const { reserve, dial, open, clock } = await setup();
  const expired = await reserve();
  clock.advance(45_000);
  expect(await next(dial(expired), 1)).toBeNull();
  await open();
});

it("#638: both devices start a fresh session when the phone offers its last one", async () => {
  const { reserve, dial, engineResumed } = await setup();
  const first = dial(await reserve());
  const ticket = new Promise<Buffer>((resolve) => first.once("session", resolve));
  expect(await next(first, 1)).toEqual(Buffer.from([1]));
  const saved = await ticket;
  expect(saved.byteLength).toBeGreaterThan(0);
  first.destroy();

  const second = dial(await reserve(), phone, engine.pin, saved);
  expect(await next(second, 1)).toEqual(Buffer.from([1]));
  expect(second.isSessionReused()).toBe(false);
  second.write("x");
  expect(await next(second, 1)).toEqual(Buffer.from("x"));
  expect(engineResumed).toEqual([false]);
});

it("#638: a device still works at 59 seconds and even an idle reconnect closes at 60", async () => {
  const { clock, open, reserve, dial, received } = await setup();
  const first = await open();
  clock.advance(59_000);
  first.socket.write("before");
  expect(await next(first.socket, 6)).toEqual(Buffer.from("before"));
  const second = await open();
  clock.advance(1_000);
  expect(await next(first.socket, 1)).toBeNull();
  expect(await next(second.socket, 1)).toBeNull();
  expect(await next(dial(await reserve()), 1)).toBeNull();
  expect(Buffer.concat(received).toString()).toBe("before");
});

it("#638: expired access refuses a new frame even if the close timer has not fired", async () => {
  const { open, clock, received } = await setup();
  const { socket } = await open();
  clock.jump(60_000);
  socket.write("after");
  expect(await next(socket, 1)).toBeNull();
  expect(received).toHaveLength(0);
});

it("#638: revocation immediately closes active and pending routes and blocks a new connection", async () => {
  const { open, grant, reserve, dial, received } = await setup();
  const { socket } = await open();
  const pending = await reserve();
  grant.revoke();
  expect(pending.outbound.destroyed).toBe(true);
  expect(await next(socket, 1)).toBeNull();
  expect(await next(dial(pending), 1)).toBeNull();
  expect(await next(dial(await reserve()), 1)).toBeNull();
  expect(received).toHaveLength(0);
});

it("#638: removal at the engine's first reply closes the route during the handshake", async () => {
  let closed = false;
  const test = await setup(phone.pin, () => {
    test.grant.revoke();
    closed = route.outbound.destroyed;
  });
  const route = await test.reserve();
  expect(await next(test.dial(route), 1)).toBeNull();
  expect(closed).toBe(true);
  expect(test.received).toHaveLength(0);
});
