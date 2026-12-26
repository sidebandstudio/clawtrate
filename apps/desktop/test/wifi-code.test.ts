// A setup code for the same Wi-Fi, from the app that makes it to an app on another computer: a real
// engine in this process with its local network on loopback, and the desktop app's own host and
// opener. Only the network is a stand-in (`network`): it says which listener is behind an address or
// a name, so nothing here is looked up or leaves this computer.
import { ScriptedAgent } from "@clawtrate/agents";
import type { ClawtrateState } from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import { startEngine } from "@clawtrate/engine";
import * as check from "@clawtrate/engine/key-check";
import {
  ASKED_MS,
  createEngineClient,
  engineLink,
  parseEngineLink,
  type EngineClient,
  type EngineSocket,
} from "@clawtrate/engine-client";
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import type { NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import { createServer as createTlsServer } from "node:tls";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { certificateOf, pinOf } from "../../../packages/engine/src/lan/key.ts";
import { freePort } from "../../../packages/engine/test/socket.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { isHeldBack } from "../src/host/held-back.ts";
import type { pinnedSocket } from "../src/host/key-way.ts";
import { HELD_AGAIN_MS, lanSocket, WAY_MS, waysIn, type Missed } from "../src/host/lan-way.ts";
import {
  sealedComputerStore,
  withOtherComputer,
  type ComputerStore,
  type KeptComputer,
  type OtherComputerOptions,
} from "../src/host/other-computer.ts";
import { phoneWifiCode } from "../src/host/phone-wifi.ts";
import { startHostRuntime } from "../src/host/runtime.ts";
import { dialSameComputer } from "../src/host/same-computer.ts";
import {
  answerOtherComputerCommand,
  givenSetupLink,
  LOCAL_NETWORK_SETTINGS,
} from "../src/main/other-computer-commands.ts";

const SECRET = "owner-secret-6c1f-4a2b-9d0e-7b3a-11ce";
const agents = () => new Map([["codex", new ScriptedAgent({ turns: [] })]]);
/** An address on a made-up home network. */
const lanAddress = (last: number, net = 77) => [192, 168, net, last].join(".");
const NAME = "studio.local";

function until(
  store: Pick<EngineClient["store"], "get" | "subscribe">,
  is: (state: ClawtrateState) => boolean,
) {
  return new Promise<void>((resolve) => {
    const look = () => {
      if (!is(store.get())) return;
      stop();
      resolve();
    };
    const stop = store.subscribe(look);
    look();
  });
}

/** The Mac that makes the code: its engine on `at` there, and its app's own client. */
async function studio(
  at: string[],
  options: { home?: string; port?: number; lanPort?: number; name?: string | null } = {},
) {
  const home = options.home ?? join(tempDir("wifi-"), "home");
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: agents(),
    env: {},
    computer: { host: "studio", os: "macOS 26.1", arch: "arm64" },
    port: options.port ?? (await freePort()),
    lan: {
      bonjour: {
        publish: async (service) => ({ hostname: () => service.name, end: async () => {} }),
        close: async () => {},
      },
      // The listener takes only a connection to one of its addresses: here, always loopback's.
      addresses: () => [...at, "127.0.0.1"],
      localName: async () => (options.name === null ? undefined : (options.name ?? NAME)),
      bindHost: "127.0.0.1",
      firstPort: options.lanPort ?? (await freePort()),
    },
  });
  const owner = createEngineClient({
    credential: SECRET,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  let closed: Promise<void> | undefined;
  const close = () => (closed ??= (owner.stop(), engine.close()));
  onTestFinished(close);
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await until(owner.store, (state) => state.connection.status === "connected");
  /** The code its app makes under "On the same Wi-Fi". */
  const code = async () => {
    const made = await phoneWifiCode(owner, () => true);
    if (made.kind !== "made") throw new Error(made.kind);
    return made.link;
  };
  const pin = () => pinOf(createPublicKey(readFileSync(join(home, "lan", "key.pem"))));
  const devices = async () =>
    ((await owner.read("devices.list", {})) as { id: string }[]).map(({ id }) => id);
  const { port } = engine;
  /** The same Mac again, started anew, on `next` addresses. */
  const again = async (next: string[]) => {
    const { host } = parseEngineLink(await code())!;
    await close();
    return studio(next, { ...options, home, port, lanPort: Number(host.split(":")[1]) });
  };
  return { owner, code, pin, devices, close, again };
}

/**
 * The local network: what is behind each address or name, by its host without the port. An engine is
 * at its own port on loopback, `there` says another one; "held-back" is what macOS says at once for a
 * network it keeps an app off, and anything not here refuses the connection.
 */
function network() {
  const at = new Map<string, "engine" | "held-back" | { port: number }>();
  const tried: string[] = [];
  const open: typeof pinnedSocket = (url, pin, other, failed) => {
    const { hostname, host, port } = new URL(url);
    tried.push(hostname);
    const there = at.get(hostname);
    const reached = there === "engine" ? port : typeof there === "object" ? there.port : 1;
    return check.pinnedSocket(
      `wss://127.0.0.1:${reached}/ws`,
      pin,
      other,
      { headers: { host } },
      (code) => failed?.(there === "held-back" ? "EHOSTUNREACH" : code),
    ) as unknown as EngineSocket;
  };
  return { at, tried, open };
}

/** A connection whose engine takes nothing this app says. */
function refusing(): EngineSocket {
  const socket: EngineSocket = {
    readyState: 1,
    send: () =>
      queueMicrotask(() =>
        socket.onmessage?.({
          data: JSON.stringify({ t: "refused", reason: "malformed" }),
        } as never),
      ),
    close: () => {},
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  setTimeout(() => socket.onopen?.(undefined as never));
  return socket;
}

/** What a listener with a key of its own was sent once the encryption stood: every byte. */
async function impostor() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const received: Buffer[] = [];
  let sessions = 0;
  const server = createTlsServer(
    {
      key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
      cert: certificateOf(privateKey),
      minVersion: "TLSv1.3",
    },
    (socket) => {
      socket.on("error", () => {});
      socket.on("data", (data: Buffer) => received.push(data));
    },
  );
  // Counted as each comes: one that is closed at once may never finish its encryption here.
  server.on("connection", () => (sessions += 1));
  server.on("tlsClientError", () => {});
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return {
    port: (server.address() as { port: number }).port,
    pin: pinOf(publicKey),
    received,
    sessions: () => sessions,
  };
}

/** A stand-in for the system's secure storage: what it seals isn't the text. */
const box: SecretBox = {
  available: async () => true,
  encrypt: async (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
  decrypt: async (data) =>
    Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8"),
};

/** A list of computers in a file, sealed as the app keeps it. */
function keptIn(path = join(tempDir("wifi-kept-"), "other")) {
  const store = sealedComputerStore(path, box);
  return { store, path, kept: () => store.load() as Promise<KeptComputer | null> };
}

/** The app on another Mac, with the app's own opener on the stand-in network. */
async function laptop(
  net: ReturnType<typeof network>,
  store: ComputerStore,
  options: Partial<OtherComputerOptions> = {},
) {
  const local = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("laptop-"), "home"), agents: agents(), env: {} },
  });
  const plain: string[] = [];
  const runtime = await withOtherComputer({
    local,
    store,
    open: dialSameComputer({
      home: join(tempDir("no-engine-"), "home"),
      open: (url) => {
        plain.push(url);
        return new WebSocket("ws://127.0.0.1:1/ws") as unknown as EngineSocket;
      },
      openPinned: net.open,
      // Which networks this computer is on is its own: `isHeldBack` has its cases below.
      heldBack: ({ code }) => code === "EHOSTUNREACH",
      platform: "darwin",
    }),
    deviceName: "Laptop",
    revokeWaitMs: 1_000,
    asksForLan: true,
    ...options,
  });
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= runtime.stop());
  onTestFinished(stop);
  const connected = () =>
    until(
      runtime.client.store,
      ({ connection }) => connection.status === "connected" && !!connection.otherComputer?.current,
    );
  return { runtime, connected, stop, plain };
}

/** A laptop joined to a studio at `lanAddress(20)` by the code pasted there. */
async function joined(options: Partial<OtherComputerOptions> = {}, name?: string | null) {
  const net = network();
  net.at.set(lanAddress(20), "engine");
  const mac = await studio([lanAddress(20)], name === undefined ? {} : { name });
  const file = keptIn();
  const app = await laptop(net, file.store, options);
  const link = givenSetupLink(await mac.code())!;
  expect(await app.runtime.connect(link)).toEqual({ kind: "connected" });
  await app.connected();
  const port = parseEngineLink(link)!.host.split(":")[1]!;
  return { net, mac, file, app, link, port };
}

describe("#5423: a setup code for the same Wi-Fi, on another Mac", () => {
  it("#5423: connects that Mac, which keeps the key, the address that worked and the others", async () => {
    const net = network();
    net.at.set(lanAddress(20), "engine");
    const mac = await studio([lanAddress(20), lanAddress(21)]);
    const { store, kept, path } = keptIn();
    const { runtime, connected, plain } = await laptop(net, store);
    const link = givenSetupLink(await mac.code())!;
    const { host, pin } = parseEngineLink(link)!;
    expect(pin).toBe(mac.pin());
    // It says where the code leads, and that macOS may ask first, before anything connects.
    expect(runtime.read(link)).toEqual({ kind: "read", host, here: false, lan: true, asks: true });
    expect(net.tried).toEqual([]);

    expect(await runtime.connect(link)).toEqual({ kind: "connected" });
    await connected();
    expect(runtime.client.state.connection.otherComputer).toMatchObject({
      name: "studio",
      lan: true,
    });
    const port = host.split(":")[1];
    await vi.waitFor(async () =>
      expect(await kept()).toMatchObject({
        host: `${lanAddress(20)}:${port}`,
        key: pin,
        lan: { pin, hosts: [`${lanAddress(21)}:${port}`, `${NAME}:${port}`] },
      }),
    );
    // Sealed, as the session is; and never dialled any other way.
    expect(readFileSync(path, "utf8")).not.toContain(lanAddress(20));
    expect(plain).toEqual([]);
    expect(await mac.devices()).toHaveLength(1);
  });

  it("#5423: comes back after both Macs start again", async () => {
    const { net, mac, file, app } = await joined();
    await app.stop();
    const next = await mac.again([lanAddress(20)]);
    net.tried.length = 0;
    const back = await laptop(net, file.store);
    await back.connected();
    expect(net.tried).toEqual([lanAddress(20)]);
    expect(await next.devices()).toHaveLength(1);
  });

  it("#5423: comes back by that Mac's name once its address is another, and keeps the new one", async () => {
    const { net, mac, file, app, port } = await joined();
    await app.stop();
    await mac.again([lanAddress(35)]);
    net.at.delete(lanAddress(20));
    net.at.set(lanAddress(35), "engine").set(NAME, "engine");
    net.tried.length = 0;
    const back = await laptop(net, file.store);
    await back.connected();
    // The last one first, then what else is kept.
    expect(net.tried).toEqual([lanAddress(20), NAME]);
    await vi.waitFor(async () =>
      expect(await file.kept()).toMatchObject({
        host: `${NAME}:${port}`,
        lan: { hosts: [`${lanAddress(35)}:${port}`] },
      }),
    );
  });

  it("#5423: comes back at another of that Mac's addresses", async () => {
    const net = network();
    net.at.set(lanAddress(20), "engine");
    const mac = await studio([lanAddress(20), lanAddress(21)], { name: null });
    const file = keptIn();
    const app = await laptop(net, file.store);
    await app.runtime.connect(givenSetupLink(await mac.code())!);
    await app.connected();
    await vi.waitFor(async () => expect((await file.kept())?.lan?.hosts).toHaveLength(1));
    await app.stop();
    net.at.clear();
    net.at.set(lanAddress(21), "engine");
    const back = await laptop(net, file.store);
    await back.connected();
    await vi.waitFor(async () =>
      expect((await file.kept())?.host).toMatch(new RegExp(`^${lanAddress(21)}:`)),
    );
  });

  it("#5870: a second connection that only looks whether that Mac answers changes nothing kept of the way there", async () => {
    const net = network();
    net.at.set(lanAddress(20), "engine");
    const mac = await studio([lanAddress(20), lanAddress(21)], { name: null });
    const file = keptIn();
    // While `quiet`, what the engine says on the connection in use waits, as from a busy one.
    let quiet = false;
    const waiting: (() => void)[] = [];
    let closes = 0;
    const { open } = net;
    net.open = (...given) =>
      new Proxy(open(...given), {
        get: (target, key) => {
          const value = Reflect.get(target, key, target) as unknown;
          if (key === "close")
            return (...code: []) => {
              closes += 1;
              target.close(...code);
            };
          return typeof value === "function" ? value.bind(target) : value;
        },
        set: (target, key, value) => {
          const handler = value as ((event: unknown) => void) | null;
          const given =
            key === "onmessage" && handler
              ? (event: unknown) =>
                  quiet ? void waiting.push(() => handler(event)) : handler(event)
              : value;
          return Reflect.set(target, key, given, target);
        },
      });
    const app = await laptop(net, file.store, { runsHere: async () => false });
    await app.runtime.connect(givenSetupLink(await mac.code())!);
    await app.connected();
    await vi.waitFor(async () => expect((await file.kept())?.lan?.hosts).toHaveLength(1));
    const was = await file.kept();
    const { client } = app.runtime;
    // Another address leads there by now.
    net.at.clear();
    net.at.set(lanAddress(21), "engine");
    net.tried.length = 0;
    closes = 0;
    quiet = true;
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
      shouldClearNativeTimers: true,
    });
    try {
      app.runtime.homeClients().get(client.state.botHomeId!)!.lookNow();
      vi.advanceTimersByTime(ASKED_MS);
      // On real sockets, a step of it each turn: the first address is let go, the second one opens
      // and is closed at once.
      for (let turn = 0; turn < 10_000 && (closes < 2 || waiting.length === 0); turn += 1)
        await new Promise((resolve) => setImmediate(resolve));
      expect(net.tried).toEqual([lanAddress(20), lanAddress(21)]);
      expect(closes).toBe(2);
      quiet = false;
      for (const go of waiting.splice(0)) go();
      vi.advanceTimersByTime(2 * ASKED_MS);
    } finally {
      vi.useRealTimers();
    }
    expect(net.tried).toHaveLength(2);
    expect(client.state.connection.status).toBe("connected");
    expect(await file.kept()).toEqual(was);
    expect(await mac.devices()).toHaveLength(1);
  });

  it("#5423: says nothing to an engine with another key, at a join and at a later connection, and what is kept stays", async () => {
    const other = await impostor();
    // A join: the code isn't sent, and the words are those for a key that changed.
    const net = network();
    net.at.set(lanAddress(20), { port: other.port });
    const mac = await studio([lanAddress(20)]);
    const file = keptIn();
    const app = await laptop(net, file.store);
    const link = givenSetupLink(await mac.code())!;
    expect(await app.runtime.connect(link)).toMatchObject({ kind: "key", found: "other" });
    expect(await file.kept()).toBeNull();
    expect(await mac.devices()).toEqual([]);

    // The same code, once its own engine is there, and then another engine in its place.
    net.at.set(lanAddress(20), "engine");
    expect(await app.runtime.connect(link)).toEqual({ kind: "connected" });
    await app.connected();
    await vi.waitFor(async () => expect((await file.kept())?.lan?.hosts).toHaveLength(1));
    const was = await file.kept();
    await app.stop();
    net.at.set(lanAddress(20), { port: other.port });
    const before = other.sessions();
    const back = await laptop(net, file.store);
    await until(back.runtime.client.store, ({ connection }) => !!connection.wait?.gaveUp);
    expect(back.runtime.client.state.connection.wait?.gaveUp).toEqual({
      why: "key",
      found: "other",
    });
    expect(other.sessions()).toBeGreaterThan(before);
    expect(Buffer.concat(other.received).toString()).toBe("");
    expect(await file.kept()).toEqual(was);
  });

  it("#5423: away from that Wi-Fi says so, and says it apart where macOS holds the app back", async () => {
    const { net, mac, file, app } = await joined({ giveUpMs: 0, quietRetryMs: 50 }, null);
    net.at.clear();
    await app.stop();
    const away = await laptop(net, file.store, { giveUpMs: 0, quietRetryMs: 50 });
    const { client } = away.runtime;
    await until(client.store, ({ connection }) => !!connection.wait?.gaveUp);
    expect(client.state.connection.wait?.gaveUp).toEqual({ why: "unreachable" });
    expect(client.state.connection.otherComputer?.lan).toBe(true);
    net.at.set(lanAddress(20), "held-back");
    await until(
      client.store,
      ({ connection }) =>
        connection.wait?.gaveUp?.why === "unreachable" && !!connection.wait.gaveUp.heldBack,
    );
    // Back on it, the quiet tries find it with nothing pressed.
    net.at.set(lanAddress(20), "engine");
    await away.connected();

    // A code pasted there says the same.
    const link = givenSetupLink(await mac.code())!;
    const elsewhere = network();
    const second = await laptop(elsewhere, keptIn().store, { joinWaitMs: 300 });
    expect(await second.runtime.connect(link)).toEqual({
      kind: "unreachable",
      name: lanAddress(20),
      lan: true,
    });
    elsewhere.at.set(lanAddress(20), "held-back");
    expect(await second.runtime.connect(link)).toEqual({
      kind: "unreachable",
      name: lanAddress(20),
      lan: true,
      heldBack: true,
    });
    // Allowed since in System Settings: the same code connects, with nothing else to do.
    elsewhere.at.set(lanAddress(20), "engine");
    expect(await second.runtime.connect(link)).toEqual({ kind: "connected" });
  });

  it("#5423: held back later, says so once a join's time is over, long before the rest gives up", async () => {
    const { net, file, app } = await joined();
    await app.stop();
    net.at.clear();
    net.at.set(lanAddress(20), "held-back");
    const back = await laptop(net, file.store, { joinWaitMs: 100, quietRetryMs: 50 });
    const { client } = back.runtime;
    await until(client.store, ({ connection }) => !!connection.wait?.gaveUp);
    expect(client.state.connection.wait?.gaveUp).toEqual({ why: "unreachable", heldBack: true });
    net.at.set(lanAddress(20), "engine");
    await back.connected();
  });

  it("#5423: Try again starts afresh for a computer whose address changed since it was kept", async () => {
    const { net, file, app, port } = await joined({}, null);
    await app.stop();
    const refuses: ReturnType<typeof network> = { ...net, open: () => refusing() };
    const back = await laptop(refuses, file.store);
    const { client, retryBotHome } = back.runtime;
    await until(client.store, ({ connection }) => connection.error?.code === "MALFORMED");
    net.at.set(lanAddress(35), "engine");
    await file.store.save({ ...(await file.kept())!, host: `${lanAddress(35)}:${port}` });
    await retryBotHome(client.state.botHomeId!);
    expect(client.state.connection.wait?.stopped).toBeUndefined();
  });

  it("#5423: goes on trying while macOS asks, so Allow alone connects", async () => {
    const net = network();
    net.at.set(lanAddress(20), "held-back");
    const mac = await studio([lanAddress(20)]);
    const { runtime, connected } = await laptop(net, keptIn().store);
    const answer = runtime.connect(givenSetupLink(await mac.code())!);
    await vi.waitFor(() => expect(net.tried.length).toBeGreaterThan(1), { timeout: 5_000 });
    net.at.set(lanAddress(20), "engine");
    expect(await answer).toEqual({ kind: "connected" });
    await connected();
  });

  it("#5423: joins an engine that names no other way there, or none at all, and keeps the one it has", async () => {
    const { file, port } = await joined({}, null);
    expect(await file.kept()).toMatchObject({
      host: `${lanAddress(20)}:${port}`,
      lan: { hosts: [] },
    });
    // From before a welcome said it, or from an engine that names another key.
    const pin = (await file.kept())!.lan!.pin;
    const lan = {
      port: 4791,
      pin,
      addresses: [lanAddress(20), [8, 8, 8, 8].join(".")],
      name: "studio.lan",
    };
    const host = `${lanAddress(9)}:4791`;
    expect(waysIn(undefined, pin, host)).toBeNull();
    expect(waysIn({ ...lan, pin: "A".repeat(43) }, pin, host)).toBeNull();
    // Only its private addresses and a name the local network itself answers for.
    expect(waysIn(lan, pin, host)).toEqual([`${lanAddress(20)}:4791`]);
  });

  it("#5423: a new code at that Mac's new address takes the place of the old one, whose session ends there", async () => {
    const { net, mac, file, app } = await joined();
    const before = await file.kept();
    const next = await mac.again([lanAddress(35)]);
    net.at.clear();
    net.at.set(lanAddress(35), "engine");
    expect(await app.runtime.connect(givenSetupLink(await next.code())!)).toEqual({
      kind: "connected",
    });
    await app.connected();
    await vi.waitFor(async () => {
      const now = (await file.kept())!;
      expect(now).toMatchObject({ host: expect.stringContaining(`${lanAddress(35)}:`) });
      expect(now).not.toHaveProperty("others");
      expect(await next.devices()).toEqual([now.device.id]);
      expect(now.device.id).not.toBe(before!.device.id);
      expect(JSON.stringify(now)).not.toContain(lanAddress(20));
    });
  });

  it("#5423: removing that Mac ends the session there and keeps nothing of it", async () => {
    const { mac, file, app } = await joined();
    expect(await app.runtime.forget()).toMatchObject({ state: "removed" });
    expect(await file.kept()).toBeNull();
    await vi.waitFor(async () => expect(await mac.devices()).toEqual([]));
  });

  it("#5423: a computer kept without a local network is dialled as before, and one kept with a broken one isn't used", async () => {
    const pin = "A".repeat(43);
    const plain: KeptComputer = {
      host: "studio.example.net",
      device: { id: "d1", token: "t1" } as KeptComputer["device"],
      name: "studio",
      current: true,
      engineId: "e1",
      key: pin,
    };
    const { store, kept } = keptIn();
    await store.save(plain);
    expect(await kept()).toEqual(plain);
    const net = network();
    const app = await laptop(net, store);
    await vi.waitFor(() => expect(app.plain).toContain("wss://studio.example.net/key"));
    expect(net.tried).toEqual([]);
    const whole = { ...plain, lan: { pin, hosts: [`${lanAddress(20)}:4791`] } };
    await app.stop();
    await store.save(whole);
    expect(await kept()).toEqual(whole);
    const broken = keptIn();
    await broken.store.save({ ...plain, lan: { pin: "no key", hosts: [] } });
    expect(await broken.kept()).toBeNull();
  });
});

describe("#5423: the other kinds of setup code", () => {
  const PIN = "k".repeat(43);
  const CODE = "ABCDEFGHIJKLMNOPQRST";

  it("#5423: only a code for the same Wi-Fi keeps its pin, and says macOS may ask", async () => {
    const lan = engineLink(`${lanAddress(20)}:4791`, CODE, PIN, PIN);
    expect(parseEngineLink(givenSetupLink(lan)!)).toMatchObject({ pin: PIN });
    // A secure address or Tailscale's, with the engine's key; a computer's own; and one without.
    const secure = engineLink("studio.example.net", CODE, undefined, PIN);
    const own = engineLink("127.0.0.1:4790", CODE, undefined, PIN);
    const old = engineLink("studio.example.net", CODE);
    expect(givenSetupLink(secure)).toBe(old);
    expect(givenSetupLink(own)).toBe(own);
    expect(givenSetupLink(old)).toBe(old);
    const net = network();
    const { runtime, plain } = await laptop(net, keptIn().store, { joinWaitMs: 300 });
    expect(runtime.read(secure)).toEqual({ kind: "read", host: "studio.example.net", here: false });
    expect(runtime.read(own)).toMatchObject({ there: true, here: false });
    expect(await runtime.connect(old)).toEqual({ kind: "unreachable", name: "studio.example.net" });
    expect(plain).toEqual(["wss://studio.example.net/ws"]);
    expect(net.tried).toEqual([]);
    // On a system that asks nothing, nothing is said of it.
    const pc = await laptop(network(), keptIn().store, { asksForLan: false });
    expect(pc.runtime.read(lan)).not.toHaveProperty("asks");
  });

  it("#5423: the button opens System Settings at Local Network, and only for the app's own page", async () => {
    const { runtime } = await laptop(network(), keptIn().store);
    const opened: string[] = [];
    const press = (caller: boolean) =>
      answerOtherComputerCommand(
        { type: "otherComputerLocalNetwork" },
        runtime,
        () => caller,
        async (url) => void opened.push(url),
      );
    await press(false).catch(() => {});
    expect(opened).toEqual([]);
    await press(true);
    expect(opened).toEqual([LOCAL_NETWORK_SETTINGS]);
  });
});

describe("#5423: the ways to a computer on the local network", () => {
  /** `lanSocket` over ways that do only what the test says, on a clock of its own. */
  function ways(hosts: string[], again = false) {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const made: { host: string; way: EngineSocket; found: (what: Missed) => void }[] = [];
    const missed: Missed[] = [];
    const reached = vi.fn();
    const closed = vi.fn();
    const opened = vi.fn();
    const socket = lanSocket({
      hosts,
      again,
      reached,
      missed: (what) => missed.push(what),
      open(host, found) {
        const way = {
          readyState: 0,
          send: vi.fn(),
          close: vi.fn(),
          onopen: null,
          onclose: null,
          onmessage: null,
          onerror: null,
        } as unknown as EngineSocket;
        made.push({ host, way, found });
        return way;
      },
    });
    socket.onopen = opened;
    socket.onclose = closed;
    /** The latest way ends, having found `what`. */
    const fail = (what: Missed = null) => {
      const { way, found } = made.at(-1)!;
      if (what !== null) found(what);
      way.onclose?.(undefined as never);
    };
    const tried = () => made.map(({ host }) => host);
    return { socket, made, tried, missed, reached, closed, opened, fail };
  }

  it("#5423: tries each in turn, a silent one for three seconds and the last until it ends, and says once it missed them all", async () => {
    const it = ways(["a:1", "b:1", `${NAME}:1`]);
    await vi.advanceTimersByTimeAsync(0);
    expect(it.tried()).toEqual(["a:1"]);
    it.fail();
    expect(it.tried()).toEqual(["a:1", "b:1"]);
    await vi.advanceTimersByTimeAsync(WAY_MS - 1);
    expect(it.made).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(it.made[1]!.way.close).toHaveBeenCalled();
    expect(it.tried()).toEqual(["a:1", "b:1", `${NAME}:1`]);
    await vi.advanceTimersByTimeAsync(WAY_MS * 3);
    expect(it.closed).not.toHaveBeenCalled();
    // Until one opens it is not open, and what is given to it goes nowhere.
    it.socket.send("a code");
    for (const { way } of it.made) expect(way.send).not.toHaveBeenCalled();
    it.fail();
    expect(it.missed).toEqual([null]);
    expect(it.closed).toHaveBeenCalledOnce();
    expect(it.socket.readyState).toBe(3);
  });

  it("#5423: is the first that opens, and tries no other after it", async () => {
    const it = ways(["a:1", "b:1"]);
    await vi.advanceTimersByTimeAsync(0);
    it.fail("other");
    it.made[1]!.way.onopen?.(undefined as never);
    expect(it.reached).toHaveBeenCalledExactlyOnceWith("b:1");
    expect(it.opened).toHaveBeenCalledOnce();
    it.socket.send("hello");
    expect(it.made[1]!.way.send).toHaveBeenCalledWith("hello");
    await vi.advanceTimersByTimeAsync(WAY_MS * 4);
    it.fail();
    expect(it.closed).toHaveBeenCalledOnce();
    expect(it.made).toHaveLength(2);
    expect(it.missed).toEqual([]);
  });

  it("#5423: says another key first, then that macOS held a way back", async () => {
    const said = async (found: Missed[]) => {
      const it = ways(["a:1", "b:1", `${NAME}:1`]);
      await vi.advanceTimersByTimeAsync(0);
      for (const each of found) it.fail(each);
      vi.useRealTimers();
      return it.missed;
    };
    expect(await said(["held-back", "other", null])).toEqual(["other"]);
    // One of its addresses is in a network this computer isn't on, and its name says nothing.
    expect(await said([null, "held-back", null])).toEqual(["held-back"]);
    expect(await said([null, null, null])).toEqual([null]);
  });

  it("#5423: held back, a join tries again every second until it is closed, and a later connection ends", async () => {
    const it = ways(["a:1"], true);
    await vi.advanceTimersByTimeAsync(0);
    for (let tries = 1; tries < 5; tries += 1) {
      it.fail("held-back");
      expect(it.made).toHaveLength(tries);
      await vi.advanceTimersByTimeAsync(HELD_AGAIN_MS);
      expect(it.made).toHaveLength(tries + 1);
    }
    it.fail("held-back");
    it.socket.close();
    await vi.advanceTimersByTimeAsync(HELD_AGAIN_MS * 3);
    expect(it.made).toHaveLength(5);
    expect(it.closed).toHaveBeenCalledOnce();
    vi.useRealTimers();
    // Anything else ends a join at once; so does being held back from a computer that is kept.
    for (const [again, what] of [
      [true, null],
      [true, "other"],
      [false, "held-back"],
    ] as const) {
      const one = ways(["a:1"], again);
      await vi.advanceTimersByTimeAsync(0);
      one.fail(what);
      expect(one.closed).toHaveBeenCalledOnce();
      vi.useRealTimers();
    }
  });

  it.each([
    ["held back by macOS, while it asks or after a no", {}, true],
    ["held back on the other of its networks", { address: lanAddress(20, 9) }, true],
    [
      "nobody at that address, for a program macOS doesn't ask about",
      { code: "ETIMEDOUT", afterMs: 75_000 },
      false,
    ],
    ["a closed port", { code: "ECONNREFUSED", afterMs: 1 }, false],
    ["a computer that sleeps, looked for first", { code: "EHOSTDOWN", afterMs: 3_000 }, false],
    ["a computer said to be down at once", { code: "EHOSTDOWN" }, false],
    ["no way there, found out late", { afterMs: 1_000 }, false],
    ["an address in a network this computer isn't on", { address: lanAddress(20, 50) }, false],
    ["an address behind a tunnel", { address: [10, 8, 0, 7].join(".") }, false],
    ["the Wi-Fi off", { interfaces: {} }, false],
    ["a name, which says no address", { address: NAME }, false],
    ["a computer that isn't a Mac", { platform: "win32" as const }, false],
    ["a macOS from before it asked", { system: "23.6.0" }, false],
  ])("#5423: tells macOS holding the app back from the rest: %s", (_what, how, held) => {
    const on = (address: string, prefix: number, internal = false) =>
      [
        { family: "IPv4", address, cidr: `${address}/${prefix}`, internal },
      ] as NetworkInterfaceInfo[];
    const failed = {
      address: lanAddress(20),
      code: "EHOSTUNREACH",
      afterMs: 11,
      platform: "darwin" as NodeJS.Platform,
      system: "24.0.0",
      interfaces: {
        lo0: on("127.0.0.1", 8, true),
        en0: on(lanAddress(2), 24),
        en7: on(lanAddress(2, 9), 24),
        utun4: on([10, 8, 0, 2].join("."), 16),
      } as NodeJS.Dict<NetworkInterfaceInfo[]>,
      ...how,
    };
    expect(isHeldBack(failed, failed.platform, failed.interfaces, failed.system)).toBe(held);
  });
});
