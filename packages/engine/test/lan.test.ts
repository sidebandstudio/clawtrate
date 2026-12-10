// The engine on the local network: its own key and certificate made once and kept, a TLS listener a
// person turns on, a device that pins the key at pairing, and the engine on Bonjour. Everything here
// listens on 127.0.0.1 alone, in a temporary home, and Bonjour is a stand-in that only records what
// would be published. The system's `openssl` runs only inside those homes.
import { createHash, createPublicKey, X509Certificate } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import type { TLSSocket } from "node:tls";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { CALL_SCOPES, ENGINE_PROTOCOL, startEngine, type Engine } from "../src/index.ts";
import { isPrivateIpv4, LAN_ADDRESS_LOOK_MS, privateAddresses } from "../src/lan/addresses.ts";
import { BONJOUR_TYPE, type Bonjour, type BonjourService } from "../src/lan/bonjour.ts";
import {
  findOpenssl,
  LAN_CERT_FILE,
  LAN_FOLDER,
  LAN_KEY_FILE,
  LAN_NO_OPENSSL,
  LAN_NOT_ON_WINDOWS,
  opensslArgs,
  PIN_CHARS,
  PIN_PATTERN,
  pinOf,
} from "../src/lan/key.ts";
import {
  LAN_NO_CERT_LINE,
  LAN_NOT_AVAILABLE,
  lanPortTaken,
  type LanSetUp,
} from "../src/lan/lan.ts";
import type { ShellLan } from "../src/wire/frames.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** The system's own `openssl`, which the tests run only inside their temporary homes. */
const OPENSSL = findOpenssl(process.env.PATH ?? "", process.platform);
/** An IPv4 address from its parts. */
const dotted = (...parts: number[]) => parts.join(".");
/** A path where no program is. */
const NO_OPENSSL = "/nonexistent/clawtrate-test/openssl";

interface Stand {
  bonjour: Bonjour;
  /** Every publish, in order, and whether it was withdrawn since. */
  published: { service: BonjourService; ended: boolean }[];
  closed: boolean;
}

/** A Bonjour that publishes nothing: it keeps what would have been published. */
function standInBonjour(): Stand {
  const stand: Stand = {
    published: [],
    closed: false,
    bonjour: {
      async publish(service) {
        const entry = { service, ended: false };
        stand.published.push(entry);
        return {
          hostname: () => service.name,
          async end() {
            entry.ended = true;
          },
        };
      },
      async close() {
        stand.closed = true;
      },
    },
  };
  return stand;
}

interface Started {
  engine: Engine;
  me: Peer;
  stand: Stand;
  lines: string[];
}

/** The engine in `home`, its local network on 127.0.0.1 alone, `addresses` its addresses. */
async function engineIn(
  home: string,
  options: { openssl?: string; addresses?: () => string[]; platform?: NodeJS.Platform } = {},
): Promise<Started> {
  const stand = standInBonjour();
  const lines: string[] = [];
  const lan: LanSetUp = {
    openssl: () => options.openssl ?? OPENSSL,
    bonjour: stand.bonjour,
    addresses: options.addresses ?? (() => ["127.0.0.1"]),
    bindHost: "127.0.0.1",
    ...(options.platform && { platform: options.platform }),
  };
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map(),
    env: {},
    clock: manualClock(),
    lan,
    log: (line) => lines.push(line),
  });
  onTestFinished(() => engine.close());
  return { engine, me: await owner(engine.port), stand, lines };
}

let ids = 0;
async function ask(peer: Peer, kind: string, payload: Frame = {}) {
  const id = `ask-${++ids}`;
  peer.send({ t: "call", id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === id)
      return frame.ok === true ? { value: frame.value } : { refused: frame.reason };
  }
}

type Shown = { port: number; pin: string; addresses: string[] };
const turnOn = async (peer: Peer): Promise<Shown> => {
  const on = await ask(peer, "lan.on");
  expect(on).toHaveProperty("value");
  return (on as { value: Shown }).value;
};

async function shellLan(peer: Peer): Promise<ShellLan> {
  peer.send({ t: "follow", stream: "shell" });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "shell") return frame.lan as ShellLan;
  }
}

/** The pin of the key a TLS socket's peer showed. */
const peerPin = (socket: TLSSocket): string =>
  createHash("sha256")
    .update(socket.getPeerX509Certificate()!.publicKey.export({ type: "spki", format: "der" }))
    .digest("base64url");

/**
 * A device on the local network: it dials `wss://127.0.0.1:<port>/ws` taking any certificate, and
 * before it sends anything checks that the key it was shown is the one `pin` names. A device that
 * finds another closes and rejects with "pin". `host` is the `Host` header it sends.
 */
async function lanConnect(
  port: number,
  pin: string,
  options: { host?: string; origin?: string } = {},
) {
  const socket = new WebSocket(`wss://127.0.0.1:${port}/ws`, {
    rejectUnauthorized: false,
    headers: { host: options.host ?? `127.0.0.1:${port}` },
    ...(options.origin === undefined ? {} : { origin: options.origin }),
  });
  onTestFinished(() => socket.terminate());
  const queue: Frame[] = [];
  const waiting: ((frame: Frame) => void)[] = [];
  socket.on("message", (data) => {
    const frame = JSON.parse(String(data)) as Frame;
    const waiter = waiting.shift();
    if (waiter) waiter(frame);
    else queue.push(frame);
  });
  const closed = new Promise<number>((resolve) => socket.on("close", resolve));
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => {
      const tls = (socket as unknown as { _socket: TLSSocket })._socket;
      if (peerPin(tls) === pin) return resolve();
      socket.terminate();
      reject(new Error("pin"));
    });
    socket.once("error", reject);
  });
  return {
    socket,
    closed,
    send: (frame: Frame) => socket.send(JSON.stringify(frame)),
    next: (): Promise<Frame> => {
      const frame = queue.shift();
      return frame ? Promise.resolve(frame) : new Promise((resolve) => waiting.push(resolve));
    },
  };
}

const pairOver = async (port: number, pin: string, code: string) => {
  const device = await lanConnect(port, pin);
  device.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
  return { device, frame: await device.next() };
};

const codeOf = (answer: unknown) => (answer as { value: { code: string } }).value.code;

describe("the engine's own key", () => {
  it("is made once and kept: the key file is this user's alone and the pin holds across restarts", async () => {
    const home = join(tempDir("lan-"), "home");
    const first = await engineIn(home);
    const on = await turnOn(first.me);
    expect(on.pin).toMatch(PIN_PATTERN);
    expect(on.pin).toHaveLength(PIN_CHARS);
    const folder = join(home, LAN_FOLDER);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, LAN_KEY_FILE)).mode & 0o777).toBe(0o600);
    expect(statSync(join(folder, LAN_CERT_FILE)).mode & 0o777).toBe(0o600);
    const key = readFileSync(join(folder, LAN_KEY_FILE));
    const cert = readFileSync(join(folder, LAN_CERT_FILE));
    // The pin is the key's: SHA-256 of its SubjectPublicKeyInfo, which the certificate carries.
    const x509 = new X509Certificate(cert);
    expect(pinOf(x509.publicKey)).toBe(on.pin);
    expect(pinOf(createPublicKey(key))).toBe(on.pin);
    expect(x509.subject).toBe("CN=clawtrate-engine");
    expect(x509.publicKey.asymmetricKeyDetails?.namedCurve).toBe("prime256v1");
    // Asked again, nothing is made again.
    expect(await turnOn(first.me)).toEqual(on);
    await first.engine.close();

    // A start listens again with what it kept, and never runs `openssl`: none is there now.
    const second = await engineIn(home, { openssl: NO_OPENSSL });
    expect(await shellLan(second.me)).toEqual({
      on: true,
      listening: true,
      port: on.port,
      addresses: ["127.0.0.1"],
    });
    expect(await turnOn(second.me)).toEqual(on);
    expect(readFileSync(join(folder, LAN_KEY_FILE))).toEqual(key);
    expect(readFileSync(join(folder, LAN_CERT_FILE))).toEqual(cert);
    await second.engine.close();

    // A certificate made again keeps the key, and so the pin.
    rmSync(join(folder, LAN_CERT_FILE));
    const third = await engineIn(home);
    expect(third.lines).toContain(LAN_NO_CERT_LINE);
    expect(await shellLan(third.me)).toMatchObject({
      on: true,
      listening: false,
      reason: "no-certificate",
    });
    expect(await turnOn(third.me)).toEqual(on);
    expect(readFileSync(join(folder, LAN_KEY_FILE))).toEqual(key);
    expect(readFileSync(join(folder, LAN_CERT_FILE))).not.toEqual(cert);
  });

  it("is certified by the command openssl is given, as LibreSSL and OpenSSL both take it", () => {
    expect(opensslArgs("k.pem", "c.pem")).toEqual([
      "req",
      "-x509",
      "-new",
      "-key",
      "k.pem",
      "-out",
      "c.pem",
      "-days",
      "3650",
      "-sha256",
      "-subj",
      "/CN=clawtrate-engine",
      "-batch",
    ]);
  });
});

describe("without openssl", () => {
  it("lan.on is refused with its sentence, nothing is made, and the engine serves on", async () => {
    const home = join(tempDir("lan-"), "home");
    const { engine, me } = await engineIn(home, { openssl: NO_OPENSSL });
    expect(await ask(me, "lan.on")).toEqual({ refused: LAN_NO_OPENSSL });
    expect(existsSync(join(home, LAN_FOLDER, LAN_KEY_FILE))).toBe(false);
    expect(await shellLan(me)).toEqual({ on: false, listening: false, addresses: [] });
    // Loopback and pairing as before.
    const made = await ask(me, "device.code.create");
    expect(made).toMatchObject({ value: { host: null } });
    const device = await connect(engine.port);
    device.send({
      t: "hello",
      protocol: ENGINE_PROTOCOL,
      pair: { code: codeOf(made), name: "Phone" },
    });
    expect(await device.next()).toMatchObject({ t: "welcome" });
  });

  it("is never looked for at a start, and a start without a certificate serves as before", async () => {
    const home = join(tempDir("lan-"), "home");
    const first = await engineIn(home);
    await turnOn(first.me);
    await first.engine.close();
    rmSync(join(home, LAN_FOLDER, LAN_CERT_FILE));
    let looked = 0;
    const stand = standInBonjour();
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      lan: {
        openssl: () => {
          looked += 1;
          return NO_OPENSSL;
        },
        bonjour: stand.bonjour,
        addresses: () => ["127.0.0.1"],
        bindHost: "127.0.0.1",
      },
    });
    onTestFinished(() => engine.close());
    expect(looked).toBe(0);
    expect(stand.published).toEqual([]);
    const me = await owner(engine.port);
    expect(await shellLan(me)).toMatchObject({
      on: true,
      listening: false,
      reason: "no-certificate",
    });
    expect(await ask(me, "device.code.create")).toMatchObject({ value: { host: null } });
    expect(await ask(me, "lan.on")).toEqual({ refused: LAN_NO_OPENSSL });
    expect(looked).toBe(1);
  });

  it("is refused on Windows with its own sentence", async () => {
    const { me } = await engineIn(join(tempDir("lan-"), "home"), { platform: "win32" });
    expect(await ask(me, "lan.on")).toEqual({ refused: LAN_NOT_ON_WINDOWS });
  });

  it("an engine given no way to the local network refuses both calls", async () => {
    const engine = await startEngine({
      home: join(tempDir("lan-"), "home"),
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
    });
    onTestFinished(() => engine.close());
    const me = await owner(engine.port);
    expect(await ask(me, "lan.on")).toEqual(LAN_NOT_AVAILABLE);
    expect(await ask(me, "lan.off")).toEqual(LAN_NOT_AVAILABLE);
    expect(await shellLan(me)).toBeUndefined();
    expect(CALL_SCOPES["lan.on"]).toBe("manage");
    expect(CALL_SCOPES["lan.off"]).toBe("manage");
  });
});

describe("the listener on the local network", () => {
  it("lets in a device that checks the pin, with a code that carries the pin", async () => {
    const { engine, me } = await engineIn(join(tempDir("lan-"), "home"));
    const on = await turnOn(me);
    const made = await ask(me, "device.code.create");
    expect(made).toEqual({
      value: {
        code: expect.any(String),
        expiresAt: expect.any(Number),
        host: `127.0.0.1:${on.port}`,
        pin: on.pin,
      },
    });
    const { device, frame } = await pairOver(on.port, on.pin, codeOf(made));
    expect(frame).toMatchObject({
      t: "welcome",
      scopes: ["read", "operate", "manage"],
      device: { id: expect.any(String), token: expect.any(String) },
      lan: { port: on.port, pin: on.pin, addresses: ["127.0.0.1"] },
    });
    const { token } = (frame as { device: { token: string } }).device;
    device.socket.terminate();

    // Its session comes back in by the local network, and by no other way.
    const again = await lanConnect(on.port, on.pin);
    again.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    expect(await again.next()).toMatchObject({ t: "welcome", lan: { pin: on.pin } });
    const loopback = await connect(engine.port);
    loopback.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    expect(await loopback.next()).toEqual({ t: "refused", reason: "credential" });

    // A device on the local network makes codes for it alone, with the pin.
    again.send({ t: "call", id: "c", kind: "device.code.create", payload: {} });
    expect(await again.next()).toMatchObject({
      t: "answer",
      ok: true,
      value: { host: `127.0.0.1:${on.port}`, pin: on.pin },
    });
  });

  it("a device that finds another key fails on its side and gives away nothing", async () => {
    const { me } = await engineIn(join(tempDir("lan-"), "home"));
    const on = await turnOn(me);
    const code = codeOf(await ask(me, "device.code.create"));
    const other = Buffer.alloc(32, 7).toString("base64url");
    await expect(lanConnect(on.port, other)).rejects.toThrow("pin");
    // The code was never sent: it is still good.
    expect((await pairOver(on.port, on.pin, code)).frame).toMatchObject({ t: "welcome" });
  });

  it("is not reached in plain text", async () => {
    const { me } = await engineIn(join(tempDir("lan-"), "home"));
    const on = await turnOn(me);
    const plain = new WebSocket(`ws://127.0.0.1:${on.port}/ws`);
    onTestFinished(() => plain.terminate());
    await expect(
      new Promise((resolve, reject) => {
        plain.once("open", resolve);
        plain.once("error", reject);
      }),
    ).rejects.toThrow();
  });

  it("refuses a Host it does not answer to, a browser page of another origin, and the owner's secret", async () => {
    const { me, stand } = await engineIn(join(tempDir("lan-"), "home"));
    const on = await turnOn(me);
    for (const host of [`evil.example:${on.port}`, "127.0.0.1", `127.0.0.1:${on.port + 1}`]) {
      await expect(lanConnect(on.port, on.pin, { host }), host).rejects.toThrow("403");
    }
    await expect(lanConnect(on.port, on.pin, { origin: "https://evil.example" })).rejects.toThrow(
      "403",
    );
    // Its own origin is a page of this very address.
    await lanConnect(on.port, on.pin, { origin: `https://127.0.0.1:${on.port}` });
    // The Bonjour name, with the port, is one it answers to.
    const name = stand.published[0]!.service.name;
    const named = await lanConnect(on.port, on.pin, { host: `${name}.local:${on.port}` });
    named.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    // The owner's secret is never taken on the local network.
    expect(await named.next()).toEqual({ t: "refused", reason: "credential" });
    // Nor is a socket with no code, as on loopback.
    const bare = await lanConnect(on.port, on.pin);
    bare.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: "x".repeat(43) });
    expect(await bare.next()).toEqual({ t: "refused", reason: "credential" });
    // A code made for loopback is not redeemed here.
    const loopbackCode = codeOf(await ask(me, "device.code.create", { host: null }));
    const wrong = await lanConnect(on.port, on.pin);
    wrong.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code: loopbackCode, name: "P" } });
    expect(await wrong.next()).toEqual({ t: "refused", reason: "credential" });
  });

  it("cuts a connection to an address that is not one of the computer's private ones", async () => {
    let addresses = ["127.0.0.1"];
    const { me } = await engineIn(join(tempDir("lan-"), "home"), { addresses: () => addresses });
    const on = await turnOn(me);
    addresses = [dotted(192, 168, 1, 20)];
    await expect(lanConnect(on.port, on.pin)).rejects.toThrow();
  });

  it("tells only a device that came in over it the addresses", async () => {
    const { engine, me } = await engineIn(join(tempDir("lan-"), "home"));
    await turnOn(me);
    // The owner's welcome had none; a device paired on loopback has none either.
    const code = codeOf(await ask(me, "device.code.create", { host: null }));
    const device = await connect(engine.port);
    device.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
    const welcome = await device.next();
    expect(welcome).toMatchObject({ t: "welcome" });
    expect(welcome).not.toHaveProperty("lan");
  });

  it("follows the addresses as they change", async () => {
    let addresses = ["127.0.0.1"];
    const clock = manualClock();
    const engine = await startEngine({
      home: join(tempDir("lan-"), "home"),
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      clock,
      lan: {
        openssl: () => OPENSSL,
        bonjour: standInBonjour().bonjour,
        addresses: () => addresses,
        bindHost: "127.0.0.1",
      },
    });
    onTestFinished(() => engine.close());
    const me = await owner(engine.port);
    await turnOn(me);
    expect(await shellLan(me)).toMatchObject({ addresses: ["127.0.0.1"] });
    addresses = ["127.0.0.1", dotted(10, 0, 0, 7)];
    clock.advance(LAN_ADDRESS_LOOK_MS);
    for (;;) {
      const frame = await me.next();
      if (frame.t !== "shell") continue;
      expect(frame.lan).toMatchObject({ addresses: ["127.0.0.1", dotted(10, 0, 0, 7)] });
      break;
    }
  });
});

describe("Bonjour", () => {
  it("publishes only the engine's id, and withdraws it on off, sharing off and close", async () => {
    const home = join(tempDir("lan-"), "home");
    const { engine, me, stand } = await engineIn(home);
    const on = await turnOn(me);
    expect(stand.published).toHaveLength(1);
    const { service } = stand.published[0]!;
    expect(service).toEqual({
      name: expect.stringMatching(/^clawtrate-[0-9a-f]{8}$/),
      type: BONJOUR_TYPE,
      port: on.port,
      txt: { engineId: engine.engineId },
    });
    expect(engine.engineId.replace(/-/g, "")).toContain(service.name.slice("clawtrate-".length));

    expect(await ask(me, "lan.off")).toEqual({ value: { on: false } });
    expect(stand.published[0]!.ended).toBe(true);
    expect(await shellLan(me)).toMatchObject({ on: false, listening: false, port: on.port });

    await turnOn(me);
    expect(stand.published).toHaveLength(2);
    expect(await ask(me, "sharing.off")).toEqual({ value: null });
    expect(stand.published[1]!.ended).toBe(true);
    expect(await shellLan(me)).toMatchObject({ on: false, listening: false });

    await turnOn(me);
    await engine.close();
    expect(stand.published[2]!.ended).toBe(true);
    expect(stand.closed).toBe(true);
  });
});

describe("the local network's port", () => {
  it("is kept across restarts; taken, it is refused and the engine still starts on loopback", async () => {
    const home = join(tempDir("lan-"), "home");
    const first = await engineIn(home);
    const on = await turnOn(first.me);
    await first.engine.close();

    const second = await engineIn(home);
    expect(await shellLan(second.me)).toMatchObject({ listening: true, port: on.port });
    await second.engine.close();

    // Another program takes it.
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(on.port, "127.0.0.1", resolve));
    onTestFinished(() => new Promise<void>((resolve) => other.close(() => resolve())));
    const third = await engineIn(home);
    expect(third.lines).toContain(lanPortTaken(on.port));
    expect(await shellLan(third.me)).toMatchObject({
      on: true,
      listening: false,
      port: on.port,
      reason: "port-taken",
    });
    expect(await ask(third.me, "lan.on")).toEqual({ refused: lanPortTaken(on.port) });
    expect(lanPortTaken(on.port)).toBe(
      `Port ${on.port} is in use by another program; the engine keeps its local network port for its devices.`,
    );
    // Loopback serves, and a code made meanwhile is for this computer.
    expect(await ask(third.me, "device.code.create")).toMatchObject({ value: { host: null } });

    await new Promise((resolve) => other.close(resolve));
    expect(await turnOn(third.me)).toMatchObject({ port: on.port, pin: on.pin });
  });
});

describe("the computer's addresses", () => {
  it("are its private IPv4 addresses, on interfaces that are not virtual", () => {
    expect(
      [
        dotted(10, 1, 2, 3),
        dotted(172, 16, 0, 1),
        dotted(172, 31, 255, 255),
        dotted(192, 168, 0, 10),
      ].every(isPrivateIpv4),
    ).toBe(true);
    expect(
      [
        dotted(172, 15, 0, 1),
        dotted(172, 32, 0, 1),
        dotted(192, 169, 0, 1),
        dotted(100, 64, 0, 1),
        dotted(8, 8, 8, 8),
        dotted(10, 0, 0, 256),
        "::1",
      ].some(isPrivateIpv4),
    ).toBe(false);
    const info = (address: string, family: "IPv4" | "IPv6" = "IPv4", internal = false) => ({
      address,
      family,
      internal,
      netmask: "",
      mac: "",
      cidr: null,
      ...(family === "IPv6" ? { scopeid: 0 } : {}),
    });
    expect(
      privateAddresses({
        lo0: [info("127.0.0.1", "IPv4", true)],
        en0: [info("fe80::1", "IPv6"), info(dotted(192, 168, 1, 20))],
        utun4: [info(dotted(100, 100, 1, 2)), info(dotted(10, 8, 0, 2))],
        docker0: [info(dotted(172, 17, 0, 1))],
        en1: [info(dotted(10, 0, 0, 7)), info(dotted(192, 168, 1, 20))],
        en2: [info(dotted(203, 0, 113, 5))],
      } as never),
    ).toEqual([dotted(192, 168, 1, 20), dotted(10, 0, 0, 7)]);
  });
});
