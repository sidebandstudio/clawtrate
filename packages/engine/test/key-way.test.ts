// The engine's own key, made at its first start, and `/key`, by which a device checks that key
// before it says anything, whatever carries it there. Stand-ins only: no real proxy or network.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { errorMonitor, once } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import {
  connect as connectNet,
  createServer as createNetServer,
  type AddressInfo,
  type Socket,
} from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { connect as connectTls, createServer as createTlsServer } from "node:tls";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createWebSocketStream, WebSocket, WebSocketServer } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { pinnedSocket, SHOW_MS } from "../src/key-check.ts";
import { createKeyWay, KEY_SESSION_MS } from "../src/key-way.ts";
import { KEY_GONE, KEY_UNREADABLE } from "../src/key-words.ts";
import {
  certificateOf,
  type LanMaterial,
  engineKey,
  LAN_CERT_FILE,
  LAN_FOLDER,
  LAN_KEY_FILE,
  pinOf,
} from "../src/lan/key.ts";
import { RECORD } from "../src/record-copy.ts";
import { CLOSE_GRACE_MS, HELLO_DEADLINE_MS, MAX_PENDING_SOCKETS } from "../src/server.ts";
import { testRecord } from "./helpers.ts";
import { carrierTo, keyConnect, proxyTo, sessionIn, WrongKey } from "./key-session.ts";
import {
  connect,
  freePort,
  manualClock,
  owner,
  rawRequest,
  SECRET,
  serve,
  type Frame,
  type Peer,
} from "./socket.ts";

const HOST = "box.tailnet.example";
let ids = 0;
async function call(peer: Peer, kind: string, payload: Frame = {}) {
  const id = `call-${++ids}`;
  peer.send({ t: "call", id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === id)
      return frame.ok === true ? { value: frame.value as Frame } : { refused: frame.reason };
  }
}
const codeFor = async (me: Peer, host: string | null = HOST) =>
  ((await call(me, "device.code.create", { host })) as { value: { code: string } }).value.code;
const pairs = (peer: Peer, code: string) => {
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
  return peer.next();
};
const says = (peer: Peer, credential: string) => {
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
  return peer.next();
};

/** The engine in `home`, with no local network, and its owner. */
async function engineIn(home: string) {
  const lines: string[] = [];
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map(),
    env: {},
    clock: manualClock(),
    // The port it keeps for a paired device is one no other test's server is given meanwhile.
    ...(!existsSync(home) && { port: await freePort() }),
    log: (line) => lines.push(line),
  });
  onTestFinished(() => engine.close());
  const me = await connect(engine.port);
  const { key } = (await says(me, SECRET)) as { key?: string };
  return { engine, me, key, lines };
}
const newHome = () => join(tempDir("key-way-"), "home");
const keyPath = (home: string) => join(home, LAN_FOLDER, LAN_KEY_FILE);

/** A server on a record of its own, with a key of its own, and its owner. */
async function serveKeyed(options: { waitForYes?: "always" } = {}) {
  const clock = manualClock();
  const key = engineKey(tempDir("key-way-"), {
    keyKept: () => ({ had: false, pin: undefined }),
    keepKey: () => {},
  });
  const material = key.now();
  if ("refused" in material) throw new Error(material.refused);
  const server = await serve(testRecord(), { key, clock, ...options });
  return { server, clock, pin: material.pin, me: await owner(server.port) };
}

describe("the engine's own key", () => {
  it("#4551: it is made at the first start, with no local network, and every device let in is told it", async () => {
    const home = newHome();
    const first = await engineIn(home);
    expect(first.key).toMatch(/^[\w-]{43}$/);
    const kept = readFileSync(keyPath(home));
    const phone = await connect(first.engine.port, {
      host: `127.0.0.1:${first.engine.port}`,
    });
    expect(await pairs(phone, await codeFor(first.me, null))).toMatchObject({
      t: "welcome",
      key: first.key,
    });
    await first.engine.close();
    const second = await engineIn(home);
    expect(second.key).toBe(first.key);
    expect(readFileSync(keyPath(home))).toEqual(kept);
    expect(second.lines).toEqual([]);
  });

  it("#4551: a key that is gone, or is another than the engine had, is said and never made again by itself", async () => {
    const home = newHome();
    const first = await engineIn(home);
    await first.engine.close();
    const away = join(tempDir("key-way-"), "key.pem");
    renameSync(keyPath(home), away);
    const without = await engineIn(home);
    expect(without.lines).toEqual([KEY_GONE]);
    expect(without.key).toBeUndefined();
    expect(existsSync(keyPath(home))).toBe(false);
    // A device that would check it is told nothing it could take for the engine's word.
    expect(await rawRequest(without.engine.port, upgradeOf(without.engine.port))).toMatch(
      /^HTTP\/1.1 404 /,
    );
    await without.engine.close();

    // Another engine's key in its place: every paired device would refuse it.
    const other = newHome();
    await (await engineIn(other)).engine.close();
    writeFileSync(keyPath(home), readFileSync(keyPath(other)));
    const replaced = await engineIn(home);
    expect(replaced.lines).toEqual([KEY_GONE]);
    expect(replaced.key).toBeUndefined();
    expect(readFileSync(keyPath(home))).toEqual(readFileSync(keyPath(other)));
    await replaced.engine.close();

    // The key put back is the engine's again.
    renameSync(away, keyPath(home));
    const back = await engineIn(home);
    expect(back.lines).toEqual([]);
    expect(back.key).toBe(first.key);
  });

  it("#4551: every code goes with the key, and with the key gone there is none until the person here asks for a new one", async () => {
    const home = newHome();
    const first = await engineIn(home);
    const kinds = ["device.code.create", "machine.code.create"];
    for (const kind of kinds)
      for (const host of [HOST, null])
        expect(await call(first.me, kind, { host })).toMatchObject({
          value: { host, key: first.key },
        });
    // A paired device, which stays paired while the key is gone.
    const joined = await connect(first.engine.port, { host: HOST });
    const { device } = (await pairs(joined, await codeFor(first.me))) as {
      device: { token: string };
    };
    await first.engine.close();
    rmSync(keyPath(home));

    const { engine, me, lines } = await engineIn(home);
    const phone = await connect(engine.port, { host: HOST });
    expect(await says(phone, device.token)).toMatchObject({ t: "welcome" });
    for (const kind of kinds) {
      expect(await call(me, kind, { host: HOST })).toEqual({ refused: KEY_GONE });
      // With no address to give, the key is still what is missing first.
      expect(await call(me, kind)).toEqual({ refused: KEY_GONE });
      expect(await call(phone, kind)).toEqual({ refused: KEY_GONE });
    }
    // An app asks for a code at each SSH connection: what brought it to this computer's own
    // loopback told it the computer already, and its connection doesn't end with the key.
    const here = (await call(me, "device.code.create", { host: null })) as { value: Frame };
    expect(here.value).not.toHaveProperty("key");
    const local = await connect(engine.port);
    expect(await pairs(local, here.value.code as string)).toMatchObject({ t: "welcome" });
    // Only the person at this computer has a new key made.
    expect(await call(phone, "key.renew")).toHaveProperty("refused");
    expect(lines).toEqual([KEY_GONE]);
    expect(existsSync(keyPath(home))).toBe(false);
    const { key } = ((await call(me, "key.renew")) as { value: { key: string } }).value;
    expect(key).not.toBe(first.key);
    // From here on it is the engine's key everywhere, with nothing started again, and stays it.
    expect(await call(me, "key.renew")).toEqual({ value: { key } });
    expect(await call(phone, "device.code.create")).toMatchObject({ value: { key } });
    const next = await keyConnect(engine.port, key, { host: HOST });
    expect(await pairs(next, await codeFor(me))).toMatchObject({ t: "welcome", key });
  });

  it("#4551: an engine from before keeps the key its local network had, and says when that one is gone", async () => {
    const home = newHome();
    const first = await engineIn(home);
    await first.engine.close();
    /** The record as the version before left it: the local network's port, and no word of a key. */
    const asBefore = () => {
      const db = new DatabaseSync(join(home, RECORD));
      db.exec("DELETE FROM meta WHERE key = 'key_pin'");
      db.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('lan_port', '4791')");
      db.close();
    };
    asBefore();
    const second = await engineIn(home);
    expect(second.key).toBe(first.key);
    await second.engine.close();
    asBefore();
    rmSync(keyPath(home));
    const third = await engineIn(home);
    expect(third.lines).toEqual([KEY_GONE]);
    expect(existsSync(keyPath(home))).toBe(false);
  });

  it("#4551: a key that can't be read stays under another name when a person asks for a new one", () => {
    const home = tempDir("key-way-");
    const kept = { had: false, pin: undefined as string | undefined };
    const record = {
      keyKept: () => kept,
      keepKey: (pin: string) => void Object.assign(kept, { had: true, pin }),
    };
    const { pin } = engineKey(home, record).now() as { pin: string };
    writeFileSync(keyPath(home), "not a key");
    const aside = (n: number) => join(home, LAN_FOLDER, `key-unreadable-${n}.pem`);
    writeFileSync(aside(1), "an earlier one");
    // Where the engine can't move it, the person is given the command that does.
    const stuck = engineKey(home, record, () => {
      throw new Error("EPERM");
    });
    expect(stuck.renew()).toEqual({ byHand: `sudo mv ${keyPath(home)} ${aside(2)}` });
    const key = engineKey(home, record);
    expect(key.now()).toEqual({ refused: KEY_UNREADABLE });
    expect(readFileSync(keyPath(home), "utf8")).toBe("not a key");
    const renewed = key.renew() as { pin: string };
    expect(renewed.pin).not.toBe(pin);
    expect(kept.pin).toBe(renewed.pin);
    expect([1, 2].map((n) => readFileSync(aside(n), "utf8"))).toEqual([
      "an earlier one",
      "not a key",
    ]);
    // While there is one, asking again changes nothing.
    expect(key.renew()).toBe(renewed);
    expect(key.now()).toBe(renewed);
  });

  it("#4551: a folder that isn't this user's alone is set aside whole, and a certificate that isn't stops nothing", () => {
    const home = tempDir("key-way-");
    const kept = { had: false, pin: undefined as string | undefined };
    const record = {
      keyKept: () => kept,
      keepKey: (pin: string) => void Object.assign(kept, { had: true, pin }),
    };
    const { pin } = engineKey(home, record).now() as { pin: string };
    const folder = join(home, LAN_FOLDER);
    const cert = join(folder, LAN_CERT_FILE);
    const elsewhere = tempDir("key-way-");
    // A certificate is no secret, and one is made from the key at any time.
    const theirs = join(elsewhere, "cert.pem");
    writeFileSync(theirs, "another's");
    rmSync(cert);
    symlinkSync(theirs, cert);
    expect(engineKey(home, record).now()).toMatchObject({ pin });
    expect(readFileSync(theirs, "utf8")).toBe("another's");
    rmSync(cert);
    mkdirSync(cert);
    expect(engineKey(home, record).now()).toMatchObject({ pin });

    // Where the folder leads, others may read or change the key.
    const moved = join(elsewhere, "lan");
    renameSync(folder, moved);
    symlinkSync(moved, folder);
    const stuck = engineKey(home, record, () => {
      throw new Error("EPERM");
    });
    expect(stuck.now()).toEqual({ refused: KEY_UNREADABLE });
    expect(stuck.renew()).toEqual({ byHand: `sudo mv ${folder} ${folder}-unreadable-1` });
    const renewed = engineKey(home, record).renew() as { pin: string };
    expect(renewed.pin).not.toBe(pin);
    expect(kept.pin).toBe(renewed.pin);
    expect(lstatSync(folder).isDirectory()).toBe(true);
    expect(readlinkSync(`${folder}-unreadable-1`)).toBe(moved);
    expect(existsSync(join(moved, LAN_KEY_FILE))).toBe(true);
  });

  it("#4551: another key in its place is never taken: it stays under another name, and a new one is made", () => {
    const [home, elsewhere] = [tempDir("key-way-"), tempDir("key-way-")];
    const keeper = () => {
      const kept = { had: false, pin: undefined as string | undefined };
      return {
        keyKept: () => kept,
        keepKey: (pin: string) => void Object.assign(kept, { had: true, pin }),
      };
    };
    const record = keeper();
    const first = engineKey(home, record).now() as { key: string; pin: string };
    const other = engineKey(elsewhere, keeper()).now() as { key: string; pin: string };
    writeFileSync(keyPath(home), other.key);
    const key = engineKey(home, record);
    expect(key.now()).toEqual({ refused: KEY_GONE });
    const renewed = key.renew() as { pin: string };
    expect([first.pin, other.pin]).not.toContain(renewed.pin);
    expect(record.keyKept().pin).toBe(renewed.pin);
    const aside = join(home, LAN_FOLDER, "key-other-1.pem");
    expect(readFileSync(aside, "utf8")).toBe(other.key);
    // The one devices know, put back meanwhile, is that one again: nobody pairs anew.
    writeFileSync(keyPath(home), first.key);
    const back = keeper();
    back.keepKey(first.pin);
    expect(engineKey(home, back).renew()).toMatchObject({ pin: first.pin });
  });
});

/** An upgrade as text: at `/key` of the loopback name unless given otherwise. */
function upgradeOf(port: number, path = "/key", host = `127.0.0.1:${port}`, more = "") {
  return `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n${more}\r\n`;
}

describe("a device that checks the engine's key", () => {
  it("#4551: it pairs and comes back through a proxy that can't read its code, its sign-in or its work", async () => {
    const { server, pin, me } = await serveKeyed();
    const code = await codeFor(me);
    const proxy = await proxyTo(server.port, HOST);
    const phone = await keyConnect(proxy.port, pin);
    const welcome = await pairs(phone, code);
    expect(welcome).toMatchObject({
      t: "welcome",
      scopes: ["read", "operate", "manage"],
      key: pin,
    });
    const { token } = (welcome as { device: { token: string } }).device;
    phone.socket.close();
    await phone.closed;
    const again = await keyConnect(proxy.port, pin);
    expect(await says(again, token)).toMatchObject({ t: "welcome" });
    again.send({ t: "follow", stream: "shell" });
    expect(await again.next()).toMatchObject({ t: "shell" });
    for (const secret of [code, token, "welcome", "hello"])
      expect(proxy.saw()).not.toContain(secret);
    // The same at `/ws`, whose words a proxy copies on as they are.
    const plain = await connect(proxy.port);
    expect(await says(plain, token)).toMatchObject({ t: "welcome" });
    expect(proxy.saw()).toContain(token);
  });

  it("#4551: another engine behind the same address gets nothing, and holds no place for it", async () => {
    const [mine, other] = [await serveKeyed(), await serveKeyed()];
    for (let each = 0; each < MAX_PENDING_SOCKETS + 1; each += 1)
      await expect(keyConnect(other.server.port, mine.pin)).rejects.toBeInstanceOf(WrongKey);
    await expect(keyConnect(other.server.port, other.pin)).resolves.toBeDefined();
  });

  it("#4551: it is let in by the host that carried it, never by one it names inside", async () => {
    const { server, pin, me } = await serveKeyed();
    const code = await codeFor(me);
    const loopback = `127.0.0.1:${server.port}`;
    // A code for the outside host is no good on loopback, whatever the inner request says.
    const inside = await keyConnect(server.port, pin, { inner: HOST });
    expect(await pairs(inside, code)).toMatchObject({ t: "refused" });
    // The owner's secret is no good from outside, whatever the inner request says.
    const outside = await keyConnect(server.port, pin, { host: HOST, inner: loopback });
    expect(await says(outside, SECRET)).toMatchObject({ t: "refused" });
    const phone = await keyConnect(server.port, pin, { host: HOST });
    expect(await pairs(phone, code)).toMatchObject({ t: "welcome" });
  });

  it("#4551: the hosts, pages and paths refused at /ws are refused there too", async () => {
    const { server, pin } = await serveKeyed();
    const { port } = server;
    const status = async (text: string) => (await rawRequest(port, text)).split(" ")[1];
    expect(await status(upgradeOf(port, "/key", "elsewhere.example"))).toBe("403");
    expect(await status(upgradeOf(port, "/key", undefined, "Host: other.example\r\n"))).toBe("403");
    expect(
      await status(upgradeOf(port, "/key", undefined, "Origin: https://page.example\r\n")),
    ).toBe("403");
    expect(await status(upgradeOf(port, "/keys"))).toBe("404");
    for (const path of ["/key", "/", "/mcp"])
      await expect(keyConnect(port, pin, { path })).rejects.toThrow("404");
    // An engine without a key has no such way.
    const without = await serve(testRecord());
    expect((await rawRequest(without.port, upgradeOf(without.port))).split(" ")[1]).toBe("404");
  });

  it("#4551: sessions with nothing said in them count with the sockets not yet welcomed, and end", async () => {
    const { server, clock, pin } = await serveKeyed();
    const held: WebSocket[] = [];
    for (let each = 0; each < MAX_PENDING_SOCKETS - 2; each += 1)
      held.push(await carrierTo(server.port));
    await sessionIn(held[0]!, pin);
    const quiet = [await connect(server.port), await keyConnect(server.port, pin)];
    for (const path of ["/key", "/ws"])
      expect(await rawRequest(server.port, upgradeOf(server.port, path))).toMatch(
        /^HTTP\/1.1 503 /,
      );
    const closed = Promise.all([
      ...held.map((each) => once(each, "close")),
      ...quiet.map((each) => each.closed),
    ]);
    clock.advance(Math.max(KEY_SESSION_MS, HELLO_DEADLINE_MS));
    await closed;
    expect(await says(await keyConnect(server.port, pin), SECRET)).toMatchObject({ t: "welcome" });
  });

  it("#4551: a device that waits for a yes waits inside its session as anywhere, and is let in", async () => {
    const { server, clock, me, pin } = await serveKeyed({ waitForYes: "always" });
    const doorCode = async () => {
      const made = await server.owner.call(
        "device.code.create",
        { host: HOST },
        new AbortController().signal,
      );
      return (made as { value: { code: string } }).value.code;
    };
    const asks = async () => {
      const pair = { code: await doorCode(), name: "Phone" };
      const peer = await keyConnect(server.port, pin, { host: HOST });
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair, waits: true });
      return { peer, frame: await peer.next() };
    };
    const first = await asks();
    const { token } = (first.frame as { device: { token: string } }).device;
    const phone = await keyConnect(server.port, pin, { host: HOST });
    await says(phone, token);
    expect(await call(phone, "device.here", { here: false })).toEqual({ value: null });
    phone.send({ t: "follow", stream: "shell" });

    const { peer, frame } = await asks();
    expect(frame).toMatchObject({ t: "join.waiting" });
    clock.advance(Math.max(KEY_SESSION_MS, HELLO_DEADLINE_MS) * 2);
    let requests: { id: string }[] | undefined;
    while (!requests?.length)
      ({ requests } = ((await phone.next()).joining ?? {}) as { requests?: { id: string }[] });
    const requestId = requests[0]!.id;
    expect(await call(phone, "device.join.answer", { requestId, yes: true })).toEqual({
      value: null,
    });
    expect(await peer.next()).toMatchObject({ t: "welcome", key: pin });
    expect(await call(me, "device.code.create", { host: HOST })).toHaveProperty("value");
  });

  it("#4551: whatever a carrier holds in place of a session ends that carrier alone", async () => {
    const { server, clock, me } = await serveKeyed();
    const hello = await firstRecord(server.port);
    const cases: [string, (carrier: WebSocket) => void][] = [
      ["words", (carrier) => carrier.send("hello")],
      // Always the same: one time in some hundreds random bytes begin as an old hello does, and the
      // engine then waits for the rest, as it does for half a first message.
      ["noise", (carrier) => carrier.send(Buffer.alloc(64, "noise"))],
      ["an upgrade with no session", (carrier) => carrier.send(upgradeOf(server.port, "/ws"))],
      [
        "a length that lies",
        (carrier) =>
          carrier.send(
            Buffer.concat([hello.subarray(0, 3), Buffer.from([0xff, 0xff]), hello.subarray(5)]),
          ),
      ],
      [
        "a first message changed",
        (carrier) => carrier.send(Buffer.from(hello).fill(0xff, 40, 80).fill(0, 5, 9)),
      ],
      ["the first message twice", (carrier) => carrier.send(Buffer.concat([hello, hello]))],
      [
        "half a first message, then the end",
        (carrier) => (carrier.send(hello.subarray(0, 90)), carrier.close()),
      ],
      [
        "the connection cut",
        (carrier) => (carrier.send(hello.subarray(0, 90)), carrier.terminate()),
      ],
    ];
    for (const [what, send] of cases) {
      const carrier = await carrierTo(server.port);
      const closed = once(carrier, "close");
      send(carrier);
      await expect(Promise.race([closed.then(() => what), later(3_000)])).resolves.toBe(what);
    }
    const large = await carrierTo(server.port);
    const tooLarge = once(large, "close");
    large.send(randomBytes(1024 * 1024 + 1));
    expect((await tooLarge)[0]).toBe(1009);
    // An older TLS, however it asks.
    const carrier = await carrierTo(server.port);
    const older = connectTls({
      socket: createWebSocketStream(carrier),
      rejectUnauthorized: false,
      maxVersion: "TLSv1.2",
    });
    const [refused] = (await once(older, "error")) as [Error];
    expect(refused.message).toMatch(/protocol version|alert/i);
    // Not one of them kept a place or touched the others.
    for (let each = 0; each < MAX_PENDING_SOCKETS; each += 1) await carrierTo(server.port);
    clock.advance(KEY_SESSION_MS);
    expect(await call(me, "device.code.create", { host: HOST })).toHaveProperty("value");
  });

  it("#4551: carriers cut before their session is up keep no place, so the owner still gets in", async () => {
    const { server } = await serveKeyed();
    const hello = await firstRecord(server.port);
    const reset = async (said: Buffer) => {
      const socket = connectNet(server.port, "127.0.0.1");
      socket.on("error", () => {});
      const carrier = new WebSocket(`ws://127.0.0.1:${server.port}/key`, {
        createConnection: () => socket,
      });
      carrier.on("error", () => {});
      await once(carrier, "open");
      if (said.length > 0) await new Promise((sent) => carrier.send(said, sent));
      socket.resetAndDestroy();
    };
    const cut = async () => {
      const carrier = await carrierTo(server.port);
      carrier.send(hello, () => carrier.terminate());
      await once(carrier, "close");
    };
    // Each way more often than there are places, and no clock moves: each end is enough by itself.
    for (const end of [
      () => reset(Buffer.alloc(0)),
      () => reset(hello.subarray(0, 90)),
      () => reset(hello),
      cut,
    ]) {
      for (let each = 0; each < MAX_PENDING_SOCKETS + 4; each += 1)
        await vi.waitFor(end, { timeout: 3_000 });
      const all: WebSocket[] = [];
      while (all.length < MAX_PENDING_SOCKETS)
        all.push(await vi.waitFor(() => carrierTo(server.port), { timeout: 3_000 }));
      const closed = all.map((each) => once(each, "close"));
      for (const each of all) each.close();
      await Promise.all(closed);
    }
    expect(await says(await connect(server.port), SECRET)).toMatchObject({ t: "welcome" });
  });

  it("#4551: frames that break the rules, and a head with no end, end that carrier alone", async () => {
    const { server, pin, me } = await serveKeyed();
    const hello = await firstRecord(server.port);
    const mask = Buffer.alloc(4);
    /** A masked frame as a device sends one: its first byte, then how long it says it is. */
    const frame = (first: number, data: Buffer) =>
      Buffer.concat([Buffer.from([first, 0x80 | data.length]), mask, data]);
    const part = hello.subarray(0, 90);
    const cases: [string, Buffer, number][] = [
      [
        "a message begun inside another",
        Buffer.concat([frame(0x02, part), frame(0x82, part)]),
        1002,
      ],
      ["more of a message never begun", frame(0x80, part), 1002],
      ["a frame with no mask", Buffer.concat([Buffer.from([0x82, part.length]), part]), 1002],
      ["a ping in pieces", frame(0x09, part), 1002],
      [
        "a length past any memory",
        Buffer.from([0x82, 0xff, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
        1009,
      ],
      [
        "a close inside a message",
        Buffer.concat([frame(0x02, part), frame(0x88, Buffer.from([0x03, 0xe8]))]),
        1000,
      ],
    ];
    for (const [what, bytes, code] of cases) {
      const socket = connectNet(server.port, "127.0.0.1");
      const carrier = new WebSocket(`ws://127.0.0.1:${server.port}/key`, {
        createConnection: () => socket,
      });
      onTestFinished(() => carrier.terminate());
      await once(carrier, "open");
      const closed = once(carrier, "close");
      socket.write(bytes);
      expect([what, (await closed)[0]]).toEqual([what, code]);
    }
    const carrier = await carrierTo(server.port);
    const session = await sessionIn(carrier, pin);
    const closed = once(carrier, "close");
    session.write(`GET /ws HTTP/1.1\r\nHost: engine\r\nX-Long: ${"a".repeat(1024 * 1024)}`);
    await closed;
    expect(await call(me, "device.code.create", { host: HOST })).toHaveProperty("value");
    expect(await says(await keyConnect(server.port, pin), SECRET)).toMatchObject({ t: "welcome" });
  });

  it("#4551: a session cut in pieces of any size, with empty messages between, is the same session", async () => {
    const { server, pin } = await serveKeyed();
    const carrier = await carrierTo(server.port);
    const whole = carrier.send.bind(carrier);
    let turn = 0;
    // One message as several frames, or as several messages, with a ping among them.
    carrier.send = ((data: Buffer, done: () => void) => {
      for (let at = 0; at < data.length;) {
        const size = [1, 2, 5, 125, 126, 4_000][turn++ % 6]!;
        whole(data.subarray(at, at + size), {
          binary: true,
          fin: turn % 3 === 0 || at + size >= data.length,
        });
        if (turn % 4 === 0) carrier.ping();
        at += size;
      }
      whole(Buffer.alloc(0), { binary: true }, done);
    }) as typeof carrier.send;
    const session = await sessionIn(carrier, pin);
    const socket = new WebSocket("ws://engine/ws", { createConnection: () => session });
    await once(socket, "open");
    socket.send(JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET }));
    const [answer] = (await once(socket, "message")) as [Buffer];
    expect(JSON.parse(String(answer))).toMatchObject({ t: "welcome" });
  });

  it("#4551: each side's end is the other's: the device's, the engine's and a turned-out device's", async () => {
    const { server, pin, me } = await serveKeyed();
    const open = async () => {
      const code = await codeFor(me);
      const phone = await keyConnect(server.port, pin, { host: HOST });
      return { phone, welcome: (await pairs(phone, code)) as { device: { id: string } } };
    };
    const first = await open();
    const ended = once(first.phone.carrier, "close");
    first.phone.socket.close();
    await ended;
    const second = await open();
    second.phone.send({ t: "follow", stream: "shell" });
    const turnedOut = Promise.all([second.phone.closed, once(second.phone.carrier, "close")]);
    expect(await call(me, "device.revoke", { deviceId: second.welcome.device.id })).toEqual({
      value: null,
    });
    await turnedOut;
    const third = await open();
    const quiet = await carrierTo(server.port);
    const all = Promise.all([
      third.phone.closed,
      once(third.phone.carrier, "close"),
      once(quiet, "close"),
    ]);
    await server.close();
    await all;
  });
});

describe("what carries a session", () => {
  it("#4551: one that never answers its close holds no closing engine back", async () => {
    const { server, clock, pin } = await serveKeyed();
    const phone = await keyConnect(server.port, pin);
    await says(phone, SECRET);
    // Its own answer to the engine's close is never sent.
    phone.carrier.close = () => {};
    const cut = once(phone.carrier, "close");
    let done = false;
    const closed = server.close().then(() => (done = true));
    await later(100);
    expect(done).toBe(false);
    clock.advance(CLOSE_GRACE_MS);
    await Promise.all([closed, cut]);
  });

  it("#9499: one that breaks and then falls silent holds no closing engine back", async () => {
    const { server, clock, pin } = await serveKeyed();
    const phone = await keyConnect(server.port, pin);
    await says(phone, SECRET);
    // No WebSocket frame, and then nothing: not even an answer to the engine's close.
    const { _socket: wire } = phone.carrier as unknown as { _socket: Socket };
    wire.pause();
    wire.write(Buffer.alloc(3, 0xff));
    await later(100);
    let done = false;
    const closed = server.close().then(() => (done = true));
    await later(100);
    expect(done).toBe(false);
    clock.advance(CLOSE_GRACE_MS);
    await closed;
  });

  it("#4551: a refusal inside that can't be sent keeps its place, ends in time and with the engine", async () => {
    const key = engineKey(tempDir("key-way-"), {
      keyKept: () => ({ had: false, pin: undefined }),
      keepKey: () => {},
    }).now() as LanMaterial;
    const clock = manualClock();
    const way = createKeyWay(clock);
    const refused: Duplex[] = [];
    const http = createServer().on("upgrade", (request, socket, head) =>
      way.open(request, socket, head, key, (_asked, session) => {
        // As with a device that reads nothing more: what the engine says stays here.
        socket.cork();
        session.once("finish", () => session.destroy());
        session.end("HTTP/1.1 404 Not Found\r\n\r\n");
        refused.push(socket);
      }),
    );
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    onTestFinished(() => void http.close());
    const { port } = http.address() as AddressInfo;
    const ask = async () => {
      const carrier = await carrierTo(port);
      const cut = once(carrier, "close");
      const before = refused.length;
      (await sessionIn(carrier, key.pin)).write(upgradeOf(port, "/nope"));
      await vi.waitFor(() => expect(refused).toHaveLength(before + 1));
      await later(50);
      expect([way.pending(), refused.at(-1)!.destroyed]).toEqual([1, false]);
      return { cut };
    };
    const late = await ask();
    clock.advance(KEY_SESSION_MS);
    await late.cut;
    expect(way.pending()).toBe(0);
    const closing = await ask();
    way.close();
    await closing.cut;
    expect(way.pending()).toBe(0);
  });

  it("#4551: a refusal inside a session its device has broken ends that session alone", async () => {
    const key = engineKey(tempDir("key-way-"), {
      keyKept: () => ({ had: false, pin: undefined }),
      keepKey: () => {},
    }).now() as LanMaterial;
    const way = createKeyWay(manualClock());
    const asked = Promise.withResolvers<Duplex>();
    const failed: unknown[] = [];
    const http = createServer().on("upgrade", (request, socket, head) =>
      way.open(request, socket, head, key, (_request, session) => asked.resolve(session)),
    );
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    onTestFinished(() => void http.close());
    const { port } = http.address() as AddressInfo;
    const carrier = await carrierTo(port);
    const ended = once(carrier, "close");
    (await sessionIn(carrier, key.pin)).write(upgradeOf(port, "/nope"));
    const session = await asked.promise;
    // Sees the error without being what keeps it from being thrown.
    session.on(errorMonitor, (error) => failed.push(error));
    // Bytes that are no part of the session, then the engine's answer into it.
    carrier.send(randomBytes(200));
    await new Promise((resolve) => carrier.ping(undefined, undefined, resolve));
    await once(carrier, "pong");
    session.end("HTTP/1.1 404 Not Found\r\n\r\n");
    await ended;
    expect(failed).toHaveLength(1);
    // The device can see the end a moment before the engine does.
    await vi.waitFor(() => expect(way.pending()).toBe(0));
  });

  it("#4551: an upgrade inside that the engine hasn't taken keeps its place, and ends in time", async () => {
    const { server, clock, pin } = await serveKeyed();
    const upgrade = WebSocketServer.prototype.handleUpgrade;
    let asked = 0;
    // As with an answer that can't be sent: the upgrade inside goes no further.
    const stuck = vi.spyOn(WebSocketServer.prototype, "handleUpgrade").mockImplementation(function (
      this: WebSocketServer,
      request,
      ...rest
    ) {
      if (request.url === "/ws") asked += 1;
      else upgrade.call(this, request, ...rest);
    });
    onTestFinished(() => stuck.mockRestore());
    const carrier = await carrierTo(server.port);
    const cut = once(carrier, "close");
    (await sessionIn(carrier, pin)).write(upgradeOf(server.port, "/ws"));
    await vi.waitFor(() => expect(asked).toBe(1));
    for (let each = 1; each < MAX_PENDING_SOCKETS; each += 1) await carrierTo(server.port);
    expect(await rawRequest(server.port, upgradeOf(server.port))).toMatch(/^HTTP\/1.1 503 /);
    clock.advance(KEY_SESSION_MS);
    await cut;
  });

  it("#4551: what a device leaves unread is seen by the engine as on any socket, and reaches it later", async () => {
    const key = engineKey(tempDir("key-way-"), {
      keyKept: () => ({ had: false, pin: undefined }),
      keepKey: () => {},
    }).now() as LanMaterial;
    const way = createKeyWay(manualClock());
    const inner = new WebSocketServer({ noServer: true });
    const http = createServer().on("upgrade", (request, socket, head) =>
      way.open(request, socket, head, key, (asked, session, first, taken) =>
        inner.handleUpgrade(asked, session, first, (each) => {
          taken();
          inner.emit("connection", each);
        }),
      ),
    );
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    onTestFinished(() => void http.close());
    const joined = once(inner, "connection") as Promise<[WebSocket]>;
    const phone = await keyConnect((http.address() as AddressInfo).port, key.pin);
    const [engine] = await joined;
    let heard = 0;
    phone.socket.removeAllListeners("message");
    phone.socket.on("message", (data: Buffer) => (heard += data.length));
    phone.carrier.pause();
    const part = randomBytes(1024 * 1024);
    for (let each = 0; each < 32; each += 1) engine.send(part);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(engine.bufferedAmount).toBeGreaterThan(16 * part.length);
    phone.carrier.resume();
    await vi.waitFor(() => expect(heard).toBe(32 * part.length), 10_000);
    expect(engine.bufferedAmount).toBe(0);
  });
});

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms, "still open"));

/** A device's first TLS message, as it would send it. */
async function firstRecord(port: number): Promise<Buffer> {
  const carrier = await carrierTo(port);
  const first = new Promise<Buffer>((resolve) => {
    carrier.send = ((data: Buffer) => resolve(Buffer.from(data))) as typeof carrier.send;
  });
  connectTls({ socket: createWebSocketStream(carrier), rejectUnauthorized: false }).on(
    "error",
    () => {},
  );
  const record = await first;
  carrier.terminate();
  return record;
}

describe("a socket whose own connection shows the engine's key", () => {
  /** A listener with a key of its own: what it was dialled for and what it was sent. */
  async function listener() {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const got = { dials: 0, bytes: "" };
    const key = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    const server = createTlsServer({ key, cert: certificateOf(privateKey) }, (session) => {
      session.on("error", () => {});
      session.on("data", (data: Buffer) => (got.bytes += data.toString()));
    });
    server.on("connection", () => (got.dials += 1));
    server.on("tlsClientError", () => {});
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const { port } = server.address() as AddressInfo;
    return { got, url: `wss://127.0.0.1:${port}/ws`, pin: pinOf(publicKey) };
  }

  const ended = (socket: WebSocket) =>
    new Promise<void>((resolve) => socket.once("close", () => resolve()));

  it("#5423: asks for the socket only where the key is the one it knows, and says nothing at all to another", async () => {
    const { got, url, pin } = await listener();
    const other = vi.fn();
    const refused = pinnedSocket(url, `${"B".repeat(42)}E`, other);
    await ended(refused);
    expect(other).toHaveBeenCalledOnce();
    // Its own key: the request goes, and the wrong one's never came before it.
    const socket = pinnedSocket(url, pin, other);
    onTestFinished(() => socket.terminate());
    await vi.waitFor(() => expect(got.bytes).toMatch(/^GET \/ws HTTP\/1\.1\r\n/));
    expect(got.dials).toBe(2);
    expect(got.bytes.match(/GET /g)).toHaveLength(1);
    expect(other).toHaveBeenCalledOnce();
  });

  it("#5423: says why the system made no connection, and ends one that shows nothing in time", async () => {
    const failed = vi.fn();
    const gone = pinnedSocket(`wss://127.0.0.1:${await freePort()}/ws`, "x", undefined, {}, failed);
    await ended(gone);
    expect(failed).toHaveBeenCalledWith("ECONNREFUSED");
    // One that takes the connection and never answers.
    const silent = createNetServer((socket) => socket.on("error", () => {}));
    silent.listen(0, "127.0.0.1");
    await once(silent, "listening");
    onTestFinished(() => new Promise<void>((resolve) => silent.close(() => resolve())));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const { port } = silent.address() as AddressInfo;
    const socket = pinnedSocket(`wss://127.0.0.1:${port}/ws`, "x");
    const closed = ended(socket);
    vi.advanceTimersByTime(SHOW_MS - 1);
    expect(socket.readyState).toBe(WebSocket.CONNECTING);
    vi.advanceTimersByTime(1);
    await closed;
  });
});
