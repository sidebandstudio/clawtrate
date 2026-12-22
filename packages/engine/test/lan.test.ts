// The engine on the local network: its own key and certificate made once and kept, a TLS listener a
// person turns on, a device that pins the key at pairing, and the engine on Bonjour. Everything here
// listens on 127.0.0.1 alone, in a temporary home, and Bonjour is a stand-in that only records what
// would be published. The system's `openssl` runs only inside those homes.
import { createHash, createPublicKey, X509Certificate } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect as connectTcp, createServer, type Socket } from "node:net";
import { PassThrough } from "node:stream";
import type { TLSSocket } from "node:tls";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { runEngine } from "../src/bin.ts";
import {
  CALL_SCOPES,
  ENGINE_PROTOCOL,
  MAX_PENDING_SOCKETS,
  startEngine,
  type Engine,
} from "../src/index.ts";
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
import { LAN_NOT_PRIVATE_LINE } from "../src/lan/key.ts";
import {
  DEFAULT_LAN_PORT,
  LAN_NO_ADDRESS,
  LAN_NO_CERT_LINE,
  LAN_NOT_AVAILABLE,
  LAN_TURNED_OFF,
  lanPortTaken,
  MAX_LAN_CONNECTIONS,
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

let nextPort = 20_000 + (process.pid % 10_000);
/**
 * A port nothing listens on, another each time, and below every system's range of ports handed out
 * at random, as `DEFAULT_LAN_PORT` is. An engine lets its port go when it closes and takes it again
 * at its next start: one from that range could go to any server a test starts in between (#4261).
 */
async function freePort(): Promise<number> {
  for (;;) {
    const port = nextPort++;
    const server = createServer();
    const free = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (!free) continue;
    await new Promise((resolve) => server.close(resolve));
    return port;
  }
}

interface Started {
  engine: Engine;
  me: Peer;
  stand: Stand;
  lines: string[];
  clock: ReturnType<typeof manualClock>;
}

/** The engine in `home`, its local network on 127.0.0.1 alone, `addresses` its addresses. */
async function engineIn(
  home: string,
  options: {
    openssl?: string;
    addresses?: () => string[];
    platform?: NodeJS.Platform;
    firstPort?: number;
    bonjour?: Stand;
  } = {},
): Promise<Started> {
  const stand = options.bonjour ?? standInBonjour();
  const lines: string[] = [];
  const lan: LanSetUp = {
    openssl: () => options.openssl ?? OPENSSL,
    bonjour: stand.bonjour,
    addresses: options.addresses ?? (() => ["127.0.0.1"]),
    bindHost: "127.0.0.1",
    // Never the default, which a person's own engine may hold.
    firstPort: options.firstPort ?? (await freePort()),
    ...(options.platform && { platform: options.platform }),
  };
  const clock = manualClock();
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map(),
    env: {},
    clock,
    lan,
    log: (line) => lines.push(line),
  });
  onTestFinished(() => engine.close());
  return { engine, me: await owner(engine.port), stand, lines, clock };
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
const turnOn = async (peer: Peer, payload: Frame = {}): Promise<Shown> => {
  const on = await ask(peer, "lan.on", payload);
  if ("refused" in on) throw new Error(`lan.on was refused: ${String(on.refused)}`);
  return on.value as Shown;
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
        firstPort: 0,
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
    expect(CALL_SCOPES["lan.on"]).toBe("owner");
    expect(CALL_SCOPES["lan.off"]).toBe("owner");
  });
});

describe("the listener on the local network", () => {
  it("#3617: a Wi-Fi pairing cannot see or change the owner's mark", async () => {
    const { me } = await engineIn(join(tempDir("lan-"), "home"));
    const on = await turnOn(me);
    const { device, frame } = await pairOver(
      on.port,
      on.pin,
      codeOf(await ask(me, "device.code.create")),
    );
    const { id } = (frame as { device: { id: string } }).device;
    expect(await ask(me, "device.owner.set", { deviceId: id, ownerDevice: true })).toEqual({
      value: null,
    });
    device.send({
      t: "call",
      id: "mark",
      kind: "device.owner.set",
      payload: { deviceId: id, ownerDevice: false },
    });
    expect(await device.next()).toMatchObject({
      t: "answer",
      id: "mark",
      ok: false,
      reason: "not allowed",
    });
    device.send({ t: "read", id: "list", kind: "devices.list", payload: {} });
    const list = await device.next();
    expect(list).toMatchObject({ t: "answer", id: "list", ok: true, value: [{ id }] });
    expect((list.value as Frame[])[0]).not.toHaveProperty("ownerDevice");
    me.send({ t: "read", id: "mine", kind: "devices.list", payload: {} });
    expect(await me.next()).toMatchObject({
      t: "answer",
      id: "mine",
      ok: true,
      value: [{ id, ownerDevice: true }],
    });
  });

  it("lets in a device that checks the pin, with a code that carries the pin", async () => {
    const { engine, me } = await engineIn(join(tempDir("lan-"), "home"));
    const on = await turnOn(me);
    const made = await ask(me, "device.code.create");
    expect(made).toEqual({
      value: {
        code: expect.any(String),
        codeId: expect.any(String),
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

  it("says device.paired to the owner for a code redeemed over it, as by any other way in", async () => {
    const { me } = await engineIn(join(tempDir("lan-"), "home"));
    const on = await turnOn(me);
    const made = await ask(me, "device.code.create");
    const { code, codeId } = (made as { value: { code: string; codeId: string } }).value;
    me.send({ t: "follow", stream: "shell" });
    while ((await me.next()).t !== "shell");
    const { frame } = await pairOver(on.port, on.pin, code);
    const deviceId = (frame as { device: { id: string } }).device.id;
    let notice = await me.next();
    while (notice.t !== "device.paired") notice = await me.next();
    expect(notice).toEqual({
      t: "device.paired",
      codeId,
      deviceId,
      name: "Phone",
      pairedAt: expect.any(Number),
    });
    expect(JSON.stringify(notice)).not.toContain(code);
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
        firstPort: 0,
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

  it("#4261: is one the system never hands out here, so no other server gets it between two starts", async () => {
    const { me } = await engineIn(join(tempDir("lan-"), "home"));
    const handedOutFrom =
      process.platform === "linux"
        ? Number(readFileSync("/proc/sys/net/ipv4/ip_local_port_range", "utf8").split(/\s+/)[0])
        : 49_152;
    expect((await turnOn(me)).port).toBeLessThan(handedOutFrom);
  });

  it("#4261: a refusal here says why, as when another server took the port between two starts", async () => {
    const home = join(tempDir("lan-"), "home");
    const first = await engineIn(home);
    const on = await turnOn(first.me);
    await first.engine.close();
    rmSync(join(home, LAN_FOLDER, LAN_CERT_FILE));
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(on.port, "127.0.0.1", resolve));
    onTestFinished(() => new Promise<void>((resolve) => other.close(() => resolve())));
    const second = await engineIn(home);
    await expect(turnOn(second.me)).rejects.toThrow(lanPortTaken(on.port));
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
        en0: [info(["fe80", "", "1"].join(":"), "IPv6"), info(dotted(192, 168, 1, 20))],
        utun4: [info(dotted(100, 100, 1, 2)), info(dotted(10, 8, 0, 2))],
        docker0: [info(dotted(172, 17, 0, 1))],
        en1: [info(dotted(10, 0, 0, 7)), info(dotted(192, 168, 1, 20))],
        en2: [info(dotted(203, 0, 113, 5))],
      } as never),
    ).toEqual([dotted(192, 168, 1, 20), dotted(10, 0, 0, 7)]);
  });
});

/** The next shell frame whose `lan` matches. */
async function lanUntil(peer: Peer, match: (lan: ShellLan) => boolean): Promise<ShellLan> {
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "shell" && match(frame.lan as ShellLan)) return frame.lan as ShellLan;
  }
}

describe("the follow-ups", () => {
  it("a peer on the local network never fills loopback's places, and has a cap of its own", async () => {
    const { engine, me } = await engineIn(join(tempDir("lan-"), "home"));
    const on = await turnOn(me);
    // Sockets that never say hello: the engine's clock does not move, so none is cut.
    for (let at = 0; at < MAX_PENDING_SOCKETS; at += 1) await lanConnect(on.port, on.pin);
    await expect(lanConnect(on.port, on.pin)).rejects.toThrow("503");
    const local = await connect(engine.port);
    local.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await local.next()).toMatchObject({ t: "welcome" });

    // Past its cap of open connections, the listener closes what comes; loopback still answers.
    const held: Socket[] = [];
    onTestFinished(() => held.forEach((socket) => socket.destroy()));
    for (let at = MAX_PENDING_SOCKETS; at < MAX_LAN_CONNECTIONS; at += 1) {
      const socket = connectTcp(on.port, "127.0.0.1");
      held.push(socket);
      await new Promise((resolve) => socket.once("connect", resolve));
    }
    await expect(lanConnect(on.port, on.pin)).rejects.toThrow();
    const again = await connect(engine.port);
    again.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await again.next()).toMatchObject({ t: "welcome" });
  });

  it("tells a device that is not on the local network only whether it is on", async () => {
    const { engine, me } = await engineIn(join(tempDir("lan-"), "home"));
    const on = await turnOn(me);
    const code = codeOf(await ask(me, "device.code.create", { host: null }));
    const away = await connect(engine.port);
    away.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Away" } });
    expect(await away.next()).toMatchObject({ t: "welcome" });
    expect(await shellLan(away)).toEqual({ on: true, listening: true });
    // The owner and a device on the local network see the port and the addresses.
    expect(await shellLan(me)).toMatchObject({ port: on.port, addresses: ["127.0.0.1"] });
    const lanCode = codeOf(await ask(me, "device.code.create"));
    const { device } = await pairOver(on.port, on.pin, lanCode);
    expect(await shellLan(device as unknown as Peer)).toMatchObject({
      port: on.port,
      addresses: ["127.0.0.1"],
    });
    // A paired device may not turn it on or off: the owner's own app alone.
    expect(await ask(away, "lan.off")).toEqual({ refused: "not allowed" });
    expect(await ask(away, "lan.on")).toEqual({ refused: "not allowed" });
  });

  it("is first tried on its default port, and --port listens on another and keeps it", async () => {
    // Held here when nothing else holds it already: either way the default is taken.
    const blocker = createServer();
    await new Promise<void>((resolve) => {
      blocker.once("error", () => resolve());
      blocker.listen(DEFAULT_LAN_PORT, "127.0.0.1", resolve);
    });
    onTestFinished(() => new Promise<void>((resolve) => blocker.close(() => resolve())));
    const home = join(tempDir("lan-"), "home");
    const first = await engineIn(home, { firstPort: DEFAULT_LAN_PORT });
    expect(DEFAULT_LAN_PORT).toBe(4791);
    expect(await ask(first.me, "lan.on")).toEqual({ refused: lanPortTaken(DEFAULT_LAN_PORT) });
    expect(await ask(first.me, "lan.on", { port: 0 })).toHaveProperty("refused");
    // A port below 1024 needs the system's own rights: never one a person gives the local network.
    expect(await ask(first.me, "lan.on", { port: 80 })).toHaveProperty("refused");
    expect(await ask(first.me, "lan.on", { port: 1023 })).toHaveProperty("refused");
    const chosen = await freePort();
    expect(await turnOn(first.me, { port: chosen })).toMatchObject({ port: chosen });
    // Another port while it listens is refused; the same, or none, answers as it is.
    expect(await ask(first.me, "lan.on", { port: chosen + 1 })).toHaveProperty("refused");
    expect(await turnOn(first.me)).toMatchObject({ port: chosen });
    expect(await ask(first.me, "lan.off")).toEqual({ value: { on: false } });
    expect(await turnOn(first.me)).toMatchObject({ port: chosen });
    await first.engine.close();
    const second = await engineIn(home, { firstPort: DEFAULT_LAN_PORT });
    expect(await shellLan(second.me)).toMatchObject({ listening: true, port: chosen });
  });

  it("tries a kept port another program held at the start again on its timer", async () => {
    const home = join(tempDir("lan-"), "home");
    const first = await engineIn(home);
    const on = await turnOn(first.me);
    await first.engine.close();
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(on.port, "127.0.0.1", resolve));
    const second = await engineIn(home);
    expect(await shellLan(second.me)).toMatchObject({ listening: false, reason: "port-taken" });
    await new Promise((resolve) => other.close(resolve));
    second.clock.advance(LAN_ADDRESS_LOOK_MS);
    expect(await lanUntil(second.me, (lan) => lan.listening)).toMatchObject({ port: on.port });
  });

  it("sharing off answers at once, past a turn on under way and a withdrawal that never ends", async () => {
    // An `openssl` that holds until the test lets it go, then makes the certificate as the system's
    // does. Its time is the test's to choose, so a slow disk or a busy runner changes nothing.
    const folder = tempDir("lan-slow-");
    const slow = join(folder, "openssl");
    const started = join(folder, "started");
    const go = join(folder, "go");
    writeFileSync(
      slow,
      `#!/bin/sh\ntouch "${started}"\nwhile [ ! -e "${go}" ]; do /bin/sleep 0.05; done\nexec ${OPENSSL} "$@"\n`,
    );
    chmodSync(slow, 0o755);
    // A run that fails before the end still lets it go.
    onTestFinished(() => writeFileSync(go, ""));
    const stand = standInBonjour();
    const { me } = await engineIn(join(tempDir("lan-"), "home"), { openssl: slow, bonjour: stand });
    const id = "slow-on";
    me.send({ t: "call", id, kind: "lan.on", payload: {} });
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), {
      timeout: 10_000,
      interval: 20,
    });
    // Its `openssl` runs until the answer comes: an engine that waited for the turn on would never
    // answer, and the test would run out of time.
    expect(await ask(me, "sharing.off")).toEqual({ value: null });
    writeFileSync(go, "");
    for (;;) {
      const frame = await me.next();
      if (frame.t === "answer" && frame.id === id) {
        expect(frame).toMatchObject({ ok: false, reason: LAN_TURNED_OFF });
        break;
      }
    }
    expect(await shellLan(me)).toMatchObject({ on: false, listening: false });
    expect(stand.published).toEqual([]);

    // A withdrawal from Bonjour that never ends holds nothing up.
    stand.bonjour.publish = async (service) => {
      stand.published.push({ service, ended: false });
      return { hostname: () => service.name, end: () => new Promise(() => {}) };
    };
    await turnOn(me);
    expect(await ask(me, "sharing.off")).toEqual({ value: null });
    expect(await ask(me, "lan.off")).toEqual({ value: { on: false } });
  });

  it("puts the key's and folder's modes right at a start, and refuses a key that is a link", async () => {
    const home = join(tempDir("lan-"), "home");
    const first = await engineIn(home);
    await turnOn(first.me);
    await first.engine.close();
    const folder = join(home, LAN_FOLDER);
    chmodSync(folder, 0o755);
    chmodSync(join(folder, LAN_KEY_FILE), 0o644);
    chmodSync(join(folder, LAN_CERT_FILE), 0o644);
    const second = await engineIn(home);
    expect(await shellLan(second.me)).toMatchObject({ listening: true });
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, LAN_KEY_FILE)).mode & 0o777).toBe(0o600);
    expect(statSync(join(folder, LAN_CERT_FILE)).mode & 0o777).toBe(0o600);
    await second.engine.close();

    const elsewhere = join(tempDir("lan-key-"), "key.pem");
    copyFileSync(join(folder, LAN_KEY_FILE), elsewhere);
    rmSync(join(folder, LAN_KEY_FILE));
    symlinkSync(elsewhere, join(folder, LAN_KEY_FILE));
    const third = await engineIn(home);
    expect(third.lines).toContain(LAN_NOT_PRIVATE_LINE);
    expect(await shellLan(third.me)).toMatchObject({ listening: false, reason: "failed" });
  });

  it("makes a code for it on purpose, and never one with no host when it is off", async () => {
    const { me } = await engineIn(join(tempDir("lan-"), "home"));
    expect(await ask(me, "device.code.create", { lan: true })).toEqual({ refused: LAN_NO_ADDRESS });
    expect(
      await ask(me, "device.code.create", { lan: true, host: "a.example:443" }),
    ).toHaveProperty("refused");
    const on = await turnOn(me);
    expect(await ask(me, "device.code.create", { lan: true })).toMatchObject({
      value: { host: `127.0.0.1:${on.port}`, pin: on.pin },
    });
  });
});

describe("the engine the app starts", () => {
  it("listens on the local network once its owner turns it on", async () => {
    const folder = tempDir("lan-app-");
    writeFileSync(join(folder, "secret"), `${SECRET}\n`);
    const stdout = new PassThrough();
    const stdin = new PassThrough();
    const running = await runEngine({
      argv: [
        "--home",
        join(folder, "home"),
        "--secret-fd",
        String(openSync(join(folder, "secret"), "r")),
      ],
      agents: new Map(),
      env: {},
      stdin,
      stdout,
      lan: {
        openssl: () => OPENSSL,
        bonjour: standInBonjour().bonjour,
        addresses: () => ["127.0.0.1"],
        bindHost: "127.0.0.1",
        firstPort: 0,
      },
    });
    onTestFinished(() => running.engine.close());
    const me = await owner(running.engine.port);
    const on = await turnOn(me);
    const code = codeOf(await ask(me, "device.code.create"));
    expect((await pairOver(on.port, on.pin, code)).frame).toMatchObject({ t: "welcome" });
    // Its standard output carries the one line the app reads, and nothing else.
    expect(String(stdout.read())).toBe(
      `${JSON.stringify({ port: running.engine.port, engineId: running.engine.engineId })}\n`,
    );
  });
});
