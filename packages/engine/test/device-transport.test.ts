import { randomBytes } from "node:crypto";
import type { TLSSocket } from "node:tls";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { authorizeDevice, connectToEngine } from "../proofs/device-transport.ts";
import { makeLanMaterial, findOpenssl, type LanMaterial } from "../src/lan/key.ts";
import { testRelay } from "./device-relay.ts";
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

async function setup(expectedPhone = phone.pin) {
  const clock = manualClock();
  const wire: Buffer[] = [];
  const received: Buffer[] = [];
  const relay = await testRelay(clock, (bytes) => wire.push(bytes));
  const grant = authorizeDevice(
    engine,
    { cert: phone.cert, pin: expectedPhone },
    { elapsed: clock.now, after: clock.after },
    (bytes, socket) => {
      received.push(bytes);
      socket.write(bytes);
    },
  );
  onTestFinished(grant.revoke);
  async function reserve() {
    const { name, outbound } = await relay.reserve();
    grant.attach(outbound, name);
    return name;
  }
  function dial(name: string, identity = phone, expectedEngine = engine.pin) {
    const socket = connectToEngine(relay.dial(), name, identity, {
      cert: engine.cert,
      pin: expectedEngine,
    });
    socket.on("error", () => socket.destroy());
    onTestFinished(() => {
      socket.destroy();
    });
    return socket;
  }
  async function open() {
    const name = await reserve();
    const socket = dial(name);
    expect(await next(socket, 1)).toEqual(Buffer.from([1]));
    expect(socket.getProtocol()).toBe("TLSv1.3");
    expect(socket.authorized).toBe(true);
    expect(socket.isSessionReused()).toBe(false);
    return { name, socket };
  }
  return { clock, wire, received, grant, reserve, dial, open };
}

it("#638: the relay sees the one-use name but cannot read a frame in either direction", async () => {
  const { open, dial, received, wire } = await setup();
  const { name, socket } = await open();
  expect(await next(dial(name), 1)).toBeNull();
  const mark = Buffer.from("private frame " + randomBytes(16).toString("hex"));
  const before = Buffer.concat(wire).length;
  socket.write(mark);
  expect(await next(socket, mark.length)).toEqual(mark);
  expect(Buffer.concat(received)).toEqual(mark);
  const seen = Buffer.concat(wire);
  expect(seen.includes(name)).toBe(true);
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
  expect(await next(socket, 1)).toBeNull();
  expect(await next(dial(pending), 1)).toBeNull();
  expect(await next(dial(await reserve()), 1)).toBeNull();
  expect(received).toHaveLength(0);
});
